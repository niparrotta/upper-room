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
  apiFetchDefaultTimings,
  apiFetchUserAudio,
  apiFetchUserTimings,
  apiGenerateAudio,
  apiListUserAudio,
} from "@/services/api";
import {
  getBundledTimings,
  getBundledAudioUri,
  type DefaultVoice,
} from "@/services/bundledAudio";
import {
  isValidWordTimingsPayload,
  type WordTimingsPayload,
} from "@/services/wordTimings";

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

// ─── Read-along word timings — disk-cached + bundled-first (Task #537) ──

const WEB_TIMINGS_PREFIX = "romans_timings_";

const _memTimingsCache: Record<string, WordTimingsPayload> = {};

async function _nativeTimingsPath(cacheKey: string): Promise<string> {
  const dir = (FS.documentDirectory ?? "") + "romans_audio/";
  const info = await FS.getInfoAsync(dir);
  if (!info.exists) {
    await FS.makeDirectoryAsync(dir, { intermediates: true });
  }
  return dir + cacheKey + ".timings.json";
}

async function readSavedTimings(
  cacheKey: string,
): Promise<WordTimingsPayload | null> {
  if (_memTimingsCache[cacheKey]) return _memTimingsCache[cacheKey];
  if (Platform.OS === "web") {
    try {
      const stored = localStorage.getItem(WEB_TIMINGS_PREFIX + cacheKey);
      if (stored) {
        const parsed = JSON.parse(stored) as unknown;
        if (isValidWordTimingsPayload(parsed)) {
          _memTimingsCache[cacheKey] = parsed;
          return parsed;
        }
      }
    } catch {}
    return null;
  }
  try {
    const path = await _nativeTimingsPath(cacheKey);
    const info = await FS.getInfoAsync(path);
    if (!info.exists) return null;
    const text = await FS.readAsStringAsync(path);
    const parsed = JSON.parse(text) as unknown;
    if (isValidWordTimingsPayload(parsed)) {
      _memTimingsCache[cacheKey] = parsed;
      return parsed;
    }
  } catch {}
  return null;
}

async function saveTimings(
  cacheKey: string,
  payload: WordTimingsPayload,
): Promise<void> {
  _memTimingsCache[cacheKey] = payload;
  const json = JSON.stringify(payload);
  if (Platform.OS === "web") {
    try {
      localStorage.setItem(WEB_TIMINGS_PREFIX + cacheKey, json);
    } catch {}
    return;
  }
  try {
    const path = await _nativeTimingsPath(cacheKey);
    await FS.writeAsStringAsync(path, json);
  } catch (err) {
    console.warn(`[AudioGen] timings disk save failed for ${cacheKey}:`, err);
  }
}

/**
 * Resolve word-level timings for a default-voice render.
 *
 * Resolution order (mirrors `getDefaultVoiceUri`):
 *   1. In-memory cache (instant on repeat plays).
 *   2. Disk cache under the audio cache key + ".timings.json".
 *   3. Bundled JSON sibling shipped with the Expo bundle.
 *   4. Network: GET /api/meditations/:id/audio/:voice/timings.
 *
 * Returns `null` when every layer fails — the player falls back to the
 * proportional-by-character highlighter so playback never blocks on
 * the timings file being missing.
 */
export async function getDefaultVoiceTimings(
  meditationId: string,
  voice: DefaultVoice,
  textVersion: string,
  token: string | null,
): Promise<WordTimingsPayload | null> {
  const cacheKey = audioCacheKey(meditationId, voice, textVersion);
  const cached = await readSavedTimings(cacheKey);
  if (cached) return cached;

  const bundled = await getBundledTimings(meditationId, voice);
  if (bundled) {
    await saveTimings(cacheKey, bundled);
    return bundled;
  }

  if (!token) return null;
  const remote = await apiFetchDefaultTimings(token, meditationId, voice);
  if (remote) {
    await saveTimings(cacheKey, remote);
    return remote;
  }
  return null;
}

/**
 * Resolve word-level timings for a custom-voice render. There are no
 * bundled custom-voice timings (custom audio is per-user), so this
 * checks the disk cache first then falls back to the user-audio
 * endpoint. Same null contract as `getDefaultVoiceTimings`.
 */
