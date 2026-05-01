/**
 * Owner-only "Meditation Library Manager" routes (Task #347).
 * ──────────────────────────────────────────────────────────
 * CRUD + audio regeneration over the `meditations` table. The owner
 * edits meditations from the mobile Profile → "Manage meditations"
 * screen; everything below is the server side of that screen. Owner
 * gating uses the shared `isOwnerEmail` seam via an `ensureOwner`
 * helper applied after `requireAuth`.
 *
 * Cache / cloud-audio coordination: every write that changes a
 * meditation's text or removes it from the library invalidates BOTH
 *   • the in-process meditationStore cache (so subsequent reads see
 *     the new row immediately on this process), and
 *   • the durable cloud default-audio MP3s for the affected
 *     (voiceType, meditationId) pair (so the next playback either
 *     re-renders or, in the delete case, returns 404 rather than
 *     serving stale audio for a meditation that no longer exists).
 *
 * The regenerate-all batch is a tiny in-memory job system — one slot,
 * status polled by the admin UI. It does NOT survive a server restart;
 * if a restart kills the job, the owner just re-runs it (idempotent
 * because per-tuple cloud lookups skip already-current renders).
 */

import express, { Router } from "express";
import { JSON_BODY_LIMIT_IMAGE_UPLOAD } from "../lib/abuseLimits";
import { db, meditationsTable, usersTable, type User } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";

import { requireAuth } from "../middlewares/requireAuth";
import { isOwnerEmail } from "../lib/access";
import {
  findMeditationById,
  getAllMeditations,
  invalidateMeditationCache,
} from "../lib/meditationStore";
import {
  defaultAudioExists,
  defaultAudioStorageKey,
  deleteAllDefaultAudioForMeditation,
  deleteDefaultAudio,
  uploadDefaultAudio,
  uploadDefaultTimings,
  type DefaultVoiceType,
} from "../lib/defaultAudioStore";
import {
  ALLOWED_IMAGE_MIME_TYPES,
  buildImageStorageKey,
  deleteImage,
  imageExists,
  uploadImageBytes,
} from "../lib/meditationImageStore";
import {
  DEFAULT_VOICES,
  hashText,
  meditationVersion,
  ttsWithBitrateFallback,
} from "./meditations";
import { notifyUsersOfMeditationUpdate } from "../lib/meditationUpdateNotifier";

const router = Router();

const VOICE_TYPES: DefaultVoiceType[] = ["female", "male"];

function ensureOwner(user: User | undefined): user is User {
  return Boolean(user && isOwnerEmail(user.email));
}

// ─── Slug generation ─────────────────────────────────────────────────────
//
// The id (slug) is a stable text PK that doubles as the cloud-audio
// cache namespace. The admin client may post one explicitly, but if
// it doesn't we derive one from the title — kebab-case, ascii-only,
// length-capped. Conflict resolution is `-2`, `-3`, ... so two
// "Peace" meditations don't collide.
function slugifyTitle(title: string): string {
  const base = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return base.length > 0 ? base : "meditation";
}

