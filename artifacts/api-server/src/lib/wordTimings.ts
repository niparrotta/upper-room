/**
 * Word timings — per-word read-along sync data (Task #537).
 * ─────────────────────────────────────────────────────────
 * ElevenLabs' `/with-timestamps` endpoint returns per-character timing
 * for the rendered audio. We collapse that into per-word entries here so
 * the mobile player can highlight individual words in time with the
 * spoken audio (instead of the looser sentence-ratio approach).
 *
 * The wire shape is intentionally minimal: just the rendered text of
 * each word and its `[startMs, endMs]` window. The client zips the
 * timing list against the meditation's text positions when it needs
 * to render — keeping the server payload small and stable.
 */

export interface ElevenLabsAlignment {
  /** One entry per character, including spaces and punctuation. */
  characters: string[];
  /** Per-character start time in seconds. Same length as `characters`. */
  character_start_times_seconds: number[];
  /** Per-character end time in seconds. Same length as `characters`. */
  character_end_times_seconds: number[];
}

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
 * Convert an ElevenLabs character-level alignment into per-word timings.
 *
 * Word boundaries are whitespace OR a transition between non-whitespace
 * runs. Punctuation stays attached to the preceding word ("Lord," is
 * one entry) so the client can render the same visible chunks the user
 * sees in the script. Empty/whitespace-only runs are dropped.
 *
 * Returns `null` when the alignment is empty or malformed — callers
 * should treat that as "no timings available" and fall back to the
 * legacy proportional-split highlighter on the client.
 */
export function alignmentToWordTimings(
  alignment: ElevenLabsAlignment | null | undefined,
): WordTimingsPayload | null {
  if (!alignment) return null;
  const chars = alignment.characters;
  const starts = alignment.character_start_times_seconds;
  const ends = alignment.character_end_times_seconds;
  if (
    !Array.isArray(chars) ||
    !Array.isArray(starts) ||
    !Array.isArray(ends) ||
    chars.length === 0 ||
    chars.length !== starts.length ||
    chars.length !== ends.length
  ) {
    return null;
  }

  const words: WordTiming[] = [];
  let cursor = 0;
  while (cursor < chars.length) {
    // Skip leading whitespace (still consumes time, but produces no word).
    while (cursor < chars.length && isWhitespace(chars[cursor])) {
      cursor += 1;
    }
    if (cursor >= chars.length) break;

    const charStart = cursor;
    let endCursor = cursor;
    while (endCursor < chars.length && !isWhitespace(chars[endCursor])) {
      endCursor += 1;
    }
    const charEnd = endCursor;
    const text = chars.slice(charStart, charEnd).join("");
    const startMs = Math.max(0, Math.round(starts[charStart] * 1000));
    const endMs = Math.max(
      startMs,
      Math.round(ends[charEnd - 1] * 1000),
    );
    if (text.length > 0) {
      words.push({ text, charStart, charEnd, startMs, endMs });
    }
    cursor = endCursor;
  }

  if (words.length === 0) return null;

  const totalMs = words.reduce((acc, w) => Math.max(acc, w.endMs), 0);
  return { version: 1, totalMs, words };
}

function isWhitespace(c: string): boolean {
  return c === " " || c === "\n" || c === "\r" || c === "\t";
}
