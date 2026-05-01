/**
 * User audio assets — durable cloud-storage layer.
 * ────────────────────────────────────────────────
 * Wraps Replit App Storage (object storage) + the `user_audio_assets`
 * Drizzle table so the meditation routes can persist, list, and rehydrate
 * a signed-in user's generated TTS renders independently of the server's
 * ephemeral on-disk cache.
 *
 * Storage layout: `<PRIVATE_OBJECT_DIR>/user-audio/<userId>/<voiceId>/<meditationId>__<textHash>.mp3`
 *
 * The asset row stores the normalized `/objects/<id>` path plus the
 * (userId, voiceId, meditationId, textHash) tuple — looking up "the
 * user's render for THIS meditation/text" is a single indexed read,
 * and "every render belonging to a user" is a sequential scan over
 * `user_audio_assets_user_idx`.
 *
 * All public functions are best-effort with respect to object storage —
 * a transient GCS failure must never block a user's playback / generation.
 * The caller decides what to do with `null` returns.
 */

import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { Storage } from "@google-cloud/storage";
import {
  db,
  userAudioAssetsTable,
  type UserAudioAsset,
} from "@workspace/db";

const USER_AUDIO_PREFIX = "user-audio";

// Replit App Storage exposes a local sidecar that issues short-lived
// service-account credentials for the project's GCS bucket. Authenticating
// through the sidecar is the documented + supported way to talk to App
// Storage from server code; using a long-lived service-account JSON would
// bypass per-bucket access controls.
const REPLIT_SIDECAR_ENDPOINT = "http://127.0.0.1:1106";

const storageClient = new Storage({
  credentials: {
    audience: "replit",
    subject_token_type: "access_token",
    token_url: `${REPLIT_SIDECAR_ENDPOINT}/token`,
    type: "external_account",
    credential_source: {
      url: `${REPLIT_SIDECAR_ENDPOINT}/credential`,
      format: { type: "json", subject_token_field_name: "access_token" },
    },
    universe_domain: "googleapis.com",
  },
  projectId: "",
});

type Logger = {
  info?: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error?: (...args: unknown[]) => void;
};

function getPrivateDir(): string {
  const dir = process.env.PRIVATE_OBJECT_DIR;
  if (!dir) {
    throw new Error(
      "PRIVATE_OBJECT_DIR not set. Object storage was not provisioned.",
    );
  }
  return dir.endsWith("/") ? dir.slice(0, -1) : dir;
}

function parseGcsPath(path: string): { bucketName: string; objectName: string } {
  const cleaned = path.startsWith("/") ? path : `/${path}`;
  const parts = cleaned.split("/");
  if (parts.length < 3) {
    throw new Error(`Invalid GCS path: ${path}`);
  }
  const bucketName = parts[1];
  const objectName = parts.slice(2).join("/");
  return { bucketName, objectName };
}

/** Build the full GCS path for a brand-new user audio asset. */
function buildStorageGcsPath(
  userId: string,
  voiceId: string,
  meditationId: string,
  textHash: string,
): string {
  // Random suffix means the same key written twice (race) yields two
  // distinct objects rather than overwriting — the loser becomes garbage
  // we can sweep later if we ever care. The DB unique index still
  // guarantees only one row per (user, voice, meditation, textHash).
  const id = randomUUID();
  return `${getPrivateDir()}/${USER_AUDIO_PREFIX}/${userId}/${voiceId}/${meditationId}__${textHash}__${id}.mp3`;
}

/**
 * Convert an absolute GCS path (`<bucket>/<...>`) into the normalized
 * `/objects/<entityId>` form that the storage routes use. We deliberately
 * strip the bucket so even if the bucket id changes the row stays valid
 * relative to the current `PRIVATE_OBJECT_DIR`.
 */
function toObjectPath(fullGcsPath: string): string {
  const dir = getPrivateDir();
  const idx = fullGcsPath.indexOf(dir);
  if (idx === -1) {
    // Defensive — shouldn't happen because we just built the path from dir.
    return fullGcsPath;
  }
  const tail = fullGcsPath.slice(idx + dir.length).replace(/^\/+/, "");
  return `/objects/${tail}`;
}

function objectPathToFile(objectPath: string) {
  if (!objectPath.startsWith("/objects/")) {
    throw new Error(`Not a normalized object path: ${objectPath}`);
  }
  const tail = objectPath.slice("/objects/".length);
  const fullPath = `${getPrivateDir()}/${tail}`;
  const { bucketName, objectName } = parseGcsPath(fullPath);
  return storageClient.bucket(bucketName).file(objectName);
}

