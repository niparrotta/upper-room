/**
 * Bundled Default Audio
 * ─────────────────────
 * Default-voice audio for all 4 meditations is shipped *inside* the Expo bundle
 * so a brand-new user can browse and play the entire library completely offline,
 * without ever hitting the network.
 *
 * Files live under `assets/audio/<meditationId>_<voiceType>.mp3` and are
 * referenced via static `require(...)` so Metro can bundle them.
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
  peace: {
    female: require("@/assets/audio/peace_female.mp3"),
    male: require("@/assets/audio/peace_male.mp3"),
  },
  "perfect-love": {
    female: require("@/assets/audio/perfect-love_female.mp3"),
    male: require("@/assets/audio/perfect-love_male.mp3"),
  },
  yesterday: {
    female: require("@/assets/audio/yesterday_female.mp3"),
    male: require("@/assets/audio/yesterday_male.mp3"),
  },
  strength: {
    female: require("@/assets/audio/strength_female.mp3"),
    male: require("@/assets/audio/strength_male.mp3"),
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
