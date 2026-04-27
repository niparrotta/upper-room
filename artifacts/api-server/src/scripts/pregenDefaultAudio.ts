/**
 * Pre-generate premium default-voice audio.
 * ─────────────────────────────────────────
 * Walks every active premium meditation × both default voices
 * (Sarah / Josh) and ensures durable cloud-storage MP3s exist for each
 * (voiceType, meditationId, textHash) tuple. Tuples that already exist
 * in storage are skipped — re-running the script is a no-op when
 * nothing has changed.
 *
 * Run AFTER:
 *   - a fresh deploy (the local disk cache `.audio_cache` is wiped)
 *   - any premium meditation text edit (the textHash changes)
 *   - bumping `AUDIO_RENDER_VERSION` in routes/meditations.ts
 *
 * Cost: ~50 ElevenLabs calls on the very first run (25 premium
 * meditations × 2 voices). Every subsequent run is free unless one of
 * the events above changes a tuple.
 *
 * Usage:
 *   pnpm --filter @workspace/api-server pregen-default-audio
 *
 * The script exits with code 0 on success and 1 if any render or
 * upload failed. Final summary line:
 *   `[pregen] generated=X skipped=Y failed=Z total=N`
 */

import {
  DEFAULT_VOICES,
  meditationVersion,
  ttsWithBitrateFallback,
} from "../routes/meditations";
import { SEED_MEDITATIONS } from "../lib/meditationSeed";
import {
  defaultAudioExists,
  uploadDefaultAudio,
  type DefaultVoiceType,
} from "../lib/defaultAudioStore";

const VOICES: DefaultVoiceType[] = ["female", "male"];

type Outcome = "generated" | "skipped" | "failed";

interface Result {
  voiceType: DefaultVoiceType;
  meditationId: string;
  textHash: string;
  outcome: Outcome;
  reason?: string;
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

/**
 * Pre-generate every premium default-voice render that is missing from
 * cloud storage. Exposed as a function so the smoke test can drive it
 * end-to-end without spawning a child process.
 */
export async function pregenDefaultAudio(): Promise<{
  generated: number;
  skipped: number;
  failed: number;
  results: Result[];
}> {
  // Read from the seed list rather than the live DB so a brand-new
  // deploy can pre-render audio immediately after the seeder runs;
  // since seed is the initial DB content, the two are identical until
  // an owner edits a meditation. After an owner edit the admin
  // /regenerate path is the right tool — this batch script remains
  // the deploy-time bootstrap for the original library.
  const premium = SEED_MEDITATIONS.filter((m) => m.isActive && m.isPremium);

  if (premium.length === 0) {
    log.warn({}, "no active premium meditations found — nothing to do");
    return { generated: 0, skipped: 0, failed: 0, results: [] };
  }

  log.info(
    { premiumCount: premium.length, voices: VOICES },
    `pre-generating ${premium.length * VOICES.length} default-voice renders`,
  );

  const results: Result[] = [];

  for (const meditation of premium) {
    for (const voiceType of VOICES) {
      const textHash = meditationVersion(meditation.text);

      // Skip if already in cloud storage at this exact textHash.
      const exists = await defaultAudioExists({
        voiceType,
        meditationId: meditation.id,
        textHash,
        log,
      });
      if (exists) {
        results.push({
          voiceType,
          meditationId: meditation.id,
          textHash,
          outcome: "skipped",
          reason: "already_in_cloud",
        });
        log.info(
          { meditationId: meditation.id, voiceType, textHash },
          "skip — cloud hit",
        );
        continue;
      }

      const targetVoiceId = DEFAULT_VOICES[voiceType];
      const tts = await ttsWithBitrateFallback(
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

      if (!tts.ok) {
        results.push({
          voiceType,
          meditationId: meditation.id,
          textHash,
          outcome: "failed",
          reason: `tts_${tts.status}`,
        });
        log.error(
          {
            meditationId: meditation.id,
            voiceType,
            status: tts.status,
            errText: tts.errText,
          },
          "tts failed",
        );
        continue;
      }

      const uploaded = await uploadDefaultAudio({
        voiceType,
        meditationId: meditation.id,
        textHash,
        bytes: tts.bytes,
        log,
      });

      if (!uploaded) {
        results.push({
          voiceType,
          meditationId: meditation.id,
          textHash,
          outcome: "failed",
          reason: "upload_failed",
        });
        log.error(
          { meditationId: meditation.id, voiceType },
          "cloud upload failed",
        );
        continue;
      }

      results.push({
        voiceType,
        meditationId: meditation.id,
        textHash,
        outcome: "generated",
      });
      log.info(
        {
          meditationId: meditation.id,
          voiceType,
          textHash,
          bytes: tts.bytes.length,
        },
        "generated + uploaded",
      );
    }
  }

  const generated = results.filter((r) => r.outcome === "generated").length;
  const skipped = results.filter((r) => r.outcome === "skipped").length;
  const failed = results.filter((r) => r.outcome === "failed").length;

  return { generated, skipped, failed, results };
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

  const { generated, skipped, failed, results } = await pregenDefaultAudio();

  console.log(
    `[pregen] generated=${generated} skipped=${skipped} failed=${failed} total=${results.length}`,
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
