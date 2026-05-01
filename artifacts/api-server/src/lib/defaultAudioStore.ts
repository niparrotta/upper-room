/**
 * Default-voice audio — durable cloud-storage layer.
 * ──────────────────────────────────────────────────
 * Wraps Replit App Storage (object storage) so the default-voice MP3s
 * (Sarah / Josh) for every premium meditation can be persisted ONCE and
 * served to every user across every deploy without re-paying ElevenLabs.
 *
 * Distinct from `userAudioStore.ts`:
 *   - User assets live under  `<PRIVATE_OBJECT_DIR>/user-audio/<userId>/...`
 *   - Default assets live under `<PRIVATE_OBJECT_DIR>/default-audio/<voiceType>/<meditationId>__<textHash>.mp3`
 *
 * No DB row is needed: the (voiceType, meditationId, textHash) tuple is
 * deterministic and uniquely identifies the object — existence is a
 * single GCS HEAD. Old-text-hash files stay in storage but are no longer
 * served (the new hash means a new object name).
 *
 * All public functions are best-effort with respect to object storage —
 * a transient GCS failure must never block the user's playback. Callers
 * fall through to ElevenLabs on a `null` / `false` return.
 */

import { Storage } from "@google-cloud/storage";

const DEFAULT_AUDIO_PREFIX = "default-audio";

// Replit App Storage exposes a local sidecar that issues short-lived
// service-account credentials for the project's GCS bucket. Same setup
// used by `userAudioStore.ts` — see that file for rationale.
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

export type DefaultVoiceType = "female" | "male";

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

function buildObjectFile(
  voiceType: DefaultVoiceType,
  meditationId: string,
  textHash: string,
) {
  const fullPath = `${getPrivateDir()}/${DEFAULT_AUDIO_PREFIX}/${voiceType}/${meditationId}__${textHash}.mp3`;
  const { bucketName, objectName } = parseGcsPath(fullPath);
  return storageClient.bucket(bucketName).file(objectName);
}

// Word-timings sibling object for the read-along player (Task #537).
// We keep it next to the MP3 under the same `(voiceType, meditationId,
// textHash)` tuple — same lifecycle, same delete fan-out — so a stale
// timings file can never outlive a fresh render.
function buildTimingsFile(
  voiceType: DefaultVoiceType,
  meditationId: string,
  textHash: string,
) {
  const fullPath = `${getPrivateDir()}/${DEFAULT_AUDIO_PREFIX}/${voiceType}/${meditationId}__${textHash}.timings.json`;
  const { bucketName, objectName } = parseGcsPath(fullPath);
  return storageClient.bucket(bucketName).file(objectName);
}

/**
 * Returns true when a default-audio object already exists at the
 * (voiceType, meditationId, textHash) tuple. Best-effort: any error
 * surfaces as `false` so the caller falls through to a fresh render.
 */
export async function defaultAudioExists(args: {
  voiceType: DefaultVoiceType;
  meditationId: string;
  textHash: string;
  log?: Logger;
}): Promise<boolean> {
  try {
    const file = buildObjectFile(
      args.voiceType,
      args.meditationId,
      args.textHash,
    );
    const [exists] = await file.exists();
    return exists;
  } catch (err) {
    args.log?.warn?.(
      {
        err,
        voiceType: args.voiceType,
        meditationId: args.meditationId,
      },
      "[defaultAudioStore] exists check failed",
    );
    return false;
  }
}

/**
 * Download the bytes for an existing default-audio object. Returns
 * `null` if the object is missing or any GCS call fails.
 */
export async function downloadDefaultAudio(args: {
  voiceType: DefaultVoiceType;
  meditationId: string;
  textHash: string;
  log?: Logger;
}): Promise<Buffer | null> {
  try {
    const file = buildObjectFile(
      args.voiceType,
      args.meditationId,
      args.textHash,
    );
    const [exists] = await file.exists();
    if (!exists) return null;
    const [data] = await file.download();
    return data;
  } catch (err) {
    args.log?.warn?.(
      {
        err,
        voiceType: args.voiceType,
        meditationId: args.meditationId,
      },
      "[defaultAudioStore] download failed",
    );
    return null;
  }
}

/**
 * Upload bytes for a (voiceType, meditationId, textHash) tuple. Returns
 * `true` on success, `false` if the upload failed. Best-effort — the
 * caller still has the bytes to serve and decides what to do on a
 * `false` return (typically: warn-log and continue).
 */
export async function uploadDefaultAudio(args: {
  voiceType: DefaultVoiceType;
  meditationId: string;
  textHash: string;
  bytes: Buffer;
  mimeType?: string;
  log?: Logger;
}): Promise<boolean> {
  const mimeType = args.mimeType ?? "audio/mpeg";
  try {
    const file = buildObjectFile(
      args.voiceType,
      args.meditationId,
      args.textHash,
    );
    await file.save(args.bytes, {
      contentType: mimeType,
      resumable: false,
      metadata: { contentType: mimeType },
    });
    args.log?.info?.(
      {
        voiceType: args.voiceType,
        meditationId: args.meditationId,
        bytes: args.bytes.length,
      },
      "[defaultAudioStore] uploaded default audio",
    );
    return true;
  } catch (err) {
    args.log?.warn?.(
      {
        err,
        voiceType: args.voiceType,
        meditationId: args.meditationId,
      },
      "[defaultAudioStore] upload failed",
    );
    return false;
  }
}

