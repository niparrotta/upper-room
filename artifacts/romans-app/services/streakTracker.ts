/**
 * Streak tracker
 * ──────────────
 * Local AsyncStorage layer that owns the user's daily listening
 * streak. A streak is earned at most once per local calendar day
 * through real listening — finishing Today's timed session,
 * accumulating ten total listening minutes anywhere in the app, or
 * finishing a queued/playlist session end-to-end.
 *
 * Lives alongside `services/listeningTracker.ts` and follows the
 * same defensive style: every helper swallows storage errors so a
 * write or read failure never breaks playback or UI.
 *
 * Nothing in here touches the server DB. The streak is intentionally
 * a per-device local artifact (matches `listeningTracker`'s scope).
 */

import AsyncStorage from "@react-native-async-storage/async-storage";

import { addWeeklyMinutes, recordListened } from "./listeningTracker";

const STORAGE_KEY = "romans_streak_v1";

/** Minutes of real listening that earn a streak when reached on one day. */
const MINUTES_FOR_DAILY_EARN = 10;

/**
 * Streak counts that trigger the milestone copy on the success
 * banner instead of the default "Day complete." line.
 */
const MILESTONES: ReadonlySet<number> = new Set([3, 7, 14, 33, 66]);

export type QualifyingReason =
  | "today_session"
  | "ten_minutes"
  | "playlist_complete";

/**
 * Persisted shape. Kept deliberately minimal so a future schema
 * bump can read this safely. A version suffix on the key
 * (`romans_streak_v1`) lets us start over cleanly later if needed.
 */
type StreakStateV1 = {
  /** Consecutive earned days ending on `lastCompletedDate`. */
  currentStreak: number;
  /** Best streak ever observed. Never decreases. */
  bestStreak: number;
  /** Local YYYY-MM-DD of the most recent earned day, or null. */
  lastCompletedDate: string | null;
  /** Real listening minutes accumulated for `todayDateKey`. */
  todayListeningMinutes: number;
  /** Local YYYY-MM-DD the listening minutes counter belongs to. */
  todayDateKey: string | null;
  /**
   * If non-null, an earn event happened (the day flipped from
   * "not earned" to "earned") and the celebration banner has not
   * yet been displayed. The Today tab consumes and clears it on
   * display so a user who earns the streak from another tab still
   * sees the banner the next time they open Today.
   */
  pendingCelebration: PendingCelebration | null;
  /**
   * Lifetime totals (Task #514). Surfaced through the unified
   * `services/userPreferences.ts` profile so the rest of the app —
   * and a future export — sees one shape. Persisted in the same
   * `romans_streak_v1` namespace so no new storage migration is
   * needed; older rows that don't have these keys read as 0.
   */
  totalListeningMinutes: number;
  totalSessionsCompleted: number;
};

export type PendingCelebration = {
  /** The streak count after the earn that produced this celebration. */
  currentStreak: number;
  /** Whether the streak landed on a milestone day. */
  isMilestone: boolean;
  /** The exact milestone day (3, 7, 14, 33, 66) if `isMilestone`. */
  milestone: number | null;
};

export type StreakSummary = {
  currentStreak: number;
  bestStreak: number;
  /**
   * Lifetime totals (Task #514). Surfaced on the same summary so the
   * unified `services/userPreferences.ts` profile can compose them
   * with server-owned fields without taking on a second AsyncStorage
   * round-trip.
   */
  totalListeningMinutes: number;
  totalSessionsCompleted: number;
};

export type EarnResult = {
  earnedNow: boolean;
  currentStreak: number;
  bestStreak: number;
  isMilestone: boolean;
  milestone: number | null;
};

/**
 * Local-time YYYY-MM-DD key. Mirrors the helper in
 * `listeningTracker.ts` — duplicated rather than shared so the
 * two services stay decoupled and a refactor in one cannot
 * silently break the other.
 */
function localDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Difference in calendar days between two YYYY-MM-DD keys.
 * Returns Infinity if either input cannot be parsed.
 */
function daysBetween(earlier: string, later: string): number {
  const a = parseDateKey(earlier);
  const b = parseDateKey(later);
  if (!a || !b) return Number.POSITIVE_INFINITY;
  const ms = b.getTime() - a.getTime();
  return Math.round(ms / 86_400_000);
}