export async function getCustomVoiceTimings(
  meditationId: string,
  customVoiceId: string,
  textVersion: string,
  token: string | null,
): Promise<WordTimingsPayload | null> {
  const cacheKey = audioCacheKey(
    meditationId,
    "custom",
    textVersion,
    customVoiceId,
  );
  const cached = await readSavedTimings(cacheKey);
  if (cached) return cached;

  if (!token) return null;
  const remote = await apiFetchUserTimings(token, meditationId);
  if (remote) {
    await saveTimings(cacheKey, remote);
    return remote;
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
//
// Task #486: ElevenLabs generation MUST only happen as the direct
// response to a user tap (record-voice + initial generate, the explicit
// per-meditation generate button, or the bulk "generate all" flow in
// Profile/Upgrade). To make this impossible to regress accidentally
// from a `useEffect`, AppState listener, sign-in handler, or other
// automatic trigger we require every caller to pass an explicit
// `{ trigger: "user-tap" }` opts object. A missing or wrong trigger
// throws in dev (so the bug is screaming-loud in code review and
// during QA) and is a no-op returning `null` in prod (so a regression
// shipped to production cannot quietly burn ElevenLabs credit).

export interface GenerateAudioRequest {
  /**
   * Acknowledgement that this call is the direct consequence of a
   * user tap. The literal string is intentional — a renamed enum
   * member would silently still typecheck, but a literal makes the
   * call site read like a contract at every grep hit.
   */
  trigger: "user-tap";
  /**
   * Optional bulk-run id (Task #441). When the same `runId` accompanies
   * every call inside one "regenerate all" sweep, the server coalesces
   * those N renders into a single monthly-quota slot. Singletons (e.g.
   * the explicit single-meditation generate callback) leave this
   * `undefined` so each call costs its own slot.
   */
  runId?: string | null;
}

/**
 * Runtime chokepoint enforcing the user-initiated contract. Lives
 * inside `generateAndSaveCustomAudio` itself so wrappers cannot bypass
 * it by importing the underlying `apiGenerateAudio` directly — every
 * client-side path to ElevenLabs flows through this function.
 */
function assertUserInitiated(request: GenerateAudioRequest | undefined): boolean {
  if (request && request.trigger === "user-tap") return true;
  const msg =
    "[AudioGen] BLOCKED: generateAndSaveCustomAudio called without " +
    "{ trigger: \"user-tap\" }. ElevenLabs generation is only allowed " +
    "from a direct user tap (record-voice / explicit generate / bulk " +
    "generate). See task-486.";
  if (typeof __DEV__ !== "undefined" && __DEV__) {
    throw new Error(msg);
  }
  console.warn(msg);
  return false;
}

export async function generateAndSaveCustomAudio(
  meditationId: string,
  customVoiceId: string,
  textVersion: string,
  token: string,
  request: GenerateAudioRequest,
): Promise<string | null> {
  if (!assertUserInitiated(request)) return null;
  const data = await apiGenerateAudio(token, meditationId, request.runId ?? null);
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

// ─── Local availability scan (for "X of Y in your voice on this device") ─

/**
 * Walk the local cache and return, for every meditation that has a
 * custom-voice render on this device, the voiceId the render is keyed
 * under. Prefers the user's CURRENT `customVoiceId` when multiple voice
 * versions exist for the same meditation, but otherwise falls back to
 * any prior voiceId so a re-recorded user's previously-paid renders
 * remain playable until the new voice catches up (task-246).
 *
 * Walks the platform-appropriate store directly (filesystem on native,
 * `localStorage` keys on web) so it sees files keyed under EVERY voice,
 * not just the current one.
 */
export async function scanLocalCustomAudio(
  currentCustomVoiceId: string | null,
  meditations: { id: string; text: string }[],
): Promise<Map<string, string>> {
  // Build expected (medId → textVersion) so we only count files whose
  // textVersion still matches the script the app currently ships. A
  // script edit is correctly a cache miss even if a file exists on disk.
  const expectedByMed = new Map<string, string>();
  for (const m of meditations) {
    expectedByMed.set(m.id, `${hashText(m.text)}_v${AUDIO_RENDER_VERSION}`);
  }

  // Per-meditation candidates: { voiceId, isCurrent }. We assemble the
  // full list first then pick a winner per meditation (current voice
  // beats any prior voice).
  const candidates = new Map<string, { voiceId: string; isCurrent: boolean }[]>();
  const recordCandidate = (medId: string, voiceId: string) => {
    if (!expectedByMed.has(medId)) return;
    if (voiceId === "female" || voiceId === "male") return;
    const list = candidates.get(medId) ?? [];
    list.push({ voiceId, isCurrent: voiceId === currentCustomVoiceId });
    candidates.set(medId, list);
  };

  if (Platform.OS === "web") {
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key || !key.startsWith(WEB_AUDIO_PREFIX)) continue;
        const cacheKey = key.slice(WEB_AUDIO_PREFIX.length);
        const parsed = parseCacheKey(cacheKey, expectedByMed);
        if (parsed) recordCandidate(parsed.medId, parsed.voiceId);
      }
    } catch {}
  } else {
    try {
      const dir = (FS.documentDirectory ?? "") + "romans_audio/";
      const info = await FS.getInfoAsync(dir);
      if (info.exists) {
        const files = await FS.readDirectoryAsync(dir);
        for (const file of files) {
          if (!file.endsWith(".mp3")) continue;
          const cacheKey = file.slice(0, -4);
          const parsed = parseCacheKey(cacheKey, expectedByMed);
          if (parsed) recordCandidate(parsed.medId, parsed.voiceId);
        }
      }
    } catch {}
  }

  const result = new Map<string, string>();
  for (const [medId, list] of candidates) {
    const current = list.find((c) => c.isCurrent);
    result.set(medId, (current ?? list[0]).voiceId);
  }
  return result;
}

