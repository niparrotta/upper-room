import express, { Router } from "express";
import * as fs from "fs";
import * as path from "path";
import { db, usersTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { requireAuth } from "../middlewares/requireAuth";
import {
  isMeditationLockedForUser,
  isMeditationVisibleToUser,
  isPremiumUser,
  isUnlimitedEmail,
} from "../lib/access";
import {
  cycleKeyFromStart,
  getQuotaCycleForUser,
  type QuotaCycle,
} from "../lib/quotaCycle";
import {
  ipRateLimiter,
  userRateLimiter,
  consumeToken,
} from "../middlewares/rateLimiter";
import {
  JSON_BODY_LIMIT_AUDIO_UPLOAD,
  MAX_CLONE_AUDIO_BYTES,
  MAX_CLONE_AUDIO_DURATION_SEC,
  MAX_CLONE_BASE64_LENGTH,
  MAX_TTS_CHARS,
  RATE_LIMIT_CLONE_VOICE_PER_IP,
  RATE_LIMIT_CLONE_VOICE_PER_USER_DAY,
  RATE_LIMIT_CLONE_VOICE_PER_USER_HOUR,
  RATE_LIMIT_DEFAULT_AUDIO_PER_IP,
  RATE_LIMIT_DEFAULT_AUDIO_PER_USER,
  RATE_LIMIT_GENERATE_PER_IP,
  RATE_LIMIT_GENERATE_PER_USER,
} from "../lib/abuseLimits";
import { parseBuffer as parseAudioMetadataBuffer } from "music-metadata";
import {
  SERVER_AUDIO_CACHE_DIR,
  deleteUserAudioCache,
} from "../lib/audioCache";
import {
  deleteAllUserAudioAssets,
  downloadUserAudioAsset,
  downloadUserAudioTimings,
  findUserAudioAsset,
  findLatestUserAudioAssetForMeditation,
  findBestUserAudioAssetForMeditationAcrossVoices,
  listUserAudioAssets,
  persistUserAudioAsset,
  persistUserAudioAssetWithRetry,
  persistUserAudioTimings,
} from "../lib/userAudioStore";
import {
  defaultAudioExists,
  downloadDefaultAudio,
  downloadDefaultTimings,
  uploadDefaultAudio,
  uploadDefaultTimings,
} from "../lib/defaultAudioStore";
import {
  findActiveMeditationById,
  getActiveMeditationIdSet,
  getActiveMeditations,
} from "../lib/meditationStore";
import {
  downloadImage,
  isValidImageStorageKey,
} from "../lib/meditationImageStore";
import { SEED_MEDITATIONS } from "../lib/meditationSeed";
import {
  alignmentToWordTimings,
  type ElevenLabsAlignment,
  type WordTimingsPayload,
} from "../lib/wordTimings";

const router = Router();

const ELEVENLABS_API_KEY = process.env.ELEVEN_API_KEY || process.env.ELEVENLABS_API_KEY || "";
const ELEVENLABS_BASE = "https://api.elevenlabs.io";

// ElevenLabs default voice IDs
export const DEFAULT_VOICES = {
  female: "EXAVITQu4vr4xnSDxMaL", // Sarah - warm female voice
  male: "TxGEqnHWrfWFTfGW9XjX",   // Josh - warm male voice
};

// Deterministic text hash for cache invalidation — if meditation text changes, cache is busted
export function hashText(text: string): string {
  let h = 0;
  for (let i = 0; i < text.length; i++) {
    h = (Math.imul(31, h) + text.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(16);
}

// Audio render version — bump this when the TTS voice_settings change so that
// every previously-cached render is invalidated and re-fetched with the new
// settings on the next play. Reused by both the custom-voice cache file path
// and the default-voice cache file path so a single bump busts everything.
//
// History:
//   v1 — initial render (no `speed` param; ElevenLabs default cadence).
//   v2 — added `speed: 0.9` and slightly higher `stability` to the custom-
//        voice path for a calmer, more meditative pacing (Task #66).
//   v3 — audio quality cleanup (Task #74): voice-clone now requests
//        ElevenLabs background-noise removal on the user's sample;
//        TTS bumped to 192 kbps MP3 (mp3_44100_192) on both paths;
//        custom-voice settings dropped `style` to 0 and turned
//        `use_speaker_boost` off to remove cloned-voice artifacts on
//        sibilants/breaths. Default-voice settings unchanged.
export const AUDIO_RENDER_VERSION = 3;

// Preferred ElevenLabs MP3 output format. 192 kbps eliminates the 128 kbps
// swirl on sibilants without breaking standard MP3 playback. Some plans do
// not allow 192 kbps — when that happens we re-issue the request at the
// 128 kbps fallback (still standard MP3) and log a warning rather than
// failing the user's generation.
const TTS_OUTPUT_FORMAT_PREFERRED = "mp3_44100_192";
const TTS_OUTPUT_FORMAT_FALLBACK = "mp3_44100_128";

export function meditationVersion(text: string): string {
  return `${hashText(text)}_v${AUDIO_RENDER_VERSION}`;
}

// ─── Meditation library (server source of truth) ──────────────────────────
//
// As of Task #347 the canonical meditation library lives in the
// `meditations` PostgreSQL table — see lib/meditationStore.ts for the
// thin read/write wrapper, and lib/meditationSeed.ts for the seed
// list used when the table is first empty. Every read path in this
// file goes through `findActiveMeditationById()` /
// `getActiveMeditations()`, so an owner edit via the admin screen is
// reflected in the public API on the next read (subject to the
// store's 30-second in-process cache TTL).
//
// `ServerMeditation` and `ALL_MEDITATIONS` are kept as TYPE re-
// exports for back-compat with the pre-Task-347 import surface (the
// pregen script and any external callers); the underlying data is
// the seed list, NOT the live table. New code should import from
// `lib/meditationStore` directly.
//
// `imageStorageKey` is intentionally absent from `ServerMeditation`
// because it didn't exist in the pre-Task-347 type and clients still
// keying on the old shape must continue to compile. The DB row's
// type from `@workspace/db` carries it; that's what the admin
// endpoints use.
export interface ServerMeditation {
  id: string;
  title: string;
  scripture: string;
  text: string;
  category: string;
  isFree: boolean;
  isPremium: boolean;
  isActive: boolean;
}

export const ALL_MEDITATIONS: ServerMeditation[] = SEED_MEDITATIONS;

// Voice generation rules (Task #530 — final, audit-here-first).
// ──────────────────────────────────────────────────────────────────
//   • FREE users: 1 generation, EVER. No cycle reset, no monthly
//     refresh. Counted on `users.freeGenerationsUsed` — once it hits
//     1 the user is locked out of /generate forever (until they
//     upgrade to paid).
//   • PAID users, FIRST billing cycle: 3 full-library generations
//     total in the cycle (1 initial + up to 2 refreshes). The "first
//     paid cycle" is identified by `users.firstPaidCycleKey` being
//     null OR equal to the current cycleKey. Stamped atomically on
//     the first successful paid /generate.
//   • PAID users, EVERY cycle AFTER the first: 1 generation per
//     billing cycle. RC subscription period drives the cycle when
//     available; signup-anniversary fallback otherwise (see
//     `lib/quotaCycle.ts`).
//   • NO ROLLOVER. Unused slots never carry over.
//   • RECORDING IS FREE. Cloning / re-cloning the user's voice never
//     consumes generation quota — only successful TTS renders do.
//   • CACHE HITS NEVER COUNT. Disk-cache and object-storage hits
//     short-circuit BEFORE the reservation transaction, so a user
//     who already has audio (e.g. fresh install rehydrate) never
//     spends a slot to fetch it again.
//   • BULK RUN COALESCING. A bulk-generate run (full library = N
//     calls) all share one client-supplied `runId`; the server burns
//     ONE paid slot for the whole run via the run-reservation
//     registry below (free users have no per-cycle counter to
//     coalesce — their 1-forever cap is on the lifetime counter).
//   • Allowlisted "unlimited" emails bypass all caps.
const FREE_GENERATIONS_LIFETIME_CAP = 1;
const PAID_GENERATIONS_FIRST_CYCLE_CAP = 3;
const PAID_GENERATIONS_PER_CYCLE_CAP = 1;

/**
 * Per-tier cap for the user's CURRENT cycle. Returns the dynamic
 * paid cap (3 in the first paid billing cycle, 1 thereafter) or the
 * free lifetime cap (1). Unlimited emails report
 * `Number.POSITIVE_INFINITY` so call sites see "unlimited".
 *
 * The paid-cap branch needs `firstPaidCycleKey` and the current
 * `cycleKey` so it can detect the "still in first paid cycle"
 * window. A null `firstPaidCycleKey` (user has never generated as
 * paid) ALSO returns the first-cycle cap — the very next paid
 * /generate stamps the field inside the same atomic transaction.
 */
export function generationCapForUser(opts: {
  email: string;
  isPremium: boolean;
  firstPaidCycleKey: string | null;
  cycleKey: string;
}): number {
  if (isUnlimitedEmail(opts.email)) return Number.POSITIVE_INFINITY;
  if (!opts.isPremium) return FREE_GENERATIONS_LIFETIME_CAP;
  const isFirstPaidCycle =
    opts.firstPaidCycleKey === null ||
    opts.firstPaidCycleKey === opts.cycleKey;
  return isFirstPaidCycle
    ? PAID_GENERATIONS_FIRST_CYCLE_CAP
    : PAID_GENERATIONS_PER_CYCLE_CAP;
}

/**
 * Snapshot of a user's current-cycle quota — used by /me and the
 * `publicUser` payload so the client can surface "X of N generations
 * remaining this cycle" without recomputing the math.
 *
 * Free vs paid count off DIFFERENT counters under Task #530:
 *   • Free: lifetime `freeGenerationsUsed` (no cycle reset). The
 *     return shape still pretends the cap is "this cycle" so the
 *     existing client UI keeps rendering — `cap=1`, `used=0|1`,
 *     `remaining=1|0`. `freeGenerationUsedForever` is the
 *     authoritative flag clients should prefer.
 *   • Paid: per-cycle `paidGenerationsCount` keyed by
 *     `paidGenerationsMonthKey`. A stored key that doesn't match the
 *     current cycle is treated as "0 used this cycle" — the next
 *     /generate cleanly resets the counter on the cycle anniversary.
 *
 * `resetAt` is the cycle end for paid users. Free users carry it
 * for back-compat (the 1-forever lock has no real reset date — the
 * `freeGenerationUsedForever` flag is what the UI should hide the
 * "resets" copy on).
 */
export function getCycleQuotaInfo(opts: {
  email: string;
  isPremium: boolean;
  freeGenerationsUsed: number | null;
  paidGenerationsCount: number | null;
  paidGenerationsMonthKey: string | null;
  firstPaidCycleKey: string | null;
  cycle: QuotaCycle;
}): {
  used: number;
  remaining: number;
  cap: number;
  resetAt: string;
  unlimited: boolean;
  freeGenerationUsedForever: boolean;
} {
  const cycleKey = cycleKeyFromStart(opts.cycle.cycleStart);
  const cap = generationCapForUser({
    email: opts.email,
    isPremium: opts.isPremium,
    firstPaidCycleKey: opts.firstPaidCycleKey,
    cycleKey,
  });
  const unlimited = !Number.isFinite(cap);

  let used: number;
  if (unlimited) {
    used = 0;
  } else if (opts.isPremium) {
    used =
      opts.paidGenerationsMonthKey === cycleKey
        ? opts.paidGenerationsCount ?? 0
        : 0;
  } else {
    // Free: lifetime counter, capped at the cap so a corrupted high
    // value still surfaces as "0 remaining" and never as a negative.
    used = Math.min(cap, opts.freeGenerationsUsed ?? 0);
  }
  const remaining = unlimited
    ? Number.POSITIVE_INFINITY
    : Math.max(0, cap - used);
  const freeGenerationUsedForever =
    !unlimited &&
    !opts.isPremium &&
    (opts.freeGenerationsUsed ?? 0) >= FREE_GENERATIONS_LIFETIME_CAP;
  return {
    used,
    remaining,
    cap,
    resetAt: opts.cycle.cycleEnd.toISOString(),
    unlimited,
    freeGenerationUsedForever,
  };
}

/**
 * @deprecated Use `getCycleQuotaInfo` (Task #530). Kept as a thin
 * back-compat shim for any callers that still import the old name —
 * the implementation just delegates with `freeGenerationsUsed = 0`
 * (so it'll under-report a locked free user as "1 of 1 remaining").
 * No internal call site depends on this; it'll be removed in the
 * next cleanup pass.
 */
export function getMonthlyQuotaInfo(opts: {
  email: string;
  isPremium: boolean;
  paidGenerationsCount: number | null;
  paidGenerationsMonthKey: string | null;
  cycle: QuotaCycle;
}): {
  used: number;
  remaining: number;
  cap: number;
  resetAt: string;
  unlimited: boolean;
} {
  const info = getCycleQuotaInfo({
    ...opts,
    freeGenerationsUsed: 0,
    firstPaidCycleKey: null,
  });
  return {
    used: info.used,
    remaining: info.remaining,
    cap: info.cap,
    resetAt: info.resetAt,
    unlimited: info.unlimited,
  };
}

const FREE_GENERATION_USED_MESSAGE =
  "You've used your free generation. Upgrade to Premium to generate more.";
const PAID_QUOTA_EXCEEDED_MESSAGE =
  "You've used all your generations this cycle. Your quota resets on your next renewal date.";

// ─── Run-scoped slot reservation ──────────────────────────────────────
//
// A "library generation" can fan out into multiple /generate calls
// (e.g. "refresh my 4 meditations" → 4 calls). We want the entire run
// to count as ONE monthly slot, not N. The client picks a per-run UUID
// (see services/audioGenerationService.ts) and threads it on every
// call. The first call for a given (userId, runId) burns one slot;
// subsequent calls with the same runId pass through with no further
// slot consumption.
//
// Implemented as a process-local Map. A failed run that never makes a
// successful first call leaves no entry to clean up; a successful run
// holds its entry for `RUN_RESERVATION_TTL_MS` then expires (long
// enough for any bulk loop to finish, short enough that a stale runId
// can't be replayed days later to skip quota).
const RUN_RESERVATION_TTL_MS = 60 * 60 * 1000; // 1 hour
const runReservationRegistry = new Map<string, number>();

function runReservationKey(userId: string, runId: string): string {
  return `${userId}:${runId}`;
}

function purgeExpiredRunReservations(nowMs: number): void {
  // Cheap O(n) sweep — n is bounded by the number of in-flight bulk
  // runs across all users, which in practice is tens, not thousands.
  for (const [key, expiresAt] of runReservationRegistry) {
    if (expiresAt <= nowMs) runReservationRegistry.delete(key);
  }
}

/**
 * True if this (userId, runId) has already burned a monthly slot in
 * the current TTL window. Caller should skip the quota
 * increment when this returns true.
 */
function isRunSlotAlreadyReserved(userId: string, runId: string): boolean {
  const nowMs = Date.now();
  purgeExpiredRunReservations(nowMs);
  const key = runReservationKey(userId, runId);
  const expiresAt = runReservationRegistry.get(key);
  return typeof expiresAt === "number" && expiresAt > nowMs;
}

/**
 * Mark a (userId, runId) as having burned a monthly slot. No-op when
 * runId is null/empty.
 */
function markRunSlotReserved(userId: string, runId: string | null): void {
  if (!runId) return;
  runReservationRegistry.set(
    runReservationKey(userId, runId),
    Date.now() + RUN_RESERVATION_TTL_MS,
  );
}

// Voice settings shape we pass to ElevenLabs. Kept loose-typed because the
// exact set of fields differs slightly between the custom-voice and default-
// voice call sites (custom voice also passes `speed`).
type VoiceSettings = {
  stability: number;
  similarity_boost: number;
  style: number;
  use_speaker_boost: boolean;
  speed?: number;
};

/**
 * Call the ElevenLabs TTS endpoint, preferring 192 kbps MP3 and falling back
 * to 128 kbps MP3 if the account/plan rejects the higher bitrate. Returns
 * the raw MP3 bytes on success — and, when ElevenLabs serves it, a
 * per-word `timings` payload derived from the character-level alignment.
 *
 * Why the fallback exists: Task #74 bumps both paths to 192 kbps to remove
 * the audible "swirl" on sibilants, but ElevenLabs gates higher bitrates
 * by plan. We never want a perfectly-good generation to fail just because
 * the plan was downgraded — instead we silently retry at 128 and log it.
 *
 * Why we ask for timestamps (Task #537): hitting the `/with-timestamps`
 * endpoint returns JSON with both `audio_base64` and a character-level
 * alignment in a single request — same render, same billing, no extra
 * call. We collapse the alignment into per-word timings so the mobile
 * read-along panel can highlight individual words in time with the
 * spoken audio. A response that comes back as raw audio bytes (older
 * mocks / non-JSON fallback) is still accepted with a `null` timings
 * payload — callers must handle that case.
 */
export async function ttsWithBitrateFallback(
  voiceId: string,
  text: string,
  voice_settings: VoiceSettings,
  log: { warn: (...args: unknown[]) => void },
): Promise<
  | { ok: true; bytes: Buffer; timings: WordTimingsPayload | null }
  | { ok: false; status: number; errText: string }
> {
  // Shared choke point for the TTS character cap (task-383). Every
  // ElevenLabs TTS request goes through this function — the route
  // handlers (/generate, /:id/audio/:voiceType) ALSO check the cap
  // for a clean 400 response, but enforcing it here too means admin
  // and pregen scripts (which call this directly) cannot accidentally
  // bypass the cap and run up a bill on a single oversize text.
  if (text.length > MAX_TTS_CHARS) {
    log.warn(
      { textLength: text.length, cap: MAX_TTS_CHARS, voiceId },
      "[tts] text exceeds MAX_TTS_CHARS — refusing request",
    );
    return {
      ok: false,
      status: 413,
      errText: `Text exceeds the ${MAX_TTS_CHARS}-character TTS cap`,
    };
  }

  for (const output_format of [TTS_OUTPUT_FORMAT_PREFERRED, TTS_OUTPUT_FORMAT_FALLBACK]) {
    const response = await fetch(
      `${ELEVENLABS_BASE}/v1/text-to-speech/${voiceId}/with-timestamps`,
      {
        method: "POST",
        headers: {
          "xi-api-key": ELEVENLABS_API_KEY,
          "Content-Type": "application/json",
          // Accept JSON first (the with-timestamps endpoint returns
          // `application/json`), but tolerate audio/mpeg too so test
          // mocks that serve raw bytes still satisfy the same call
          // shape — they just produce a `timings: null` payload.
          Accept: "application/json, audio/mpeg",
        },
        body: JSON.stringify({
          text,
          model_id: "eleven_multilingual_v2",
          output_format,
          voice_settings,
        }),
      },
    );

    if (response.ok) {
      const contentType = (response.headers.get("Content-Type") ?? "").toLowerCase();
      if (contentType.includes("application/json")) {
        // Production path: ElevenLabs returned the with-timestamps JSON.
        // Decode the base64 audio, then collapse the character alignment
        // into the per-word timings payload we persist alongside the MP3.
        try {
          const json = (await response.json()) as {
            audio_base64?: string;
            alignment?: ElevenLabsAlignment | null;
            normalized_alignment?: ElevenLabsAlignment | null;
          };
          if (typeof json.audio_base64 !== "string" || json.audio_base64.length === 0) {
            return {
              ok: false,
              status: 502,
              errText: "ElevenLabs returned no audio_base64",
            };
          }
          const buf = Buffer.from(json.audio_base64, "base64");
          // Prefer the un-normalized alignment because it indexes against
          // the literal text we sent in (with all its punctuation), making
          // word boundaries match the script the user is reading.
          const timings =
            alignmentToWordTimings(
              json.alignment ?? json.normalized_alignment ?? null,
            ) ?? null;
          return { ok: true, bytes: buf, timings };
        } catch (jsonErr) {
          log.warn(
            { jsonErr, voiceId, output_format },
            "[tts] failed to parse with-timestamps JSON — falling through",
          );
          return {
            ok: false,
            status: 502,
            errText: "Invalid ElevenLabs JSON response",
          };
        }
      }
      // Backwards-compat path: the (mocked or non-timestamp) endpoint
      // returned raw MP3 bytes. We accept those so existing tests keep
      // passing, but produce a `timings: null` payload — the client
      // gracefully falls back to the proportional-split highlighter.
      const buf = Buffer.from(await response.arrayBuffer());
      return { ok: true, bytes: buf, timings: null };
    }

    const errText = await response.text();
    // Only retry the preferred → fallback transition; any other failure is
    // returned to the caller verbatim. Plan-gating typically surfaces as
    // 401/403 with a specific error message, but ElevenLabs has historically
    // returned other codes too — to stay forgiving we retry on any non-2xx
    // for the preferred format, then surface whatever the fallback returns.
    if (output_format === TTS_OUTPUT_FORMAT_PREFERRED) {
      log.warn(
        { status: response.status, errText, output_format },
        "ElevenLabs rejected 192 kbps MP3; retrying at 128 kbps",
      );
      continue;
    }

    return { ok: false, status: response.status, errText };
  }
  // Unreachable — the loop always returns. Required for type narrowing.
  return { ok: false, status: 500, errText: "tts loop exited unexpectedly" };
}

// Server-side cache for a user's custom-voice generation. Keyed so the file
// is unique per user + voice + meditation + text version: any of those
// changing busts the cache. We use this so that a locked user reinstalling
// the app can re-fetch their already-generated audio without re-hitting
// ElevenLabs (preserves "saved forever" without spending credits twice).
function customAudioCachePath(
  userId: string,
  voiceId: string,
  meditationId: string,
  textHash: string,
): string {
  return path.join(
    SERVER_AUDIO_CACHE_DIR,
    `custom_${userId}_${voiceId}_${meditationId}_${textHash}.mp3`,
  );
}

// GET /api/meditations — list all active meditations.
// Returns the public read view (active rows only) plus a derived
// `imageUrl` per row so mobile clients can render the cover without
// knowing about App Storage. Inactive meditations are excluded so
// soft-disabled entries vanish from the library immediately.
router.get("/", async (_req, res) => {
  const meditations = await getActiveMeditations();
  const shaped = meditations.map((m) => ({
    id: m.id,
    title: m.title,
    scripture: m.scripture,
    text: m.text,
    category: m.category,
    isFree: m.isFree,
    isPremium: m.isPremium,
    isActive: m.isActive,
    sortOrder: m.sortOrder,
    imageUrl: m.imageStorageKey
      ? `/api/meditations/image/${encodeURIComponent(m.imageStorageKey)}`
      : null,
    textVersion: meditationVersion(m.text),
  }));
  res.json({ meditations: shaped });
});

// GET /api/meditations/image/:storageKey — stream a meditation cover
// image. The route validates the key is namespaced under
// `meditation-images/` (see meditationImageStore) so a malicious
// caller cannot pivot through this handler to read arbitrary objects
// in the bucket.
router.get("/image/:storageKey", async (req, res) => {
  const storageKey = decodeURIComponent(req.params.storageKey);
  if (!isValidImageStorageKey(storageKey)) {
    res.status(400).json({ error: "invalid_storage_key" });
    return;
  }
  const downloaded = await downloadImage({ storageKey, log: req.log });
  if (!downloaded) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  res.setHeader("Content-Type", downloaded.contentType);
  res.setHeader("Cache-Control", "public, max-age=86400");
  res.send(downloaded.bytes);
});

// POST /api/meditations/generate — generate TTS audio for a meditation (requires auth + user voice)
//
// Rate-limited per IP first (cheap, runs before auth) and then per
// authenticated user (runs after `requireAuth`). The per-IP gate
// catches a script firing requests in a tight loop; the per-user
// gate catches a misbehaving signed-in client behind a NAT'd IP.
router.post(
  "/generate",
  ipRateLimiter(RATE_LIMIT_GENERATE_PER_IP, "generate"),
  requireAuth,
  userRateLimiter(RATE_LIMIT_GENERATE_PER_USER, "generate"),
  async (req, res) => {
  const user = req.user!;
  const { meditationId, runId: rawRunId } = req.body ?? {};

  // Optional client-supplied run identifier (Task #441). When the
  // client kicks off a bulk "refresh my N meditations" run it picks
  // ONE runId and passes it on every per-meditation /generate call.
  // The server uses it to coalesce the entire run into a single
  // monthly slot — see `tryReserveMonthlySlot` below. Singletons can
  // omit it (or send a fresh per-call uuid) and behave like the
  // legacy 1-call-per-slot path. We bound the length to defend
  // against an attacker spamming a giant string into the registry.
  const runId =
    typeof rawRunId === "string" && rawRunId.length > 0 && rawRunId.length <= 64
      ? rawRunId
      : null;

  // Structured INFO log at request entry. Pairs with the per-stage
  // logs below so a single user-visible "audio didn't save" report
  // can be traced through cache hits, ElevenLabs render, persist
  // retries, and lock advancement (task-314).
  req.log.info(
    {
      userId: user.id,
      email: user.email,
      meditationId: meditationId ?? null,
      hasVoice: !!user.customVoiceId,
      voiceId: user.customVoiceId,
      chosenMeditationId: user.chosenMeditationId,
      meditationGeneratedAt: user.meditationGeneratedAt,
      runId,
    },
    "[generate] start",
  );

  if (!user.customVoiceId) {
    req.log.warn(
      { userId: user.id, email: user.email, meditationId },
      "[generate] no custom voice on file",
    );
    res.status(400).json({
      error: "no_voice",
      message: "Record your voice first before generating audio.",
    });
    return;
  }

  const meditation = await findActiveMeditationById(meditationId);
  if (!meditation) {
    req.log.warn(
      { userId: user.id, email: user.email, meditationId },
      "[generate] unknown meditation id",
    );
    res.status(400).json({ error: "Meditation not found" });
    return;
  }

  // Hard cap on TTS character count. ElevenLabs bills per character so
  // a misconfigured / malicious meditation row that ballooned to tens
  // of thousands of characters could turn one quota credit into a
  // disproportionate spend. Meditations are admin-controlled and the
  // largest seed is well under 4k chars, so 8k leaves comfortable
  // editorial headroom while keeping the worst-case bill bounded.
  // We check BEFORE the cache lookups too — a cached oversize render
  // (which couldn't have been produced under the new cap) should never
  // be served either; treat the row as invalid.
  if (meditation.text.length > MAX_TTS_CHARS) {
    req.log.error(
      {
        userId: user.id,
        meditationId: meditation.id,
        textLen: meditation.text.length,
        cap: MAX_TTS_CHARS,
      },
      "[generate] meditation text exceeds MAX_TTS_CHARS — refusing",
    );
    res.status(400).json({
      error: "meditation_too_long",
      message: "This meditation is too long to generate. Contact support.",
    });
    return;
  }

  // Cache-first lookup. Three layers, in order of latency:
  //   1. Server local disk (`<cwd>/.audio_cache/...`) — wiped on redeploys.
  //   2. Cloud object storage (`user_audio_assets` table → App Storage) —
  //      durable across redeploys AND across devices, so a fresh install
  //      can re-fetch existing audio without re-billing ElevenLabs.
  //   3. ElevenLabs render (only after both caches miss).
  // Any of these three serving paths must NOT advance the free-tier lock —
  // the user already paid for this exact (voice, meditation, textHash).
  //
  // Two text identifiers in play here, kept distinct on purpose:
  //   • `textHash` — versioned form (`<rawHash>_v<renderVersion>`), used
  //     by the disk cache so a render-version bump invalidates files
  //     just by changing the filename.
  //   • `textHashRaw` — the bare text hash, stored in the DB column.
  //     `renderVersion` is its own column on `user_audio_assets`, so the
  //     versioned form would be redundant in the DB and would also
  //     prevent the mobile rehydrate (which compares against
  //     `hashText(text)`) from matching server rows.
  const textHash = meditationVersion(meditation.text);
  const textHashRaw = hashText(meditation.text);
  const cachePath = customAudioCachePath(
    user.id,
    user.customVoiceId,
    meditation.id,
    textHash,
  );

  // Layer 1 — disk cache. Before serving bytes, ensure the durable cloud
  // row exists so any stream the user receives is matched by a permanent
  // record. Idempotent: if the row already exists this is a single
  // indexed read and we serve immediately; otherwise we upload first
  // (with retries). If the backfill upload fails after retries we
  // refuse to serve and return 502 — strict durability contract: any
  // bytes leaving this endpoint are matched by a cloud row, no
  // exceptions. The user simply retries; the next call will hit this
  // same path and re-attempt the backfill.
  if (fs.existsSync(cachePath)) {
    let existing: Awaited<ReturnType<typeof findUserAudioAsset>> = null;
    try {
      existing = await findUserAudioAsset({
        userId: user.id,
        voiceId: user.customVoiceId,
        meditationId: meditation.id,
        textHash: textHashRaw,
        renderVersion: AUDIO_RENDER_VERSION,
      });
    } catch (err) {
      req.log.warn({ err }, "Disk-hit cloud row lookup failed");
    }
    if (!existing) {
      let backfilled: Awaited<ReturnType<typeof persistUserAudioAssetWithRetry>> = null;
      try {
        const bytes = fs.readFileSync(cachePath);
        backfilled = await persistUserAudioAssetWithRetry({
          userId: user.id,
          voiceId: user.customVoiceId,
          meditationId: meditation.id,
          textHash: textHashRaw,
          renderVersion: AUDIO_RENDER_VERSION,
          bytes,
          log: req.log,
        });
      } catch (err) {
        req.log.error(
          { err, userId: user.id, meditationId: meditation.id },
          "[generate] disk-hit backfill threw — refusing to serve",
        );
      }
      if (!backfilled) {
        res.status(502).json({
          error: "persist_failed",
          message:
            "We have your audio cached locally but could not save it to the cloud. Please try again.",
        });
        return;
      }
    }
    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Cache-Control", "private, max-age=86400");
    fs.createReadStream(cachePath).pipe(res);
    return;
  }

  // Layer 2 — object storage. If a row exists, stream from there and
  // re-warm the disk cache so subsequent hits are fast.
  try {
    const asset = await findUserAudioAsset({
      userId: user.id,
      voiceId: user.customVoiceId,
      meditationId: meditation.id,
      textHash: textHashRaw,
      renderVersion: AUDIO_RENDER_VERSION,
    });
    if (asset) {
      const bytes = await downloadUserAudioAsset(asset);
      if (bytes) {
        try {
          fs.writeFileSync(cachePath, bytes);
        } catch (writeErr) {
          req.log.warn({ writeErr }, "Failed to re-warm disk cache from object storage");
        }
        res.setHeader("Content-Type", asset.mimeType || "audio/mpeg");
        res.setHeader("Content-Length", bytes.length);
        res.setHeader("Cache-Control", "private, max-age=86400");
        res.send(bytes);
        return;
      }
      // Row exists but the GCS object is gone — log and fall through to
      // the regenerate path. This shouldn't happen unless the bucket was
      // emptied out from under us.
      req.log.warn(
        { userId: user.id, meditationId: meditation.id },
        "Asset row exists but object storage download returned null",
      );
    }
  } catch (err) {
    req.log.warn({ err }, "Object storage cache lookup failed");
  }

  // Premium tier guard — runs BEFORE the monthly quota check so a
  // non-premium user trying to generate a premium meditation gets a
  // specific "this is premium" error instead of the generic monthly-
  // quota message. Free meditations fall through to the monthly
  // logic below unchanged.
  if (await isMeditationLockedForUser(meditation, user)) {
    res.status(403).json({
      error: "premium_required",
      message: "This meditation is part of Premium.",
    });
    return;
  }

  // ─── Per-user monthly quota (Task #441) ─────────────────────────────
  //
  // Both free (1/mo) and paid (3/mo) users now share the same monthly
  // bucket; the counter rolls over to 0 on the first request of a new
  // UTC calendar month. Bulk runs are coalesced into a single slot via
  // the optional client-supplied `runId`.
  //
  // Cache hits earlier in this handler never reach this point — only
  // requests that are about to spend an ElevenLabs render do — so
  // streaming an already-rendered file is never billed against the
  // monthly quota.
  //
  // The quota check + counter increment happen atomically below via
  // `db.transaction(...) ... FOR UPDATE`. The pre-flight checks here
  // are useful for clear error codes but are NOT load-bearing — the
  // same checks re-run inside the transaction under a row lock so two
  // concurrent /generate calls can never both squeak past the cap.
  const isUnlimited = isUnlimitedEmail(user.email);
  const isPremium = await isPremiumUser(user);
  // Resolve the user's CURRENT quota cycle once. Premium users follow
  // the RC subscription billing period; free users (and premium users
  // whose subscription couldn't be surfaced by RC) anchor to their
  // signup-anniversary with end-of-month clamping. The cycleKey is
  // stored in the existing `paidGenerationsMonthKey` text column —
  // any stale value (legacy `YYYY-MM` or a previous cycle's ISO) is
  // treated as "0 used this cycle" so the counter resets cleanly on
  // the first /generate call past the anniversary.
  const quotaCycle = await getQuotaCycleForUser({ user });
  const cycleKey = cycleKeyFromStart(quotaCycle.cycleStart);
  const cap = generationCapForUser({
    email: user.email,
    isPremium,
    firstPaidCycleKey: user.firstPaidCycleKey,
    cycleKey,
  });

  // Self-heal precondition lookup (for the rare "locked-but-needs-to-
  // re-render" recovery path). Determined OUTSIDE the reservation tx
  // because the cloud-row state isn't contended on. The outcome is a
  // boolean handed to the reservation: "this user is allowed to
  // re-render their already-chosen meditation without burning a slot
  // because we're recovering from a renderVersion bump or a legacy
  // missing cloud row."
  //
  // Trigger conditions (all must hold):
  //   • free user (paid users still have cycle slots to spend, or are
  //     blocked by the post-first-cycle 1/cycle cap which DOES need
  //     this same self-heal grace — see below)
  //   • requesting their `chosenMeditationId` specifically
  //   • generation quota already exhausted (free: lifetime; paid: cycle)
  //   • no current-renderVersion row on the cloud
  //
  // Either of:
  //   (a) "renderVersion bump" — server bumped AUDIO_RENDER_VERSION
  //       since the user's last render. We re-render under the new key.
  //   (b) "legacy seed" (task-236) — user generated audio before
  //       persist was reliable, so they have ZERO cloud rows. One safe
  //       re-render seeds the missing row.
  let isSelfHealAllowed = false;
  // Pre-flight "have they exhausted their bucket" check. Free reads
  // off the lifetime counter; paid reads off the per-cycle counter.
  // Re-checked under FOR UPDATE inside the reservation tx — this is
  // just for the pre-flight self-heal trigger.
  const freeLifetimeUsed = user.freeGenerationsUsed ?? 0;
  const paidCycleUsed =
    user.paidGenerationsMonthKey === cycleKey
      ? user.paidGenerationsCount ?? 0
      : 0;
  const quotaExhausted =
    !isUnlimited &&
    (isPremium ? paidCycleUsed >= cap : freeLifetimeUsed >= cap);
  if (
    !isPremium &&
    !isUnlimited &&
    quotaExhausted &&
    user.chosenMeditationId === meditation.id
  ) {
    let currentVersionRow: Awaited<
      ReturnType<typeof findUserAudioAsset>
    > = null;
    let anyVersionRow: Awaited<
      ReturnType<typeof findLatestUserAudioAssetForMeditation>
    > = null;
    try {
      currentVersionRow = await findUserAudioAsset({
        userId: user.id,
        voiceId: user.customVoiceId,
        meditationId: meditation.id,
        textHash: textHashRaw,
        renderVersion: AUDIO_RENDER_VERSION,
      });
      anyVersionRow = await findLatestUserAudioAssetForMeditation({
        userId: user.id,
        voiceId: user.customVoiceId,
        meditationId: meditation.id,
        textHash: textHashRaw,
      });
    } catch (err) {
      req.log.warn(
        { err, userId: user.id },
        "[generate] self-heal precondition lookup failed",
      );
    }
    if (!currentVersionRow) {
      isSelfHealAllowed = true;
      if (anyVersionRow) {
        req.log.info(
          {
            userId: user.id,
            email: user.email,
            meditationId: meditation.id,
            existingRenderVersion: anyVersionRow.renderVersion,
            newRenderVersion: AUDIO_RENDER_VERSION,
          },
          "[generate] renderVersion-bump re-render under exhausted quota",
        );
      } else {
        req.log.info(
          {
            userId: user.id,
            email: user.email,
            meditationId: meditation.id,
            voiceId: user.customVoiceId,
            renderVersion: AUDIO_RENDER_VERSION,
          },
          "[generate] legacy self-heal seed under exhausted quota",
        );
      }
    }
  }

  // Premium-only meditations are gated above. For free meditations,
  // ANY signed-in user may generate them — no longer restricted to a
  // single chosen meditation. The previous `wrong_meditation` gate is
  // replaced by the monthly-quota machinery below.

  // ─── Atomic quota reservation ──────────────────────────────────────
  //
  // Wrap the per-user quota check + counter increment in a single
  // serializable transaction with a `SELECT ... FOR UPDATE` on the
  // user row. This is the load-bearing concurrency check: two
  // `/generate` calls firing in parallel can no longer both observe
  // a stale "you have credits" snapshot before either commits.
  //
  // The runId mechanism makes a bulk run cost ONE slot total: the
  // first call for a (userId, runId) pair burns one slot; subsequent
  // calls in the same run skip the increment but still proceed to
  // render. The reservation registry holds entries for an hour.
  //
  // runId-coalescing applies to ALL users (task-483). The previous
  // tier-gated version only kicked in when the server's view of the
  // caller was already `premium` / `unlimited`. That broke the
  // just-upgraded race: a user whose RC entitlement landed mid-bulk
  // could spend their FIRST item with the server still seeing them
  // as `free` (registry NOT populated), then have a SECOND slot
  // burned for the next item once the server's tier-cache flipped.
  // Net effect: a premium user "lost" 1+ generation credits for a
  // single bulk run that the contract guarantees to be 1 slot.
  //
  // Lifting the gate is safe because the client's free-user bulk
  // payload is exactly one meditation (the chosen / first free), and
  // premium-only meditations are still 403-gated above before they
  // reach this transaction. The registry has a 1-hour TTL, so a free
  // user can't permanently sidestep the cap by reusing one runId.
  //
  // On any downstream failure (ElevenLabs render or cloud persist) we
  // issue a refund tx that decrements the counter by one with a
  // `GREATEST(... - 1, 0)` floor — concurrency-safe.
  // Two distinct "spent a slot" modes under Task #530:
  //   • `paid_cycle`  — bumped `paidGenerationsCount` (paid tier).
  //   • `free_lifetime` — bumped `freeGenerationsUsed` (free tier).
  // The refund helper uses this to know which counter to roll back.
  type ReservationMode =
    | "unlimited"
    | "paid_cycle"
    | "free_lifetime"
    | "run_member"
    | "self_heal";
  type Reservation =
    | { kind: "ok"; mode: ReservationMode }
    | { kind: "denied"; reason: "free_generation_used" | "monthly_quota_exceeded" };

  const runAlreadyReservesSlot =
    runId !== null && isRunSlotAlreadyReserved(user.id, runId);

  const reservation: Reservation = await db.transaction(async (tx) => {
    const lockedRows = await tx
      .select()
      .from(usersTable)
      .where(eq(usersTable.id, user.id))
      .for("update");
    const locked = lockedRows[0];
    if (!locked) {
      // Should never happen — `requireAuth` already loaded this user.
      return { kind: "denied", reason: "monthly_quota_exceeded" };
    }
    const lockedFreeUsed = locked.freeGenerationsUsed ?? 0;
    const lockedCycleCount =
      locked.paidGenerationsMonthKey === cycleKey
        ? locked.paidGenerationsCount ?? 0
        : 0;
    const now = new Date();

    if (isUnlimited) {
      return { kind: "ok", mode: "unlimited" };
    }

    // Run-member: this runId already burned its slot earlier in the
    // run. Subsequent calls render without further consumption.
    // Applies to BOTH tiers (task-483 — lifted the tier gate so a
    // mid-flip upgrade race never double-charges). For free users
    // this means a bulk run that re-renders multiple meditations
    // costs the user their ONE lifetime slot, not N.
    if (runAlreadyReservesSlot) {
      // Touch updatedAt so /me payloads stay fresh, but don't move
      // the counter.
      await tx
        .update(usersTable)
        .set({ updatedAt: now })
        .where(eq(usersTable.id, user.id));
      return { kind: "ok", mode: "run_member" };
    }

    if (!isPremium) {
      // Free path — lifetime counter.
      if (lockedFreeUsed >= FREE_GENERATIONS_LIFETIME_CAP) {
        if (isSelfHealAllowed) {
          return { kind: "ok", mode: "self_heal" };
        }
        return { kind: "denied", reason: "free_generation_used" };
      }
      const setUpdatedFields: {
        freeGenerationsUsed: number;
        updatedAt: Date;
        meditationGeneratedAt?: Date;
      } = {
        freeGenerationsUsed: lockedFreeUsed + 1,
        updatedAt: now,
      };
      // Stamp meditationGeneratedAt the first time we burn a free
      // slot so legacy clients keying on it don't break.
      if (!locked.meditationGeneratedAt) {
        setUpdatedFields.meditationGeneratedAt = now;
      }
      await tx
        .update(usersTable)
        .set(setUpdatedFields)
        .where(eq(usersTable.id, user.id));
      return { kind: "ok", mode: "free_lifetime" };
    }

    // Paid path — per-cycle counter with dynamic cap (3 in first
    // paid cycle, 1 thereafter). Re-resolve the cap under the row
    // lock so a stale `firstPaidCycleKey` read above can't widen
    // the cap concurrently.
    const lockedCap = generationCapForUser({
      email: locked.email,
      isPremium,
      firstPaidCycleKey: locked.firstPaidCycleKey,
      cycleKey,
    });
    if (lockedCycleCount >= lockedCap) {
      if (isSelfHealAllowed) {
        return { kind: "ok", mode: "self_heal" };
      }
      return { kind: "denied", reason: "monthly_quota_exceeded" };
    }
    const setUpdatedFields: {
      paidGenerationsCount: number;
      paidGenerationsMonthKey: string;
      firstPaidCycleKey?: string;
      updatedAt: Date;
    } = {
      paidGenerationsCount: lockedCycleCount + 1,
      paidGenerationsMonthKey: cycleKey,
      updatedAt: now,
    };
    // Stamp `firstPaidCycleKey` on the very first paid generation
    // ever — drives the "first cycle gets 3" rule. Once stamped it
    // is NEVER overwritten; the cap downgrades to 1 starting the
    // next cycle.
    if (locked.firstPaidCycleKey === null) {
      setUpdatedFields.firstPaidCycleKey = cycleKey;
    }
    await tx
      .update(usersTable)
      .set(setUpdatedFields)
      .where(eq(usersTable.id, user.id));
    return { kind: "ok", mode: "paid_cycle" };
  });

  if (reservation.kind === "denied") {
    req.log.info(
      {
        userId: user.id,
        email: user.email,
        cycleKey,
        cycleStart: quotaCycle.cycleStart.toISOString(),
        cycleEnd: quotaCycle.cycleEnd.toISOString(),
        cycleAnchor: quotaCycle.anchor,
        isPremium,
        cap,
        reason: reservation.reason,
      },
      "[generate] generation quota reached (atomic check)",
    );
    if (reservation.reason === "free_generation_used") {
      res.status(403).json({
        error: "free_generation_used",
        message: FREE_GENERATION_USED_MESSAGE,
      });
    } else {
      res.status(403).json({
        error: "monthly_quota_exceeded",
        message: PAID_QUOTA_EXCEEDED_MESSAGE,
      });
    }
    return;
  }

  // Mark the run slot as reserved AFTER the tx succeeds so a failed
  // tx doesn't poison the registry. Both tiers participate in
  // run-coalescing (task-483); the reservation transaction above
  // burned EITHER `paidGenerationsCount` (paid) OR
  // `freeGenerationsUsed` (free) — either way subsequent calls in
  // the same run should ride mode=run_member and NOT burn a second
  // slot of either kind.
  if (
    runId !== null &&
    !runAlreadyReservesSlot &&
    (reservation.mode === "paid_cycle" ||
      reservation.mode === "free_lifetime")
  ) {
    markRunSlotReserved(user.id, runId);
  }

  // Refund helper — reverses the counter change made above. Concurrency-
  // safe via GREATEST: a parallel successful generate that incremented
  // in between still leaves the visible counter at the correct net
  // value. Run-member, unlimited, and self-heal modes never advanced
  // a counter so they have nothing to refund.
  //
  // NOTE on `firstPaidCycleKey`: we deliberately do NOT roll back the
  // stamp on a refund. The stamp encodes "user has ever attempted a
  // paid generation in this cycle"; if a render fails downstream the
  // user is still in their first paid cycle and ANY follow-up retry
  // should keep the 3-cap. Decrementing the stamp would lose that
  // info — and it's idempotent anyway (the next successful generate
  // would re-stamp the same value).
  const reservationMode = reservation.mode;
  const refundReservation = async () => {
    if (
      reservationMode === "unlimited" ||
      reservationMode === "self_heal" ||
      reservationMode === "run_member"
    ) {
      return;
    }
    try {
      if (reservationMode === "free_lifetime") {
        await db
          .update(usersTable)
          .set({
            freeGenerationsUsed: sql`GREATEST(${usersTable.freeGenerationsUsed} - 1, 0)`,
            updatedAt: new Date(),
          })
          .where(eq(usersTable.id, user.id));
      } else {
        // paid_cycle
        await db
          .update(usersTable)
          .set({
            paidGenerationsCount: sql`GREATEST(${usersTable.paidGenerationsCount} - 1, 0)`,
            updatedAt: new Date(),
          })
          .where(eq(usersTable.id, user.id));
      }
    } catch (refundErr) {
      // Surface but don't throw — the user-visible 5xx already covers
      // the failure; a refund failure is a stuck-credit issue we'll
      // resolve via support / the admin reset endpoint.
      req.log.error(
        { refundErr, userId: user.id, mode: reservationMode },
        "[generate] refund of reserved credit failed",
      );
    }
  };

  try {
    // Custom-voice settings:
    //   - `stability: 0.75` + `similarity_boost: 0.9` + `speed: 0.9` come
    //     from Task #66 — they slow the cloned voice's natural cadence to a
    //     calmer meditation pace and even out emphasis swings.
    //   - `style: 0` and `use_speaker_boost: false` come from Task #74:
    //     ElevenLabs' style param adds expressive variability that surfaces
    //     as audible artifacts on cloned voices, and speaker_boost
    //     amplifies any residual mic noise from the user's 30-second
    //     sample into a harsh, swirly edge. Turning both off noticeably
    //     cleans up sibilants and breaths without making the voice sound
    //     dead. Default-voice settings below intentionally keep the
    //     original style/boost — bundled Sarah/Josh voices are studio-
    //     clean and benefit from the slight expressive lift.
    const result = await ttsWithBitrateFallback(
      user.customVoiceId,
      meditation.text,
      {
        stability: 0.75,
        similarity_boost: 0.9,
        style: 0,
        use_speaker_boost: false,
        speed: 0.9,
      },
      req.log,
    );

    if (!result.ok) {
      req.log.error(
        { status: result.status, errText: result.errText },
        "ElevenLabs TTS error",
      );
      // Refund the credit reserved above — ElevenLabs failed before
      // we could deliver any audio, so the user shouldn't be billed
      // against their free / monthly cap for a render they didn't get.
      await refundReservation();
      res
        .status(502)
        .json({ error: "Voice generation failed", details: result.errText });
      return;
    }

    const audioBytes = result.bytes;

    // Cloud persistence is non-optional now: only after the bytes are
    // safely in object storage AND the asset row is upserted do we
    // confirm this generation. If persist fails after retries we
    // surface a 502 and refund the reserved credit so the user can
    // simply tap again — they do not lose their free / monthly slot
    // to a transient cloud blip.
    const persistedRow = await persistUserAudioAssetWithRetry({
      userId: user.id,
      voiceId: user.customVoiceId,
      meditationId: meditation.id,
      textHash: textHashRaw,
      renderVersion: AUDIO_RENDER_VERSION,
      bytes: audioBytes,
      log: req.log,
    });
    if (!persistedRow) {
      req.log.error(
        {
          userId: user.id,
          email: user.email,
          meditationId: meditation.id,
        },
        "[generate] persist failed after retries — refunding credit",
      );
      await refundReservation();
      res.status(502).json({
        error: "persist_failed",
        message:
          "We rendered your audio but could not save it. Please try again.",
      });
      return;
    }

    // Read-along word timings (Task #537) — persist alongside the MP3
    // when ElevenLabs returned alignment data. Best-effort: a failed
    // upload here MUST NOT roll back the audio because the user can
    // still listen — the read-along panel will just fall back to the
    // legacy proportional-split highlighter.
    if (result.timings && persistedRow.storageKey) {
      void persistUserAudioTimings({
        storageKey: persistedRow.storageKey,
        timings: result.timings,
        log: req.log,
      });
    }

    // Counter increments already happened atomically in the
    // reservation transaction above. Here we only confirm the chosen
    // meditation if the user hasn't picked one yet — purely a
    // bookkeeping update, no quota implications.
    if (!user.chosenMeditationId) {
      try {
        await db
          .update(usersTable)
          .set({
            chosenMeditationId: meditation.id,
            updatedAt: new Date(),
          })
          .where(eq(usersTable.id, user.id));
      } catch (chosenErr) {
        // Non-fatal: the audio is already persisted; the user just
        // won't have a chosenMeditationId set. They can re-trigger
        // selection via a subsequent generate of the same meditation
        // (which will fall under the self-heal exception, no credit
        // burn).
        req.log.warn(
          { chosenErr, userId: user.id },
          "[generate] chosenMeditationId update failed (non-fatal)",
        );
      }
    }

    // Local disk cache — fast subsequent reads on this server. Best-
    // effort: the durable copy already lives in object storage above.
    try {
      fs.writeFileSync(cachePath, audioBytes);
    } catch (writeErr) {
      req.log.warn({ writeErr }, "Failed to write custom audio cache file");
    }

    req.log.info(
      {
        userId: user.id,
        email: user.email,
        meditationId: meditation.id,
        voiceId: user.customVoiceId,
        renderVersion: AUDIO_RENDER_VERSION,
        bytes: audioBytes.length,
        reservationMode,
      },
      "[generate] success",
    );

    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Content-Length", audioBytes.length);
    res.send(audioBytes);
  } catch (err) {
    req.log.error(
      { err, userId: user.id, email: user.email },
      "[generate] unexpected error",
    );
    // Unknown failure after the reservation was made — refund so the
    // user isn't penalised for an internal error.
    await refundReservation();
    res.status(500).json({ error: "Internal server error" });
  }
  },
);

// GET /api/meditations/:id/audio/:voiceType — serve server-cached default audio
//
// Auth + rate-limited. The hot path is a cache hit (default audio is
// pre-rendered by `pregen-default-audio` for every meditation), but
// the cold-miss fallback can call ElevenLabs — so an unauthenticated
// scraper hitting every (id, voiceType) combination after we add a
// new meditation could produce real bills. Requiring auth + rate
// limiting ensures only signed-in users (subject to per-IP and
// per-user caps) can trigger the cold miss.
// GET /api/meditations/:id/audio/:voiceType/timings — read-along word
// timings for a default-voice render (Task #537).
//
// Returns the JSON sibling object that was uploaded alongside the MP3
// when the audio was rendered through the with-timestamps endpoint.
// Returns 404 when the timings file is missing — the client treats
// that as "no timings available" and falls back to the legacy
// proportional-split highlighter, so playback is never blocked.
//
// Lighter than the audio route on purpose: no rate-limiter (this is a
// tiny read of an immutable JSON file), no ElevenLabs render path —
// missing timings stay missing until the next default-audio render.
router.get(
  "/:id/audio/:voiceType/timings",
  requireAuth,
  async (req, res) => {
    const id = req.params.id as string;
    const voiceType = req.params.voiceType as string;
    if (!["female", "male"].includes(voiceType)) {
      res.status(400).json({ error: "Invalid voiceType. Must be 'female' or 'male'." });
      return;
    }
    const meditation = await findActiveMeditationById(id);
    if (!meditation) {
      res.status(404).json({ error: "Meditation not found" });
      return;
    }
    const textHash = meditationVersion(meditation.text);
    const timings = await downloadDefaultTimings({
      voiceType: voiceType as "female" | "male",
      meditationId: id,
      textHash,
      log: req.log,
    });
    if (!timings) {
      res.status(404).json({ error: "no_timings" });
      return;
    }
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.json(timings);
  },
);

router.get(
  "/:id/audio/:voiceType",
  ipRateLimiter(RATE_LIMIT_DEFAULT_AUDIO_PER_IP, "default-audio"),
  requireAuth,
  userRateLimiter(RATE_LIMIT_DEFAULT_AUDIO_PER_USER, "default-audio"),
  async (req, res) => {
  const id = req.params.id as string;
  const voiceType = req.params.voiceType as string;

  if (!["female", "male"].includes(voiceType)) {
    res.status(400).json({ error: "Invalid voiceType. Must be 'female' or 'male'." });
    return;
  }

  const meditation = await findActiveMeditationById(id);
  if (!meditation) {
    res.status(404).json({ error: "Meditation not found" });
    return;
  }

  // Same hard cap on TTS character count as the custom-voice path —
  // an oversize meditation row should never be allowed to drive a
  // billable cold-miss render. (Cache hits short-circuit below
  // anyway, but failing fast is clearer than discovering it deep
  // inside the cold path.)
  if (meditation.text.length > MAX_TTS_CHARS) {
    req.log.error(
      {
        meditationId: id,
        voiceType,
        textLen: meditation.text.length,
        cap: MAX_TTS_CHARS,
      },
      "[default-audio] meditation text exceeds MAX_TTS_CHARS — refusing",
    );
    res.status(400).json({
      error: "meditation_too_long",
      message: "This meditation is too long to generate. Contact support.",
    });
    return;
  }

  const textHash = meditationVersion(meditation.text);
  const cacheFile = path.join(SERVER_AUDIO_CACHE_DIR, `${id}_${voiceType}_${textHash}.mp3`);
  const voice = voiceType as "female" | "male";

  // Layer 1 — local disk cache (fastest, but ephemeral; wiped on deploy).
  if (fs.existsSync(cacheFile)) {
    req.log.info(
      { meditationId: id, voiceType: voice, source: "disk" },
      "[default-audio] cache hit",
    );
    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Cache-Control", "public, max-age=86400");
    fs.createReadStream(cacheFile).pipe(res);
    return;
  }

  // Layer 2 — durable cloud cache (survives deploys; pre-warmed by the
  // pregen-default-audio script so we never re-pay ElevenLabs for the
  // 50 default-voice premium renders).
  try {
    const cloudBytes = await downloadDefaultAudio({
      voiceType: voice,
      meditationId: id,
      textHash,
      log: req.log,
    });
    if (cloudBytes) {
      // Re-warm the local disk cache so subsequent requests in this
      // process avoid even the GCS round-trip. Best-effort.
      try {
        fs.writeFileSync(cacheFile, cloudBytes);
      } catch (writeErr) {
        req.log.warn({ writeErr }, "Failed to re-warm default-audio disk cache");
      }
      req.log.info(
        {
          meditationId: id,
          voiceType: voice,
          source: "cloud",
          bytes: cloudBytes.length,
        },
        "[default-audio] cache hit",
      );
      res.setHeader("Content-Type", "audio/mpeg");
      res.setHeader("Content-Length", cloudBytes.length);
      res.setHeader("Cache-Control", "public, max-age=86400");
      res.send(cloudBytes);
      return;
    }
  } catch (cloudErr) {
    // Defensive — `downloadDefaultAudio` already swallows its own errors,
    // but keep a guard so a transient GCS blip never blocks playback.
    req.log.warn({ cloudErr }, "[default-audio] cloud lookup error");
  }

  // Layer 3 — ElevenLabs (cold miss; bills the account). Result is
  // written back to BOTH the local disk cache and durable cloud cache.
  const targetVoiceId = DEFAULT_VOICES[voice];
  try {
    // Default-voice settings deliberately unchanged from Task #66 — the
    // bundled Sarah/Josh voices already sound calm and meditative at
    // ElevenLabs' default cadence, so we only slow the custom-voice path
    // (which inherits the user's faster sample-recording pace). Task #74
    // bumps the output MP3 bitrate to 192 kbps for both paths via the
    // shared TTS helper to remove sibilant swirl, but does NOT touch the
    // style/boost knobs here.
    const result = await ttsWithBitrateFallback(
      targetVoiceId,
      meditation.text,
      {
        stability: 0.65,
        similarity_boost: 0.9,
        style: 0.1,
        use_speaker_boost: true,
      },
      req.log,
    );

    if (!result.ok) {
      req.log.error(
        { status: result.status, errText: result.errText },
        "ElevenLabs TTS error (default audio)",
      );
      res
        .status(502)
        .json({ error: "Voice generation failed", details: result.errText });
      return;
    }

    const audioBytes = result.bytes;

    req.log.info(
      {
        meditationId: id,
        voiceType: voice,
        source: "elevenlabs",
        bytes: audioBytes.length,
      },
      "[default-audio] cold miss — rendered from ElevenLabs",
    );

    try {
      fs.writeFileSync(cacheFile, audioBytes);
    } catch (writeErr) {
      req.log.warn({ writeErr }, "Failed to write audio cache file");
    }

    // Best-effort durable upload — never block playback. The next
    // request from any user will then hit the cloud cache and avoid
    // re-billing ElevenLabs for the same render.
    void uploadDefaultAudio({
      voiceType: voice,
      meditationId: id,
      textHash,
      bytes: audioBytes,
      log: req.log,
    });

    // Read-along word timings (Task #537) — same upload-and-forget
    // pattern: timings live next to the MP3 under the same tuple, and
    // a failure here is silently absorbed because the audio is still
    // perfectly playable without highlighting.
    if (result.timings) {
      void uploadDefaultTimings({
        voiceType: voice,
        meditationId: id,
        textHash,
        timings: result.timings,
        log: req.log,
      });
    }

    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Content-Length", audioBytes.length);
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.send(audioBytes);
  } catch (err) {
    req.log.error({ err }, "Default audio generation error");
    res.status(500).json({ error: "Internal server error" });
  }
  },
);

// GET /api/meditations/needs-update (Task #385) — tell the signed-in
// user how many of their previously-rendered custom-voice meditations
// are now stale because the admin edited the meditation text on the
// server after they generated it.
//
// Eligibility:
//   • Free users (no premium entitlement) → always returns an empty
//     list. Free users either have no custom voice or only their one
//     chosen meditation; they don't have a library to keep in sync.
//   • Premium users without a customVoiceId → empty list (nothing to
//     keep in sync).
//
// "Needs update" definition: the user does NOT currently have at
// least one persisted asset row for (currentVoiceId, meditationId)
// whose (textHash, renderVersion) match the meditation's CURRENT
// (textHash, AUDIO_RENDER_VERSION). This intentionally includes
//   • text-edit staleness (an admin edited the meditation after the
//     user's last render),
//   • renderVersion bumps (the audio pipeline shipped a new global
//     render version since the user's last render), and
//   • brand-new meditations the user has never rendered (the admin
//     just added a new entry, which fires the same "meditations
//     updated" push for paying voice users).
//
// These three cases share a single CTA surface ("Update now" on the
// Profile banner) and a single ingestion pipeline (`runBulkGenerate`),
// so we collapse them into one route. Free users and users without a
// custom voice still get an empty list — they have no library to
// keep in sync.
router.get("/needs-update", requireAuth, async (req, res) => {
  const user = req.user!;
  const voiceId = user.customVoiceId;
  if (!voiceId) {
    res.json({ meditations: [] });
    return;
  }
  if (!(await isPremiumUser(user))) {
    res.json({ meditations: [] });
    return;
  }

  try {
    const allMeditations = await getActiveMeditations();
    const visible: { id: string; title: string; text: string }[] = [];
    for (const m of allMeditations) {
      if (await isMeditationVisibleToUser(m, user)) {
        visible.push({ id: m.id, title: m.title, text: m.text });
      }
    }

    const allRows = await listUserAudioAssets(user.id);
    // Group existing assets by meditationId, restricted to the user's
    // CURRENT voice — a stale render under the previous voice is the
    // re-record case, owned by the existing rehydrate flow, not this
    // "admin changed the text" flow.
    const rowsByMed = new Map<string, typeof allRows>();
    for (const row of allRows) {
      if (row.voiceId !== voiceId) continue;
      const arr = rowsByMed.get(row.meditationId) ?? [];
      arr.push(row);
      rowsByMed.set(row.meditationId, arr);
    }

    const stale: { id: string; title: string }[] = [];
    for (const m of visible) {
      const rows = rowsByMed.get(m.id) ?? [];
      const currentHash = hashText(m.text);
      // A meditation is "current" only when the user has at least one
      // asset row at BOTH the current textHash AND the current global
      // AUDIO_RENDER_VERSION. Anything else (no row, stale text, or
      // older renderVersion) is something the user should re-render.
      const hasCurrent = rows.some(
        (r) =>
          r.textHash === currentHash &&
          r.renderVersion === AUDIO_RENDER_VERSION,
      );
      if (!hasCurrent) stale.push({ id: m.id, title: m.title });
    }

    res.json({ meditations: stale });
  } catch (err) {
    req.log.error({ err }, "[needs-update] lookup failed");
    res.status(500).json({ error: "internal_error" });
  }
});

// GET /api/meditations/audio — list every cloud-stored audio render
// belonging to the signed-in user. Used by the mobile rehydrate flow on
// sign-in / on a fresh install to pull down anything missing locally
// without paying for a fresh ElevenLabs render.
router.get("/audio", requireAuth, async (req, res) => {
  const user = req.user!;
  try {
    const rows = await listUserAudioAssets(user.id);
    // Tier-aware filter: a free user (including a former premium user
    // who has run out their billing period) may only see their cloud
    // inventory for `chosenMeditationId`. Other previously-generated
    // renders stay in storage but are not surfaced to the client, so
    // the resolver / "Your voice" badge logic on mobile cannot light
    // up for meditations the user is no longer entitled to.
    // Premium users (and the unlimited-email allowlist, which
    // `isPremiumUser` resolves as premium) keep the full inventory.
    const isPremium = await isPremiumUser(user);
    const visibleRows = isPremium
      ? rows
      : rows.filter(
          (row) =>
            !!user.chosenMeditationId &&
            row.meditationId === user.chosenMeditationId,
        );
    req.log.info(
      {
        userId: user.id,
        email: user.email,
        assetCount: rows.length,
        visibleCount: visibleRows.length,
        isPremium,
      },
      "[audio] listUserAudioAssets",
    );
    res.json({
      assets: visibleRows.map((row) => ({
        meditationId: row.meditationId,
        voiceId: row.voiceId,
        textHash: row.textHash,
        renderVersion: row.renderVersion,
        mimeType: row.mimeType,
        sizeBytes: row.sizeBytes,
        createdAt: row.createdAt,
      })),
    });
  } catch (err) {
    req.log.error({ err }, "list user audio assets failed");
    res.status(500).json({ error: "internal_error" });
  }
});

// GET /api/meditations/audio/:meditationId — stream the bytes for the
// signed-in user's stored audio for one meditation.
//
// Selection policy (task-246 — durable voice library):
//   • Prefer the user's CURRENT `customVoiceId` (if any), highest
//     `renderVersion` first.
//   • Otherwise, fall back to ANY prior voiceId the user has rendered
//     under for this meditation. They paid ElevenLabs for those bytes
//     once already; a re-record (which mints a new voiceId) must NOT
//     strand them.
//
// This loosens the previous "current voice only" filter so that signing
// in on a fresh device — even after re-recording the voice — restores
// the existing render, with zero ElevenLabs spend.
// GET /api/meditations/audio/:meditationId/timings — read-along word
// timings for the user's custom-voice render (Task #537).
//
// Resolves the same asset row the audio download uses, then fetches
// the sibling `.timings.json` from object storage. Returns 404 when no
// asset exists OR the timings sibling is missing — the client treats
// either case as "no timings available" and uses the legacy
// proportional-split highlighter, so playback is never blocked.
router.get("/audio/:meditationId/timings", requireAuth, async (req, res) => {
  const user = req.user!;
  const meditationId = String(req.params.meditationId);

  const meditation = await findActiveMeditationById(meditationId);
  if (!meditation) {
    res.status(404).json({ error: "Meditation not found" });
    return;
  }

  // Mirror the same access gate as the audio download — the timings
  // file is just a small JSON metadata sibling, but we still don't
  // want to leak its existence to a non-premium user on a
  // premium-only meditation.
  const isPremium = await isPremiumUser(user);
  if (!isPremium && !meditation.isFree) {
    res.status(403).json({ error: "premium_required" });
    return;
  }

  const textHashRaw = hashText(meditation.text);
  const asset = await findBestUserAudioAssetForMeditationAcrossVoices({
    userId: user.id,
    meditationId: meditation.id,
    textHash: textHashRaw,
    preferredVoiceId: user.customVoiceId ?? null,
  });
  if (!asset) {
    res.status(404).json({ error: "not_found" });
    return;
  }
  const timings = await downloadUserAudioTimings({
    storageKey: asset.storageKey,
    log: req.log,
  });
  if (!timings) {
    res.status(404).json({ error: "no_timings" });
    return;
  }
  res.setHeader("Cache-Control", "private, max-age=86400");
  res.json(timings);
});

router.get("/audio/:meditationId", requireAuth, async (req, res) => {
  const user = req.user!;
  const meditationId = String(req.params.meditationId);

  const meditation = await findActiveMeditationById(meditationId);
  if (!meditation) {
    res.status(404).json({ error: "Meditation not found" });
    return;
  }

  // Tier-aware gate (Task #441): a free user may stream the custom-
  // voice render for any FREE meditation (since they can now generate
  // any of the 4 free meditations under the monthly-quota model).
  // Premium-only meditations remain gated. Premium users (and the
  // unlimited-email allowlist, which `isPremiumUser` resolves as
  // premium) hit this path with no restriction.
  //
  // The mobile resolver catches this 403, evicts the local cache
  // entry, and falls back to the bundled narrator.
  const isPremium = await isPremiumUser(user);
  if (!isPremium && !meditation.isFree) {
    req.log.info(
      {
        userId: user.id,
        email: user.email,
        meditationId: meditation.id,
        chosenMeditationId: user.chosenMeditationId,
      },
      "[audio] custom audio refused — non-premium user on premium meditation",
    );
    res.status(403).json({
      error: "premium_required",
      message:
        "Your custom voice for this meditation is only available with Premium.",
    });
    return;
  }

  const textHash = meditationVersion(meditation.text);
  const textHashRaw = hashText(meditation.text);

  // Disk cache fast path — only valid if the user still has a current
  // voiceId. The disk file is keyed by voiceId, so a re-recorded user
  // would never hit this branch under their new voice (correct: the
  // disk cache for the new voice is empty, and we serve from cloud
  // below). Older-voice disk files for this same user remain valid as
  // a fallback only when the user has no current voice; that path is
  // intentionally unhandled here because cloud lookup below covers it.
  if (user.customVoiceId) {
    const diskPath = customAudioCachePath(
      user.id,
      user.customVoiceId,
      meditation.id,
      textHash,
    );
    if (fs.existsSync(diskPath)) {
      res.setHeader("Content-Type", "audio/mpeg");
      res.setHeader("Cache-Control", "private, max-age=86400");
      fs.createReadStream(diskPath).pipe(res);
      return;
    }
  }

  try {
    const asset = await findBestUserAudioAssetForMeditationAcrossVoices({
      userId: user.id,
      meditationId: meditation.id,
      textHash: textHashRaw,
      preferredVoiceId: user.customVoiceId ?? null,
    });
    if (!asset) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    const bytes = await downloadUserAudioAsset(asset);
    if (!bytes) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    // Re-warm the disk cache only when the served asset's voiceId matches
    // the user's current voice — otherwise we'd cache prior-voice bytes
    // under the wrong key and risk serving them as if they were the
    // current-voice render on the next disk-fast-path hit.
    if (user.customVoiceId && asset.voiceId === user.customVoiceId) {
      const diskPath = customAudioCachePath(
        user.id,
        user.customVoiceId,
        meditation.id,
        textHash,
      );
      try {
        fs.writeFileSync(diskPath, bytes);
      } catch (writeErr) {
        req.log.warn(
          { writeErr },
          "Failed to re-warm disk cache from object storage",
        );
      }
    }
    req.log.info(
      {
        userId: user.id,
        meditationId: meditation.id,
        servedVoiceId: asset.voiceId,
        currentVoiceId: user.customVoiceId,
        priorVoiceFallback:
          !!user.customVoiceId && asset.voiceId !== user.customVoiceId,
        renderVersion: asset.renderVersion,
        bytes: bytes.length,
      },
      "[audio] downloaded user audio asset",
    );
    res.setHeader("Content-Type", asset.mimeType || "audio/mpeg");
    res.setHeader("Content-Length", bytes.length);
    res.setHeader("Cache-Control", "private, max-age=86400");
    res.send(bytes);
  } catch (err) {
    req.log.error({ err }, "fetch user audio asset failed");
    res.status(500).json({ error: "internal_error" });
  }
});

// POST /api/meditations/clone-voice — clone a voice from uploaded audio (requires auth)
//
// Accepts an optional `audioMimeType` from the client so the multipart upload
// to ElevenLabs is labeled accurately (Task #74). Without it, every sample
// was sent as `voice_sample.webm` + `audio/webm` regardless of source — fine
// for web blobs, but iOS/Android upload AAC-in-MP4 and ElevenLabs had to
// guess the format and re-decode, hurting clone quality.
const ALLOWED_CLONE_MIME_TYPES: Record<string, { ext: string; ct: string }> = {
  "audio/webm": { ext: "webm", ct: "audio/webm" },
  "audio/mp4": { ext: "m4a", ct: "audio/mp4" },
  "audio/aac": { ext: "m4a", ct: "audio/aac" },
  "audio/mpeg": { ext: "mp3", ct: "audio/mpeg" },
  "audio/wav": { ext: "wav", ct: "audio/wav" },
  "audio/x-wav": { ext: "wav", ct: "audio/wav" },
};
const DEFAULT_CLONE_MIME = ALLOWED_CLONE_MIME_TYPES["audio/webm"];

/**
 * Cheap magic-byte sniff for the audio container formats we accept on
 * clone-voice. Not a strict format validator — its job is to reject
 * the obvious "I just uploaded a 7MB JPEG / random base64 string"
 * abuse case before we ship it to ElevenLabs and pay for the failed
 * voice-add. A sample that passes this check might still be invalid
 * audio (e.g. silent / clipped), but ElevenLabs will reject those
 * itself; we only care about catching payloads that aren't audio at
 * all.
 *
 * Returns true if `buf` starts with one of the known signatures we
 * see from web (WebM/Opus), iOS (AAC-in-MP4), Android (varied), and
 * server-side WAV/MP3 testing inputs.
 */
function looksLikeAudio(buf: Buffer): boolean {
  if (buf.length < 12) return false;
  // EBML / WebM / Matroska — primary web client format.
  if (
    buf[0] === 0x1a &&
    buf[1] === 0x45 &&
    buf[2] === 0xdf &&
    buf[3] === 0xa3
  ) return true;
  // RIFF .... WAVE
  if (
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WAVE"
  ) return true;
  // ISO base media file format (MP4 / M4A / AAC-in-MP4 — iOS recordings).
  // "ftyp" box signature at offset 4.
  if (buf.toString("ascii", 4, 8) === "ftyp") return true;
  // OGG (Vorbis / Opus container).
  if (buf.toString("ascii", 0, 4) === "OggS") return true;
  // FLAC.
  if (buf.toString("ascii", 0, 4) === "fLaC") return true;
  // ID3-tagged MP3.
  if (buf.toString("ascii", 0, 3) === "ID3") return true;
  // Bare MPEG audio frame: 0xFF Ex (sync word; second byte starts with 0xE).
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return true;
  return false;
}

router.post(
  "/clone-voice",
  // Route-local body parser with a higher limit to admit voice samples
  // (~30s of speech, base64-encoded, can comfortably exceed the
  // 256 KB global default). Mounted BEFORE auth so a 415-too-large
  // payload short-circuits without auth overhead.
  express.json({ limit: JSON_BODY_LIMIT_AUDIO_UPLOAD }),
  ipRateLimiter(RATE_LIMIT_CLONE_VOICE_PER_IP, "clone-voice"),
  requireAuth,
  // Per-user hour + day caps. Layered: hourly catches a tight loop;
  // daily catches a slow drip. Both are cheap (in-process Map lookups).
  userRateLimiter(RATE_LIMIT_CLONE_VOICE_PER_USER_HOUR, "clone-voice-hourly"),
  userRateLimiter(RATE_LIMIT_CLONE_VOICE_PER_USER_DAY, "clone-voice-daily"),
  async (req, res) => {
  const user = req.user!;
  const { name, description, audioBase64, meditationId, audioMimeType } =
    req.body ?? {};

  // Structured INFO log at request entry so we can correlate every
  // user-facing failure ("voice didn't save") to a specific request.
  // Includes the size of the upload so a missing/truncated body shows
  // up here before we even hit ElevenLabs (task-314).
  req.log.info(
    {
      userId: user.id,
      email: user.email,
      meditationId: meditationId ?? null,
      audioBase64Length:
        typeof audioBase64 === "string" ? audioBase64.length : 0,
      audioMimeType: audioMimeType ?? null,
      hadPriorVoice: !!user.customVoiceId,
    },
    "[clone-voice] start",
  );

  if (!audioBase64 || typeof audioBase64 !== "string") {
    req.log.warn(
      { userId: user.id, email: user.email },
      "[clone-voice] missing audioBase64",
    );
    res.status(400).json({ error: "audioBase64 is required" });
    return;
  }

  // Cheap pre-check on the base64 string length BEFORE we allocate a
  // potentially huge decoded buffer. The body parser already enforces
  // an upper bound on the JSON envelope; this is the per-field cap on
  // the audio specifically, applied before any decode work.
  if (audioBase64.length > MAX_CLONE_BASE64_LENGTH) {
    req.log.warn(
      {
        userId: user.id,
        email: user.email,
        base64Length: audioBase64.length,
        cap: MAX_CLONE_BASE64_LENGTH,
      },
      "[clone-voice] audioBase64 exceeds size cap",
    );
    res.status(413).json({
      error: "audio_too_large",
      message: "Voice sample is too large. Try a shorter recording.",
    });
    return;
  }

  if (meditationId) {
    const ids = await getActiveMeditationIdSet();
    if (!ids.has(meditationId)) {
      req.log.warn(
        { userId: user.id, email: user.email, meditationId },
        "[clone-voice] invalid meditationId",
      );
      res.status(400).json({ error: "Invalid meditationId" });
      return;
    }
  }

  // Resolve the upload's filename + content-type from the client-declared
  // mime. Unknown values fall back to the original `audio/webm` default
  // rather than rejecting the request — keeping the clone path forgiving
  // for older clients that don't yet send the header.
  const mime =
    typeof audioMimeType === "string" &&
    ALLOWED_CLONE_MIME_TYPES[audioMimeType.toLowerCase()]
      ? ALLOWED_CLONE_MIME_TYPES[audioMimeType.toLowerCase()]
      : DEFAULT_CLONE_MIME;

  // Re-recording a voice is FREE under the monthly-quota model
  // (Task #441): the user spends a slot only on /generate, never on
  // /clone-voice. Premium and free alike can re-record any time, and
  // the quota check happens when they next try to render audio.

  // Capture the previous voice id (if any) so we can clean it up at
  // ElevenLabs AFTER we've successfully persisted the new one (task-544).
  // Doing the cleanup post-success means a failed clone or DB write
  // never leaves the user without their previously-working voice.
  const previousVoiceId = user.customVoiceId;

  const voiceName = name || `voice_${user.id.slice(0, 8)}_${Date.now()}`;

  try {
    const boundary = "----FormBoundary" + Date.now().toString(36);
    const audioBuffer = Buffer.from(audioBase64, "base64");

    // Decoded-size cap. The base64 pre-check above is a fast string
    // bound; this is the authoritative byte-count check on the actual
    // audio buffer. Empty / near-empty buffers are also rejected as a
    // separate, clearer error (a base64 string of garbage characters
    // can decode to a tiny buffer that wouldn't trip the size cap).
    if (audioBuffer.length === 0) {
      req.log.warn(
        { userId: user.id, email: user.email },
        "[clone-voice] decoded audio buffer is empty",
      );
      res.status(400).json({
        error: "audio_empty",
        message: "We couldn't read your recording. Please try again.",
      });
      return;
    }
    if (audioBuffer.length > MAX_CLONE_AUDIO_BYTES) {
      req.log.warn(
        {
          userId: user.id,
          email: user.email,
          decodedBytes: audioBuffer.length,
          cap: MAX_CLONE_AUDIO_BYTES,
        },
        "[clone-voice] decoded audio exceeds byte cap",
      );
      res.status(413).json({
        error: "audio_too_large",
        message: "Voice sample is too large. Try a shorter recording.",
      });
      return;
    }
    // Magic-byte sniff to catch the obvious abuse vector of uploading
    // a non-audio payload (random bytes, image, archive) and burning
    // a paid voice-clone slot at ElevenLabs. Real voice samples from
    // every supported client format pass this check.
    if (!looksLikeAudio(audioBuffer)) {
      req.log.warn(
        {
          userId: user.id,
          email: user.email,
          decodedBytes: audioBuffer.length,
          firstBytesHex: audioBuffer.subarray(0, 12).toString("hex"),
          declaredMime: audioMimeType ?? null,
        },
        "[clone-voice] uploaded payload does not look like audio",
      );
      res.status(415).json({
        error: "invalid_audio",
        message:
          "We couldn't recognize that recording as audio. Please try again.",
      });
      return;
    }

    // Server-side duration cap (task-383). The byte-size cap above keeps
    // us from being asked to base64-decode a 50MB blob, but at typical
    // Opus/WebM bitrates 8MB is ~40 minutes of audio — far longer than
    // the ~30s ElevenLabs needs and a clear abuse signal. We probe the
    // actual decoded duration with `music-metadata` and reject anything
    // beyond MAX_CLONE_AUDIO_DURATION_SEC. Probing is best-effort: if
    // the decoder can't read the file we fall back to allowing it (the
    // magic-byte check above already proved it's audio-like) so we
    // don't break exotic-but-legitimate codecs the prober doesn't know.
    try {
      const meta = await parseAudioMetadataBuffer(audioBuffer);
      const durationSec = meta.format?.duration;
      if (typeof durationSec === "number" && Number.isFinite(durationSec)) {
        if (durationSec > MAX_CLONE_AUDIO_DURATION_SEC) {
          req.log.warn(
            {
              userId: user.id,
              email: user.email,
              durationSec,
              cap: MAX_CLONE_AUDIO_DURATION_SEC,
            },
            "[clone-voice] audio duration exceeds cap — refusing",
          );
          res.status(413).json({
            error: "audio_too_long",
            message:
              "Recording is too long. Please share a shorter sample (about 30 seconds is ideal).",
          });
          return;
        }
      }
    } catch (probeErr) {
      // Probe failure is non-fatal: log and continue. We still have the
      // byte-size cap and magic-byte check upstream.
      req.log.warn(
        {
          userId: user.id,
          err: probeErr instanceof Error ? probeErr.message : String(probeErr),
        },
        "[clone-voice] duration probe failed — continuing with size-cap only",
      );
    }

    const parts: Buffer[] = [];
    const nl = "\r\n";

    const addField = (fieldName: string, value: string) => {
      parts.push(
        Buffer.from(
          `--${boundary}${nl}Content-Disposition: form-data; name="${fieldName}"${nl}${nl}${value}${nl}`,
        ),
      );
    };

    addField("name", voiceName);
    if (description) addField("description", description);
    // Task #74: ask ElevenLabs to denoise the user's 30-second sample
    // before fitting the voice model. This is the single biggest source
    // of "grainy / swirly" timbre in cloned-voice output — any room hum,
    // fan noise, or mouth-click in the sample bakes itself into every
    // generation otherwise. The flag is documented as a string on the
    // multipart form (`"true"` / `"false"`).
    addField("remove_background_noise", "true");

    parts.push(
      Buffer.from(
        `--${boundary}${nl}Content-Disposition: form-data; name="files"; filename="voice_sample.${mime.ext}"${nl}Content-Type: ${mime.ct}${nl}${nl}`,
      ),
    );
    parts.push(audioBuffer);
    parts.push(Buffer.from(`${nl}--${boundary}--${nl}`));

    const body = Buffer.concat(parts);

    const response = await fetch(`${ELEVENLABS_BASE}/v1/voices/add`, {
      method: "POST",
      headers: {
        "xi-api-key": ELEVENLABS_API_KEY,
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
        "Content-Length": body.length.toString(),
      },
      body,
    });

    if (!response.ok) {
      const errText = await response.text();
      req.log.error(
        {
          userId: user.id,
          email: user.email,
          status: response.status,
          errText,
        },
        "[clone-voice] ElevenLabs voice add failed",
      );

      if (errText.includes("paid_plan_required") || errText.includes("can_not_use_instant_voice_cloning")) {
        res.status(402).json({
          error: "upgrade_required",
          message: "Voice cloning requires an ElevenLabs paid plan.",
        });
        return;
      }

      if (errText.includes("voice_limit_reached")) {
        res.status(402).json({
          error: "voice_limit_reached",
          message:
            "Voice limit reached on the server. Please contact support.",
        });
        return;
      }

      res.status(502).json({ error: "Voice cloning failed", details: errText });
      return;
    }

    const data = (await response.json()) as { voice_id?: string };
    if (!data.voice_id) {
      req.log.error(
        { userId: user.id, email: user.email },
        "[clone-voice] ElevenLabs returned no voice_id",
      );
      res.status(502).json({ error: "Voice cloning returned no id" });
      return;
    }

    const updates: Partial<typeof usersTable.$inferInsert> = {
      customVoiceId: data.voice_id,
      customVoiceName: voiceName,
      updatedAt: new Date(),
    };
    if (meditationId) updates.chosenMeditationId = meditationId;

    let updated: typeof usersTable.$inferSelect | undefined;
    try {
      const rows = await db
        .update(usersTable)
        .set(updates)
        .where(eq(usersTable.id, user.id))
        .returning();
      updated = rows[0];
    } catch (dbErr) {
      // The voice already lives in ElevenLabs at this point. Surface a
      // 500 so the client doesn't believe the clone "succeeded" when
      // we couldn't durably attach it to the user. Strict-durability
      // contract: a 2xx response from this endpoint guarantees both
      // (a) the voice is created at ElevenLabs AND (b) the user row
      // carries the new customVoiceId.
      req.log.error(
        {
          err: dbErr,
          userId: user.id,
          email: user.email,
          voiceId: data.voice_id,
        },
        "[clone-voice] persist failed AFTER ElevenLabs clone — refusing to claim success",
      );
      res.status(500).json({
        error: "persist_failed",
        message:
          "We cloned your voice but could not save it to your account. Please try again.",
      });
      return;
    }

    if (!updated || updated.customVoiceId !== data.voice_id) {
      req.log.error(
        {
          userId: user.id,
          email: user.email,
          voiceId: data.voice_id,
          updatedVoiceId: updated?.customVoiceId ?? null,
        },
        "[clone-voice] persist returned unexpected user row",
      );
      res.status(500).json({
        error: "persist_failed",
        message:
          "We cloned your voice but could not save it to your account. Please try again.",
      });
      return;
    }

    // Best-effort cleanup of the previous ElevenLabs voice (task-544).
    // We only get here once the new voice id is durably attached to the
    // user row, so deleting the prior voice cannot strand the user
    // without a working clone. Skip if there was no previous voice or
    // if (defensively) ElevenLabs returned the same id we already had.
    if (previousVoiceId && previousVoiceId !== updated.customVoiceId) {
      try {
        const delResp = await fetch(
          `${ELEVENLABS_BASE}/v1/voices/${previousVoiceId}`,
          {
            method: "DELETE",
            headers: { "xi-api-key": ELEVENLABS_API_KEY },
          },
        );
        if (!delResp.ok && delResp.status !== 404) {
          const delErrText = await delResp.text().catch(() => "");
          req.log.warn(
            {
              userId: user.id,
              previousVoiceId,
              status: delResp.status,
              errText: delErrText,
            },
            "[clone-voice] previous voice delete returned non-OK — orphan may remain",
          );
        }
      } catch (delErr) {
        // Best-effort: never roll back a successful clone because
        // cleanup of the prior voice failed. The orphan can be reaped
        // out-of-band if it persists.
        req.log.warn(
          { err: delErr, userId: user.id, previousVoiceId },
          "[clone-voice] previous voice delete error — orphan may remain",
        );
      }
    }

    req.log.info(
      {
        userId: user.id,
        email: user.email,
        voiceId: updated.customVoiceId,
        voiceName: updated.customVoiceName,
        chosenMeditationId: updated.chosenMeditationId,
        previousVoiceId: previousVoiceId ?? null,
      },
      "[clone-voice] success",
    );

    res.json({
      voice_id: updated.customVoiceId,
      voice_name: updated.customVoiceName,
      chosen_meditation_id: updated.chosenMeditationId,
    });
  } catch (err) {
    req.log.error(
      { err, userId: user.id, email: user.email },
      "[clone-voice] unexpected error",
    );
    res.status(500).json({ error: "Internal server error" });
  }
  },
);

/**
 * POST /api/meditations/preview-voice
 * ───────────────────────────────────
 * Render a short TTS sample in the user's freshly-cloned voice so the
 * post-record review-sample screen (Task #538) can play back what the
 * clone sounds like before the user commits to it.
 *
 * Authorization model: the supplied `voiceId` MUST equal the caller's
 * currently-stored `customVoiceId`. Because /clone-voice writes the
 * new voice id into the user row before returning, this is naturally
 * scoped to "the voice you just made (or already own)" and prevents
 * a malicious caller from previewing arbitrary voices on someone
 * else's ElevenLabs account.
 *
 * Sample text is fixed and short (~280 chars / ~12 sec) to keep
 * ElevenLabs spend bounded — the review screen caches the resulting
 * MP3 on-device, so even a user who taps Continue then comes back
 * only ever pays for one preview render per recording.
 */
const PREVIEW_VOICE_SAMPLE_TEXT =
  "Be still and know. Let your breath slow, and let these words settle gently in your heart. " +
  "This is the voice that will guide your meditations — calm, familiar, and entirely your own.";

router.post("/preview-voice", requireAuth, async (req, res) => {
  const user = req.user!;
  const { voiceId } = (req.body ?? {}) as { voiceId?: unknown };

  if (typeof voiceId !== "string" || voiceId.length === 0) {
    res.status(400).json({ error: "voiceId required" });
    return;
  }

  // Ownership gate. Because clone-voice persists the new voice id to
  // the user row before returning success, the review-sample screen
  // can only ever call this with a voice that belongs to the caller.
  if (!user.customVoiceId || user.customVoiceId !== voiceId) {
    req.log.warn(
      {
        userId: user.id,
        email: user.email,
        suppliedVoiceId: voiceId,
        currentVoiceId: user.customVoiceId,
      },
      "[preview-voice] voiceId does not match caller's customVoiceId",
    );
    res.status(403).json({ error: "voice_not_owned" });
    return;
  }

  const result = await ttsWithBitrateFallback(
    voiceId,
    PREVIEW_VOICE_SAMPLE_TEXT,
    // Match the custom-voice settings used for full meditation
    // renders (see /generate above) so the preview faithfully
    // represents what the saved voice will sound like in production.
    {
      stability: 0.75,
      similarity_boost: 0.9,
      style: 0,
      use_speaker_boost: false,
      speed: 0.9,
    },
    req.log,
  );

  if (!result.ok) {
    req.log.error(
      {
        userId: user.id,
        email: user.email,
        voiceId,
        status: result.status,
        errText: result.errText,
      },
      "[preview-voice] ElevenLabs TTS failed",
    );
    res.status(502).json({ error: "preview_failed", details: result.errText });
    return;
  }

  res.set("Content-Type", "audio/mpeg");
  res.set("Cache-Control", "no-store");
  res.send(result.bytes);
});

/**
 * DELETE /api/meditations/voice/:voiceId
 * ──────────────────────────────────────
 * Scoped variant of DELETE /voice (Task #538): only deletes the
 * caller's voice if the URL-supplied id matches their currently
 * stored `customVoiceId`. Used by the review-sample screen's
 * "Record Again" path to clean up the orphan ElevenLabs voice we
 * created in the post-record clone before sending the user back to
 * the recording UI.
 *
 * Idempotent in the same way as DELETE /voice — a 404 (voice id
 * mismatch) is the client's signal that a previous Record Again
 * already cleaned up; the caller swallows it.
 */
router.delete("/voice/:voiceId", requireAuth, async (req, res) => {
  const user = req.user!;
  const { voiceId } = req.params;

  if (!voiceId) {
    res.status(400).json({ error: "voiceId required" });
    return;
  }

  if (!user.customVoiceId || user.customVoiceId !== voiceId) {
    req.log.warn(
      {
        userId: user.id,
        email: user.email,
        suppliedVoiceId: voiceId,
        currentVoiceId: user.customVoiceId,
      },
      "[voice/:id delete] voiceId does not match caller's customVoiceId",
    );
    res.status(404).json({ error: "voice_not_found" });
    return;
  }

  try {
    await fetch(`${ELEVENLABS_BASE}/v1/voices/${voiceId}`, {
      method: "DELETE",
      headers: { "xi-api-key": ELEVENLABS_API_KEY },
    });
  } catch (err) {
    // Best-effort: if ElevenLabs is unreachable we still clear the
    // user row so the client can immediately try a new clone. The
    // orphan will be cleaned up out-of-band if it actually persists.
    req.log.warn(
      { err, userId: user.id, voiceId },
      "[voice/:id delete] ElevenLabs delete error — proceeding to clear user row",
    );
  }

  // Mirror DELETE /voice — clear chosenMeditationId too so a Record
  // Again from the free upgrade flow doesn't leave the user with a
  // stamped meditation but no voice to render it in.
  await db
    .update(usersTable)
    .set({
      customVoiceId: null,
      customVoiceName: null,
      chosenMeditationId: null,
      updatedAt: new Date(),
    })
    .where(eq(usersTable.id, user.id));

  req.log.info(
    { userId: user.id, email: user.email, voiceId },
    "[voice/:id delete] success",
  );
  res.json({ success: true });
});

// DELETE /api/meditations/voice — delete the authenticated user's cloned voice
router.delete("/voice", requireAuth, async (req, res) => {
  const user = req.user!;
  if (!user.customVoiceId) {
    res.json({ success: true });
    return;
  }
  try {
    await fetch(`${ELEVENLABS_BASE}/v1/voices/${user.customVoiceId}`, {
      method: "DELETE",
      headers: { "xi-api-key": ELEVENLABS_API_KEY },
    });
  } catch (err) {
    req.log.warn({ err }, "Voice delete (ElevenLabs) error");
  }

  // Clear durable cloud-stored audio + the matching disk cache. The audio
  // is rendered from this voice — without the voice it will never be
  // legitimately re-served. Best-effort: failures here are logged but
  // never block the user-facing voice deletion.
  try {
    await deleteAllUserAudioAssets(user.id, req.log);
  } catch (err) {
    req.log.warn({ err }, "Voice delete: object-storage purge failed");
  }
  try {
    deleteUserAudioCache(user.id);
  } catch (err) {
    req.log.warn({ err }, "Voice delete: disk cache purge failed");
  }

  await db
    .update(usersTable)
    .set({
      customVoiceId: null,
      customVoiceName: null,
      chosenMeditationId: null,
      updatedAt: new Date(),
    })
    .where(eq(usersTable.id, user.id));

  res.json({ success: true });
});

export default router;
