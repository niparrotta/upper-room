/**
 * Server-side audio cache (custom voices and default-voice renders).
 * Lives on disk under <cwd>/.audio_cache and persists for the server
 * process lifetime — so a re-installed mobile client can re-fetch its
 * already-generated audio without re-billing ElevenLabs.
 */

import * as fs from "fs";
import * as path from "path";

export const SERVER_AUDIO_CACHE_DIR = path.join(
  process.cwd(),
  ".audio_cache",
);

try {
  if (!fs.existsSync(SERVER_AUDIO_CACHE_DIR)) {
    fs.mkdirSync(SERVER_AUDIO_CACHE_DIR, { recursive: true });
  }
} catch {
  // best-effort
}

/**
 * Delete every cached custom-voice render belonging to a single user.
 * Files are named `custom_<userId>_<voiceId>_<meditationId>_<textHash>.mp3`
 * (see `customAudioCachePath` in routes/meditations.ts).
 *
 * Returns the number of files deleted. Errors are swallowed — this is a
 * best-effort cleanup invoked from the test-account reset path.
 */
export function deleteUserAudioCache(userId: string): number {
  let deleted = 0;
  const prefix = `custom_${userId}_`;
  try {
    const entries = fs.readdirSync(SERVER_AUDIO_CACHE_DIR);
    for (const name of entries) {
      if (!name.startsWith(prefix)) continue;
      try {
        fs.unlinkSync(path.join(SERVER_AUDIO_CACHE_DIR, name));
        deleted += 1;
      } catch {
        // best-effort — ignore individual file failures
      }
    }
  } catch {
    // best-effort — directory may not exist yet
  }
  return deleted;
}