/**
 * Look up the asset row for an exact
 * (user, voice, meditation, textHash, renderVersion). All five fields
 * matter: a render-version bump or a script edit must be a cache miss
 * (new row + new object), never a hit on a stale render.
 */
export async function findUserAudioAsset(args: {
  userId: string;
  voiceId: string;
  meditationId: string;
  textHash: string;
  renderVersion: number;
}): Promise<UserAudioAsset | null> {
  const [row] = await db
    .select()
    .from(userAudioAssetsTable)
    .where(
      and(
        eq(userAudioAssetsTable.userId, args.userId),
        eq(userAudioAssetsTable.voiceId, args.voiceId),
        eq(userAudioAssetsTable.meditationId, args.meditationId),
        eq(userAudioAssetsTable.textHash, args.textHash),
        eq(userAudioAssetsTable.renderVersion, args.renderVersion),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * Look up the user's most-recent render for (voice, meditation, textHash)
 * regardless of `renderVersion`. The mobile rehydrate intentionally
 * accepts older renderVersions so that a server bump doesn't strand
 * already-paid audio on the client; the per-meditation download endpoint
 * has to honor the same policy or the rehydrate would list assets it
 * cannot then fetch (the failure mode flagged in task-236 review).
 *
 * `renderVersion` ordering is "highest first" so we always serve the
 * latest available render the user has paid for.
 */
export async function findLatestUserAudioAssetForMeditation(args: {
  userId: string;
  voiceId: string;
  meditationId: string;
  textHash: string;
}): Promise<UserAudioAsset | null> {
  const [row] = await db
    .select()
    .from(userAudioAssetsTable)
    .where(
      and(
        eq(userAudioAssetsTable.userId, args.userId),
        eq(userAudioAssetsTable.voiceId, args.voiceId),
        eq(userAudioAssetsTable.meditationId, args.meditationId),
        eq(userAudioAssetsTable.textHash, args.textHash),
      ),
    )
    .orderBy(desc(userAudioAssetsTable.renderVersion))
    .limit(1);
  return row ?? null;
}

/**
 * Look up the user's best-available render for one meditation across
 * EVERY voiceId they've ever recorded with — the durability contract
 * for task-246. A user who re-records their voice gets a brand-new
 * `customVoiceId`, but the renders they paid for under their old voice
 * id should still be playable on a fresh device sign-in (they did pay
 * ElevenLabs for those bytes — losing them is an unjustified bill).
 *
 * Selection rule:
 *   • If the user has a render under `preferredVoiceId` (current
 *     customVoiceId), prefer it. Within that voice, pick the highest
 *     `renderVersion`.
 *   • Otherwise, pick the most-recently-created render across any
 *     voiceId — that's the "your latest prior-voice render" the user
 *     would expect to hear on tap.
 *
 * The `textHash` filter still applies — a script edit is correctly a
 * cache miss, regardless of voice.
 */
export async function findBestUserAudioAssetForMeditationAcrossVoices(args: {
  userId: string;
  meditationId: string;
  textHash: string;
  preferredVoiceId?: string | null;
}): Promise<UserAudioAsset | null> {
  const rows = await db
    .select()
    .from(userAudioAssetsTable)
    .where(
      and(
        eq(userAudioAssetsTable.userId, args.userId),
        eq(userAudioAssetsTable.meditationId, args.meditationId),
        eq(userAudioAssetsTable.textHash, args.textHash),
      ),
    );
  if (rows.length === 0) return null;

  const preferred = args.preferredVoiceId
    ? rows
        .filter((r) => r.voiceId === args.preferredVoiceId)
        .sort((a, b) => b.renderVersion - a.renderVersion)
    : [];
  if (preferred.length > 0) return preferred[0];

  return [...rows].sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
  )[0];
}

/** Every audio asset belonging to a user, newest first. */
export async function listUserAudioAssets(
  userId: string,
): Promise<UserAudioAsset[]> {
  return db
    .select()
    .from(userAudioAssetsTable)
    .where(eq(userAudioAssetsTable.userId, userId))
    .orderBy(desc(userAudioAssetsTable.createdAt));
}

/** Stream the bytes for a stored asset directly from object storage. */
export async function downloadUserAudioAsset(
  asset: Pick<UserAudioAsset, "storageKey">,
): Promise<Buffer | null> {
  try {
    const file = objectPathToFile(asset.storageKey);
    const [exists] = await file.exists();
    if (!exists) return null;
    const [data] = await file.download();
    return data;
  } catch {
    return null;
  }
}

/**
 * Upload an MP3 to object storage and upsert the matching asset row.
 * Returns the persisted row, or `null` if anything failed (caller falls
 * back to whatever they were doing — usually streaming the bytes back to
 * the client without persistence).
 */
export async function persistUserAudioAsset(args: {
  userId: string;
  voiceId: string;
  meditationId: string;
  textHash: string;
  renderVersion: number;
  bytes: Buffer;
  mimeType?: string;
  log?: Logger;
}): Promise<UserAudioAsset | null> {
  const mimeType = args.mimeType ?? "audio/mpeg";

  // If we already have a row, the bytes are already in storage — return it.
  // (This is the steady-state "regenerate same text" case where the cache-
  // first path was bypassed for some reason.)
  const existing = await findUserAudioAsset(args);
  if (existing) {
    args.log?.info?.(
      {
        userId: args.userId,
        meditationId: args.meditationId,
        voiceId: args.voiceId,
        renderVersion: args.renderVersion,
        storageKey: existing.storageKey,
        bytes: args.bytes.length,
        outcome: "noop_existing",
      },
      "[userAudioStore] persist noop — row already exists",
    );
    return existing;
  }

  const fullGcsPath = buildStorageGcsPath(
    args.userId,
    args.voiceId,
    args.meditationId,
    args.textHash,
  );

  let storageKey: string | null = null;
  try {
    const { bucketName, objectName } = parseGcsPath(fullGcsPath);
    const file = storageClient.bucket(bucketName).file(objectName);
    await file.save(args.bytes, {
      contentType: mimeType,
      resumable: false,
      metadata: { contentType: mimeType },
    });
    storageKey = toObjectPath(fullGcsPath);
  } catch (err) {
    args.log?.warn?.(
      { err, userId: args.userId, meditationId: args.meditationId },
      "[userAudioStore] Object storage upload failed",
    );
    return null;
  }

  try {
    const [row] = await db
      .insert(userAudioAssetsTable)
      .values({
        userId: args.userId,
        voiceId: args.voiceId,
        meditationId: args.meditationId,
        textHash: args.textHash,
        renderVersion: args.renderVersion,
        storageKey,
        mimeType,
        sizeBytes: args.bytes.length,
      })
      .onConflictDoUpdate({
        target: [
          userAudioAssetsTable.userId,
          userAudioAssetsTable.voiceId,
          userAudioAssetsTable.meditationId,
          userAudioAssetsTable.textHash,
          userAudioAssetsTable.renderVersion,
        ],
        set: {
          storageKey,
          mimeType,
          sizeBytes: args.bytes.length,
          updatedAt: new Date(),
        },
      })
      .returning();
    if (row) {
      args.log?.info?.(
        {
          userId: args.userId,
          meditationId: args.meditationId,
          voiceId: args.voiceId,
          renderVersion: args.renderVersion,
          storageKey: row.storageKey,
          bytes: args.bytes.length,
          outcome: "persisted",
        },
        "[userAudioStore] persisted user audio asset",
      );
    }
    return row ?? null;
  } catch (err) {
    args.log?.warn?.(
      { err, userId: args.userId, meditationId: args.meditationId },
      "[userAudioStore] DB upsert failed",
    );
    return null;
  }
}

/**
 * Persist with capped exponential backoff. Used by the generation
 * success path where a transient GCS or DB blip must NOT silently leave
 * the user with playable audio that lives nowhere durable. If every
 * attempt fails the function returns `null`; the caller is expected to
 * surface an error to the client and not advance any user-state markers
 * (e.g. the free-tier lock) so the user gets to retry.
 */
export async function persistUserAudioAssetWithRetry(
  args: Parameters<typeof persistUserAudioAsset>[0] & {
    /** Defaults to 3. */
    attempts?: number;
    /** First sleep in ms; doubles per attempt. Defaults to 250ms. */
    baseDelayMs?: number;
  },
): Promise<UserAudioAsset | null> {
  const attempts = Math.max(1, args.attempts ?? 3);
  const baseDelayMs = Math.max(1, args.baseDelayMs ?? 250);
  let lastErr: unknown = null;
  for (let i = 0; i < attempts; i++) {
    try {
      const row = await persistUserAudioAsset(args);
      if (row) return row;
    } catch (err) {
      lastErr = err;
    }
    if (i < attempts - 1) {
      await new Promise((r) => setTimeout(r, baseDelayMs * Math.pow(2, i)));
    }
  }
  args.log?.warn?.(
    {
      lastErr,
      userId: args.userId,
      meditationId: args.meditationId,
      attempts,
    },
    "[userAudioStore] persist retries exhausted",
  );
  return null;
}

/**
 * Derive the sibling `.timings.json` storage key for a user-audio
 * `.mp3` storage key (Task #537). Both files share the same per-asset
 * UUID suffix so they live and die together.
 */
function timingsKeyFromStorageKey(storageKey: string): string {
  return storageKey.endsWith(".mp3")
    ? `${storageKey.slice(0, -".mp3".length)}.timings.json`
    : `${storageKey}.timings.json`;
}

/**
 * Upload the per-word read-along timings sibling for a user-audio
 * asset. Best-effort — the MP3 is already persisted by the time this
 * is called, so a failure here just means the client falls back to the
 * legacy proportional-split highlighter. Returns `true` on success.
 */
export async function persistUserAudioTimings(args: {
  storageKey: string;
  timings: unknown;
  log?: Logger;
}): Promise<boolean> {
  try {
    const file = objectPathToFile(timingsKeyFromStorageKey(args.storageKey));
    const body = Buffer.from(JSON.stringify(args.timings), "utf8");
    await file.save(body, {
      contentType: "application/json",
      resumable: false,
      metadata: { contentType: "application/json" },
    });
    return true;
  } catch (err) {
    args.log?.warn?.(
      { err, storageKey: args.storageKey },
      "[userAudioStore] timings upload failed",
    );
    return false;
  }
}

/**
 * Download the per-word timings sibling for a user-audio asset.
 * Returns the parsed JSON (caller validates shape) or `null` if the
 * sibling object is missing or any GCS / parse error occurs.
 */
export async function downloadUserAudioTimings(args: {
  storageKey: string;
  log?: Logger;
}): Promise<unknown | null> {
  try {
    const file = objectPathToFile(timingsKeyFromStorageKey(args.storageKey));
    const [exists] = await file.exists();
    if (!exists) return null;
    const [data] = await file.download();
    return JSON.parse(data.toString("utf8")) as unknown;
  } catch (err) {
    args.log?.warn?.(
      { err, storageKey: args.storageKey },
      "[userAudioStore] timings download failed",
    );
    return null;
  }
}

/**
 * Best-effort delete a single cloud-stored audio object given its
 * normalized `/objects/...` storage key. Used by the seed-sync cleanup
 * path to evict storage for assets whose owning meditation no longer
 * exists. Never throws — returns `true` if the delete call completed
 * (whether or not the object was present), `false` on any failure.
 *
 * Also issues a best-effort delete of the sibling `.timings.json`
 * object so a stale timing file can never outlive its audio.
 */
export async function deleteUserAudioObjectByStorageKey(
  storageKey: string,
  log?: Logger,
): Promise<boolean> {
  try {
    const file = objectPathToFile(storageKey);
    await file.delete({ ignoreNotFound: true });
    // Sibling timings file — never block the audio delete on this.
    try {
      const timingsFile = objectPathToFile(
        timingsKeyFromStorageKey(storageKey),
      );
      await timingsFile.delete({ ignoreNotFound: true });
    } catch {
      // intentional silent fallthrough — best-effort sibling cleanup
    }
    return true;
  } catch (err) {
    log?.warn?.(
      { err, storageKey },
      "[userAudioStore] Object delete failed",
    );
    return false;
  }
}

/**
 * Delete every cloud-stored audio asset belonging to a user — both the
 * GCS objects and their DB rows. Best-effort: returns the number of DB
 * rows removed regardless of how many GCS deletes succeeded.
 */
export async function deleteAllUserAudioAssets(
  userId: string,
  log?: Logger,
): Promise<number> {
  const rows = await listUserAudioAssets(userId);
  for (const row of rows) {
    try {
      const file = objectPathToFile(row.storageKey);
      await file.delete({ ignoreNotFound: true });
    } catch (err) {
      log?.warn?.(
        { err, userId, storageKey: row.storageKey },
        "[userAudioStore] Object delete failed",
      );
    }
    // Sibling timings file (Task #537) — never block audio cleanup.
    try {
      const timingsFile = objectPathToFile(
        timingsKeyFromStorageKey(row.storageKey),
      );
      await timingsFile.delete({ ignoreNotFound: true });
    } catch {
      // intentional silent fallthrough
    }
  }
  try {
    const deleted = await db
      .delete(userAudioAssetsTable)
      .where(eq(userAudioAssetsTable.userId, userId))
      .returning({ id: userAudioAssetsTable.id });
    return deleted.length;
  } catch (err) {
    log?.warn?.(
      { err, userId },
      "[userAudioStore] DB delete failed",
    );
    return 0;
  }
}