/**
 * Parse a cache-key string into its `(medId, voiceId, textVersion)`
 * components, validating that the parsed `(medId, textVersion)` matches
 * an entry in `expectedByMed`. Returns `null` if the key is malformed
 * or doesn't correspond to a known/current meditation.
 *
 * Cache-key format: `<medId>_<voiceKey>_<hash>_v<N>` — the textVersion
 * is the last two underscore-separated parts. Meditation ids may
 * themselves contain hyphens but currently never underscores; we still
 * defensively reconstruct the medId by anchoring on the known
 * textVersion suffix so a future id with underscores wouldn't silently
 * misparse.
 */
function parseCacheKey(
  cacheKey: string,
  expectedByMed: Map<string, string>,
): { medId: string; voiceId: string; textVersion: string } | null {
  for (const [medId, expectedVersion] of expectedByMed) {
    const prefix = `${medId}_`;
    const suffix = `_${expectedVersion}`;
    if (!cacheKey.startsWith(prefix) || !cacheKey.endsWith(suffix)) continue;
    const voiceId = cacheKey.slice(prefix.length, cacheKey.length - suffix.length);
    if (!voiceId) continue;
    return { medId, voiceId, textVersion: expectedVersion };
  }
  return null;
}

/**
 * Backwards-compatible "X of Y in your voice on this device" snapshot.
 * Wraps `scanLocalCustomAudio` so callers keep the same shape; the count
 * now includes any meditation with ANY voice render — current or prior.
 */
export async function countAvailableCustomAudio(
  customVoiceId: string,
  meditations: { id: string; text: string }[],
): Promise<{ count: number; availableIds: string[]; voiceByMedId: Record<string, string> }> {
  const map = await scanLocalCustomAudio(customVoiceId, meditations);
  const availableIds = Array.from(map.keys());
  const voiceByMedId: Record<string, string> = {};
  for (const [medId, voiceId] of map) voiceByMedId[medId] = voiceId;
  return { count: availableIds.length, availableIds, voiceByMedId };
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
  /**
   * Every distinct voiceId observed across the eligible (matching text
   * hash) assets — i.e. the user's full voice library on the server.
   * Used by the caller to drive a `purgeOldCustomAudio` keep-set so a
   * re-recorded user's prior-voice renders are preserved (task-246).
   */
  voiceIds: string[];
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
    voiceIds: [],
  };
}

