import { Router } from "express";
import * as fs from "fs";
import * as path from "path";
import { db, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { requireAuth } from "../middlewares/requireAuth";
import {
  isMeditationLockedForUser,
  isPremiumUser,
  isUnlimitedEmail,
} from "../lib/access";
import {
  SERVER_AUDIO_CACHE_DIR,
  deleteUserAudioCache,
} from "../lib/audioCache";
import {
  deleteAllUserAudioAssets,
  downloadUserAudioAsset,
  findUserAudioAsset,
  findLatestUserAudioAssetForMeditation,
  findBestUserAudioAssetForMeditationAcrossVoices,
  listUserAudioAssets,
  persistUserAudioAsset,
  persistUserAudioAssetWithRetry,
} from "../lib/userAudioStore";
import {
  defaultAudioExists,
  downloadDefaultAudio,
  uploadDefaultAudio,
} from "../lib/defaultAudioStore";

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
const AUDIO_RENDER_VERSION = 3;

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
// Every meditation explicitly carries `isFree`, `isPremium`, and `isActive`
// flags so tier and availability are decided by data, not by hard-coded
// counts or list position. The four bundled meditations ship `isFree: true,
// isPremium: false`; the rest are premium (`isFree: false, isPremium: true`).
//
// To add a premium-only meditation later: append a new entry with
// `isFree: false, isPremium: true, isActive: true`. The visibility/lock
// helpers in lib/access.ts (and on the client) will then automatically:
//   - hide the new meditation from a free user's library reads,
//   - cause this route's POST /generate to reject a free user's attempt
//     to render audio for it (see the premium check below), and
//   - leave premium users / unlimited-email accounts fully unblocked.
//
// `isActive: false` soft-disables a meditation everywhere — it is filtered
// out of the exported `MEDITATIONS` view so listings, lookups, and the
// `MEDITATION_IDS` set all skip it without needing call-site changes.
//
// KEEP THIS ARRAY IN LOCKSTEP with `MEDITATIONS` in
// artifacts/romans-app/context/MeditationContext.tsx — id/title/scripture/
// text/category/order AND the isFree/isPremium/isActive flags must match.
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

export const ALL_MEDITATIONS: ServerMeditation[] = [
  {
    id: "peace",
    title: "Peace Guards My Mind",
    scripture: "Psalm 46:10",
    text: "I am still because I know God is with me. I am anxious for nothing. My Father provides everything I need. I lack nothing. And my heart rests in peace. I am still. I know God is with me.",
    category: "Peace",
    isFree: true,
    isPremium: false,
    isActive: true,
  },
  {
    id: "perfect-love",
    title: "Perfect Love Casts Out Fear",
    scripture: "1 John 4:18",
    text: "There is no fear in perfect love. because perfect love casts out all my fear. and I live fearless because I am in perfect love. free from torment and fear. There is no fear in perfect love because perfect love casts out all my fear.",
    category: "Anxiety",
    isFree: true,
    isPremium: false,
    isActive: true,
  },
  {
    id: "yesterday",
    title: "Yesterday Is Gone",
    scripture: "2 Peter 3:8",
    text: "One day with the Lord is as a thousand years. and a thousand years are as one day. so yesterday is gone. I forgive and forget. and I walk forward in peace. Yesterday is gone and I forgive and forget.",
    category: "Grief",
    isFree: true,
    isPremium: false,
    isActive: true,
  },
  {
    id: "strength",
    title: "Strength in Christ",
    scripture: "Philippians 4:13",
    text: "I have strength in Christ. because Jesus has suffered through every tribulation for me. conquered the darkness for me. and strengthens me from within. so I do not break. I do not quit. I have strength in Christ.",
    category: "Confidence",
    isFree: true,
    isPremium: false,
    isActive: true,
  },
  // ─── Premium library (paid) ────────────────────────────────────────────
  {
    id: "love-god-first",
    title: "Love God First",
    scripture: "Mark 12:30–31",
    text: "I love the Lord my God with all my heart. With all my understanding. With all my soul. With all my strength. From that love, I love my neighbor as myself.",
    category: "Confidence",
    isFree: false,
    isPremium: true,
    isActive: true,
  },
  {
    id: "gods-love-in-me",
    title: "God's Love in Me",
    scripture: "1 John 4:7",
    text: "God and I love all people. We accept everyone as they are. We have compassion for all. We do not judge anyone. God's love flows through me to all people.",
    category: "Peace",
    isFree: false,
    isPremium: true,
    isActive: true,
  },
  {
    id: "love-my-enemies",
    title: "Love My Enemies",
    scripture: "Matthew 5:44",
    text: "God and I love my enemies. I bless those who curse me. I do good to those who hate me. I pray for those who use me and persecute me.",
    category: "Grief",
    isFree: false,
    isPremium: true,
    isActive: true,
  },
  {
    id: "the-golden-rule",
    title: "The Golden Rule",
    scripture: "Matthew 7:12",
    text: "I treat others the way I want to be treated. I choose kindness. I choose respect. I choose brotherly love. I give what I would want to receive. I serve with humility. I do not seek status.",
    category: "Peace",
    isFree: false,
    isPremium: true,
    isActive: true,
  },
  {
    id: "i-forgive-everyone",
    title: "I Forgive Everyone",
    scripture: "Matthew 6:14–15",
    text: "I forgive all. I forgive everyone for everything. I release every offense. My heart becomes light and free. Compassion fills me completely. I forgive all. I let it go.",
    category: "Grief",
    isFree: false,
    isPremium: true,
    isActive: true,
  },
  {
    id: "i-am-slow-to-anger",
    title: "I Am Slow to Anger",
    scripture: "Proverbs 15:18",
    text: "I am slow to anger. I do not stir up strife. I choose peace. I respond with wisdom. Calmness guides my reactions. I am slow to anger. Peace leads me.",
    category: "Anxiety",
    isFree: false,
    isPremium: true,
    isActive: true,
  },
  {
    id: "love-is-of-god",
    title: "Love Is of God",
    scripture: "1 John 4:7",
    text: "God and I love all people because love is of God. Everyone who loves is born of God and knows God. Love flows naturally through me to all people.",
    category: "Peace",
    isFree: false,
    isPremium: true,
    isActive: true,
  },
  {
    id: "i-have-the-fruit-of-the-spirit",
    title: "I Have the Fruit of the Spirit",
    scripture: "Galatians 5:22–23",
    text: "The fruit of the Spirit lives in me. Love. Joy. Peace. Gentleness. Goodness. Faith. Humility. Self control. It shapes who I am from the inside out. The fruit of the Spirit lives in me.",
    category: "Confidence",
    isFree: false,
    isPremium: true,
    isActive: true,
  },
  {
    id: "delight-in-his-word",
    title: "Delight in His Word",
    scripture: "Psalm 1",
    text: "I delight in His Word. I am strong, like a tree planted by the river. I am full of His strength. I do not wither. Everything I do with Him succeeds.",
    category: "Confidence",
    isFree: false,
    isPremium: true,
    isActive: true,
  },
  {
    id: "i-am-humble",
    title: "I Am Humble",
    scripture: "1 Peter 5:7",
    text: "I humble myself before God. I give Him all my anxieties and fears. He lifts me up. He loves me.",
    category: "Anxiety",
    isFree: false,
    isPremium: true,
    isActive: true,
  },
  {
    id: "god-gives-me-strength-and-peace",
    title: "God Gives Me Strength and Peace",
    scripture: "Psalm 29:11",
    text: "God gives me strength. God gives me peace. I do not worry. I am safe with Him.",
    category: "Peace",
    isFree: false,
    isPremium: true,
    isActive: true,
  },
  {
    id: "jesus-is-my-helper",
    title: "Jesus Is My Helper",
    scripture: "Hebrews 13:6",
    text: "I am confident. Jesus is my helper. I will not be afraid. What can anyone do to me?",
    category: "Confidence",
    isFree: false,
    isPremium: true,
    isActive: true,
  },
  {
    id: "jesus-forgives-me",
    title: "Jesus Forgives Me",
    scripture: "Hebrews 4:15",
    text: "Jesus understands me. He knows my experience. He loves me. I confidently come to God. Through Jesus, I receive grace.",
    category: "Grief",
    isFree: false,
    isPremium: true,
    isActive: true,
  },
  {
    id: "my-fortress",
    title: "My Fortress",
    scripture: "Proverbs 14:26",
    text: "I worship God. He is my secure fortress. He is my refuge. He protects my family. He protects me always.",
    category: "Confidence",
    isFree: false,
    isPremium: true,
    isActive: true,
  },
  {
    id: "gods-gift-to-me",
    title: "God's Gift to Me",
    scripture: "2 Timothy 1:7",
    text: "God has given me His Spirit. I do not fear. I have power. I have courage. His Spirit lives in me.",
    category: "Confidence",
    isFree: false,
    isPremium: true,
    isActive: true,
  },
  {
    id: "i-follow-christ",
    title: "I Follow Christ",
    scripture: "Matthew 11:28",
    text: "I follow Christ. He gives me rest. I learn from Him. He is gentle. He is humble in heart. He gives my soul rest. He makes my path light.",
    category: "Peace",
    isFree: false,
    isPremium: true,
    isActive: true,
  },
  {
    id: "i-do-not-give-up",
    title: "I Do Not Give Up",
    scripture: "Galatians 6:9",
    text: "I do good to all. Even when I feel like giving up. I know Christ is with me. I will reap the harvest.",
    category: "Confidence",
    isFree: false,
    isPremium: true,
    isActive: true,
  },
  {
    id: "seek-first-the-kingdom",
    title: "Seek First the Kingdom",
    scripture: "Matthew 6:33",
    text: "I seek the kingdom of God and His righteousness. He gives me direction. He answers my questions. He calms my worries.",
    category: "Anxiety",
    isFree: false,
    isPremium: true,
    isActive: true,
  },
  {
    id: "poor-and-rich",
    title: "Poor and Rich",
    scripture: "Proverbs 15:17",
    text: "I am surrounded by love. It is better to have little and be full of love than to be rich and full of hate.",
    category: "Peace",
    isFree: false,
    isPremium: true,
    isActive: true,
  },
  {
    id: "i-live-in-harmony",
    title: "I Live in Harmony",
    scripture: "1 Peter 3:8",
    text: "I live in harmony. I am sympathetic. I am compassionate. I am humble. I repay evil with blessing. I am called to bless all people. I am called to inherit a blessing.",
    category: "Peace",
    isFree: false,
    isPremium: true,
    isActive: true,
  },
  {
    id: "i-answer-gently",
    title: "I Answer Gently",
    scripture: "Proverbs 15:18",
    text: "I answer gently. I do not respond harshly. I am kind to everyone. I do not stir up anger. I bring peace.",
    category: "Anxiety",
    isFree: false,
    isPremium: true,
    isActive: true,
  },
];

// Active meditations only — soft-disabled entries (`isActive: false`) are
// filtered out here so every read path (GET /, /generate lookup, /audio
// lookup, MEDITATION_IDS membership) automatically excludes them.
export const MEDITATIONS: ServerMeditation[] = ALL_MEDITATIONS.filter(
  (m) => m.isActive,
);

const MEDITATION_IDS = new Set(MEDITATIONS.map((m) => m.id));

// Free tier cap: a free user gets this many lifetime generations of
// their chosen meditation. Once `freeGenerationsUsed` hits this number
// the lock fires and they can no longer generate or re-clone their
// voice. Bumped from 1 → 2 so a user who hates their first render can
// re-record their voice and try once more before being asked to upgrade.
const FREE_GENERATIONS_LIFETIME_CAP = 2;

// Paid tier cap: hard ceiling on generations per calendar month for a
// premium subscriber. 25 meditations × 2 full-library runs = 50. Keeps
// the worst-case ElevenLabs spend per paying user bounded so the
// $6.99/mo subscription stays profitable.
const PAID_GENERATIONS_PER_MONTH_CAP = 50;

/** Calendar-month key in `YYYY-MM` UTC, used to bucket paid quota. */
function currentMonthKey(now: Date = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

// Free-tier lock: true once the user has burned every lifetime free
// credit. Allowlisted "unlimited" emails (e.g. the project owner) are
// NEVER locked, regardless of their stored counters — they can clone
// voices and generate audio as many times as they want.
function hasUsedFreeGeneration(user: {
  email: string;
  freeGenerationsUsed: number | null;
}): boolean {
  if (isUnlimitedEmail(user.email)) return false;
  return (user.freeGenerationsUsed ?? 0) >= FREE_GENERATIONS_LIFETIME_CAP;
}

const ALREADY_GENERATED_MESSAGE =
  "You've used your free generations. Upgrade to Premium to continue.";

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
 * the raw MP3 bytes on success. Throws with `{ status, errText }` on a
 * non-recoverable failure so callers can map it to a 502.
 *
 * Why the fallback exists: Task #74 bumps both paths to 192 kbps to remove
 * the audible "swirl" on sibilants, but ElevenLabs gates higher bitrates
 * by plan. We never want a perfectly-good generation to fail just because
 * the plan was downgraded — instead we silently retry at 128 and log it.
 */
export async function ttsWithBitrateFallback(
  voiceId: string,
  text: string,
  voice_settings: VoiceSettings,
  log: { warn: (...args: unknown[]) => void },
): Promise<{ ok: true; bytes: Buffer } | { ok: false; status: number; errText: string }> {
  for (const output_format of [TTS_OUTPUT_FORMAT_PREFERRED, TTS_OUTPUT_FORMAT_FALLBACK]) {
    const response = await fetch(
      `${ELEVENLABS_BASE}/v1/text-to-speech/${voiceId}`,
      {
        method: "POST",
        headers: {
          "xi-api-key": ELEVENLABS_API_KEY,
          "Content-Type": "application/json",
          Accept: "audio/mpeg",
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
      const buf = Buffer.from(await response.arrayBuffer());
      return { ok: true, bytes: buf };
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

// GET /api/meditations — list all meditations
router.get("/", (_req, res) => {
  res.json({ meditations: MEDITATIONS });
});

// POST /api/meditations/generate — generate TTS audio for a meditation (requires auth + user voice)
router.post("/generate", requireAuth, async (req, res) => {
  const user = req.user!;
  const { meditationId } = req.body ?? {};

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

  const meditation = MEDITATIONS.find((m) => m.id === meditationId);
  if (!meditation) {
    req.log.warn(
      { userId: user.id, email: user.email, meditationId },
      "[generate] unknown meditation id",
    );
    res.status(400).json({ error: "Meditation not found" });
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

  // Premium tier guard — runs BEFORE the free-tier one-and-done check so
  // a non-premium user trying to generate a premium meditation gets a
  // specific "this is premium" error instead of the more general
  // "already_generated" lock message. Free meditations fall through to
  // the existing free-tier rules below unchanged.
  if (await isMeditationLockedForUser(meditation, user)) {
    res.status(403).json({
      error: "premium_required",
      message: "This meditation is part of Premium.",
    });
    return;
  }

  // One-and-done lock: once a free user has had a successful generation,
  // no further generations are allowed — even for the same meditation.
  //
  // EXCEPTIONS (both for a locked user requesting their already-chosen
  // meditation only — never another one):
  //
  //   (a) "renderVersion bump" recovery — server bumped
  //       AUDIO_RENDER_VERSION since the user's last render, and the
  //       client sees a cache miss. We re-render under the new key.
  //       Detected by: at least one cloud row exists for this
  //       (user, voice, meditation, textHash) but not at the current
  //       renderVersion. Naturally one-shot per bump because the new
  //       persist immediately upserts the current-version row.
  //
  //   (b) "legacy seed" self-heal — task-236 case: a user generated
  //       audio before persist was reliable, so they are locked but
  //       have ZERO cloud rows for this meditation AND no disk hit
  //       (which would have backfilled at Layer 1 above). One safe
  //       re-render seeds the missing row. Naturally one-shot because
  //       the persist creates the row, so the next attempt would fall
  //       under (a) or just download from cloud directly.
  //
  // Neither exception advances `meditationGeneratedAt` (the lock), so a
  // user can never burn a second free credit through this path.

  // Per-user quota gates. We compute these here — AFTER the disk + cloud
  // cache layers above (which serve already-paid-for audio) but BEFORE
  // any check that could trigger a billable ElevenLabs render. Cache
  // hits never count against either cap; only fresh renders do.
  const isUnlimited = isUnlimitedEmail(user.email);
  const isPremium = await isPremiumUser(user);
  const monthKey = currentMonthKey();
  const paidCountThisMonth =
    user.paidGenerationsMonthKey === monthKey
      ? user.paidGenerationsCount ?? 0
      : 0;

  // Paid monthly cap. Premium users can regenerate any meditation any
  // number of times until they hit PAID_GENERATIONS_PER_MONTH_CAP for
  // the current calendar month, then they're blocked until the month
  // rolls over. Unlimited emails skip this entirely.
  if (
    !isUnlimited &&
    isPremium &&
    paidCountThisMonth >= PAID_GENERATIONS_PER_MONTH_CAP
  ) {
    req.log.info(
      {
        userId: user.id,
        email: user.email,
        monthKey,
        paidCountThisMonth,
        cap: PAID_GENERATIONS_PER_MONTH_CAP,
      },
      "[generate] paid monthly quota reached",
    );
    res.status(403).json({
      error: "monthly_quota_exceeded",
      message:
        "You've used all your generations this month. Your quota resets next month.",
    });
    return;
  }

  const isLocked = hasUsedFreeGeneration(user);
  if (isLocked && user.chosenMeditationId !== meditation.id) {
    res.status(403).json({
      error: "already_generated",
      message: ALREADY_GENERATED_MESSAGE,
    });
    return;
  }
  // Even when chosen-meditation matches, gate the broad re-render
  // exception on actually needing recovery — either a renderVersion
  // bump (cloud has older row) or the legacy-empty-cloud case. If the
  // current-version row already exists, the client should be
  // downloading via /api/meditations/audio/:meditationId, not
  // re-rendering. Refuse here so we never silently re-bill ElevenLabs
  // for audio the cloud already holds.
  if (isLocked && user.chosenMeditationId === meditation.id) {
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
    if (currentVersionRow) {
      // Exception doesn't apply — user already has the current-version
      // render in the cloud. Mobile should rehydrate, not regenerate.
      res.status(403).json({
        error: "already_generated",
        message: ALREADY_GENERATED_MESSAGE,
      });
      return;
    }
    if (anyVersionRow) {
      req.log.info(
        {
          userId: user.id,
          email: user.email,
          meditationId: meditation.id,
          existingRenderVersion: anyVersionRow.renderVersion,
          newRenderVersion: AUDIO_RENDER_VERSION,
        },
        "[generate] renderVersion-bump re-render for locked user",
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
        "[generate] legacy self-heal seed for locked user with no cloud row",
      );
    }
  }

  // Enforce that we only generate for the user's chosen meditation (free flow = 1 meditation).
  // Unlimited owners are exempt — they can generate any meditation, any number of times.
  if (
    !isUnlimitedEmail(user.email) &&
    user.chosenMeditationId &&
    user.chosenMeditationId !== meditation.id
  ) {
    res.status(403).json({
      error: "wrong_meditation",
      message: "Your free upgrade covers a different meditation.",
    });
    return;
  }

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
      res
        .status(502)
        .json({ error: "Voice generation failed", details: result.errText });
      return;
    }

    const audioBytes = result.bytes;

    // Cloud persistence is non-optional now: only after the bytes are
    // safely in object storage AND the asset row is upserted do we
    // mark this generation as billed against the user. If persist
    // fails after retries, we surface a 502 and leave the lock alone
    // so the user can simply tap again — they do not lose their one
    // free credit to a transient cloud blip.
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
        "[generate] persist failed after retries — refusing to advance lock",
      );
      res.status(502).json({
        error: "persist_failed",
        message:
          "We rendered your audio but could not save it. Please try again.",
      });
      return;
    }

    // Persist chosen meditation (if not yet set) AND advance the
    // appropriate quota counter. Runs ONLY after durable cloud
    // persistence succeeded so a transient persist failure never
    // burns a credit.
    //
    // Quota rules:
    //   - Unlimited emails: no counters touched.
    //   - Premium users: increment `paidGenerationsCount` and stamp
    //     `paidGenerationsMonthKey` to the current month. If the
    //     stored key is from a previous month, this resets the
    //     counter (we already bucketed the load via `paidCountThisMonth`
    //     above, which treated a stale key as 0).
    //   - Free users: increment `freeGenerationsUsed` only when the
    //     user is not yet locked. The "isLocked" exception path is
    //     reserved for self-heal re-renders (renderVersion bump or
    //     legacy seed) which must NOT consume another free credit.
    const now = new Date();
    const updates: Partial<typeof usersTable.$inferInsert> = {
      updatedAt: now,
    };
    if (isUnlimited) {
      // owner / unlimited bypass — no counters
    } else if (isPremium) {
      updates.paidGenerationsCount = paidCountThisMonth + 1;
      updates.paidGenerationsMonthKey = monthKey;
    } else if (!isLocked) {
      const newFreeCount = (user.freeGenerationsUsed ?? 0) + 1;
      updates.freeGenerationsUsed = newFreeCount;
      // Keep `meditationGeneratedAt` as a "last generated" stamp for
      // backward-compat with older clients / debugging — but the lock
      // itself is now driven by `freeGenerationsUsed`.
      updates.meditationGeneratedAt = now;
    }
    if (!user.chosenMeditationId) updates.chosenMeditationId = meditation.id;
    await db
      .update(usersTable)
      .set(updates)
      .where(eq(usersTable.id, user.id));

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
        lockAdvanced: !isLocked,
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
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/meditations/:id/audio/:voiceType — serve server-cached default audio
router.get("/:id/audio/:voiceType", async (req, res) => {
  const { id, voiceType } = req.params;

  if (!["female", "male"].includes(voiceType)) {
    res.status(400).json({ error: "Invalid voiceType. Must be 'female' or 'male'." });
    return;
  }

  const meditation = MEDITATIONS.find((m) => m.id === id);
  if (!meditation) {
    res.status(404).json({ error: "Meditation not found" });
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

    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Content-Length", audioBytes.length);
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.send(audioBytes);
  } catch (err) {
    req.log.error({ err }, "Default audio generation error");
    res.status(500).json({ error: "Internal server error" });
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
    req.log.info(
      {
        userId: user.id,
        email: user.email,
        assetCount: rows.length,
      },
      "[audio] listUserAudioAssets",
    );
    res.json({
      assets: rows.map((row) => ({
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
router.get("/audio/:meditationId", requireAuth, async (req, res) => {
  const user = req.user!;
  const { meditationId } = req.params;

  const meditation = MEDITATIONS.find((m) => m.id === meditationId);
  if (!meditation) {
    res.status(404).json({ error: "Meditation not found" });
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

router.post("/clone-voice", requireAuth, async (req, res) => {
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

  if (!audioBase64) {
    req.log.warn(
      { userId: user.id, email: user.email },
      "[clone-voice] missing audioBase64",
    );
    res.status(400).json({ error: "audioBase64 is required" });
    return;
  }

  if (meditationId && !MEDITATION_IDS.has(meditationId)) {
    req.log.warn(
      { userId: user.id, email: user.email, meditationId },
      "[clone-voice] invalid meditationId",
    );
    res.status(400).json({ error: "Invalid meditationId" });
    return;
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

  // One-and-done lock applies to the clone endpoint too — otherwise a
  // FREE locked user could replace their voice and effectively
  // re-generate. Premium users (and unlimited-email accounts) are
  // exempt: they need to be able to record / re-record their voice
  // from the Profile tab without ever hitting this gate (Task #342).
  // `hasUsedFreeGeneration` already short-circuits to `false` for
  // unlimited emails, so the explicit `isPremium` check here covers
  // paying RC subscribers and promo-redeemed users who happened to
  // exhaust their free generations before upgrading.
  const isPremium = await isPremiumUser(user);
  if (!isPremium && hasUsedFreeGeneration(user)) {
    res.status(403).json({
      error: "already_generated",
      message: ALREADY_GENERATED_MESSAGE,
    });
    return;
  }

  // If user already has a voice, delete it first so we don't pile up at ElevenLabs
  if (user.customVoiceId) {
    try {
      await fetch(`${ELEVENLABS_BASE}/v1/voices/${user.customVoiceId}`, {
        method: "DELETE",
        headers: { "xi-api-key": ELEVENLABS_API_KEY },
      });
    } catch (err) {
      req.log.warn({ err }, "Failed to delete previous voice");
    }
  }

  const voiceName = name || `voice_${user.id.slice(0, 8)}_${Date.now()}`;

  try {
    const boundary = "----FormBoundary" + Date.now().toString(36);
    const audioBuffer = Buffer.from(audioBase64, "base64");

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

    req.log.info(
      {
        userId: user.id,
        email: user.email,
        voiceId: updated.customVoiceId,
        voiceName: updated.customVoiceName,
        chosenMeditationId: updated.chosenMeditationId,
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
