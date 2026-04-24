/**
 * Audio Generation Service
 * ─────────────────────────
 * Pure, isolated module — no React, no UI, no playback.
 * Responsible only for generating, caching, and retrieving audio.
 *
 * Storage strategy:
 *   Web     → localStorage  (key: "romans_audio_<cacheKey>", value: data-URI)
 *   Native  → expo-file-system  (<documentDirectory>/romans_audio/<cacheKey>.mp3)
 *
 * Cache key format: "<meditationId>_<voiceKey>_<textVersion>"
 * where voiceKey is the ElevenLabs voiceId (custom) or "female"/"male" (default).
 */

import { Platform } from "react-native";

export type VoiceType = "female" | "male" | "custom";

const WEB_AUDIO_PREFIX = "romans_audio_";

export const _memCache: Record<string, string> = {};

// ─── Key helpers ───────────────────────────────────────────────────────────

export function hashText(text: string): string {
  let h = 0;
  for (let i = 0; i < text.length; i++) {
    h = (Math.imul(31, h) + text.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(16);
}

export function audioCacheKey(
  meditationId: string,
  voiceType: VoiceType,
  textVersion: string,
  customVoiceId?: string
): string {
  const voiceKey =
    voiceType === "custom" && customVoiceId ? customVoiceId : voiceType;
  return `${meditationId}_${voiceKey}_${textVersion}`;
}

// ─── Read / write cache ────────────────────────────────────────────────────

export async function getSavedAudio(cacheKey: string): Promise<string | null> {
  if (_memCache[cacheKey]) {
    console.log(`[AudioGen] Using saved audio (mem-cache): ${cacheKey}`);
    return _memCache[cacheKey];
  }

  if (Platform.OS !== "web") {
    const cached = await _nativeReadCached(cacheKey);
    if (cached) {
      _memCache[cacheKey] = cached;
      console.log(`[AudioGen] Using saved audio (file): ${cacheKey}`);
      return cached;
    }
  } else {
    try {
      const stored = localStorage.getItem(WEB_AUDIO_PREFIX + cacheKey);
      if (stored) {
        _memCache[cacheKey] = stored;
        console.log(`[AudioGen] Using saved audio (localStorage): ${cacheKey}`);
        return stored;
      }
    } catch {}
  }

  return null;
}

export async function saveGeneratedAudio(
  cacheKey: string,
  audioData: ArrayBuffer
): Promise<string> {
  const uint8Array = new Uint8Array(audioData);
  let binary = "";
  for (let i = 0; i < uint8Array.length; i++)
    binary += String.fromCharCode(uint8Array[i]);
  const base64 = btoa(binary);
  const dataUri = `data:audio/mpeg;base64,${base64}`;

  let uri = dataUri;

  if (Platform.OS !== "web") {
    try {
      uri = await _nativeSaveAudio(cacheKey, base64);
    } catch (err) {
      console.warn(`[AudioGen] Failed to save audio to disk, using in-memory URI: ${err}`);
      uri = dataUri;
    }
  } else {
    try {
      localStorage.setItem(WEB_AUDIO_PREFIX + cacheKey, dataUri);
    } catch {}
  }

  _memCache[cacheKey] = uri;
  return uri;
}

// ─── Retry helpers ─────────────────────────────────────────────────────────

const PERMANENT_ERROR_CODES = new Set([400, 401, 402, 403, 404, 422]);
const MAX_RETRIES = 3;

function _delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Wraps a fetch call with automatic retry and exponential backoff.
 * Permanent HTTP errors (400, 401, 402, 403, 404, 422) are returned
 * immediately without retrying. Network errors and server errors (5xx)
 * are retried up to maxRetries times with 1s → 2s → 4s backoff.
 *
 * Returns null only on network failure after all retries are exhausted.
 */
async function _fetchWithRetry(
  url: string,
  options: RequestInit,
  maxRetries: number,
  onRetry?: (attempt: number) => void
): Promise<Response | null> {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) {
      const backoffMs = Math.pow(2, attempt - 1) * 1000;
      console.log(
        `[AudioGen] Retry attempt ${attempt}/${maxRetries} in ${backoffMs}ms for ${url}`
      );
      onRetry?.(attempt);
      await _delay(backoffMs);
    }
    try {
      const response = await fetch(url, options);
      if (PERMANENT_ERROR_CODES.has(response.status)) {
        return response;
      }
      if (response.ok) {
        return response;
      }
      console.warn(
        `[AudioGen] Server error HTTP ${response.status} (attempt ${attempt + 1}/${maxRetries + 1})`
      );
      if (attempt === maxRetries) return response;
    } catch (err) {
      console.warn(
        `[AudioGen] Network error (attempt ${attempt + 1}/${maxRetries + 1}):`,
        err
      );
      if (attempt === maxRetries) return null;
    }
  }
  return null;
}

