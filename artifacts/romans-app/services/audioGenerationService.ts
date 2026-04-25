/**
 * Audio Generation Service
 * ─────────────────────────
 * Pure, isolated module — no React, no UI, no playback.
 * Resolves a playable audio URI for a given meditation + voice combination.
 *
 * Resolution order:
 *   1. In-memory cache (instant replay)
 *   2. Custom voice → previously-saved generation on disk / localStorage
 *   3. Default voice → bundled MP3 shipped with the app (always offline)
 *   4. Custom voice with no saved file → call POST /api/meditations/generate
 *      (requires bearer token). Result is persisted for future plays.
 *
 * Storage:
 *   Web    → localStorage (key: "romans_audio_<cacheKey>", value: data-URI)
 *   Native → expo-file-system  (<documentDirectory>/romans_audio/<cacheKey>.mp3)
 *
 * Cache key format: "<meditationId>_<voiceKey>_<textVersion>"
 *   voiceKey = ElevenLabs voiceId (custom) or "female" / "male" (default)
 */

import * as FS from "expo-file-system/legacy";
import { Platform } from "react-native";

import {
  BASE_URL,
  apiFetchUserAudio,
  apiGenerateAudio,
  apiListUserAudio,
} from "@/services/api";
import {
  type DefaultVoice,
  getBundledAudioUri,
} from "@/services/bundledAudio";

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

// Audio render version — must stay in lockstep with `AUDIO_RENDER_VERSION`
// in the API server (see `artifacts/api-server/src/routes/meditations.ts`).
// Bumping this changes the cache key for every meditation, which forces the
// client to re-fetch (and the server to re-render) audio under the new key.
//
// History:
//   v1 — initial render (no `speed` param; ElevenLabs default cadence).
//   v2 — slower, calmer custom-voice pacing (Task #66).
//   v3 — audio quality cleanup (Task #74): voice clone now denoises the
//        sample, TTS output bumped to 192 kbps MP3 on both paths, and
//        custom-voice settings dropped `style` to 0 with
//        `use_speaker_boost` off. Bumping here invalidates every
//        on-device cached audio file so existing users automatically
//        pick up the cleaner re-renders on next play.
const AUDIO_RENDER_VERSION = 3;

/**
 * Versioned text hash used as the `textVersion` portion of every audio
 * cache key. Same input → same output as the server, so client and server
 * always agree on the cache key.
 */
export function meditationVersion(text: string): string {
  return `${hashText(text)}_v${AUDIO_RENDER_VERSION}`;
}

export function audioCacheKey(
  meditationId: string,
  voiceType: VoiceType,
  textVersion: string,
  customVoiceId?: string,
): string {
  const voiceKey =
    voiceType === "custom" && customVoiceId ? customVoiceId : voiceType;
  return `${meditationId}_${voiceKey}_${textVersion}`;
}

// ─── Saved-audio I/O ──────────────────────────────────────────────────────

export async function getSavedAudio(cacheKey: string): Promise<string | null> {
  if (_memCache[cacheKey]) return _memCache[cacheKey];

  if (Platform.OS !== "web") {
    const cached = await _nativeReadCached(cacheKey);
    if (cached) {
      _memCache[cacheKey] = cached;
      return cached;
    }
  } else {
    try {
      const stored = localStorage.getItem(WEB_AUDIO_PREFIX + cacheKey);
      if (stored) {
        _memCache[cacheKey] = stored;
        return stored;
      }
    } catch {}
  }
  return null;
}

