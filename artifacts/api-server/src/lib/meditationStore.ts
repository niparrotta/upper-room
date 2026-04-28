/**
 * Meditation library store (Task #347).
 *
 * Single read/write seam between the meditation routes and the
 * `meditations` Drizzle table. Wraps the row shape and provides a
 * tiny in-memory cache so the per-request hot path (find by id) does
 * not pay a DB round-trip — every mutation through this module
 * invalidates the cache, so it is always consistent with the DB
 * within the lifetime of a single Node process.
 *
 * The cache is intentionally process-local. On the production
 * deployment there is one server process, so a write from the admin
 * route is immediately visible to every subsequent read on the same
 * process. If we ever scale to N workers, every worker's cache will
 * still self-heal at the next TTL/refresh — meditation lookups are
 * read-mostly, and the admin write path is rare enough that brief
 * cross-process staleness is acceptable.
 */
import {
  db,
  meditationsTable,
  userAudioAssetsTable,
  usersTable,
  type Meditation,
  type UserAudioAsset,
} from "@workspace/db";
import { asc, eq, inArray, notInArray, sql, type SQL } from "drizzle-orm";

import { deleteAllDefaultAudioForMeditation } from "./defaultAudioStore";
import { SEED_MEDITATIONS, type SeedMeditation } from "./meditationSeed";
import { deleteUserAudioObjectByStorageKey } from "./userAudioStore";

const CACHE_TTL_MS = 30_000;

interface CacheEntry {
  meditations: Meditation[];
  at: number;
}

let cache: CacheEntry | null = null;

function isFresh(entry: CacheEntry | null): entry is CacheEntry {
  if (!entry) return false;
  return Date.now() - entry.at < CACHE_TTL_MS;
}

/**
 * Drop the in-memory cache so the next read pulls fresh data from
 * the DB. Called from every admin write path.
 */
export function invalidateMeditationCache(): void {
  cache = null;
}

/**
 * Return every meditation row, ordered by `(sort_order ASC, created_at ASC)`.
 * Includes inactive entries — the public API filters those out itself
 * via `getActiveMeditations()`. Admin endpoints want the full list.
 */
export async function getAllMeditations(): Promise<Meditation[]> {
  if (isFresh(cache)) return cache.meditations;
  const rows = await db
    .select()
    .from(meditationsTable)
    .orderBy(asc(meditationsTable.sortOrder), asc(meditationsTable.createdAt));
  cache = { meditations: rows, at: Date.now() };
  return rows;
}

/** Active-only view used by every public meditation read path. */
export async function getActiveMeditations(): Promise<Meditation[]> {
  const all = await getAllMeditations();
  return all.filter((m) => m.isActive);
}

/**
 * Look up one meditation by its primary key. Reads through the cached
 * array — cheaper than a per-call indexed read once the cache is warm.
 * Returns the row whether or not it is active; the caller decides
 * whether to treat an inactive entry as "not found" (the public
 * /generate path does, the admin path does not).
 */
export async function findMeditationById(
  id: string,
): Promise<Meditation | null> {
  const all = await getAllMeditations();
  return all.find((m) => m.id === id) ?? null;
}

/** Active-only lookup — the form most public routes want. */
export async function findActiveMeditationById(
  id: string,
): Promise<Meditation | null> {
  const all = await getActiveMeditations();
  return all.find((m) => m.id === id) ?? null;
}

/** Set of ids for active meditations — mirrors the old MEDITATION_IDS const. */
export async function getActiveMeditationIdSet(): Promise<Set<string>> {
  const list = await getActiveMeditations();
  return new Set(list.map((m) => m.id));
}

/**
 * Legacy short-ID → new long-ID rewrites (Task #417).
 *
 * The original free meditations shipped with short, ambiguous IDs.
 * The new seed promotes the survivors to descriptive long IDs that
 * match the rest of the library. We need to rewrite every existing
 * reference in user data (chosen meditation + persisted audio assets)
 * BEFORE the seed sync removes the old rows, otherwise we'd orphan
 * paid-for audio and break each affected user's "current meditation"
 * selection.
 *
 * Every `to` ID listed here MUST exist in `meditationSeed.ts`. If a
 * legacy meditation has no successor in the new seed (e.g. retired
 * content), it must NOT appear here — its user data will be cleaned up
 * by the orphan sweep at the end of `syncMeditationsFromSeed` instead.
 * `migrateLegacyMeditationIds` validates this invariant at runtime and
 * skips any pair whose target is missing.
 */
const LEGACY_ID_REWRITES: { from: string; to: string }[] = [
  { from: "peace", to: "peace-guards-my-mind" },
  { from: "perfect-love", to: "perfect-love-casts-out-fear" },
  { from: "yesterday", to: "yesterday-is-gone" },
];