/**
 * Pull saved-on-server audio renders for the signed-in user down to this
 * device's local cache. This is the "new device sign-in" flow:
 *
 *   • Lists every render the API server has stored for this user.
 *   • Keeps assets matching each meditation's current text hash. Voice
 *     id is NOT a filter (task-246): a user who re-recorded their voice
 *     should still get their prior-voice renders pulled down — they
 *     paid ElevenLabs for those bytes, losing them is an unjustified
 *     re-bill.
 *   • Per (meditationId, voiceId) we keep the highest renderVersion,
 *     so a server-side `renderVersion` bump doesn't strand existing
 *     audio. Each surviving asset is saved under its OWN voiceId's
 *     cache slot — the resolver picks the best one (current voice
 *     first, then any prior voice).
 *   • Downloads via `GET /api/meditations/audio/:id` which serves
 *     whichever render the server has on file. Crucially this never
 *     spends an ElevenLabs credit.
 *
 * Errors are swallowed per-asset so one bad row doesn't poison the
 * whole rehydrate.
 *
 * Returns a structured summary so the caller (and logs) can see exactly
 * what happened.
 */
export interface RehydrateOptions {
  /**
   * Fired AFTER the server's asset list has been fetched and grouped
   * by (meditationId, voiceId), with the set of meditation IDs the
   * server has at least one eligible (matching text hash) custom
   * render for. Called BEFORE per-asset downloads start so the caller
   * can immediately treat those meditations as "expected custom" in
   * the playback resolver — even while the bytes are still being
   * pulled down. Always called (even with an empty set) on a
   * successful list call so the caller can clear stale state.
   */
  onAssetsListed?: (meditationIds: Set<string>) => void;
}

