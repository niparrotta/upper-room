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
 * Storage key for the additive weekly listening rollup (Task #517).
 * Schema-less by design — when the key is missing every field
 * defaults to 0 so older installs read as "no history" without a
 * migration. Mirrors the v1 sanitize pattern used in
 * `streakTracker.ts`.
 */
const KEY_WEEKLY_ROLLUP = "romans_weekly_listening_v1";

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

// ── Weekly listening rollup (Task #517) ──────────────────────────────────
//
// Lightweight "this week vs. last week" comparison the Profile insight
// helper uses. Persisted alongside `KEY_LAST_LISTENED_AT` so the read
// is a single AsyncStorage round-trip on cold start. Updated on the
// same `addListeningMinutes` chokepoint that drives the daily streak
// counter — every helper here is defensive (try/catch + safe
// fallbacks) so a failed write or unparseable blob can never break
// playback.
//
// The schema is deliberately tiny — two ISO-week keys + their
// minute totals. When the current week's key changes ("this week"
// rolls over), the old "this week" becomes "last week" and the new
// week starts at zero. Lifetime totals are NOT tracked here — they
// already live on `streakTracker.ts` so we don't double-count.

/**
 * Persisted shape. Defaults to all zeros / null when missing so a
 * fresh install reads as "no usable history".
 */
type WeeklyRollupV1 = {
  thisWeekKey: string | null;
  thisWeekMinutes: number;
  lastWeekKey: string | null;
  lastWeekMinutes: number;
};

export type WeeklyComparison = {
  thisWeekKey: string | null;
  thisWeekMinutes: number;
  lastWeekKey: string | null;
  lastWeekMinutes: number;
};

function defaultRollup(): WeeklyRollupV1 {
  return {
    thisWeekKey: null,
    thisWeekMinutes: 0,
    lastWeekKey: null,
    lastWeekMinutes: 0,
  };
}

function sanitizeRollup(raw: unknown): WeeklyRollupV1 {
  const base = defaultRollup();
  if (!raw || typeof raw !== "object") return base;
  const r = raw as Partial<WeeklyRollupV1>;
  const num = (v: unknown): number =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
  const str = (v: unknown): string | null =>
    typeof v === "string" && v.length > 0 ? v : null;
  return {
    thisWeekKey: str(r.thisWeekKey),
    thisWeekMinutes: num(r.thisWeekMinutes),
    lastWeekKey: str(r.lastWeekKey),
    lastWeekMinutes: num(r.lastWeekMinutes),
  };
}

async function readRollup(): Promise<WeeklyRollupV1> {
  try {
    const raw = await AsyncStorage.getItem(KEY_WEEKLY_ROLLUP);
    if (!raw) return defaultRollup();
    return sanitizeRollup(JSON.parse(raw));
  } catch {
    return defaultRollup();
  }
}

async function writeRollup(state: WeeklyRollupV1): Promise<void> {
  try {
    await AsyncStorage.setItem(KEY_WEEKLY_ROLLUP, JSON.stringify(state));
  } catch {
    // Best-effort. A failed write means the next "this week" insight
    // may miss a few minutes; never crash the playback path.
  }
}

/**
 * ISO-week key in the device's local timezone, formatted
 * `YYYY-Www`. Same shape as ISO 8601 week dates so two timestamps
 * landing in the same week compare equal regardless of which day-of
 * week they fell on.
 *
 * The algorithm:
 *   1. Move to Thursday of the current week (ISO weeks are anchored
 *      on the Thursday rule).
 *   2. The year of that Thursday is the ISO week-numbering year.
 *   3. Week number = floor((thursday - jan4_of_iso_year) / 7) + 1.
 */
export function isoWeekKey(date: Date): string {
  // Local midnight of the supplied date — strips time-of-day so DST
  // edges never push a calendar day into the wrong week.
  const local = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  // ISO weekday: Mon=1 .. Sun=7. JS getDay(): Sun=0 .. Sat=6.
  const isoWeekday = local.getDay() === 0 ? 7 : local.getDay();
  // Thursday of the same ISO week.
  const thursday = new Date(local);
  thursday.setDate(local.getDate() + (4 - isoWeekday));
  const isoYear = thursday.getFullYear();
  // Jan 4 is always in ISO week 1 of its ISO year.
  const jan4 = new Date(isoYear, 0, 4);
  const jan4Weekday = jan4.getDay() === 0 ? 7 : jan4.getDay();
  const week1Monday = new Date(jan4);
  week1Monday.setDate(jan4.getDate() - (jan4Weekday - 1));
  const msPerDay = 24 * 60 * 60 * 1000;
  const weekNumber =
    Math.floor((thursday.getTime() - week1Monday.getTime()) / (7 * msPerDay)) +
    1;
  const ww = String(weekNumber).padStart(2, "0");
  return `${isoYear}-W${ww}`;
}

/**
 * Read the weekly comparison without mutating anything. Rolls the
 * snapshot forward in-memory if the stored "this week" is actually
 * last week now (e.g. the user opens Profile on Monday after a
 * Sunday session) so callers always see a consistent view of the
 * current and previous weeks.
 */
export async function getWeeklyComparison(
  now: Date = new Date(),
): Promise<WeeklyComparison> {
  const state = await readRollup();
  const currentKey = isoWeekKey(now);
  if (state.thisWeekKey === currentKey) {
    // Nothing to advance — return as-is.
    return { ...state };
  }
  if (state.thisWeekKey == null) {
    // Brand-new install with no rollup yet.
    return {
      thisWeekKey: currentKey,
      thisWeekMinutes: 0,
      lastWeekKey: state.lastWeekKey,
      lastWeekMinutes: state.lastWeekMinutes,
    };
  }
  // Stored "this week" is older than the current week → roll forward
  // for the read. We don't persist here; the next `addWeeklyMinutes`
  // call will commit the advance.
  return {
    thisWeekKey: currentKey,
    thisWeekMinutes: 0,
    lastWeekKey: state.thisWeekKey,
    lastWeekMinutes: state.thisWeekMinutes,
  };
}

/**
 * Add `minutes` of real listening time to the current week's
 * counter. Idempotent in spirit — the caller only needs to invoke
 * this with the same small (≤ 2s) deltas it already passes to
 * `streakTracker.addListeningMinutes`. Negative or non-finite
 * inputs are ignored. Lifetime totals are never decreased.
 *
 * Rolls the snapshot forward when the ISO week key changes:
 * yesterday's "this week" becomes "last week", and the new week
 * starts at zero. This keeps the comparison meaningful without a
 * scheduled job.
 */
export async function addWeeklyMinutes(
  minutes: number,
  now: Date = new Date(),
): Promise<void> {
  if (!Number.isFinite(minutes) || minutes <= 0) return;
  try {
    const state = await readRollup();
    const currentKey = isoWeekKey(now);
    let next: WeeklyRollupV1;
    if (state.thisWeekKey === currentKey) {
      next = {
        ...state,
        thisWeekMinutes: state.thisWeekMinutes + minutes,
      };
    } else if (state.thisWeekKey == null) {
      // First-ever write — start the current week's counter.
      next = {
        thisWeekKey: currentKey,
        thisWeekMinutes: minutes,
        lastWeekKey: state.lastWeekKey,
        lastWeekMinutes: state.lastWeekMinutes,
      };
    } else {
      // Roll the previous "this week" into "last week" and start the
      // new one at the supplied delta.
      next = {
        thisWeekKey: currentKey,
        thisWeekMinutes: minutes,
        lastWeekKey: state.thisWeekKey,
        lastWeekMinutes: state.thisWeekMinutes,
      };
    }
    await writeRollup(next);
  } catch {
    // Best-effort.
  }
}
