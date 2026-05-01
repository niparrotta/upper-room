/**
 * Pre-generate default-voice audio for the entire active library.
 * ───────────────────────────────────────────────────────────────
 * Walks every active meditation × both default voices (Sarah / Josh)
 * and ensures durable cloud-storage MP3s exist for each
 * (voiceType, meditationId, textHash) tuple. Tuples that already exist
 * in storage are skipped — re-running the script is a no-op when
 * nothing has changed.
 *
 * Additionally, for every meditation flagged `isFree` the script also
 * writes the rendered MP3 into the Expo bundle's `assets/audio/`
 * directory under `<meditationId>_<voiceType>.mp3` so the four free
 * meditations play instantly offline on a brand-new install (see
 * `artifacts/romans-app/services/bundledAudio.ts`). Bundle writes are
 * also idempotent — an existing file is left alone unless the cloud
 * cache miss forced a fresh render.
 *
 * Run AFTER:
 *   - a fresh deploy (the local disk cache `.audio_cache` is wiped)
 *   - any meditation text edit (the textHash changes)
 *   - bumping `AUDIO_RENDER_VERSION` in routes/meditations.ts
 *   - adding a new meditation to the seed list
 *
 * Cost: ~120 ElevenLabs calls on the very first run (60 meditations ×
 * 2 voices). Every subsequent run is free unless one of the events
 * above changes a tuple.
 *
 * Usage:
 *   pnpm --filter @workspace/api-server pregen-default-audio
 *
 * The script exits with code 0 on success and 1 if any render or
 * upload failed. Final summary line:
 *   `[pregen] generated=X skipped=Y failed=Z bundled=B total=N`
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_VOICES,
  meditationVersion,
  ttsWithBitrateFallback,
} from "../routes/meditations";
import { SEED_MEDITATIONS } from "../lib/meditationSeed";
import {
  defaultAudioExists,
  downloadDefaultAudio,
  downloadDefaultTimings,
  uploadDefaultAudio,
  uploadDefaultTimings,
  type DefaultVoiceType,
} from "../lib/defaultAudioStore";

const VOICES: DefaultVoiceType[] = ["female", "male"];

// Concurrency cap for ElevenLabs requests. Kept at 4 because the
// account's plan caps concurrent TTS calls at 5 — sitting at 4 leaves
// one slot of headroom so a queued upload completing slightly after
// its render doesn't push a sibling worker over the cap. A single
// render takes 5–15s, so rendering 120 cold-miss tuples at 4-wide
// concurrency lands around ~5 minutes of wall-clock.
const RENDER_CONCURRENCY = 4;

// On a 429 ("too many concurrent requests") the worker retries the
// tuple after a backoff. ElevenLabs returns 429 quickly, so a short
// initial backoff that doubles each attempt is enough to ride out
// the burst — five attempts caps the worst-case wait at ~30s for a
// single tuple.
const MAX_RETRIES_ON_429 = 5;
const INITIAL_BACKOFF_MS = 1500;

function isConcurrencyError(status: number, errText: string): boolean {
  if (status !== 429) return false;
  return errText.includes("concurrent") || errText.includes("rate_limit");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Path to the Expo bundle's audio assets folder. Resolved relative to
// the api-server package directory so it works whether the script is
// invoked via `pnpm --filter` (cwd is the package) or directly via
// the compiled `dist/scripts/pregenDefaultAudio.mjs` (cwd may vary).
//
// Overridable via `BUNDLED_AUDIO_DIR` env var so the smoke test can
// point it at a tmp directory and not stomp the real assets folder
// when its mocked download bytes would otherwise be written into the
// repo. In production this is unset and the resolved path is used.
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// In source: artifacts/api-server/src/scripts → ../../../romans-app/assets/audio
// In dist:   artifacts/api-server/dist/scripts → ../../../romans-app/assets/audio
const BUNDLED_AUDIO_DIR =
  process.env.BUNDLED_AUDIO_DIR ??
  path.resolve(
    __dirname,
    "..",
    "..",
    "..",
    "romans-app",
    "assets",
    "audio",
  );

type Outcome = "generated" | "skipped" | "failed";

interface Result {
  voiceType: DefaultVoiceType;
  meditationId: string;
  textHash: string;
  outcome: Outcome;
  reason?: string;
  bundled?: boolean;
}

const log = {
  info: (obj: unknown, msg?: string) => {
    if (msg) console.log(`[pregen] ${msg}`, obj);
    else console.log("[pregen]", obj);
  },
  warn: (obj: unknown, msg?: string) => {
    if (msg) console.warn(`[pregen] ${msg}`, obj);
    else console.warn("[pregen]", obj);
  },
  error: (obj: unknown, msg?: string) => {
    if (msg) console.error(`[pregen] ${msg}`, obj);
    else console.error("[pregen]", obj);
  },
};

function bundlePathFor(
  meditationId: string,
  voiceType: DefaultVoiceType,
): string {
  return path.join(BUNDLED_AUDIO_DIR, `${meditationId}_${voiceType}.mp3`);
}

// Read-along word-timings sibling for a bundled MP3 (Task #537).
// Lives next to the audio under `<id>_<voice>.timings.json` so the
// Expo app can require it via the same `BUNDLE` map without an extra
// network round-trip on first play of a free meditation.
function bundleTimingsPathFor(
  meditationId: string,
  voiceType: DefaultVoiceType,
): string {
  return path.join(
    BUNDLED_AUDIO_DIR,
    `${meditationId}_${voiceType}.timings.json`,
  );
}

/**
 * Render one (meditation × voice) tuple end-to-end:
 *   - cloud-existence check (skip if present)
 *   - ElevenLabs TTS render
 *   - cloud upload
 *   - for free meditations, write bytes into the Expo bundle assets dir
 *
 * Returns a structured Result so the caller can tally + log.
 */
