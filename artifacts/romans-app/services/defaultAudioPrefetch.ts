/**
 * Default-voice audio prefetch
 * ────────────────────────────
 * On upgrade (or on app start for an already-premium user) the user
 * gains access to all 60 meditations. Without intervention each
 * meditation only downloads its default-voice MP3 the first time the
 * user taps it — meaning the user has to tap every single tile to
 * make the library fully offline.
 *
 * This module silently warms the on-device cache in the background
 * for every (active meditation, default voice) tuple, by hitting the
 * authenticated `GET /api/meditations/:id/audio/:voiceType` endpoint
 * and persisting the bytes via `saveGeneratedAudio` — the exact same
 * cache slot that `getDefaultVoiceUri` consults at playback time.
 *
 * Design notes:
 *   - Idempotent: skips any (medId, voice, textVersion) tuple already
 *     present on disk / localStorage. Safe to call repeatedly.
 *   - Throttled: bounded concurrency keeps the burst comfortably
 *     under the server's `RATE_LIMIT_DEFAULT_AUDIO_PER_USER` cap of
 *     60 req/min.
 *   - Polite: 429 responses trigger a 60s back-off, then resume.
 *   - Abortable: caller passes an `AbortSignal` and we stop cleanly
 *     on sign-out / app background / re-trigger.
 *   - Best-effort: every failure is swallowed — playback's own
 *     resolver will fall through to a fresh fetch the first time the
 *     user taps that meditation, so no functionality is lost.
 *   - Cost: zero ElevenLabs spend. The server route hits the cloud
 *     cache for all pre-rendered defaults.
 */

import { Platform } from "react-native";

import { BASE_URL } from "@/services/api";
import {
  audioCacheKey,
  getSavedAudio,
  meditationVersion,
  saveGeneratedAudio,
} from "@/services/audioGenerationService";
import type { DefaultVoice } from "@/services/bundledAudio";

const VOICES: DefaultVoice[] = ["female", "male"];

// Bounded concurrency — keep well below the 60 req/min server cap so a
// healthy device can sustain it indefinitely without ever tripping a
// 429. Two in flight at typical 200–800 ms cloud-cache latency keeps
// us at roughly 5–15 req/sec PEAK and ~30 req/min sustained.
const CONCURRENCY = 2;

// Server returns 429 when the per-user window is exceeded. Wait one
// full window before continuing. Cheaper than aborting the whole run.
const BACKOFF_MS = 60_000;

export interface DefaultAudioPrefetchTarget {
  /** Meditation id — must match the server library row. */
  id: string;
  /** Full meditation text — used to compute the versioned cache key. */
  text: string;
}

export interface PrefetchResult {
  attempted: number;
  alreadyCached: number;
  fetched: number;
  failed: number;
  aborted: boolean;
}

/**
 * Warm the on-device default-voice cache for every supplied
 * meditation × {female, male}. Resolves when every tuple has been
 * either confirmed-cached, fetched, or skipped (failure / abort).
 *
 * Only callable on native — web playback uses bundled MP3s for the
 * free meditations and a different storage layer; we don't ship a
 * web build today and a no-op is the safer default if we ever do.
 */
export async function prefetchAllDefaultAudio(args: {
  token: string;
  meditations: ReadonlyArray<DefaultAudioPrefetchTarget>;
  signal?: AbortSignal;
  /** Optional progress callback, fires after each tuple completes. */
  onProgress?: (done: number, total: number) => void;
}): Promise<PrefetchResult> {
  const { token, meditations, signal, onProgress } = args;
  const result: PrefetchResult = {
    attempted: 0,
    alreadyCached: 0,
    fetched: 0,
    failed: 0,
    aborted: false,
  };

  if (Platform.OS === "web") return result;
  if (!token || meditations.length === 0) return result;

  // Build the (medId, voice, textVersion, cacheKey) tuples. Skip
  // anything already present on disk so a re-trigger is essentially
  // free.
  type Tuple = {
    medId: string;
    voice: DefaultVoice;
    cacheKey: string;
  };
  const queue: Tuple[] = [];
  for (const med of meditations) {
    if (signal?.aborted) {
      result.aborted = true;
      return result;
    }
    const textVersion = meditationVersion(med.text);
    for (const voice of VOICES) {
      const cacheKey = audioCacheKey(med.id, voice, textVersion);
      const existing = await getSavedAudio(cacheKey).catch(() => null);
      if (existing) {
        result.alreadyCached += 1;
        continue;
      }
      queue.push({ medId: med.id, voice, cacheKey });
    }
  }

  const total = queue.length;
  let cursor = 0;
  let done = 0;

  const fetchOne = async (tuple: Tuple): Promise<void> => {
    if (signal?.aborted) return;
    result.attempted += 1;

    const url = `${BASE_URL}/api/meditations/${encodeURIComponent(tuple.medId)}/audio/${tuple.voice}`;
    let res: Response;
    try {
      res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal,
      });
    } catch {
      result.failed += 1;
      return;
    }

    if (res.status === 429) {
      // Back off, then push the tuple back on the queue for a single
      // retry. Don't loop forever — one retry is enough to weather a
      // burst from another tab; persistent 429s mean something else
      // is wrong and we'd rather give up than spin.
      await sleep(BACKOFF_MS, signal);
      if (signal?.aborted) return;
      try {
        res = await fetch(url, {
          headers: { Authorization: `Bearer ${token}` },
          signal,
        });
      } catch {
        result.failed += 1;
        return;
      }
    }

    if (!res.ok) {
      result.failed += 1;
      return;
    }

    try {
      const buf = await res.arrayBuffer();
      await saveGeneratedAudio(tuple.cacheKey, buf);
      result.fetched += 1;
    } catch {
      result.failed += 1;
    }
  };

  const worker = async (): Promise<void> => {
    while (!signal?.aborted) {
      const i = cursor;
      cursor += 1;
      if (i >= queue.length) return;
      await fetchOne(queue[i]);
      done += 1;
      onProgress?.(done, total);
    }
  };

  const workers: Promise<void>[] = [];
  for (let i = 0; i < Math.min(CONCURRENCY, queue.length); i++) {
    workers.push(worker());
  }
  await Promise.all(workers);

  if (signal?.aborted) result.aborted = true;
  return result;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      signal?.removeEventListener("abort", onAbort);
      resolve();
    };
    signal?.addEventListener("abort", onAbort);
  });
}