export async function rehydrateUserAudioFromServer(
  customVoiceId: string,
  token: string,
  meditations: { id: string; text: string }[],
  opts: RehydrateOptions = {},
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

  // Group by (meditationId, voiceId) — task-246 keeps prior-voice
  // renders so a re-recorded user keeps everything they paid for.
  // Within each group we still pick the highest renderVersion.
  type Eligible = (typeof assets)[number];
  const bestByGroup = new Map<string, Eligible>();
  const groupKey = (medId: string, voiceId: string) => `${medId}::${voiceId}`;
  for (const asset of assets) {
    const expectedHash = expectedHashByMed[asset.meditationId];
    if (!expectedHash) {
      summary.skippedUnknownMeditation++;
      continue;
    }
    if (asset.textHash !== expectedHash) {
      summary.skippedTextHashMismatch++;
      continue;
    }
    const key = groupKey(asset.meditationId, asset.voiceId);
    const prev = bestByGroup.get(key);
    if (!prev || asset.renderVersion > prev.renderVersion) {
      bestByGroup.set(key, asset);
    }
  }
  summary.eligible = bestByGroup.size;
  const voiceIdSet = new Set<string>();
  const eligibleMedIds = new Set<string>();
  for (const asset of bestByGroup.values()) {
    voiceIdSet.add(asset.voiceId);
    eligibleMedIds.add(asset.meditationId);
  }
  summary.voiceIds = Array.from(voiceIdSet);

  // Notify the caller of the server-confirmed inventory of meditations
  // BEFORE we start downloading bytes. This lets the playback resolver
  // know which meditations to expect a custom render for as early as
  // possible — important for the post-sign-in race where the user taps
  // play before the per-asset downloads finish.
  if (opts.onAssetsListed) {
    try {
      opts.onAssetsListed(eligibleMedIds);
    } catch (err) {
      console.warn("[AudioGen] onAssetsListed callback threw:", err);
    }
  }

  for (const asset of bestByGroup.values()) {
    // Save under the asset's OWN voiceId so the resolver can prefer the
    // current-voice render when present and fall back to a prior-voice
    // render otherwise. The textVersion still uses the CLIENT's current
    // render version — bumping it will properly invalidate via the
    // cache-miss path on next play.
    const expectedHash = expectedHashByMed[asset.meditationId];
    const textVersion = `${expectedHash}_v${AUDIO_RENDER_VERSION}`;
    const cacheKey = audioCacheKey(
      asset.meditationId,
      "custom",
      textVersion,
      asset.voiceId,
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
  // `customVoiceId` parameter retained for API stability and used as a
  // hint by callers that want to surface a "current voice" badge — it
  // is intentionally NOT used to filter the download set.
  void customVoiceId;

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
  opts: {
    maxAttempts?: number;
    baseDelayMs?: number;
    onAssetsListed?: RehydrateOptions["onAssetsListed"];
  } = {},
): Promise<RehydrateSummary> {
  const attempts = Math.max(1, opts.maxAttempts ?? 4);
  const baseDelayMs = Math.max(1, opts.baseDelayMs ?? 750);
  let last = emptyRehydrateSummary();
  for (let i = 0; i < attempts; i++) {
    last = await rehydrateUserAudioFromServer(
      customVoiceId,
      token,
      meditations,
      { onAssetsListed: opts.onAssetsListed },
    );
    if (!last.listFailed && last.fetchErrors === 0) return last;
    if (i < attempts - 1) {
      await new Promise((r) => setTimeout(r, baseDelayMs * Math.pow(2, i)));
    }
  }
  return last;
}

// ─── Stale custom-voice cache purge ───────────────────────────────────────

/**
 * Drop custom-voice files whose voiceId is NOT in `keepVoiceIds`.
 * Used to evict files belonging to other accounts after a sign-out
 * and sign-in as a different user.
 *
 * Crucially this NO LONGER deletes a re-recorded user's prior-voice
 * files (task-246) — the caller should pass every voiceId the current
 * user has paid for so those renders survive a re-record. Default
 * narrator files are never purged.
 *
 * Accepts `null` for backwards compatibility with callers that have
 * not yet adopted the new contract — in that case nothing extra is
 * preserved beyond the default narrators.
 */
export async function purgeOldCustomAudio(
  keepVoiceIds: ReadonlySet<string> | string | null,
): Promise<void> {
  const keep =
    keepVoiceIds instanceof Set
      ? keepVoiceIds
      : typeof keepVoiceIds === "string"
        ? new Set([keepVoiceIds])
        : new Set<string>();
  if (Platform.OS === "web") {
    try {
      const remove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key) continue;
        // Walk both audio AND timings prefixes — the cache-key portion
        // after the prefix is the same for both, so we evict them as a
        // pair (Task #537).
        let cacheKey: string | null = null;
        if (key.startsWith(WEB_AUDIO_PREFIX)) {
          cacheKey = key.slice(WEB_AUDIO_PREFIX.length);
        } else if (key.startsWith(WEB_TIMINGS_PREFIX)) {
          cacheKey = key.slice(WEB_TIMINGS_PREFIX.length);
        }
        if (!cacheKey) continue;
        const parts = cacheKey.split("_");
        const voiceSlot = parts[1];
        if (
          voiceSlot &&
          voiceSlot !== "female" &&
          voiceSlot !== "male" &&
          !keep.has(voiceSlot)
        ) {
          remove.push(key);
        }
      }
      for (const k of remove) {
        localStorage.removeItem(k);
        if (k.startsWith(WEB_AUDIO_PREFIX)) {
          delete _memCache[k.slice(WEB_AUDIO_PREFIX.length)];
        } else if (k.startsWith(WEB_TIMINGS_PREFIX)) {
          delete _memTimingsCache[k.slice(WEB_TIMINGS_PREFIX.length)];
        }
      }
    } catch {}
  } else {
    try {
      const dir = (FS.documentDirectory ?? "") + "romans_audio/";
      const info = await FS.getInfoAsync(dir);
      if (!info.exists) return;
      const files = await FS.readDirectoryAsync(dir);
      for (const file of files) {
        // Strip whichever known suffix is present — `.mp3` for the
        // rendered audio or `.timings.json` for the read-along sibling
        // (Task #537). The cache-key portion of both file types is the
        // same, so we evict them in lockstep.
        let cacheKey: string | null = null;
        if (file.endsWith(".timings.json")) {
          cacheKey = file.slice(0, -".timings.json".length);
        } else if (file.endsWith(".mp3")) {
          cacheKey = file.slice(0, -4);
        }
        if (!cacheKey) continue;
        const parts = cacheKey.split("_");
        const voiceSlot = parts[1];
        if (
          voiceSlot &&
          voiceSlot !== "female" &&
          voiceSlot !== "male" &&
          !keep.has(voiceSlot)
        ) {
          await FS.deleteAsync(dir + file, { idempotent: true });
          if (file.endsWith(".timings.json")) {
            delete _memTimingsCache[cacheKey];
          } else {
            delete _memCache[cacheKey];
          }
        }
      }
    } catch {}
  }
}