// ─── API call ──────────────────────────────────────────────────────────────

export async function generateAudioFromAPI(
  meditationId: string,
  voiceType: VoiceType,
  customVoiceId: string | undefined,
  baseUrl: string,
  onRetry?: (attempt: number) => void
): Promise<ArrayBuffer | null> {
  const voiceId =
    voiceType === "custom" && customVoiceId ? customVoiceId : undefined;
  const apiVoiceType = voiceType === "custom" ? "female" : voiceType;

  console.log(
    `[AudioGen] Generating missing audio via API: meditationId="${meditationId}" voice="${voiceId ?? apiVoiceType}"`
  );

  const response = await _fetchWithRetry(
    `${baseUrl}/api/meditations/generate`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        meditationId,
        voiceId,
        voiceType: apiVoiceType,
      }),
    },
    MAX_RETRIES,
    onRetry
  );

  if (!response) {
    console.error(
      `[AudioGen] Network error for "${meditationId}" after all retries`
    );
    return null;
  }

  if (!response.ok) {
    let errBody = "";
    try {
      errBody = await response.text();
    } catch {}
    console.error(
      `[AudioGen] API error for "${meditationId}": HTTP ${response.status} — ${errBody.slice(0, 200)}`
    );
    return null;
  }

  return response.arrayBuffer();
}

// ─── needsGeneration helper ────────────────────────────────────────────────

/**
 * Returns true if audio for this meditation+voice combo is NOT yet cached,
 * meaning a generation call would be required to play it.
 */
export async function needsGeneration(
  meditationId: string,
  voiceType: VoiceType,
  textVersion: string,
  customVoiceId?: string
): Promise<boolean> {
  const cacheKey = audioCacheKey(meditationId, voiceType, textVersion, customVoiceId);
  const saved = await getSavedAudio(cacheKey);
  return saved === null;
}

// ─── Main entry point: get playable URI (cache-first, generate if missing) ─

export async function getPlayableAudioForMeditation(
  meditationId: string,
  voiceType: VoiceType,
  textVersion: string,
  customVoiceId: string | undefined,
  baseUrl: string,
  defaultAudioUrl?: string,
  onRetry?: (attempt: number) => void
): Promise<{ uri: string | null; source: "cached" | "generated" | "failed" | "default" }> {
  const cacheKey = audioCacheKey(meditationId, voiceType, textVersion, customVoiceId);

  const saved = await getSavedAudio(cacheKey);
  if (saved) return { uri: saved, source: "cached" };

  // For default voices (non-custom), fetch from the server-cached GET endpoint.
  // The server generates via ElevenLabs once and caches to disk — the Expo client
  // never calls ElevenLabs directly for the default female/male voices.
  // The voice-specific URL is always constructed from baseUrl to prevent voiceType mismatch.
  // defaultAudioUrl (if provided) is used only when it is a genuine CDN URL (no /audio/ path segment).
  if (voiceType !== "custom") {
    const isBuiltinEndpoint = !defaultAudioUrl || defaultAudioUrl.includes("/api/meditations/");
    const serverUrl = isBuiltinEndpoint
      ? `${baseUrl}/api/meditations/${meditationId}/audio/${voiceType}`
      : defaultAudioUrl!;
    console.log(
      `[AudioGen] Fetching default audio from server: "${meditationId}" (${voiceType})`
    );
    const response = await _fetchWithRetry(serverUrl, {}, MAX_RETRIES, onRetry);
    if (response?.ok) {
      const data = await response.arrayBuffer();
      const uri = await saveGeneratedAudio(cacheKey, data);
      console.log(`[AudioGen] Audio saved: ${cacheKey}`);
      return { uri, source: "generated" };
    }
    console.warn(
      `[AudioGen] Server fetch failed for "${meditationId}": HTTP ${response?.status ?? "network error"} — falling back to generate`
    );
  }

  // Custom voice OR server fetch failed → direct generation via ElevenLabs
  console.log(`[AudioGen] Generating missing audio via API: meditationId="${meditationId}"`);
  const data = await generateAudioFromAPI(
    meditationId,
    voiceType,
    customVoiceId,
    baseUrl,
    onRetry
  );
  if (!data) return { uri: null, source: "failed" };

  const uri = await saveGeneratedAudio(cacheKey, data);
  console.log(`[AudioGen] Audio saved: ${cacheKey}`);
  return { uri, source: "generated" };
}