async function resolveUniqueSlug(desired: string): Promise<string> {
  const all = await getAllMeditations();
  const existing = new Set(all.map((m) => m.id));
  if (!existing.has(desired)) return desired;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${desired}-${i}`;
    if (!existing.has(candidate)) return candidate;
  }
  // Astronomically unlikely fallback — no pre-existing slug will collide
  // with a Date.now() suffix.
  return `${desired}-${Date.now()}`;
}

// ─── Per-tuple audio render helper ───────────────────────────────────────
//
// Render a single (voiceType, meditationId) tuple end-to-end:
//   1. call ElevenLabs at the current bitrate-with-fallback policy,
//   2. upload the bytes to the canonical (voiceType, meditationId,
//      textHash) key.
// Returns a discriminated result the caller can summarize.
//
// NOTE: this helper does NOT sweep prior cloud objects — that has to
// happen once *before* iterating over voices, otherwise the second
// voice's pre-sweep would delete the freshly-uploaded first-voice MP3.
// Callers (per-row regenerate, batch regenerate-all) call
// `deleteAllDefaultAudioForMeditation` once per meditation up front.
async function renderAndUploadOne(args: {
  voiceType: DefaultVoiceType;
  meditationId: string;
  text: string;
  log: { warn: (...args: unknown[]) => void; error?: (...args: unknown[]) => void };
}): Promise<
  | { ok: true; bytes: number; storageKey: string }
  | { ok: false; reason: string }
> {
  const textHash = meditationVersion(args.text);

  const tts = await ttsWithBitrateFallback(
    DEFAULT_VOICES[args.voiceType],
    args.text,
    {
      stability: 0.65,
      similarity_boost: 0.9,
      style: 0.1,
      use_speaker_boost: true,
    },
    args.log,
  );
  if (!tts.ok) {
    return { ok: false, reason: `tts_${tts.status}` };
  }

  const uploaded = await uploadDefaultAudio({
    voiceType: args.voiceType,
    meditationId: args.meditationId,
    textHash,
    bytes: tts.bytes,
    log: args.log,
  });
  if (!uploaded) {
    return { ok: false, reason: "upload_failed" };
  }

  // Read-along word timings sibling (Task #537) — best-effort upload
  // alongside the MP3. A failure here is logged but never flips the
  // tuple to failed: the audio is already cloud-cached and the player
  // gracefully falls back to proportional-split highlighting when the
  // timings file is missing.
  if (tts.timings) {
    await uploadDefaultTimings({
      voiceType: args.voiceType,
      meditationId: args.meditationId,
      textHash,
      timings: tts.timings,
      log: args.log,
    });
  }

  return {
    ok: true,
    bytes: tts.bytes.length,
    storageKey: defaultAudioStorageKey(
      args.voiceType,
      args.meditationId,
      textHash,
    ),
  };
}

// ─── Batch regenerate-all job (in-memory) ────────────────────────────────
//
// Single-slot job: only one regenerate-all may be in flight at a time
// per server process. Status is polled by the admin client; results
// drop out of memory on the next run. Persistence is intentionally
// out of scope (Task #347 says no admin workflow tooling).
type BatchStatus = "idle" | "running" | "complete" | "failed";

interface BatchJob {
  status: BatchStatus;
  startedAt: string | null;
  finishedAt: string | null;
  total: number;
  completed: number;
  generated: number;
  failed: number;
  currentMeditationId: string | null;
  errors: { meditationId: string; voiceType: DefaultVoiceType; reason: string }[];
}

const batchJob: BatchJob = {
  status: "idle",
  startedAt: null,
  finishedAt: null,
  total: 0,
  completed: 0,
  generated: 0,
  failed: 0,
  currentMeditationId: null,
  errors: [],
};

/**
 * Synchronously flip the singleton batch job into the "running" state
 * with a fresh counter snapshot. Called from the kickoff handler BEFORE
 * the response is sent so the JSON body, the next status poll, and a
 * concurrent kickoff attempt all see the same "we're running" state
 * without needing to await the actual render loop.
 */
function initBatchJob(): void {
  batchJob.total = 0;
  batchJob.completed = 0;
  batchJob.generated = 0;
  batchJob.failed = 0;
  batchJob.errors = [];
  batchJob.status = "running";
  batchJob.startedAt = new Date().toISOString();
  batchJob.finishedAt = null;
  batchJob.currentMeditationId = null;
}

/**
 * Run the singleton batch render job.
 *
 * Two modes share this loop:
 *   - "force"       : owner-triggered "Regenerate all" — sweep prior
 *                     MP3s for each meditation, then re-render every
 *                     (meditation × voice) tuple regardless of cache.
 *   - "missingOnly" : startup pre-warm — never sweep, and skip every
 *                     tuple whose current-textHash MP3 already exists
 *                     in cloud storage. The first time this runs on
 *                     a fresh deploy it renders all 60 × 2 = 120
 *                     tuples; on every subsequent boot it renders 0.
 */
export async function runBatchRegenerate(
  log: {
    info?: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
    error?: (...args: unknown[]) => void;
  },
  options: { mode?: "force" | "missingOnly" } = {},
): Promise<void> {
  const mode = options.mode ?? "force";
  try {
    const all = await getAllMeditations();
    const targets = all.filter((m) => m.isActive);
    batchJob.total = targets.length * VOICE_TYPES.length;

    let skipped = 0;
    for (const m of targets) {
      batchJob.currentMeditationId = m.id;
      // Force mode sweeps prior-textHash MP3s once per meditation so
      // any stale renders are gone BEFORE we render either voice.
      // Pre-warm mode must NOT sweep (it would defeat the whole "skip
      // already-cached" promise) and is therefore append-only.
      if (mode === "force") {
        await deleteAllDefaultAudioForMeditation({
          meditationId: m.id,
          log,
        });
      }
      const textHash = meditationVersion(m.text);
      for (const voiceType of VOICE_TYPES) {
        if (mode === "missingOnly") {
          const exists = await defaultAudioExists({
            voiceType,
            meditationId: m.id,
            textHash,
            log,
          });
          if (exists) {
            batchJob.completed++;
            skipped++;
            continue;
          }
        }
        const result = await renderAndUploadOne({
          voiceType,
          meditationId: m.id,
          text: m.text,
          log,
        });
        batchJob.completed++;
        if (result.ok) {
          batchJob.generated++;
        } else {
          batchJob.failed++;
          batchJob.errors.push({
            meditationId: m.id,
            voiceType,
            reason: result.reason,
          });
          log.warn?.(
            { meditationId: m.id, voiceType, reason: result.reason },
            "[adminMeditations] batch regenerate per-tuple failure",
          );
        }
      }
    }

    batchJob.currentMeditationId = null;
    batchJob.status = batchJob.failed > 0 ? "failed" : "complete";
    batchJob.finishedAt = new Date().toISOString();
    log.info?.(
      {
        mode,
        total: batchJob.total,
        generated: batchJob.generated,
        skipped,
        failed: batchJob.failed,
      },
      "[adminMeditations] batch regenerate finished",
    );
  } catch (err) {
    batchJob.status = "failed";
    batchJob.finishedAt = new Date().toISOString();
    batchJob.currentMeditationId = null;
    log.error?.({ err }, "[adminMeditations] batch regenerate crashed");
  }
}

/**
 * Startup pre-warm helper (Task #417). Idempotent — only renders the
 * (meditation × voice) tuples whose cloud audio is missing for the
 * CURRENT textHash. Safe to call on every boot:
 *   - First boot after a seed change: renders only the diff.
 *   - Subsequent boots with no changes: zero renders, zero ElevenLabs
 *     calls.
 *
 * Uses the same single-slot batchJob the admin "Regenerate all"
 * button uses, so a startup pre-warm in flight keeps the admin
 * button at "in_progress" until pre-warm completes — usually a near
 * no-op once the cache is warm.
 */
export function preWarmMissingDefaultAudio(log: {
  info?: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error?: (...args: unknown[]) => void;
}): boolean {
  if (batchJob.status === "running") {
    log.info?.(
      { batchJobStatus: batchJob.status },
      "[adminMeditations] pre-warm skipped — another batch is already running",
    );
    return false;
  }
  initBatchJob();
  void runBatchRegenerate(log, { mode: "missingOnly" });
  return true;
}

// ─── Schemas ─────────────────────────────────────────────────────────────

const createMeditationSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9-]+$/, "id must be lowercase, digits, or hyphens")
    .optional(),
  title: z.string().trim().min(1).max(200),
  scripture: z.string().trim().min(1).max(200),
  text: z.string().trim().min(1).max(8000),
  category: z.string().trim().min(1).max(80),
  isFree: z.boolean().optional(),
  isPremium: z.boolean().optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(100000).optional(),
  imageStorageKey: z.string().trim().min(1).max(500).nullable().optional(),
});

const updateMeditationSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  scripture: z.string().trim().min(1).max(200).optional(),
  text: z.string().trim().min(1).max(8000).optional(),
  category: z.string().trim().min(1).max(80).optional(),
  isFree: z.boolean().optional(),
  isPremium: z.boolean().optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(100000).optional(),
  imageStorageKey: z.string().trim().min(1).max(500).nullable().optional(),
});

const imageUploadSchema = z.object({
  meditationId: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9-]+$/),
  contentType: z.string().trim().min(1).max(100),
  // Base64-encoded image bytes the admin client read from the device
  // picker. We accept up to ~10 MiB of base64 (≈ 7.5 MiB raw image)
  // which is well above the picker's quality=0.85 output and well
  // below the 50 MiB Express body limit.
  base64: z
    .string()
    .min(1, "Image bytes are required")
    .max(10 * 1024 * 1024, "Image is too large"),
});

// ─── Routes ──────────────────────────────────────────────────────────────

/**
 * GET /api/admin/meditations
 * Owner: full list including inactive rows + per-voice cloud audio
 * status. Audio status is computed live (one HEAD per voice per row);
 * fast enough at 25 rows × 2 voices = 50 calls and gives the admin
 * UI immediate feedback on which renders are missing.
 */
router.get("/", requireAuth, async (req, res) => {
  if (!ensureOwner(req.user)) {
    res.status(403).json({ error: "forbidden", message: "Owner only" });
    return;
  }
  try {
    const all = await getAllMeditations();
    const result = await Promise.all(
      all.map(async (m) => {
        const textHash = meditationVersion(m.text);
        const audioByVoice: Record<DefaultVoiceType, boolean> = {
          female: false,
          male: false,
        };
        await Promise.all(
          VOICE_TYPES.map(async (voiceType) => {
            audioByVoice[voiceType] = await defaultAudioExists({
              voiceType,
              meditationId: m.id,
              textHash,
              log: req.log,
            });
          }),
        );
        return {
          id: m.id,
          title: m.title,
          scripture: m.scripture,
          text: m.text,
          category: m.category,
          isFree: m.isFree,
          isPremium: m.isPremium,
          isActive: m.isActive,
          sortOrder: m.sortOrder,
          imageStorageKey: m.imageStorageKey,
          imageUrl: m.imageStorageKey
            ? `/api/meditations/image/${encodeURIComponent(m.imageStorageKey)}`
            : null,
          textVersion: textHash,
          audio: audioByVoice,
          createdAt: m.createdAt.toISOString(),
          updatedAt: m.updatedAt.toISOString(),
        };
      }),
    );
    res.json({ meditations: result });
  } catch (err) {
    req.log.error({ err }, "[adminMeditations] list failed");
    res.status(500).json({ error: "internal_error", message: "List failed" });
  }
});

/**
 * POST /api/admin/meditations
 * Owner: create a new meditation. Slug is taken from `id` if provided,
 * otherwise derived from the title and de-duplicated.
 */
router.post("/", requireAuth, async (req, res) => {
  if (!ensureOwner(req.user)) {
    res.status(403).json({ error: "forbidden", message: "Owner only" });
    return;
  }
  const parsed = createMeditationSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation_failed",
      message: parsed.error.issues[0]?.message ?? "Invalid request",
    });
    return;
  }
  const desired = parsed.data.id ?? slugifyTitle(parsed.data.title);
  const id = await resolveUniqueSlug(desired);

  // Default sort order: append to the end. Computed from the current
  // max so the new row reliably sorts last in the public list.
  const all = await getAllMeditations();
  const nextSort =
    parsed.data.sortOrder ??
    (all.length > 0 ? Math.max(...all.map((m) => m.sortOrder)) + 10 : 0);

  // If the client claims to have uploaded an image, verify the bytes
  // actually exist in storage. Refuse to attach a phantom key.
  if (parsed.data.imageStorageKey) {
    const ok = await imageExists({
      storageKey: parsed.data.imageStorageKey,
      log: req.log,
    });
    if (!ok) {
      res
        .status(400)
        .json({ error: "image_missing", message: "Uploaded image not found in storage" });
      return;
    }
  }

  try {
    const [row] = await db
      .insert(meditationsTable)
      .values({
        id,
        title: parsed.data.title,
        scripture: parsed.data.scripture,
        text: parsed.data.text,
        category: parsed.data.category,
        isFree: parsed.data.isFree ?? false,
        isPremium: parsed.data.isPremium ?? true,
        isActive: parsed.data.isActive ?? true,
        sortOrder: nextSort,
        imageStorageKey: parsed.data.imageStorageKey ?? null,
      })
      .returning();
    invalidateMeditationCache();
    // Fan-out push to paid users with a custom voice + push token.
    // Only fires for ACTIVE rows — a draft (isActive=false) row has
    // no user-visible audio yet and shouldn't nudge anyone.
    if (row.isActive) {
      notifyUsersOfMeditationUpdate({ log: req.log });
    }
    res.json({ meditation: row });
  } catch (err) {
    req.log.error({ err, id }, "[adminMeditations] create failed");
    res
      .status(500)
      .json({ error: "internal_error", message: "Create failed" });
  }
});

/**
 * PATCH /api/admin/meditations/:id
 * Owner: update fields on an existing meditation. If `text` changes,
 * we drop every cloud audio MP3 for this meditation so the next play
 * either re-renders (when the admin hits regenerate) or returns 404
 * for the stale render. If `imageStorageKey` changes to a new value,
 * the previous one is best-effort deleted.
 */
router.patch("/:id", requireAuth, async (req, res) => {
  if (!ensureOwner(req.user)) {
    res.status(403).json({ error: "forbidden", message: "Owner only" });
    return;
  }
  const parsed = updateMeditationSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation_failed",
      message: parsed.error.issues[0]?.message ?? "Invalid request",
    });
    return;
  }
  const id = String(req.params.id);
  const existing = await findMeditationById(id);
  if (!existing) {
    res.status(404).json({ error: "not_found", message: "Meditation not found" });
    return;
  }

  if (
    parsed.data.imageStorageKey &&
    parsed.data.imageStorageKey !== existing.imageStorageKey
  ) {
    const ok = await imageExists({
      storageKey: parsed.data.imageStorageKey,
      log: req.log,
    });
    if (!ok) {
      res
        .status(400)
        .json({ error: "image_missing", message: "Uploaded image not found in storage" });
      return;
    }
  }

  const textChanged =
    typeof parsed.data.text === "string" && parsed.data.text !== existing.text;
  const updates: Partial<typeof meditationsTable.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (parsed.data.title !== undefined) updates.title = parsed.data.title;
  if (parsed.data.scripture !== undefined) updates.scripture = parsed.data.scripture;
  if (parsed.data.text !== undefined) updates.text = parsed.data.text;
  if (parsed.data.category !== undefined) updates.category = parsed.data.category;
  if (parsed.data.isFree !== undefined) updates.isFree = parsed.data.isFree;
  if (parsed.data.isPremium !== undefined) updates.isPremium = parsed.data.isPremium;
  if (parsed.data.isActive !== undefined) updates.isActive = parsed.data.isActive;
  if (parsed.data.sortOrder !== undefined) updates.sortOrder = parsed.data.sortOrder;
  if (parsed.data.imageStorageKey !== undefined)
    updates.imageStorageKey = parsed.data.imageStorageKey;

  try {
    const [row] = await db
      .update(meditationsTable)
      .set(updates)
      .where(eq(meditationsTable.id, id))
      .returning();
    invalidateMeditationCache();

    // Drop every cloud audio object for this meditation when the text
    // changed, so a stale (previous-textHash) MP3 is never served. The
    // admin client will typically follow up with /:id/regenerate.
    if (textChanged) {
      await deleteAllDefaultAudioForMeditation({
        meditationId: id,
        log: req.log,
      });
      // Fan-out push to paid users with a custom voice + push token.
      // Coalesces across the burst-debounce window — multiple rapid
      // edits collapse to a single push per user.
      notifyUsersOfMeditationUpdate({ log: req.log });
    }

    // If the image key was replaced, drop the previous bytes.
    if (
      existing.imageStorageKey &&
      parsed.data.imageStorageKey !== undefined &&
      parsed.data.imageStorageKey !== existing.imageStorageKey
    ) {
      await deleteImage({
        storageKey: existing.imageStorageKey,
        log: req.log,
      });
    }

    res.json({ meditation: row, audioInvalidated: textChanged });
  } catch (err) {
    req.log.error({ err, id }, "[adminMeditations] update failed");
    res
      .status(500)
      .json({ error: "internal_error", message: "Update failed" });
  }
});

/**
 * DELETE /api/admin/meditations/:id
 * Owner: hard-delete the row, plus best-effort cleanup of all cloud
 * audio MP3s and the cover image. Cascading user_audio_assets rows
 * are intentionally NOT touched — they're keyed on (userId, voiceId,
 * meditationId, textHash) and a deleted meditation simply becomes
 * inaccessible from the client; orphaned per-user MP3s can be swept
 * separately if it ever matters.
 */
router.delete("/:id", requireAuth, async (req, res) => {
  if (!ensureOwner(req.user)) {
    res.status(403).json({ error: "forbidden", message: "Owner only" });
    return;
  }
  const id = String(req.params.id);
  const existing = await findMeditationById(id);
  if (!existing) {
    res.status(404).json({ error: "not_found", message: "Meditation not found" });
    return;
  }

  try {
    await db.delete(meditationsTable).where(eq(meditationsTable.id, id));
    invalidateMeditationCache();
    await deleteAllDefaultAudioForMeditation({
      meditationId: id,
      log: req.log,
    });
    if (existing.imageStorageKey) {
      await deleteImage({ storageKey: existing.imageStorageKey, log: req.log });
    }
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ err, id }, "[adminMeditations] delete failed");
    res
      .status(500)
      .json({ error: "internal_error", message: "Delete failed" });
  }
});

/**
 * POST /api/admin/meditations/:id/regenerate
 * Owner: synchronously re-render BOTH default voices for one
 * meditation. Returns per-voice success/failure detail so the admin
 * UI can flip the per-row status badges immediately.
 */
router.post("/:id/regenerate", requireAuth, async (req, res) => {
  if (!ensureOwner(req.user)) {
    res.status(403).json({ error: "forbidden", message: "Owner only" });
    return;
  }
  const id = String(req.params.id);
  const existing = await findMeditationById(id);
  if (!existing) {
    res.status(404).json({ error: "not_found", message: "Meditation not found" });
    return;
  }
  // Sweep prior-textHash MP3s once before rendering either voice. The
  // per-voice helper intentionally does NOT do its own sweep — if it
  // did, the second voice would wipe the first voice's just-uploaded
  // MP3.
  await deleteAllDefaultAudioForMeditation({
    meditationId: id,
    log: req.log,
  });
  const results: Record<DefaultVoiceType, { ok: boolean; reason?: string }> = {
    female: { ok: false },
    male: { ok: false },
  };
  for (const voiceType of VOICE_TYPES) {
    const r = await renderAndUploadOne({
      voiceType,
      meditationId: id,
      text: existing.text,
      log: req.log,
    });
    results[voiceType] = r.ok ? { ok: true } : { ok: false, reason: r.reason };
  }
  res.json({ id, results });
});

/**
 * POST /api/admin/meditations/regenerate-all
 * Owner: kick off the in-memory batch job. Returns 409 if a job is
 * already in flight; otherwise returns 202 with the initial status
 * snapshot so the client can start polling.
 */
router.post("/regenerate-all", requireAuth, (req, res) => {
  if (!ensureOwner(req.user)) {
    res.status(403).json({ error: "forbidden", message: "Owner only" });
    return;
  }
  if (batchJob.status === "running") {
    res.status(409).json({ error: "in_progress", batchJob });
    return;
  }
  // Flip state to "running" synchronously so the response we're about
  // to send and any concurrent kickoff or status poll see a coherent
  // snapshot. The async loop below resumes on the next microtask.
  initBatchJob();
  // Fire-and-forget — the handler returns immediately and the work
  // continues on the event loop. Errors land in `batchJob.errors`.
  void runBatchRegenerate(req.log);
  res.status(202).json({ batchJob });
});

/**
 * GET /api/admin/meditations/regenerate-all/status
 * Owner: poll the in-memory batch job state. Returns the same shape
 * as the kickoff response so the client can keep one render path.
 */
router.get("/regenerate-all/status", requireAuth, (req, res) => {
  if (!ensureOwner(req.user)) {
    res.status(403).json({ error: "forbidden", message: "Owner only" });
    return;
  }
  res.json({ batchJob });
});

/**
 * POST /api/admin/meditations/image-upload
 * Owner: server-side image upload. Body is JSON with the meditation
 * id, content type, and base64-encoded image bytes. We decode and
 * stream them straight into App Storage, returning the storage key
 * the admin should attach via the create / update endpoint.
 *
 * (Originally this returned a v4 presigned PUT URL, but the Replit
 * App Storage sidecar issues credentials with no `client_email`, so
 * URL signing is unavailable — we mirror the server-side `file.save`
 * pattern used by the default-audio store instead.)
 */
router.post(
  "/image-upload",
  // Route-local body parser with a higher limit to accept inline base64
  // image uploads (~10MB photos common from modern phones). All other
  // routes inherit the global 256 KB default from app.ts.
  express.json({ limit: JSON_BODY_LIMIT_IMAGE_UPLOAD }),
  requireAuth,
  async (req, res) => {
  if (!ensureOwner(req.user)) {
    res.status(403).json({ error: "forbidden", message: "Owner only" });
    return;
  }
  const parsed = imageUploadSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation_failed",
      message: parsed.error.issues[0]?.message ?? "Invalid request",
    });
    return;
  }
  const ct = parsed.data.contentType.toLowerCase();
  if (!ALLOWED_IMAGE_MIME_TYPES[ct]) {
    res
      .status(400)
      .json({ error: "unsupported_media_type", message: `Unsupported contentType: ${ct}` });
    return;
  }
  let bytes: Buffer;
  try {
    bytes = Buffer.from(parsed.data.base64, "base64");
  } catch {
    res
      .status(400)
      .json({ error: "invalid_image_bytes", message: "Image bytes were not valid base64" });
    return;
  }
  if (bytes.length === 0) {
    res
      .status(400)
      .json({ error: "invalid_image_bytes", message: "Image bytes were empty" });
    return;
  }
  try {
    const storageKey = buildImageStorageKey(parsed.data.meditationId, ct);
    const ok = await uploadImageBytes({
      storageKey,
      bytes,
      contentType: ct,
      log: req.log,
    });
    if (!ok) {
      res.status(500).json({
        error: "internal_error",
        message: "Could not save image",
      });
      return;
    }
    res.json({ storageKey, contentType: ct });
  } catch (err) {
    req.log.error({ err }, "[adminMeditations] image-upload failed");
    res.status(500).json({
      error: "internal_error",
      message: "Could not save image",
    });
  }
  },
);

/**
 * POST /api/admin/users/reset-generations
 * Owner-only. Look a user up by email and zero out their lifetime
 * free counter + this-month paid counter so they can generate fresh
 * audio again. Used when someone hits the cap and the owner wants
 * to gift them more generations.
 *
 * Body: { email: string }
 * 200:  { ok: true, user: { id, email, freeGenerationsUsed,
 *                            paidGenerationsCount, paidGenerationsMonthKey } }
 * 404:  { error: "user_not_found" } — no row matches that email.
 *
 * The route lives on this router (mounted at /api/admin/meditations)
 * but uses the sub-path `../users/reset-generations`. We register it
 * as `/users/reset-generations` and rely on `index.ts` to mount the
 * router under `/api/admin` instead. For now we keep it under the
 * existing mount and expose it as `/reset-user-generations` so we
 * don't have to touch the route mounting.
 */
const resetGenerationsSchema = z.object({
  email: z
    .string()
    .trim()
    .min(3, "Email is required")
    .max(254, "Email is too long")
    .email("Enter a valid email"),
});

router.post("/reset-user-generations", requireAuth, async (req, res) => {
  if (!ensureOwner(req.user)) {
    res.status(403).json({ error: "forbidden", message: "Owner only" });
    return;
  }
  const parsed = resetGenerationsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation_failed",
      message: parsed.error.issues[0]?.message ?? "Invalid request",
    });
    return;
  }
  // Match case-insensitively — the users table stores whatever was
  // posted at signup, but humans rarely remember their own casing.
  const emailLower = parsed.data.email.toLowerCase();
  try {
    const [updated] = await db
      .update(usersTable)
      .set({
        freeGenerationsUsed: 0,
        paidGenerationsCount: 0,
        // Clearing the month key together with the count means the
        // next paid generation will lazily set both, even if the
        // owner resets in the middle of a month.
        paidGenerationsMonthKey: null,
      })
      .where(sql`lower(${usersTable.email}) = ${emailLower}`)
      .returning({
        id: usersTable.id,
        email: usersTable.email,
        freeGenerationsUsed: usersTable.freeGenerationsUsed,
        paidGenerationsCount: usersTable.paidGenerationsCount,
        paidGenerationsMonthKey: usersTable.paidGenerationsMonthKey,
      });
    if (!updated) {
      res.status(404).json({
        error: "user_not_found",
        message: `No user found with email ${parsed.data.email}`,
      });
      return;
    }
    req.log.info(
      {
        targetUserId: updated.id,
        targetEmail: updated.email,
        actorEmail: req.user?.email,
      },
      "[adminMeditations] reset user generation counters",
    );
    res.json({ ok: true, user: updated });
  } catch (err) {
    req.log.error({ err }, "[adminMeditations] reset-user-generations failed");
    res
      .status(500)
      .json({ error: "internal_error", message: "Could not reset counters" });
  }
});

// Silence unused-import warnings for helpers exposed for future
// per-voice deletes. Kept on the import surface deliberately so a
// follow-up regenerate flow can drop a single (voiceType, id, hash)
// without re-importing.
void deleteDefaultAudio;
void hashText;

export default router;