/**
 * Drop default-narrator (`female` / `male`) cache files whose key is
 * NOT in `keepKeys`. Used after a server-side meditation library sync
 * so renders for stale `textVersion`s — and renders for meditations
 * the owner has deleted altogether — get cleaned off the device
 * instead of accumulating forever. Custom-voice files are NEVER
 * touched here; they're the user's paid renders and have their own
 * lifecycle (see `purgeOldCustomAudio`).
 */
export async function pruneDefaultAudio(
  keepKeys: ReadonlySet<string>,
): Promise<void> {
  if (Platform.OS === "web") {
    try {
      const remove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key) continue;
        let cacheKey: string | null = null;
        if (key.startsWith(WEB_AUDIO_PREFIX)) {
          cacheKey = key.slice(WEB_AUDIO_PREFIX.length);
        } else if (key.startsWith(WEB_TIMINGS_PREFIX)) {
          cacheKey = key.slice(WEB_TIMINGS_PREFIX.length);
        }
        if (!cacheKey) continue;
        const parts = cacheKey.split("_");
        const voiceSlot = parts[1];
        if (
          (voiceSlot === "female" || voiceSlot === "male") &&
          !keepKeys.has(cacheKey)
        ) {
          remove.push(key);
        }
      }
      for (const k of remove) {
        localStorage.removeItem(k);
        if (k.startsWith(WEB_AUDIO_PREFIX)) {
          delete _memCache[k.slice(WEB_AUDIO_PREFIX.length)];
        } else if (k.startsWith(WEB_TIMINGS_PREFIX)) {
          delete _memTimingsCache[k.slice(WEB_TIMINGS_PREFIX.length)];
        }
      }
    } catch {}
  } else {
    try {
      const dir = (FS.documentDirectory ?? "") + "romans_audio/";
      const info = await FS.getInfoAsync(dir);
      if (!info.exists) return;
      const files = await FS.readDirectoryAsync(dir);
      for (const file of files) {
        let cacheKey: string | null = null;
        if (file.endsWith(".timings.json")) {
          cacheKey = file.slice(0, -".timings.json".length);
        } else if (file.endsWith(".mp3")) {
          cacheKey = file.slice(0, -4);
        }
        if (!cacheKey) continue;
        const parts = cacheKey.split("_");
        const voiceSlot = parts[1];
        if (
          (voiceSlot === "female" || voiceSlot === "male") &&
          !keepKeys.has(cacheKey)
        ) {
          await FS.deleteAsync(dir + file, { idempotent: true });
          if (file.endsWith(".timings.json")) {
            delete _memTimingsCache[cacheKey];
          } else {
            delete _memCache[cacheKey];
          }
        }
      }
    } catch {}
  }
}

/**
 * Wipe every cached meditation audio file on this device — both default
 * (`female`/`male`) renders and custom-voice renders. Used by the
 * "Delete account" flow (Task #377 / App Store 5.1.1(v) step 4) so the
 * user's downloaded audio doesn't survive on disk after their account
 * is gone. Best-effort: any FS error is swallowed because we still want
 * the rest of the deletion-cleanup chain to run.
 *
 * Web    → drop every `localStorage` key under `WEB_AUDIO_PREFIX`.
 * Native → recursively delete the `romans_audio/` directory.
 * Always → clear the in-memory `_memCache`.
 */
export async function wipeAllLocalAudio(): Promise<void> {
  if (Platform.OS === "web") {
    try {
      const remove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (
          key &&
          (key.startsWith(WEB_AUDIO_PREFIX) ||
            key.startsWith(WEB_TIMINGS_PREFIX))
        ) {
          remove.push(key);
        }
      }
      for (const k of remove) {
        try {
          localStorage.removeItem(k);
        } catch {}
      }
    } catch {}
  } else {
    try {
      const dir = (FS.documentDirectory ?? "") + "romans_audio/";
      const info = await FS.getInfoAsync(dir);
      if (info.exists) {
        await FS.deleteAsync(dir, { idempotent: true });
      }
    } catch {}
  }
  for (const k of Object.keys(_memCache)) {
    delete _memCache[k];
  }
  for (const k of Object.keys(_memTimingsCache)) {
    delete _memTimingsCache[k];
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