async function processTuple(
  meditation: (typeof SEED_MEDITATIONS)[number],
  voiceType: DefaultVoiceType,
): Promise<Result> {
  const textHash = meditationVersion(meditation.text);
  const bundlePath = meditation.isFree
    ? bundlePathFor(meditation.id, voiceType)
    : null;
  const bundleTimingsPath = meditation.isFree
    ? bundleTimingsPathFor(meditation.id, voiceType)
    : null;
  const bundleNeeded = !!bundlePath && !fs.existsSync(bundlePath);
  // Timings sibling (Task #537) — also "needed" when missing from the
  // bundle for a free meditation, even if the MP3 is already there.
  // This handles the upgrade case: a free meditation already had its
  // bundled MP3 written by an earlier (pre-task-537) deploy, but no
  // timings file exists yet — re-running the script must rehydrate
  // the timings sibling without re-rendering the audio.
  const bundleTimingsNeeded =
    !!bundleTimingsPath && !fs.existsSync(bundleTimingsPath);

  // Skip if already in cloud storage AND (not free OR both bundle
  // siblings present).
  const existsInCloud = await defaultAudioExists({
    voiceType,
    meditationId: meditation.id,
    textHash,
    log,
  });

  if (existsInCloud && !bundleNeeded && !bundleTimingsNeeded) {
    log.info(
      { meditationId: meditation.id, voiceType, textHash },
      "skip — cloud hit (and bundle present if free)",
    );
    return {
      voiceType,
      meditationId: meditation.id,
      textHash,
      outcome: "skipped",
      reason: "already_in_cloud",
    };
  }

  // Need bytes — either from cloud (if it exists and we only need to
  // re-hydrate the bundle) or from a fresh ElevenLabs render.
  let bytes: Buffer | null = null;
  let timings: unknown | null = null;
  let didRender = false;

  if (existsInCloud) {
    bytes = await downloadDefaultAudio({
      voiceType,
      meditationId: meditation.id,
      textHash,
      log,
    });
    if (!bytes) {
      log.warn(
        { meditationId: meditation.id, voiceType },
        "cloud reported existence but download returned null — falling through to ElevenLabs",
      );
    } else {
      // The audio is already cloud-cached so we did NOT pay ElevenLabs
      // again — pull any prior-deploy timings sibling so we can still
      // hydrate the bundle. A `null` here just means a pre-task-537
      // render has no companion timings yet; the bundle write loop
      // below will simply skip the timings file in that case.
      timings = await downloadDefaultTimings({
        voiceType,
        meditationId: meditation.id,
        textHash,
        log,
      });
    }
  }

  if (!bytes) {
    const targetVoiceId = DEFAULT_VOICES[voiceType];

    // Retry the call on 429 concurrent-limit errors. The plan caps us
    // at 5 concurrent TTS calls and our worker pool sits at 4, but a
    // brief overlap between an upload finishing and a sibling worker
    // dispatching can momentarily push the in-flight count to 5+. The
    // retry hides those transient spikes from the caller — only a
    // genuinely sustained failure reaches the "failed" branch below.
    let tts: Awaited<ReturnType<typeof ttsWithBitrateFallback>> | null = null;
    for (let attempt = 0; attempt <= MAX_RETRIES_ON_429; attempt++) {
      tts = await ttsWithBitrateFallback(
        targetVoiceId,
        meditation.text,
        {
          stability: 0.65,
          similarity_boost: 0.9,
          style: 0.1,
          use_speaker_boost: true,
        },
        log,
      );
      if (tts.ok) break;
      if (
        attempt < MAX_RETRIES_ON_429 &&
        isConcurrencyError(tts.status, tts.errText)
      ) {
        const backoff = INITIAL_BACKOFF_MS * Math.pow(2, attempt);
        log.warn(
          {
            meditationId: meditation.id,
            voiceType,
            attempt: attempt + 1,
            backoff,
          },
          "429 concurrent-limit — backing off and retrying",
        );
        await sleep(backoff);
        continue;
      }
      break;
    }

    if (!tts || !tts.ok) {
      log.error(
        {
          meditationId: meditation.id,
          voiceType,
          status: tts?.status,
          errText: tts?.errText,
        },
        "tts failed",
      );
      return {
        voiceType,
        meditationId: meditation.id,
        textHash,
        outcome: "failed",
        reason: tts ? `tts_${tts.status}` : "tts_no_response",
      };
    }

    bytes = tts.bytes;
    timings = tts.timings;
    didRender = true;

    const uploaded = await uploadDefaultAudio({
      voiceType,
      meditationId: meditation.id,
      textHash,
      bytes,
      log,
    });

    if (!uploaded) {
      log.error(
        { meditationId: meditation.id, voiceType },
        "cloud upload failed",
      );
      return {
        voiceType,
        meditationId: meditation.id,
        textHash,
        outcome: "failed",
        reason: "upload_failed",
      };
    }

    // Read-along word timings (Task #537) — best-effort sibling
    // upload. A failure here MUST NOT flip the tuple to "failed":
    // the audio MP3 already uploaded successfully and the player
    // gracefully falls back to the proportional-split highlighter
    // when the timings file is absent.
    if (timings) {
      await uploadDefaultTimings({
        voiceType,
        meditationId: meditation.id,
        textHash,
        timings,
        log,
      });
    }
  }

  // Free meditations also get written into the Expo bundle so a brand-
  // new install can play offline. Best-effort: a write failure is logged
  // but does not flip the tuple to "failed" — cloud upload already
  // succeeded so the meditation will stream from the server.
  //
  // Write conditions:
  //   - `bundleNeeded` (file missing): always write — rehydrate the
  //     bundle so a fresh checkout has parity with cloud.
  //   - `didRender` (fresh ElevenLabs render): always write, even when
  //     the bundle file already exists. This is the "free meditation
  //     text changed" case — the textHash bumped, the cloud got a new
  //     tuple, and the on-disk bundle would otherwise still contain
  //     the OLD narration. Overwriting keeps the bundle in lockstep
  //     with the cloud version on the next deploy.
  let bundled = false;
  if (bundlePath && bytes && (bundleNeeded || didRender)) {
    try {
      fs.mkdirSync(path.dirname(bundlePath), { recursive: true });
      fs.writeFileSync(bundlePath, bytes);
      bundled = true;
      log.info(
        {
          meditationId: meditation.id,
          voiceType,
          bundlePath,
          reason: bundleNeeded ? "missing" : "rerender_overwrite",
        },
        "wrote bundled asset",
      );
    } catch (err) {
      log.warn(
        { err, meditationId: meditation.id, voiceType, bundlePath },
        "bundle write failed (cloud upload still ok)",
      );
    }
  }

  // Bundled timings sibling (Task #537) — written whenever we have
  // timings data AND either the audio bundle was just written or the
  // timings file is missing on disk. Best-effort: a failure here is
  // logged but never flips the tuple to "failed" — the player simply
  // falls back to proportional-split highlighting for that asset.
  if (
    bundleTimingsPath &&
    timings &&
    (bundled || bundleTimingsNeeded || didRender)
  ) {
    try {
      fs.mkdirSync(path.dirname(bundleTimingsPath), { recursive: true });
      fs.writeFileSync(
        bundleTimingsPath,
        JSON.stringify(timings),
        "utf8",
      );
      log.info(
        { meditationId: meditation.id, voiceType, bundleTimingsPath },
        "wrote bundled timings",
      );
    } catch (err) {
      log.warn(
        { err, meditationId: meditation.id, voiceType, bundleTimingsPath },
        "bundle timings write failed (audio still ok)",
      );
    }
  }

  if (didRender) {
    log.info(
      {
        meditationId: meditation.id,
        voiceType,
        textHash,
        bytes: bytes.length,
        bundled,
      },
      "generated + uploaded",
    );
    return {
      voiceType,
      meditationId: meditation.id,
      textHash,
      outcome: "generated",
      bundled,
    };
  }

  // Cloud already had it but we needed to re-hydrate the bundle.
  return {
    voiceType,
    meditationId: meditation.id,
    textHash,
    outcome: "skipped",
    reason: "rehydrated_bundle_only",
    bundled,
  };
}

