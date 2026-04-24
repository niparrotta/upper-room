/**
 * meditationArtwork
 * ─────────────────
 * Maps a meditation's `scripture` reference to its bundled artwork image.
 *
 * The lookup is reference-driven: any meditation whose `scripture` field
 * starts with a known Bible book name automatically picks up that book's
 * image. To add artwork for a new book, drop the file into
 * `assets/images/meditations/` and add one line to `BOOK_ARTWORK` below —
 * no per-meditation wiring required.
 *
 * Returns `null` for any book that doesn't have artwork yet so callers can
 * fall back to their existing placeholder treatment.
 */

import type { ImageSourcePropType } from "react-native";

type BookArtworkMap = Record<string, ImageSourcePropType>;

// Canonical Bible-book name → bundled image. Keys are matched
// case-insensitively against the leading book name parsed out of a
// scripture string (e.g. "1 John 4:18" → "1 john").
const BOOK_ARTWORK: BookArtworkMap = {
  // Shared Johannine artwork — used for the Gospel of John and all three
  // epistles (1 John / 2 John / 3 John). The same source file backs each
  // entry so swapping in a new image only requires replacing one file.
  john: require("../assets/images/meditations/1-john.jpg"),
  "1 john": require("../assets/images/meditations/1-john.jpg"),
  "2 john": require("../assets/images/meditations/1-john.jpg"),
  "3 john": require("../assets/images/meditations/1-john.jpg"),

  // Shared Peter artwork — used for both 1 Peter and 2 Peter. The same
  // source file backs each entry so swapping in a new image only requires
  // replacing one file.
  "1 peter": require("../assets/images/meditations/peter.jpg"),
  "2 peter": require("../assets/images/meditations/peter.jpg"),

  // Philippians — silhouetted figure on a mountain peak with a warm
  // shaft of golden light breaking through stormy clouds. Used by the
  // "Strength in Christ" meditation (Philippians 4:13).
  philippians: require("../assets/images/meditations/philippians.jpg"),

  // Psalms — used by the "Peace Guards My Mind" meditation (Psalm 46:10)
  // and any other meditation whose scripture starts with "Psalm" or
  // "Psalms". Both singular and plural forms are registered so either
  // citation style resolves to the same image.
  psalm: require("../assets/images/meditations/psalms.jpg"),
  psalms: require("../assets/images/meditations/psalms.jpg"),
};

/**
 * Parse the canonical book name from the start of a scripture string.
 *
 * Handles numeric prefixes ("1 John", "2 Peter", "3 John") as well as
 * multi-word books ("Song of Solomon"). We greedily consume tokens that
 * look like part of a book name (a leading 1/2/3 prefix, then alphabetic
 * words) and stop as soon as we hit the chapter:verse number.
 */
function parseBookName(scripture: string): string | null {
  if (!scripture) return null;
  const trimmed = scripture.trim();
  if (!trimmed) return null;

  const tokens = trimmed.split(/\s+/);
  const bookTokens: string[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    // A leading 1/2/3 only counts as a book prefix when it's the first token.
    if (i === 0 && /^[123]$/.test(token)) {
      bookTokens.push(token);
      continue;
    }
    // Pure alphabetic tokens are part of the book name.
    if (/^[A-Za-z]+$/.test(token)) {
      bookTokens.push(token);
      continue;
    }
    // First non-alphabetic token (e.g. "4:18") ends the book name.
    break;
  }

  if (bookTokens.length === 0) return null;
  return bookTokens.join(" ").toLowerCase();
}

/**
 * Returns the bundled artwork image source for a meditation's scripture
 * reference, or `null` when no artwork is registered for that book.
 */
export function getMeditationArtwork(
  scripture: string | undefined | null,
): ImageSourcePropType | null {
  if (!scripture) return null;
  const book = parseBookName(scripture);
  if (!book) return null;
  return BOOK_ARTWORK[book] ?? null;
}