/**
 * Build the storage-relative path for a (voiceType, meditationId, textHash)
 * tuple. Exposed so logs and the pre-generation script can reference the
 * same key the route does without recomputing.
 */
export function defaultAudioStorageKey(
  voiceType: DefaultVoiceType,
  meditationId: string,
  textHash: string,
): string {
  return `${DEFAULT_AUDIO_PREFIX}/${voiceType}/${meditationId}__${textHash}.mp3`;
}

/**
 * Best-effort delete of a single (voiceType, meditationId, textHash)
 * object. Returns `true` when the delete succeeded or the object was
 * already gone, `false` on any other GCS failure. Used by the admin
 * regenerate / delete paths to drop stale renders before uploading
 * fresh ones (so a post-edit play sees the new audio without waiting
 * for the cache TTL).
 */
export async function deleteDefaultAudio(args: {
  voiceType: DefaultVoiceType;
  meditationId: string;
  textHash: string;
  log?: Logger;
}): Promise<boolean> {
  try {
    const file = buildObjectFile(
      args.voiceType,
      args.meditationId,
      args.textHash,
    );
    await file.delete({ ignoreNotFound: true });
    return true;
  } catch (err) {
    args.log?.warn?.(
      {
        err,
        voiceType: args.voiceType,
        meditationId: args.meditationId,
      },
      "[defaultAudioStore] delete failed",
    );
    return false;
  }
}

/**
 * Delete every default-audio object for a given meditation, regardless
 * of voice or textHash. Used when a meditation is removed from the
 * library entirely (admin DELETE) so we don't leave orphaned MP3s in
 * cloud storage forever. Best-effort — returns the number of objects
 * deleted.
 *
 * Walks ALL objects with the meditation tag (`<id>__`) in the prefix —
 * both `.mp3` audio AND the sibling `.timings.json` (Task #537) — so
 * one delete pass cleans both files together.
 */
export async function deleteAllDefaultAudioForMeditation(args: {
  meditationId: string;
  log?: Logger;
}): Promise<number> {
  const privateDir = getPrivateDir();
  const { bucketName } = parseGcsPath(`${privateDir}/${DEFAULT_AUDIO_PREFIX}/`);
  const bucket = storageClient.bucket(bucketName);

  const prefix = parseGcsPath(`${privateDir}/${DEFAULT_AUDIO_PREFIX}/`).objectName;
  let deleted = 0;
  try {
    const [files] = await bucket.getFiles({ prefix });
    const escapedId = args.meditationId.replace(
      /[.*+?^${}()|[\]\\]/g,
      "\\$&",
    );
    const idTagRegex = new RegExp(`/${escapedId}__`);
    for (const file of files) {
      if (!idTagRegex.test(file.name)) continue;
      try {
        await file.delete({ ignoreNotFound: true });
        deleted++;
      } catch (err) {
        args.log?.warn?.(
          { err, name: file.name },
          "[defaultAudioStore] per-object delete failed",
        );
      }
    }
  } catch (err) {
    args.log?.warn?.(
      { err, meditationId: args.meditationId },
      "[defaultAudioStore] list-then-delete failed",
    );
  }
  return deleted;
}

/**
 * Upload the per-word read-along timings sibling for a default-audio
 * object (Task #537). Best-effort — a failure here must NEVER block
 * the audio render: the MP3 is already in storage and playable, the
 * client just falls back to the legacy proportional-split highlighter.
 */
export async function uploadDefaultTimings(args: {
  voiceType: DefaultVoiceType;
  meditationId: string;
  textHash: string;
  timings: unknown;
  log?: Logger;
}): Promise<boolean> {
  try {
    const file = buildTimingsFile(
      args.voiceType,
      args.meditationId,
      args.textHash,
    );
    const body = Buffer.from(JSON.stringify(args.timings), "utf8");
    await file.save(body, {
      contentType: "application/json",
      resumable: false,
      metadata: { contentType: "application/json" },
    });
    return true;
  } catch (err) {
    args.log?.warn?.(
      {
        err,
        voiceType: args.voiceType,
        meditationId: args.meditationId,
      },
      "[defaultAudioStore] timings upload failed",
    );
    return false;
  }
}

/**
 * Download the per-word timings sibling for a default-audio object.
 * Returns the parsed JSON (caller is responsible for shape) or `null`
 * if the object is missing or any GCS / parse error occurs.
 */
export async function downloadDefaultTimings(args: {
  voiceType: DefaultVoiceType;
  meditationId: string;
  textHash: string;
  log?: Logger;
}): Promise<unknown | null> {
  try {
    const file = buildTimingsFile(
      args.voiceType,
      args.meditationId,
      args.textHash,
    );
    const [exists] = await file.exists();
    if (!exists) return null;
    const [data] = await file.download();
    return JSON.parse(data.toString("utf8")) as unknown;
  } catch (err) {
    args.log?.warn?.(
      {
        err,
        voiceType: args.voiceType,
        meditationId: args.meditationId,
      },
      "[defaultAudioStore] timings download failed",
    );
    return null;
  }
}
