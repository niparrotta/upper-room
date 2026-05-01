/**
 * Word timings — read-along sync data (Task #537).
 * ─────────────────────────────────────────────────
 * Client-side mirror of `lib/wordTimings.ts` in the API server. Kept in
 * lockstep with the server payload so the player can highlight one word
 * at a time in sync with the spoken audio.
 *
 * The server bakes one of these alongside every default-voice and
 * custom-voice render and exposes them via:
 *
 *   GET /api/meditations/:id/audio/:voiceType/timings   (default voices)
 *   GET /api/meditations/audio/:meditationId/timings     (custom voice)
 *
 * Both endpoints return 404 when the timings file is missing — the
 * player treats that as "no timings available" and falls back to the
 * legacy proportional-by-character highlighter so playback never
 * breaks just because the timings sibling failed to upload.
 */

export interface WordTiming {
  /** The word as it appears in the rendered text (no surrounding spaces). */
  text: string;
  /** Inclusive character offset in the rendered text. */
  charStart: number;
  /** Exclusive character offset in the rendered text. */
  charEnd: number;
  /** Spoken-time start in milliseconds. */
  startMs: number;
  /** Spoken-time end in milliseconds. */
  endMs: number;
}

export interface WordTimingsPayload {
  /** Schema version — bump when the shape changes incompatibly. */
  version: 1;
  /** Total spoken duration in milliseconds (max of all `endMs`). */
  totalMs: number;
  /** Words in spoken order with absolute time windows. */
  words: WordTiming[];
}

/**
 * Defensive runtime check for a wire-format timings payload. We never
 * trust the disk-cached / network-fetched JSON blindly because a
 * truncated download or a future schema bump would otherwise crash the
 * player. Returns `null` when the value is malformed or for an
 * unsupported schema version.
 */
export function isValidWordTimingsPayload(
  value: unknown,
): value is WordTimingsPayload {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<WordTimingsPayload>;
  if (v.version !== 1) return false;
  if (typeof v.totalMs !== "number" || !isFinite(v.totalMs)) return false;
  if (!Array.isArray(v.words) || v.words.length === 0) return false;
  for (const w of v.words) {
    if (!w || typeof w !== "object") return false;
    if (typeof w.text !== "string" || w.text.length === 0) return false;
    if (typeof w.startMs !== "number" || typeof w.endMs !== "number") {
      return false;
    }
  }
  return true;
}