function parseDateKey(key: string): Date | null {
  const parts = key.split("-");
  if (parts.length !== 3) return null;
  const y = Number(parts[0]);
  const m = Number(parts[1]);
  const d = Number(parts[2]);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return null;
  }
  return new Date(y, m - 1, d);
}

function defaultState(): StreakStateV1 {
  return {
    currentStreak: 0,
    bestStreak: 0,
    lastCompletedDate: null,
    todayListeningMinutes: 0,
    todayDateKey: null,
    pendingCelebration: null,
    totalListeningMinutes: 0,
    totalSessionsCompleted: 0,
  };
}

function sanitize(raw: unknown): StreakStateV1 {
  const base = defaultState();
  if (!raw || typeof raw !== "object") return base;
  const r = raw as Partial<StreakStateV1>;
  const num = (v: unknown, fallback: number) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : fallback;
  const str = (v: unknown): string | null =>
    typeof v === "string" && v.length > 0 ? v : null;
  const pending =
    r.pendingCelebration && typeof r.pendingCelebration === "object"
      ? {
          currentStreak: num(
            (r.pendingCelebration as PendingCelebration).currentStreak,
            0,
          ),
          isMilestone: Boolean(
            (r.pendingCelebration as PendingCelebration).isMilestone,
          ),
          milestone:
            typeof (r.pendingCelebration as PendingCelebration).milestone ===
            "number"
              ? (r.pendingCelebration as PendingCelebration).milestone
              : null,
        }
      : null;
  return {
    currentStreak: num(r.currentStreak, 0),
    bestStreak: num(r.bestStreak, 0),
    lastCompletedDate: str(r.lastCompletedDate),
    todayListeningMinutes: num(r.todayListeningMinutes, 0),
    todayDateKey: str(r.todayDateKey),
    pendingCelebration: pending,
    totalListeningMinutes: num(r.totalListeningMinutes, 0),
    totalSessionsCompleted: num(r.totalSessionsCompleted, 0),
  };
}

async function readState(): Promise<StreakStateV1> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    return sanitize(JSON.parse(raw));
  } catch {
    return defaultState();
  }
}

async function writeState(state: StreakStateV1): Promise<void> {
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Best-effort. A failed write means the streak might miss a
    // tick; that's preferable to crashing the playback path.
  }
}

/** Lightweight pub/sub so UI can re-read on earn without polling. */
type Listener = () => void;
const listeners = new Set<Listener>();

function emit(): void {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // Ignore — a buggy subscriber must not break the others.
    }
  });
}

/**
 * Subscribe to streak changes. Returns an unsubscribe function.
 * Fires after every earn or pending-celebration mutation so any
 * mounted UI can re-read `getStreakSummary` / `getStreakState`.
 */
