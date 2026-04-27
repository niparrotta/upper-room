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
import { db, meditationsTable, type Meditation } from "@workspace/db";
import { asc, eq } from "drizzle-orm";

import { SEED_MEDITATIONS, type SeedMeditation } from "./meditationSeed";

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
 * One-shot seeder. If the table is empty, insert every entry from the
 * hardcoded seed list (the same data that used to live in
 * `routes/meditations.ts`). Runs at server startup so a brand-new
 * deployment is immediately functional. Idempotent: a non-empty table
 * is left untouched so the owner's edits never get clobbered by a
 * restart.
 */
export async function seedMeditationsIfEmpty(log?: {
  info?: (...args: unknown[]) => void;
  warn?: (...args: unknown[]) => void;
}): Promise<{ seeded: number }> {
  const existing = await db
    .select({ id: meditationsTable.id })
    .from(meditationsTable)
    .limit(1);
  if (existing.length > 0) {
    log?.info?.({}, "[meditationStore] table already populated, skipping seed");
    return { seeded: 0 };
  }

  const rows = SEED_MEDITATIONS.map((m, idx) => ({
    id: m.id,
    title: m.title,
    scripture: m.scripture,
    text: m.text,
    category: m.category,
    imageStorageKey: null as string | null,
    isFree: m.isFree,
    isPremium: m.isPremium,
    isActive: m.isActive,
    sortOrder: idx * 10,
  }));

  await db.insert(meditationsTable).values(rows);
  invalidateMeditationCache();
  log?.info?.(
    { count: rows.length },
    "[meditationStore] seeded meditations table from hardcoded list",
  );
  return { seeded: rows.length };
}

export type { Meditation, SeedMeditation };