/**
 * Pre-generate every default-voice render that is missing from cloud
 * storage (and re-hydrate any missing bundled-asset files for free
 * meditations). Exposed as a function so the smoke test can drive it
 * end-to-end without spawning a child process.
 */
export async function pregenDefaultAudio(): Promise<{
  generated: number;
  skipped: number;
  failed: number;
  bundled: number;
  results: Result[];
}> {
  // Read from the seed list rather than the live DB so a brand-new
  // deploy can pre-render audio immediately after the seeder runs;
  // since seed is the initial DB content, the two are identical until
  // an owner edits a meditation. After an owner edit the admin
  // /regenerate path is the right tool — this batch script remains
  // the deploy-time bootstrap for the original library.
  const meditations = SEED_MEDITATIONS.filter((m) => m.isActive);

  if (meditations.length === 0) {
    log.warn({}, "no active meditations found — nothing to do");
    return { generated: 0, skipped: 0, failed: 0, bundled: 0, results: [] };
  }

  log.info(
    {
      total: meditations.length,
      free: meditations.filter((m) => m.isFree).length,
      premium: meditations.filter((m) => m.isPremium).length,
      voices: VOICES,
      concurrency: RENDER_CONCURRENCY,
    },
    `pre-generating ${meditations.length * VOICES.length} default-voice renders`,
  );

  // Build the full work list, then drain it through a fixed-size
  // worker pool. Each worker pulls the next tuple until the queue is
  // empty — this gives us bounded concurrency without an extra dep.
  const queue: Array<{
    meditation: (typeof SEED_MEDITATIONS)[number];
    voiceType: DefaultVoiceType;
  }> = [];
  for (const m of meditations) {
    for (const v of VOICES) {
      queue.push({ meditation: m, voiceType: v });
    }
  }

  const results: Result[] = [];
  let cursor = 0;

  async function worker(): Promise<void> {
    while (true) {
      const idx = cursor++;
      if (idx >= queue.length) return;
      const { meditation, voiceType } = queue[idx];
      try {
        const r = await processTuple(meditation, voiceType);
        results.push(r);
      } catch (err) {
        log.error(
          { err, meditationId: meditation.id, voiceType },
          "unhandled error in worker",
        );
        results.push({
          voiceType,
          meditationId: meditation.id,
          textHash: meditationVersion(meditation.text),
          outcome: "failed",
          reason: "unhandled_error",
        });
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(RENDER_CONCURRENCY, queue.length) }, () =>
      worker(),
    ),
  );

  const generated = results.filter((r) => r.outcome === "generated").length;
  const skipped = results.filter((r) => r.outcome === "skipped").length;
  const failed = results.filter((r) => r.outcome === "failed").length;
  const bundled = results.filter((r) => r.bundled).length;

  return { generated, skipped, failed, bundled, results };
}

async function main(): Promise<void> {
  const apiKey =
    process.env.ELEVEN_API_KEY || process.env.ELEVENLABS_API_KEY || "";
  if (!apiKey) {
    log.error({}, "ELEVENLABS_API_KEY not set — aborting");
    process.exit(1);
  }
  if (!process.env.PRIVATE_OBJECT_DIR) {
    log.error({}, "PRIVATE_OBJECT_DIR not set — object storage missing");
    process.exit(1);
  }

  const { generated, skipped, failed, bundled, results } =
    await pregenDefaultAudio();

  console.log(
    `[pregen] generated=${generated} skipped=${skipped} failed=${failed} bundled=${bundled} total=${results.length}`,
  );

  process.exit(failed > 0 ? 1 : 0);
}

// Only run when invoked directly (not when imported by the smoke test).
const isDirectInvocation =
  process.argv[1] &&
  (process.argv[1].endsWith("pregenDefaultAudio.mjs") ||
    process.argv[1].endsWith("pregenDefaultAudio.js") ||
    process.argv[1].endsWith("pregenDefaultAudio.ts"));

if (isDirectInvocation) {
  main().catch((err) => {
    log.error({ err }, "unhandled error");
    process.exit(1);
  });
}
