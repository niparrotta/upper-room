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
 * NOTE: The `require(...)` paths still point at the previous launch's
 * MP3 filenames (`peace_*`, `perfect-love_*`, `yesterday_*`,
 * `strength_*`) because those binaries have not yet been re-cut for
 * the new master library — Task #404 will re-render them under the
 * new ids and swap the paths to `<new-id>_*.mp3`. Until then, the
 * new ids here mean playback briefly uses the old recordings; the
 * server fallback in `getDefaultVoiceUri` will replace them on first
 * network play with the freshly-rendered audio for the new text.
 * Missing files are tolerated — `Asset.fromModule(...).downloadAsync()`
 * is wrapped in a `.catch(() => {})` in `preloadBundledAudio`.
 */

import { Asset } from "expo-asset";
import { Platform } from "react-native";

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
  // Mapped 1:1 onto the four legacy launch MP3s — each new free
  // meditation gets a distinct legacy recording so no two new ids
  // share the same audio. The narration text is mismatched until
  // Task #404 re-cuts under the new ids; the server fallback still
  // streams the correct fresh render on first online play.
  "he-will-not-leave-me": {
    female: require("@/assets/audio/strength_female.mp3"),
    male: require("@/assets/audio/strength_male.mp3"),
  },
  "peace-guards-my-mind": {
    female: require("@/assets/audio/peace_female.mp3"),
    male: require("@/assets/audio/peace_male.mp3"),
  },
  "perfect-love-casts-out-fear": {
    female: require("@/assets/audio/perfect-love_female.mp3"),
    male: require("@/assets/audio/perfect-love_male.mp3"),
  },
  "i-am-healed-and-whole": {
    female: require("@/assets/audio/yesterday_female.mp3"),
    male: require("@/assets/audio/yesterday_male.mp3"),
  },
};

export function getBundledAudioModule(
  meditationId: string,
  voice: DefaultVoice,
): number | null {
  return BUNDLE[meditationId]?.[voice] ?? null;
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