// ─── Playback-safe audio fetch (NEVER calls /generate) ────────────────────

/**
 * Returns a playable audio URI WITHOUT ever invoking the ElevenLabs
 * /generate endpoint. Used by the playback path so pressing play can
 * never trigger a custom-voice generation.
 *
 * Resolution order:
 *   1. Saved audio for the requested voice (mem-cache or disk).
 *   2. For default voices (female/male): server-cached default audio
 *      (GET /api/meditations/:id/audio/:voiceType — generated on the
 *      server once, then cached to disk; out of scope per the task).
 *   3. For custom voices with no saved audio: fall back to the female
 *      default voice (also via the server-cached endpoint).
 *
 * Returns the URI plus a source tag for logging:
 *   - "saved"   — found cached audio for the requested voice
 *   - "default" — used the default server-cached audio
 *   - "failed"  — could not obtain any audio
 */
export async function getPlaybackAudioForMeditation(
  meditationId: string,
  voiceType: VoiceType,
  textVersion: string,
  customVoiceId: string | undefined,
  baseUrl: string
): Promise<{ uri: string | null; source: "saved" | "default" | "failed" }> {
  // 1. Saved audio for the exact requested voice
  const cacheKey = audioCacheKey(meditationId, voiceType, textVersion, customVoiceId);
  const saved = await getSavedAudio(cacheKey);
  if (saved) return { uri: saved, source: "saved" };

  // 2. Default voice path — fetch server-cached default audio
  const fallbackVoice: "female" | "male" =
    voiceType === "male" ? "male" : "female";
  const fallbackKey = audioCacheKey(meditationId, fallbackVoice, textVersion);
  const savedFallback = await getSavedAudio(fallbackKey);
  if (savedFallback) return { uri: savedFallback, source: "default" };

  // Fetch default audio from the server-cached endpoint and persist locally.
  const url = `${baseUrl}/api/meditations/${meditationId}/audio/${fallbackVoice}`;
  try {
    const response = await _fetchWithRetry(url, {}, MAX_RETRIES);
    if (response?.ok) {
      const data = await response.arrayBuffer();
      const uri = await saveGeneratedAudio(fallbackKey, data);
      return { uri, source: "default" };
    }
  } catch (err) {
    console.warn(`[AudioGen] Default audio fetch failed for "${meditationId}":`, err);
  }

  return { uri: null, source: "failed" };
}

// ─── Batch generation ──────────────────────────────────────────────────────

export interface MeditationRef {
  id: string;
  text: string;
  title: string;
}