export async function saveGeneratedAudio(
  cacheKey: string,
  audioData: ArrayBuffer,
): Promise<string> {
  const uint8 = new Uint8Array(audioData);
  let binary = "";
  for (let i = 0; i < uint8.length; i++) binary += String.fromCharCode(uint8[i]);
  const base64 = btoa(binary);
  const dataUri = `data:audio/mpeg;base64,${base64}`;

  let uri = dataUri;

  if (Platform.OS !== "web") {
    try {
      uri = await _nativeSaveAudio(cacheKey, base64);
    } catch (err) {
      console.warn(`[AudioGen] Disk save failed; using data-URI: ${err}`);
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

// ─── Default voice resolver (bundled-first, network as fallback) ──────────

export async function getDefaultVoiceUri(
  meditationId: string,
  voice: DefaultVoice,
  textVersion: string,
): Promise<string | null> {
  const cacheKey = audioCacheKey(meditationId, voice, textVersion);
  const saved = await getSavedAudio(cacheKey);
  if (saved) return saved;

  // Bundled MP3 — present for all 4 meditations × {female, male}.
  const bundled = await getBundledAudioUri(meditationId, voice);
  if (bundled) {
    _memCache[cacheKey] = bundled;
    return bundled;
  }

  // Network fallback (rare — only if asset bundling fails).
  try {
    const res = await fetch(
      `${BASE_URL}/api/meditations/${meditationId}/audio/${voice}`,
    );
    if (res.ok) {
      const data = await res.arrayBuffer();
      return saveGeneratedAudio(cacheKey, data);
    }
  } catch (err) {
    console.warn(
      `[AudioGen] Network fallback failed for ${meditationId}/${voice}:`,
      err,
    );
  }
  return null;
}

// ─── Custom voice resolver (saved-only — never auto-generates on play) ────

export async function getCustomVoiceUri(
  meditationId: string,
  customVoiceId: string,
  textVersion: string,
): Promise<string | null> {
  const cacheKey = audioCacheKey(meditationId, "custom", textVersion, customVoiceId);
  return getSavedAudio(cacheKey);
}

// ─── Custom voice generator (explicit, requires auth) ─────────────────────

export async function generateAndSaveCustomAudio(
  meditationId: string,
  customVoiceId: string,
  textVersion: string,
  token: string,
): Promise<string> {
  const data = await apiGenerateAudio(token, meditationId);
  const cacheKey = audioCacheKey(meditationId, "custom", textVersion, customVoiceId);
  return saveGeneratedAudio(cacheKey, data);
}

// ─── Server download (free — mirror of one rehydrate row) ─────────────────

/**
 * Pull the bytes for one already-rendered meditation down to local cache
 * via GET /api/meditations/audio/:id. Unlike `generateAndSaveCustomAudio`
 * this never bills ElevenLabs and never goes through the premium /
 * already-generated gate — it just streams a previously-paid-for file.
 *
 * Used by bulk-generate to skip ElevenLabs for any item the server
 * already has stored under the current (voiceId, textHash) tuple.
 */
export async function downloadAndSaveCustomAudio(
  meditationId: string,
  customVoiceId: string,
  textVersion: string,
  token: string,
): Promise<string> {
  const data = await apiFetchUserAudio(token, meditationId);
  const cacheKey = audioCacheKey(meditationId, "custom", textVersion, customVoiceId);
  return saveGeneratedAudio(cacheKey, data);
}

// ─── Server-side asset map ────────────────────────────────────────────────

/**
 * Set of meditation ids the server already has rendered + stored for the
 * signed-in user under the current `(customVoiceId, textHash, renderVersion)`
 * tuple. Bulk-generate uses this so it can `downloadAndSaveCustomAudio`
 * (free + bypasses the entitlement gate) instead of `generate` for any
 * meditation already on the server. Returns an empty set on error so the
 * caller falls back to the slower generate path safely.
 */
export async function listServerAudioForVoice(
  customVoiceId: string,
  token: string,
  meditations: { id: string; text: string }[],
): Promise<Set<string>> {
  let assets: Awaited<ReturnType<typeof apiListUserAudio>> = [];
  try {
    assets = await apiListUserAudio(token);
  } catch (err) {
    console.warn("[AudioGen] server asset list failed:", err);
    return new Set();
  }
  const expectedHashByMed: Record<string, string> = {};
  for (const m of meditations) expectedHashByMed[m.id] = hashText(m.text);

  const ids = new Set<string>();
  for (const asset of assets) {
    if (asset.voiceId !== customVoiceId) continue;
    if (asset.renderVersion !== AUDIO_RENDER_VERSION) continue;
    const expected = expectedHashByMed[asset.meditationId];
    if (!expected || asset.textHash !== expected) continue;
    ids.add(asset.meditationId);
  }
  return ids;
}

// ─── Local availability count (for "X of Y in your voice on this device") ─

/**
 * Count the meditations whose custom-voice render is already saved on
 * THIS device for the given voice. Walks the standard cache-key lookup
 * path so it stays in lockstep with the resolver / rehydrate logic.
 */
export async function countAvailableCustomAudio(
  customVoiceId: string,
  meditations: { id: string; text: string }[],
): Promise<{ count: number; availableIds: string[] }> {
  const availableIds: string[] = [];
  for (const m of meditations) {
    const textVersion = `${hashText(m.text)}_v${AUDIO_RENDER_VERSION}`;
    const cacheKey = audioCacheKey(m.id, "custom", textVersion, customVoiceId);
    const existing = await getSavedAudio(cacheKey).catch(() => null);
    if (existing) availableIds.push(m.id);
  }
  return { count: availableIds.length, availableIds };
}

// ─── Cloud rehydrate (free — pulls bytes saved on the server) ────────────

/** Per-call summary of what the rehydrate did, for logging + UI banner. */
export interface RehydrateSummary {
  /** Total assets returned by the server's list endpoint. */
  listed: number;
  /** Eligible (matching voice + text hash) after grouping by meditation. */
  eligible: number;
  /** Newly downloaded + saved to local cache this call. */
  downloaded: number;
  /** Already present locally — skipped. */
  skippedAlreadyCached: number;
  /** Skipped because the asset's voiceId did not match the user's voice. */
  skippedVoiceMismatch: number;
  /** Skipped because the meditation script changed (text hash mismatch). */
  skippedTextHashMismatch: number;
  /** Skipped because the meditation id is unknown to this client build. */
  skippedUnknownMeditation: number;
  /** Per-asset download attempts that threw. */
  fetchErrors: number;
  /** True iff the top-level list call itself failed. */
  listFailed: boolean;
}

function emptyRehydrateSummary(): RehydrateSummary {
  return {
    listed: 0,
    eligible: 0,
    downloaded: 0,
    skippedAlreadyCached: 0,
    skippedVoiceMismatch: 0,
    skippedTextHashMismatch: 0,
    skippedUnknownMeditation: 0,
    fetchErrors: 0,
    listFailed: false,
  };
}

/**
 * Pull saved-on-server audio renders for the signed-in user down to this
 * device's local cache. This is the "new device sign-in" flow:
 *
 *   • Lists every render the API server has stored for this user.
 *   • Keeps assets matching the user's current `customVoiceId` and
 *     each meditation's current text hash. Different `renderVersion`s
 *     are NO LONGER a hard skip — instead, the highest renderVersion
 *     per (meditationId) wins, so a user who was on an older version
 *     of the app does not lose existing renders just because the
 *     client bumped its compiled-in version.
 *   • Downloads + saves under the client's CURRENT cache key so the
 *     resolver finds the file. The next render-version bump will then
 *     properly re-trigger a re-render via the existing cache-miss
 *     flow on /generate.
 *
 * Crucially this never spends an ElevenLabs credit — the bytes were paid
 * for at original generation time. Errors are swallowed per-asset so one
 * bad row doesn't poison the whole rehydrate.
 *
 * Returns a structured summary so the caller (and logs) can see exactly
 * what happened.
 */
export async function rehydrateUserAudioFromServer(
  customVoiceId: string,
  token: string,
  meditations: { id: string; text: string }[],
): Promise<RehydrateSummary> {
  const summary = emptyRehydrateSummary();
  let assets: Awaited<ReturnType<typeof apiListUserAudio>> = [];
  try {
    assets = await apiListUserAudio(token);
  } catch (err) {
    console.warn("[AudioGen] rehydrate list failed:", err);
    summary.listFailed = true;
    return summary;
  }
  summary.listed = assets.length;

  // Build a quick "expected (meditationId → textHash)" map from the
  // currently-shipped meditation texts. The server stores the raw
  // textHash (no `_v` suffix) so we strip the suffix before comparing.
  const expectedHashByMed: Record<string, string> = {};
  for (const m of meditations) {
    expectedHashByMed[m.id] = hashText(m.text);
  }

  // First pass: filter for voice + text-hash match, then keep only the
  // highest renderVersion per meditationId. We group BEFORE downloading
  // so we never download two versions of the same meditation in one
  // rehydrate.
  type Eligible = (typeof assets)[number];
  const bestByMed = new Map<string, Eligible>();
  for (const asset of assets) {
    if (asset.voiceId !== customVoiceId) {
      summary.skippedVoiceMismatch++;
      continue;
    }
    const expectedHash = expectedHashByMed[asset.meditationId];
    if (!expectedHash) {
      summary.skippedUnknownMeditation++;
      continue;
    }
    if (asset.textHash !== expectedHash) {
      summary.skippedTextHashMismatch++;
      continue;
    }
    const prev = bestByMed.get(asset.meditationId);
    if (!prev || asset.renderVersion > prev.renderVersion) {
      bestByMed.set(asset.meditationId, asset);
    }
  }
  summary.eligible = bestByMed.size;

  for (const asset of bestByMed.values()) {
    // Save under the CLIENT's current cache key so the resolver finds
    // it without needing to know which renderVersion the cloud stored.
    // This trades strict per-version invalidation for "the user always
    // hears their previously-paid-for audio after sign-in" — the next
    // version bump still re-triggers a fresh render when the file is
    // missing under the new key.
    const expectedHash = expectedHashByMed[asset.meditationId];
    const textVersion = `${expectedHash}_v${AUDIO_RENDER_VERSION}`;
    const cacheKey = audioCacheKey(
      asset.meditationId,
      "custom",
      textVersion,
      customVoiceId,
    );

    const existing = await getSavedAudio(cacheKey).catch(() => null);
    if (existing) {
      summary.skippedAlreadyCached++;
      continue;
    }

    try {
      const bytes = await apiFetchUserAudio(token, asset.meditationId);
      await saveGeneratedAudio(cacheKey, bytes);
      summary.downloaded++;
    } catch (err) {
      summary.fetchErrors++;
      console.warn(
        `[AudioGen] rehydrate fetch failed for ${asset.meditationId}:`,
        err,
      );
    }
  }

  return summary;
}

/**
 * Run `rehydrateUserAudioFromServer` with a small capped retry budget so
 * a transient list failure or per-asset fetch error self-heals without
 * the user having to relaunch the app. Returns the summary of the LAST
 * attempt (or the first successful one) so callers can log a final
 * outcome and decide whether to surface a UI indicator.
 *
 * Retry policy: at most `maxAttempts` tries, exponential backoff
 * starting at `baseDelayMs`. We re-run when:
 *   • the top-level list call failed entirely; OR
 *   • at least one per-asset download threw.
 * A run with `listFailed = false` and `fetchErrors === 0` is considered
 * terminal — even if `downloaded === 0` (which is the steady-state for
 * a user with nothing in the cloud or already fully cached locally).
 */
export async function rehydrateUserAudioFromServerWithRetry(
  customVoiceId: string,
  token: string,
  meditations: { id: string; text: string }[],
  opts: { maxAttempts?: number; baseDelayMs?: number } = {},
): Promise<RehydrateSummary> {
  const attempts = Math.max(1, opts.maxAttempts ?? 4);
  const baseDelayMs = Math.max(1, opts.baseDelayMs ?? 750);
  let last = emptyRehydrateSummary();
  for (let i = 0; i < attempts; i++) {
    last = await rehydrateUserAudioFromServer(
      customVoiceId,
      token,
      meditations,
    );
    if (!last.listFailed && last.fetchErrors === 0) return last;
    if (i < attempts - 1) {
      await new Promise((r) => setTimeout(r, baseDelayMs * Math.pow(2, i)));
    }
  }
  return last;
}

// ─── Stale custom-voice cache purge ───────────────────────────────────────

export async function purgeOldCustomAudio(
  validCustomVoiceId: string | null,
): Promise<void> {
  if (Platform.OS === "web") {
    try {
      const remove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key || !key.startsWith(WEB_AUDIO_PREFIX)) continue;
        const cacheKey = key.slice(WEB_AUDIO_PREFIX.length);
        const parts = cacheKey.split("_");
        const voiceSlot = parts[1];
        if (
          voiceSlot &&
          voiceSlot !== "female" &&
          voiceSlot !== "male" &&
          voiceSlot !== validCustomVoiceId
        ) {
          remove.push(key);
        }
      }
      for (const k of remove) {
        localStorage.removeItem(k);
        delete _memCache[k.slice(WEB_AUDIO_PREFIX.length)];
      }
    } catch {}
  } else {
    try {
      const dir = (FS.documentDirectory ?? "") + "romans_audio/";
      const info = await FS.getInfoAsync(dir);
      if (!info.exists) return;
      const files = await FS.readDirectoryAsync(dir);
      for (const file of files) {
        if (!file.endsWith(".mp3")) continue;
        const cacheKey = file.slice(0, -4);
        const parts = cacheKey.split("_");
        const voiceSlot = parts[1];
        if (
          voiceSlot &&
          voiceSlot !== "female" &&
          voiceSlot !== "male" &&
          voiceSlot !== validCustomVoiceId
        ) {
          await FS.deleteAsync(dir + file, { idempotent: true });
          delete _memCache[cacheKey];
        }
      }
    } catch {}
  }
}

// ─── Native filesystem helpers ────────────────────────────────────────────

async function _nativeAudioPath(cacheKey: string): Promise<string> {
  const dir = (FS.documentDirectory ?? "") + "romans_audio/";
  const info = await FS.getInfoAsync(dir);
  if (!info.exists) {
    await FS.makeDirectoryAsync(dir, { intermediates: true });
  }
  return dir + cacheKey + ".mp3";
}

async function _nativeReadCached(cacheKey: string): Promise<string | null> {
  try {
    const path = await _nativeAudioPath(cacheKey);
    const info = await FS.getInfoAsync(path);
    return info.exists ? path : null;
  } catch {
    return null;
  }
}

async function _nativeSaveAudio(cacheKey: string, base64: string): Promise<string> {
  const path = await _nativeAudioPath(cacheKey);
  await FS.writeAsStringAsync(path, base64, { encoding: FS.EncodingType.Base64 });
  return path;
}
