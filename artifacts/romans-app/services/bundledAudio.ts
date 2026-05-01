/**
 * Bundled Default Audio
 * ─────────────────────
 * Default-voice audio for the four free meditations (one per launch
 * category — Identity / Peace / Anxiety / Healing) is shipped *inside*
 * the Expo bundle so a brand-new user can play the free four completely
 * offline, without ever hitting the network.
 *
 * Files live under `assets/audio/<meditationId>_<voiceType>.mp3` and are
 * referenced via static `require(...)` so Metro can bundle them.
 *
 * The eight MP3s here are the freshly-rendered narration for the new
 * master library (Task #404). They were produced by running
 * `pnpm --filter @workspace/api-server pregen-default-audio`, which
 * (re-)renders every active meditation through ElevenLabs and
 * writes the four FREE ones into this folder under their canonical
 * meditation ids. Re-running the script is a no-op once the cloud +
 * bundle copies are in place; bumping `AUDIO_RENDER_VERSION` or
 * editing a free meditation's text invalidates the relevant tuple
 * and it will re-render on the next script run.
 *
 * Missing files are tolerated — `Asset.fromModule(...).downloadAsync()`
 * is wrapped in a `.catch(() => {})` in `preloadBundledAudio`.
 */

import { Asset } from "expo-asset";
import { Platform } from "react-native";

import {
  isValidWordTimingsPayload,
  type WordTimingsPayload,
} from "@/services/wordTimings";

export type DefaultVoice = "female" | "male";

/**
 * The user's active narrator preference. `"original"` means "play the
 * user's own cloned voice when a cached render exists, otherwise fall
 * back to the stored DefaultVoice". The two-button picker (no custom
 * voice) only writes "female" / "male"; the three-button Profile picker
 * (with custom voice) can additionally write "original".
 */
export type VoicePreference = DefaultVoice | "original";

type BundleMap = Record<string, Record<DefaultVoice, number>>;

const BUNDLE: BundleMap = {
  // Each free meditation now ships with its own freshly-rendered MP3
  // (one per voice) named after the canonical meditation id. The text
  // and audio match exactly — the server fallback no longer has to
  // overwrite a placeholder on first online play.
  "he-will-not-leave-me": {
    female: require("@/assets/audio/he-will-not-leave-me_female.mp3"),
    male: require("@/assets/audio/he-will-not-leave-me_male.mp3"),
  },
  "peace-guards-my-mind": {
    female: require("@/assets/audio/peace-guards-my-mind_female.mp3"),
    male: require("@/assets/audio/peace-guards-my-mind_male.mp3"),
  },
  "perfect-love-casts-out-fear": {
    female: require("@/assets/audio/perfect-love-casts-out-fear_female.mp3"),
    male: require("@/assets/audio/perfect-love-casts-out-fear_male.mp3"),
  },
  "i-am-healed-and-whole": {
    female: require("@/assets/audio/i-am-healed-and-whole_female.mp3"),
    male: require("@/assets/audio/i-am-healed-and-whole_male.mp3"),
  },
};

export function getBundledAudioModule(
  meditationId: string,
  voice: DefaultVoice,
): number | null {
  return BUNDLE[meditationId]?.[voice] ?? null;
}

// ─── Bundled read-along timings (Task #537) ──────────────────────────────
//
// Each free meditation MAY ship a sibling `<id>_<voice>.timings.json`
// next to its MP3. The file is produced by the
// `pregenDefaultAudio` script alongside the MP3 (see
// `artifacts/api-server/src/scripts/pregenDefaultAudio.ts`) and copied
// into `assets/audio/`. Only entries that have a real JSON file
// committed are listed here — a missing entry is fine: the player
// gracefully falls back to fetching the timings JSON from the server
// and finally to the proportional-by-character highlighter when the
// fetch also fails (offline / 404 / not yet rendered).
//
// We deliberately do NOT add `require()` calls for files that don't
// exist on disk — Metro resolves these at bundle time and would fail
// the entire bundle build if the JSON is missing. Whoever runs
// pregen-default-audio is expected to commit the new JSON files AND
// add entries here in the same PR that ships them.
type BundleTimingsMap = Record<string, Partial<Record<DefaultVoice, number>>>;

const BUNDLE_TIMINGS: BundleTimingsMap = {
  // No bundled timings yet for the four free meditations — the JSON
  // siblings will be added in a follow-up release once the next
  // pregen-default-audio run has committed them. Until then the
  // player fetches the same JSON from the server on first play and
  // caches it to disk for instant replay.
};

export function getBundledTimingsModule(
  meditationId: string,
  voice: DefaultVoice,
): number | null {
  return BUNDLE_TIMINGS[meditationId]?.[voice] ?? null;
}

/**
 * Resolve the bundled read-along timings for `(meditationId, voice)`,
 * if a JSON sibling was shipped with the app bundle. Returns `null`
 * when no entry exists or the asset failed to load — the caller is
 * expected to fall back to the network endpoint in that case.
 */
export async function getBundledTimings(
  meditationId: string,
  voice: DefaultVoice,
): Promise<WordTimingsPayload | null> {
  const mod = getBundledTimingsModule(meditationId, voice);
  if (mod == null) return null;
  try {
    const asset = Asset.fromModule(mod);
    if (!asset.localUri && !asset.uri) {
      await asset.downloadAsync();
    }
    const uri = asset.localUri ?? asset.uri;
    if (!uri) return null;
    const res = await fetch(uri);
    if (!res.ok) return null;
    const body = (await res.json()) as unknown;
    return isValidWordTimingsPayload(body) ? body : null;
  } catch (err) {
    console.warn(
      `[BundledAudio] Failed to resolve timings ${meditationId}/${voice}:`,
      err,
    );
    return null;
  }
}

export async function getBundledAudioUri(
  meditationId: string,
  voice: DefaultVoice,
): Promise<string | null> {
  const mod = getBundledAudioModule(meditationId, voice);
  if (mod == null) return null;
  try {
    const asset = Asset.fromModule(mod);
    if (!asset.localUri && !asset.uri) {
      await asset.downloadAsync();
    }
    if (Platform.OS === "web") {
      return asset.uri ?? null;
    }
    return asset.localUri ?? asset.uri ?? null;
  } catch (err) {
    console.warn(
      `[BundledAudio] Failed to resolve ${meditationId}/${voice}:`,
      err,
    );
    return null;
  }
}

/**
 * Pre-warms all bundled audio so playback is instant on first tap.
 * Safe to call multiple times.
 */
export async function preloadBundledAudio(): Promise<void> {
  const tasks: Promise<unknown>[] = [];
  for (const id of Object.keys(BUNDLE)) {
    for (const v of ["female", "male"] as DefaultVoice[]) {
      const mod = getBundledAudioModule(id, v);
      if (mod != null) {
        tasks.push(
          Asset.fromModule(mod)
            .downloadAsync()
            .catch(() => {}),
        );
      }
    }
  }
  await Promise.all(tasks);
}