type StartupLogger = {
  info?: (...args: unknown[]) => void;
  warn?: (...args: unknown[]) => void;
  error?: (...args: unknown[]) => void;
};

/**
 * Idempotent rewrite of every legacy short-ID reference in user data
 * to its new long-ID counterpart. Gated on "the legacy short ID still
 * exists in the meditations table" so a second run after the seed
 * sync (which deletes the old rows) is a guaranteed no-op.
 *
 * Touches only the two columns that reference meditation IDs:
 *   - `users.chosen_meditation_id`
 *   - `user_audio_assets.meditation_id`
 *
 * Returns a per-pair summary for the startup log.
 */
export async function migrateLegacyMeditationIds(
  log?: StartupLogger,
): Promise<{
  ranPairs: number;
  usersUpdated: number;
  audioAssetsUpdated: number;
}> {
  // Snapshot the current set of meditation IDs once so we can decide
  // which legacy IDs still need rewriting without N round-trips.
  const existingRows = await db
    .select({ id: meditationsTable.id })
    .from(meditationsTable);
  const existingIds = new Set(existingRows.map((r) => r.id));

  // Defensive: every rewrite target must exist in the new seed,
  // otherwise the rewrite would produce orphan references that the
  // sync below cannot clean (sync only deletes assets whose meditation
  // id matches a row being deleted from `meditations`, not assets that
  // never had a row).
  const seedIds = new Set(SEED_MEDITATIONS.map((m) => m.id));

  let ranPairs = 0;
  let usersUpdated = 0;
  let audioAssetsUpdated = 0;

  for (const pair of LEGACY_ID_REWRITES) {
    if (!existingIds.has(pair.from)) {
      // Old short ID is already gone — migration was already applied.
      continue;
    }
    if (!seedIds.has(pair.to)) {
      log?.warn?.(
        { from: pair.from, to: pair.to },
        "[meditationStore] legacy ID rewrite skipped — target missing from seed; orphan sweep will clean up",
      );
      continue;
    }
    ranPairs++;

    const u = await db
      .update(usersTable)
      .set({ chosenMeditationId: pair.to })
      .where(eq(usersTable.chosenMeditationId, pair.from))
      .returning({ id: usersTable.id });
    usersUpdated += u.length;

    const a = await db
      .update(userAudioAssetsTable)
      .set({ meditationId: pair.to })
      .where(eq(userAudioAssetsTable.meditationId, pair.from))
      .returning({ id: userAudioAssetsTable.id });
    audioAssetsUpdated += a.length;

    log?.info?.(
      {
        from: pair.from,
        to: pair.to,
        usersUpdated: u.length,
        audioAssetsUpdated: a.length,
      },
      "[meditationStore] legacy ID rewrite applied",
    );
  }

  if (ranPairs === 0) {
    log?.info?.({}, "[meditationStore] legacy ID migration skipped (already applied)");
  } else {
    log?.info?.(
      { ranPairs, usersUpdated, audioAssetsUpdated },
      "[meditationStore] legacy ID migration finished",
    );
  }
  return { ranPairs, usersUpdated, audioAssetsUpdated };
}

/**
 * Full seed sync (Task #417). Replaces the older "seed only when
 * empty" behavior so the seed file is the single source of truth on
 * every server start:
 *
 *   1. Insert any seed entries that don't yet exist.
 *   2. Update existing rows whose seed-defined fields drifted (title,
 *      scripture, text, category, free/premium/active flags, sort
 *      order). `imageStorageKey` is owner-managed, never touched.
 *   3. Delete rows whose `id` is NOT in the seed list.
 *   4. Cascade-clean `user_audio_assets` rows tied to the deleted
 *      meditations so we don't leak orphans (and best-effort drop
 *      their cloud objects).
 *
 * Idempotent: a second run with no seed changes performs zero writes.
 */
