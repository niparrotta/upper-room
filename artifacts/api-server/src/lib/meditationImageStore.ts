/**
 * Meditation cover-image storage layer (Task #347).
 * ─────────────────────────────────────────────────
 * Wraps Replit App Storage for the cover-image PNG/JPEG that the owner
 * uploads via the admin "Meditation Library Manager" screen. Distinct
 * namespace from default-audio so a malformed audio key never collides
 * with an image key:
 *   `<PRIVATE_OBJECT_DIR>/meditation-images/<meditationId>__<random>.<ext>`
 *
 * Upload model is presigned-PUT: the admin endpoint returns a short-
 * lived URL the client uploads the bytes directly to, then the client
 * tells the server "save key X for meditation Y". This keeps image
 * bytes off the API hop and lines up with the rest of App Storage's
 * documented patterns. Bytes are served back via a dedicated route
 * that streams from GCS — we do not expose raw GCS URLs to the client.
 */

import { randomUUID } from "node:crypto";
import { Storage } from "@google-cloud/storage";

const MEDITATION_IMAGE_PREFIX = "meditation-images";
const REPLIT_SIDECAR_ENDPOINT = "http://127.0.0.1:1106";

// Reuse the same external_account credential shape as user/default audio
// stores — the sidecar is the supported way to talk to App Storage from
// server code on Replit.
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

/**
 * Allowed cover-image content types. Kept tight — the admin UI feeds
 * us either a JPEG, PNG, or WebP from the device picker; we reject
 * everything else rather than try to render arbitrary bytes later.
 */
export const ALLOWED_IMAGE_MIME_TYPES: Record<string, { ext: string }> = {
  "image/jpeg": { ext: "jpg" },
  "image/jpg": { ext: "jpg" },
  "image/png": { ext: "png" },
  "image/webp": { ext: "webp" },
};

/**
 * Build a fresh, randomly-suffixed storage key so a re-upload for the
 * same meditation produces a distinct object (rather than overwriting
 * the previous one, which would race against any in-flight reads).
 * The DB row tracks the active key; the previous key is garbage that
 * can be swept later.
 */
export function buildImageStorageKey(
  meditationId: string,
  contentType: string,
): string {
  const meta = ALLOWED_IMAGE_MIME_TYPES[contentType.toLowerCase()];
  const ext = meta?.ext ?? "bin";
  const safeId = meditationId.replace(/[^a-zA-Z0-9._-]/g, "_");
  return `${MEDITATION_IMAGE_PREFIX}/${safeId}__${randomUUID()}.${ext}`;
}

function buildObjectFile(storageKey: string) {
  const fullPath = `${getPrivateDir()}/${storageKey}`;
  const { bucketName, objectName } = parseGcsPath(fullPath);
  return storageClient.bucket(bucketName).file(objectName);
}

/**
 * Server-side upload: stream the bytes the admin posted into App
 * Storage under `storageKey`. Returns `true` on success, `false` on
 * a transient GCS failure so the route handler can surface a clean
 * error to the client.
 *
 * Why this and not a presigned PUT URL? The Replit App Storage
 * sidecar issues short-lived external_account credentials that have
 * no `client_email`, so v4 URL signing fails with `Cannot sign data
 * without 'client_email'`. The existing default-audio path uploads
 * server-side via `file.save()` for the same reason; we mirror that
 * here for cover images.
 */
export async function uploadImageBytes(args: {
  storageKey: string;
  bytes: Buffer;
  contentType: string;
  log?: Logger;
}): Promise<boolean> {
  try {
    const file = buildObjectFile(args.storageKey);
    await file.save(args.bytes, {
      contentType: args.contentType,
      resumable: false,
      metadata: { contentType: args.contentType },
    });
    args.log?.info?.(
      { storageKey: args.storageKey, bytes: args.bytes.length },
      "[meditationImageStore] uploaded image",
    );
    return true;
  } catch (err) {
    args.log?.warn?.(
      { err, storageKey: args.storageKey },
      "[meditationImageStore] upload failed",
    );
    return false;
  }
}

/**
 * Returns true when the given storage key resolves to an existing
 * object. Used by the admin save path to refuse to attach a key the
 * client claims to have uploaded but actually didn't.
 */
export async function imageExists(args: {
  storageKey: string;
  log?: Logger;
}): Promise<boolean> {
  try {
    const file = buildObjectFile(args.storageKey);
    const [exists] = await file.exists();
    return exists;
  } catch (err) {
    args.log?.warn?.(
      { err, storageKey: args.storageKey },
      "[meditationImageStore] exists check failed",
    );
    return false;
  }
}

/**
 * Stream the bytes for a stored cover image. Returns a tuple of
 * (bytes, contentType) so the route handler can set the response
 * header without a follow-up metadata call.
 */
export async function downloadImage(args: {
  storageKey: string;
  log?: Logger;
}): Promise<{ bytes: Buffer; contentType: string } | null> {
  try {
    const file = buildObjectFile(args.storageKey);
    const [exists] = await file.exists();
    if (!exists) return null;
    const [meta] = await file.getMetadata();
    const [data] = await file.download();
    const ct =
      typeof meta.contentType === "string" && meta.contentType.length > 0
        ? meta.contentType
        : "application/octet-stream";
    return { bytes: data, contentType: ct };
  } catch (err) {
    args.log?.warn?.(
      { err, storageKey: args.storageKey },
      "[meditationImageStore] download failed",
    );
    return null;
  }
}

/**
 * Best-effort delete of a single image object. Used when the owner
 * uploads a replacement image (we drop the old one) and when a
 * meditation is fully deleted from the library.
 */
export async function deleteImage(args: {
  storageKey: string;
  log?: Logger;
}): Promise<boolean> {
  try {
    const file = buildObjectFile(args.storageKey);
    await file.delete({ ignoreNotFound: true });
    return true;
  } catch (err) {
    args.log?.warn?.(
      { err, storageKey: args.storageKey },
      "[meditationImageStore] delete failed",
    );
    return false;
  }
}

/**
 * Validate an uploaded storage key is properly namespaced under
 * `meditation-images/`. Server endpoints use this before serving or
 * deleting bytes so a crafted key cannot escape the prefix and hit
 * other parts of the bucket.
 */
export function isValidImageStorageKey(key: string): boolean {
  if (typeof key !== "string" || key.length === 0) return false;
  if (key.includes("..")) return false;
  return key.startsWith(`${MEDITATION_IMAGE_PREFIX}/`);
}