export function subscribeToStreak(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Read the full state. Mostly for debugging/inspection. */
export async function getStreakState(): Promise<StreakStateV1> {
  return readState();
}

/** Read the slimmed-down view the streak card needs. */
export async function getStreakSummary(): Promise<StreakSummary> {
  const s = await readState();
  return {
    currentStreak: s.currentStreak,
    bestStreak: s.bestStreak,
    totalListeningMinutes: s.totalListeningMinutes,
    totalSessionsCompleted: s.totalSessionsCompleted,
  };
}

/**
 * Read and clear any pending earn celebration. Returns `null` when
 * there is nothing pending — the caller should render nothing in
 * that case. Atomic from the caller's perspective: once consumed
 * the same celebration will never be returned again.
 */
export async function consumePendingCelebration(): Promise<PendingCelebration | null> {
  const s = await readState();
  if (!s.pendingCelebration) return null;
  const pending = s.pendingCelebration;
  await writeState({ ...s, pendingCelebration: null });
  emit();
  return pending;
}

/**
 * Earn the streak for `now` (default: right now). Idempotent per
 * local calendar day — calling twice on the same day is a no-op
 * after the first earn. Implements the reset rules from the task:
 *   - Yesterday earned + today earn → currentStreak += 1
 *   - Gap ≥ 2 calendar days → currentStreak resets to 1
 *   - First-ever earn → currentStreak = 1
 * `bestStreak` is always max-clamped and never decreases.
 */
export async function markQualifyingEvent(
  _reason: QualifyingReason,
  now: Date = new Date(),
): Promise<EarnResult> {
  try {
    const s = await readState();
    const todayKey = localDateKey(now);

    // Same-day repeat earn → no-op.
    if (s.lastCompletedDate === todayKey) {
      return {
        earnedNow: false,
        currentStreak: s.currentStreak,
        bestStreak: s.bestStreak,
        isMilestone: false,
        milestone: null,
      };
    }

    let nextStreak = 1;
    if (s.lastCompletedDate) {
      const gap = daysBetween(s.lastCompletedDate, todayKey);
      if (gap === 1) {
        nextStreak = s.currentStreak + 1;
      } else if (gap <= 0) {
        // Defensive: a clock that went backwards should not earn
        // a phantom day. Treat as a fresh start.
        nextStreak = 1;
      } else {
        // gap >= 2 → missed at least one full day → reset.
        nextStreak = 1;
      }
    }
    const nextBest = Math.max(s.bestStreak, nextStreak);
    const isMilestone = MILESTONES.has(nextStreak);
    const milestone = isMilestone ? nextStreak : null;

    const next: StreakStateV1 = {
      ...s,
      currentStreak: nextStreak,
      bestStreak: nextBest,
      lastCompletedDate: todayKey,
      pendingCelebration: {
        currentStreak: nextStreak,
        isMilestone,
        milestone,
      },
      // Lifetime sessions-completed counter (Task #514). Bumped at
      // most once per local day because `markQualifyingEvent` is
      // idempotent per day — same chokepoint that already gates
      // streak earning, so the counter and the streak stay in lockstep.
      totalSessionsCompleted: s.totalSessionsCompleted + 1,
    };
    await writeState(next);
    emit();
    return {
      earnedNow: true,
      currentStreak: nextStreak,
      bestStreak: nextBest,
      isMilestone,
      milestone,
    };
  } catch {
    return {
      earnedNow: false,
      currentStreak: 0,
      bestStreak: 0,
      isMilestone: false,
      milestone: null,
    };
  }
}

/**
 * Accumulate real listening time for the current local day. Called
 * from the playback position observer with small (≤ 2s) deltas so
 * seeks and track changes never inflate the counter. When the
 * running total crosses MINUTES_FOR_DAILY_EARN we invoke the earn
 * helper internally, surfacing the same celebration the explicit
 * triggers do.
 *
 * Resets the counter automatically when the local date key rolls
 * over so the user has a fresh ten-minute budget every day.
 */
export async function addListeningMinutes(
  minutes: number,
  now: Date = new Date(),
): Promise<void> {
  if (!Number.isFinite(minutes) || minutes <= 0) return;
  try {
    const s = await readState();
    const todayKey = localDateKey(now);
    const sameDay = s.todayDateKey === todayKey;
    const prevTotal = sameDay ? s.todayListeningMinutes : 0;
    const nextTotal = prevTotal + minutes;
    const next: StreakStateV1 = {
      ...s,
      todayDateKey: todayKey,
      todayListeningMinutes: nextTotal,
      // Lifetime listening-minutes counter (Task #514). Driven off
      // the same playback-position observer the daily counter is, so
      // the same "≤ 2s deltas" guarantee keeps seeks and track
      // changes from inflating the lifetime number.
      totalListeningMinutes: s.totalListeningMinutes + minutes,
    };
    await writeState(next);
    // Mirror the same delta into the weekly rollup (Task #517) so the
    // Profile insight has a real "this week vs. last week" signal to
    // read. `addWeeklyMinutes` swallows storage errors internally —
    // any failure there must not break the streak path or playback.
    await addWeeklyMinutes(minutes, now);
    // Cross the threshold? Earn (idempotent if already earned), and
    // stamp "listened today" (Task #539) so the Today tab swaps to
    // "renewal complete." even when the user got there via the
    // 10-minute accumulator rather than a full timed session. The
    // threshold-crossing condition (`prev < T <= next`) only fires
    // once per local day, so this is naturally idempotent.
    if (
      prevTotal < MINUTES_FOR_DAILY_EARN &&
      nextTotal >= MINUTES_FOR_DAILY_EARN
    ) {
      await markQualifyingEvent("ten_minutes", now);
      try {
        await recordListened(now);
      } catch {
        // Defensive — recordListened already swallows storage errors.
      }
    }
  } catch {
    // Best-effort.
  }
}