export async function syncMeditationsFromSeed(log?: StartupLogger): Promise<{
  inserted: number;
  updated: number;
  unchangedDb: number;
  deleted: number;
  audioAssetsDeleted: number;
}> {
  const desired = SEED_MEDITATIONS.map((m, idx) => ({
    id: m.id,
    title: m.title,
    scripture: m.scripture,
    text: m.text,
    category: m.category,
    isFree: m.isFree,
    isPremium: m.isPremium,
    isActive: m.isActive,
    sortOrder: idx * 10,
  }));
  const desiredById = new Map(desired.map((r) => [r.id, r]));

  const currentRows = await db.select().from(meditationsTable);
  const currentById = new Map(currentRows.map((r) => [r.id, r]));

  let inserted = 0;
  let updated = 0;
  let unchangedDb = 0;

  for (const seed of desired) {
    const current = currentById.get(seed.id);
    if (!current) {
      await db.insert(meditationsTable).values({
        id: seed.id,
        title: seed.title,
        scripture: seed.scripture,
        text: seed.text,
        category: seed.category,
        imageStorageKey: null,
        isFree: seed.isFree,
        isPremium: seed.isPremium,
        isActive: seed.isActive,
        sortOrder: seed.sortOrder,
      });
      inserted++;
      continue;
    }
    // Only touch rows whose seed-managed fields actually drifted, so a
    // boot with an unchanged seed performs zero writes.
    const drifted =
      current.title !== seed.title ||
      current.scripture !== seed.scripture ||
      current.text !== seed.text ||
      current.category !== seed.category ||
      current.isFree !== seed.isFree ||
      current.isPremium !== seed.isPremium ||
      current.isActive !== seed.isActive ||
      current.sortOrder !== seed.sortOrder;
    if (!drifted) {
      unchangedDb++;
      continue;
    }
    await db
      .update(meditationsTable)
      .set({
        title: seed.title,
        scripture: seed.scripture,
        text: seed.text,
        category: seed.category,
        isFree: seed.isFree,
        isPremium: seed.isPremium,
        isActive: seed.isActive,
        sortOrder: seed.sortOrder,
        updatedAt: new Date(),
      })
      .where(eq(meditationsTable.id, seed.id));
    updated++;
  }

  // Delete every meditations row no longer in the seed, plus its
  // dependent user_audio_assets (and best-effort cloud objects for
  // both the per-user MP3s and the shared default-voice MP3s).
  const staleIds = currentRows
    .map((r) => r.id)
    .filter((id) => !desiredById.has(id));

  let deleted = 0;
  let audioAssetsDeleted = 0;

  // First sweep: assets tied to meditations we are about to delete.
  if (staleIds.length > 0) {
    audioAssetsDeleted += await deleteUserAudioAssetsAndStorage({
      where: inArray(userAudioAssetsTable.meditationId, staleIds),
      log,
    });

    const deletedMeds = await db
      .delete(meditationsTable)
      .where(inArray(meditationsTable.id, staleIds))
      .returning({ id: meditationsTable.id });
    deleted = deletedMeds.length;

    // Best-effort: drop cloud default-audio MP3s for the deleted
    // meditations so we don't leak storage. Failures are logged inside
    // the helper and never block the sync.
    for (const id of staleIds) {
      try {
        await deleteAllDefaultAudioForMeditation({
          meditationId: id,
          log: { warn: log?.warn ?? (() => {}) },
        });
      } catch (err) {
        log?.warn?.(
          { err, meditationId: id },
          "[meditationStore] best-effort cloud audio delete failed",
        );
      }
    }
  }

  // Second sweep: any user_audio_assets row whose meditation_id no
  // longer matches a meditations row at all. Catches historical
  // orphans (e.g. earlier sync runs that didn't clean storage, or
  // legacy rewrites whose target was retired from the seed).
  const survivingIds = desired.map((d) => d.id);
  audioAssetsDeleted += await deleteUserAudioAssetsAndStorage({
    where:
      survivingIds.length > 0
        ? notInArray(userAudioAssetsTable.meditationId, survivingIds)
        : sql`true`,
    log,
  });

  if (inserted + updated + deleted + audioAssetsDeleted > 0) {
    invalidateMeditationCache();
  }

  log?.info?.(
    { inserted, updated, unchangedDb, deleted, audioAssetsDeleted },
    "[meditationStore] seed sync finished",
  );
  return { inserted, updated, unchangedDb, deleted, audioAssetsDeleted };
}

/**
 * Best-effort: fetch every `user_audio_assets` row matching `where`,
 * delete its backing cloud object, then delete the rows in one shot.
 * Storage failures never block the DB delete — orphan storage gets
 * logged and can be cleaned up out of band.
 */
async function deleteUserAudioAssetsAndStorage(args: {
  where: SQL;
  log?: StartupLogger;
}): Promise<number> {
  const rows: Pick<UserAudioAsset, "id" | "storageKey">[] = await db
    .select({
      id: userAudioAssetsTable.id,
      storageKey: userAudioAssetsTable.storageKey,
    })
    .from(userAudioAssetsTable)
    .where(args.where);

  if (rows.length === 0) return 0;

  for (const row of rows) {
    await deleteUserAudioObjectByStorageKey(row.storageKey, {
      warn: args.log?.warn ?? (() => {}),
    });
  }

  const deletedRows = await db
    .delete(userAudioAssetsTable)
    .where(
      inArray(
        userAudioAssetsTable.id,
        rows.map((r) => r.id),
      ),
    )
    .returning({ id: userAudioAssetsTable.id });
  return deletedRows.length;
}

export type { Meditation, SeedMeditation };
