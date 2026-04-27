/**
 * Listening tracker
 * ─────────────────
 * Local AsyncStorage layer that records when the user last listened to
 * a meditation, so the smart-reminder scheduler can skip days the user
 * has already shown up and switch to the "reactivation" copy pool
 * after several missed days.
 *
 * Additive on purpose: nothing else in the app reads or writes these
 * keys — the database schema and existing context shapes are
 * untouched. If the tracker fails (storage error, web environment,
 * etc.) every helper falls back to a safe default so the rest of the
 * app keeps working.
 *
 * Date math runs entirely in the device's local timezone — the smart
 * reminder windows ("morning", "afternoon", "night") are intuitive
 * only in the user's wall-clock time, so storing UTC days would
 * mis-classify users on the edges of their day.
 */

import AsyncStorage from "@react-native-async-storage/async-storage";

const KEY_LAST_LISTENED_AT = "romans_last_listened_at";

/**
 * Format a Date as a local-time `YYYY-MM-DD` so two timestamps on the
 * same calendar day compare equal regardless of UTC offset.
 */
function localDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Record that the user listened to a meditation right now. Safe to
 * call many times per session — we only ever store the latest
 * timestamp; the scheduler only cares about the most-recent day.
 */
export async function recordListened(now: Date = new Date()): Promise<void> {
  try {
    await AsyncStorage.setItem(KEY_LAST_LISTENED_AT, now.toISOString());
  } catch {
    // Best effort — a failed write just means the next reminder may
    // fire even though the user listened. Better than crashing.
  }
}

/**
 * Read the most recent listening timestamp, or `null` if the user has
 * never listened (or storage is unavailable).
 */
export async function getLastListenedAt(): Promise<Date | null> {
  try {
    const raw = await AsyncStorage.getItem(KEY_LAST_LISTENED_AT);
    if (!raw) return null;
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * True iff the user has already listened on the device's current
 * calendar day. Used by the scheduler to skip today's reminder so we
 * never nudge a user who already showed up.
 */
export async function hasListenedToday(
  now: Date = new Date(),
): Promise<boolean> {
  const last = await getLastListenedAt();
  if (!last) return false;
  return localDateKey(last) === localDateKey(now);
}

/**
 * How many consecutive calendar days have passed since the user's
 * last listening session (in their local time). `0` means they
 * listened today; `1` means yesterday; `>= 3` flips the scheduler
 * over to the "reactivation" copy pool.
 *
 * Returns `Infinity` when the user has never listened — first-time
 * users still receive the standard time-of-day copy (the scheduler
 * special-cases this case rather than treating it as a multi-day
 * lapse, which would feel wrong).
 */
export async function consecutiveMissedDays(
  now: Date = new Date(),
): Promise<number> {
  const last = await getLastListenedAt();
  if (!last) return Number.POSITIVE_INFINITY;
  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  );
  const startOfLast = new Date(
    last.getFullYear(),
    last.getMonth(),
    last.getDate(),
  );
  const msPerDay = 24 * 60 * 60 * 1000;
  const diff = Math.round(
    (startOfToday.getTime() - startOfLast.getTime()) / msPerDay,
  );
  return Math.max(0, diff);
}