export async function generateMissingAudiosForUser(
  voiceType: VoiceType,
  customVoiceId: string,
  textVersions: Record<string, string>,
  meditations: MeditationRef[],
  baseUrl: string,
  onProgress: (current: number, total: number, title: string) => void
): Promise<void> {
  const freeMeditations = meditations;
  const total = freeMeditations.length;
  console.log(
    `[AudioGen] Queue started: generateMissingAudiosForUser — ${total} meditation(s), voice="${customVoiceId}"`
  );

  for (let i = 0; i < freeMeditations.length; i++) {
    const m = freeMeditations[i];
    const textVersion = textVersions[m.id] ?? hashText(m.text);
    const cacheKey = audioCacheKey(m.id, voiceType, textVersion, customVoiceId);

    onProgress(i + 1, total, m.title);

    const saved = await getSavedAudio(cacheKey);
    if (saved) {
      console.log(`[AudioGen] Using saved audio for batch: "${m.id}"`);
      continue;
    }

    try {
      const data = await generateAudioFromAPI(
        m.id,
        voiceType,
        customVoiceId,
        baseUrl
      );
      if (data) {
        await saveGeneratedAudio(cacheKey, data);
        console.log(`[AudioGen] Batch generated: "${m.id}"`);
      } else {
        console.warn(`[AudioGen] Batch generation failed for "${m.id}"`);
      }
    } catch (err) {
      console.warn(`[AudioGen] Batch generation error for "${m.id}":`, err);
    }
  }

  console.log(`[AudioGen] Queue complete: generateMissingAudiosForUser done`);
}

// ─── Stale cache purge ─────────────────────────────────────────────────────

/**
 * Removes cached audio files whose cache keys are NOT in `validCacheKeys`.
 * Returns the list of meditation IDs that had stale (purged) entries.
 */
export async function purgeStaleAudioCache(
  validCacheKeys: Set<string>
): Promise<string[]> {
  const staleIds: string[] = [];

  if (Platform.OS === "web") {
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key || !key.startsWith(WEB_AUDIO_PREFIX)) continue;
        const cacheKey = key.slice(WEB_AUDIO_PREFIX.length);
        if (!validCacheKeys.has(cacheKey)) {
          keysToRemove.push(key);
          const mid = cacheKey.split("_")[0];
          if (mid && !staleIds.includes(mid)) staleIds.push(mid);
        }
      }
      for (const key of keysToRemove) localStorage.removeItem(key);
      if (keysToRemove.length > 0) {
        console.log(
          `[AudioGen] Purged ${keysToRemove.length} stale cache entry(ies)`
        );
      }
    } catch {}
  } else {
    try {
      const FS = await import("expo-file-system/legacy");
      const dir = (FS.documentDirectory ?? "") + "romans_audio/";
      const info = await FS.getInfoAsync(dir);
      if (!info.exists) return staleIds;
      const files = await FS.readDirectoryAsync(dir);
      let removed = 0;
      for (const file of files) {
        if (!file.endsWith(".mp3")) continue;
        const cacheKey = file.slice(0, -4);
        if (!validCacheKeys.has(cacheKey)) {
          await FS.deleteAsync(dir + file, { idempotent: true });
          removed++;
          const mid = cacheKey.split("_")[0];
          if (mid && !staleIds.includes(mid)) staleIds.push(mid);
        }
      }
      if (removed > 0) {
        console.log(`[AudioGen] Purged ${removed} stale audio file(s)`);
      }
    } catch {}
  }

  return staleIds;
}

// ─── Native filesystem helpers ─────────────────────────────────────────────

async function _nativeAudioPath(cacheKey: string): Promise<string> {
  const FS = await import("expo-file-system/legacy");
  const dir = (FS.documentDirectory ?? "") + "romans_audio/";
  const info = await FS.getInfoAsync(dir);
  if (!info.exists) {
    await FS.makeDirectoryAsync(dir, { intermediates: true });
  }
  return dir + cacheKey + ".mp3";
}

async function _nativeReadCached(cacheKey: string): Promise<string | null> {
  try {
    const FS = await import("expo-file-system/legacy");
    const path = await _nativeAudioPath(cacheKey);
    const info = await FS.getInfoAsync(path);
    return info.exists ? path : null;
  } catch {
    return null;
  }
}

async function _nativeSaveAudio(cacheKey: string, base64: string): Promise<string> {
  const FS = await import("expo-file-system/legacy");
  const path = await _nativeAudioPath(cacheKey);
  await FS.writeAsStringAsync(path, base64, { encoding: FS.EncodingType.Base64 });
  return path;
}
