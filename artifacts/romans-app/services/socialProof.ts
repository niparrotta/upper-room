/**
 * Light social proof copy module (Task #517)
 * ──────────────────────────────────────────
 * One source of truth for the small "you're part of something real
 * and growing" lines surfaced on Today, the paywall, the upgrade
 * prompt sheet, and Profile. No animations, no banners, no badges —
 * the lines are picked here and rendered with the existing typography
 * on each surface.
 *
 * Hard rules baked into this module:
 *   • Numeric/aggregate copy ("Thousands are renewing daily.") is
 *     gated behind explicit `aggregateData` and is *never* picked
 *     when no real data backs it. The default rotation pool stays
 *     qualitative so the app never invents users.
 *   • Profile insight is data-driven: `pickProfileInsight(stats)`
 *     returns `null` rather than fabricating a number when both
 *     weeks are zero / no usable history exists.
 *   • Rotation is deterministic by the supplied key (date string by
 *     default). Re-renders don't flicker between lines.
 *
 * Pure TypeScript on purpose so it's trivially unit-testable and
 * importable from any screen.
 */

// ── Today community card ─────────────────────────────────────────────────
//
// Default qualitative rotation. Phrasing stays calm and avoids
// numbers so the app never makes a claim it cannot back. New entries
// added here flow through the rotation immediately — there is no
// allow-list anywhere else.

export type CommunityCardCopy = {
  /** Stable id used for tests + analytics if we ever wire it up. */
  id: string;
  /** The user-visible line. */
  text: string;
  /** True when the line references aggregate numbers and may only
   *  be shown alongside real data. */
  numeric?: boolean;
};

const QUALITATIVE_COMMUNITY_COPY: readonly CommunityCardCopy[] = [
  { id: "join_today", text: "Join others taking 10 minutes today." },
  { id: "peace_focus", text: "Peace is a popular focus today." },
  { id: "renewing_today", text: "Many are renewing their minds today." },
  { id: "you_are_not_alone", text: "You are not renewing alone today." },
  { id: "quiet_minutes", text: "A few quiet minutes go a long way today." },
  { id: "step_in_today", text: "Step into today's renewal with others." },
];

const NUMERIC_COMMUNITY_COPY: readonly CommunityCardCopy[] = [
  { id: "thousands_daily", text: "Thousands are renewing daily.", numeric: true },
];

/**
 * Optional aggregate signal. Pass when (and only when) you have real
 * server-aggregated data to back numeric copy. Today this is always
 * `undefined` — the field exists so a future server endpoint can
 * pass through without churning every screen.
 */
export type CommunityAggregateData = {
  /** Total users known to have listened in the last 24h, server-side. */
  dailyActiveUsers?: number;
};

/**
 * Pure, deterministic picker. Same `rotationKey` → same line, even
 * across renders / processes. Defaults to the local YYYY-MM-DD so
 * the line softly rotates day-to-day without changing on every focus.
 */
export function pickCommunityCardCopy(opts?: {
  rotationKey?: string;
  aggregateData?: CommunityAggregateData;
}): CommunityCardCopy {
  const key = opts?.rotationKey ?? localDateKey(new Date());
  const includeNumeric = hasUsableAggregate(opts?.aggregateData);
  const pool = includeNumeric
    ? [...QUALITATIVE_COMMUNITY_COPY, ...NUMERIC_COMMUNITY_COPY]
    : QUALITATIVE_COMMUNITY_COPY;
  return pool[hashIndex(key, pool.length)]!;
}

// ── Paywall / upgrade trust line ─────────────────────────────────────────
//
// One short reassurance line shown on /paywall (above the fineprint)
// and on UpgradePromptSheet (under the description). Same pool so the
// soft sell carries through both surfaces. A render-stable picker
// keeps the line fixed for the lifetime of one mount — no flicker
// between presses of "Restore" or other state changes.

export type TrustLineCopy = {
  id: string;
  text: string;
};

const TRUST_LINES: readonly TrustLineCopy[] = [
  { id: "join_renewing", text: "Join members renewing daily." },
  { id: "lasting_habit", text: "Build a lasting habit with guided daily renewal." },
  { id: "daily_practice", text: "Members return to this daily." },
  { id: "quiet_steady", text: "A quiet, steady practice — used by members daily." },
];

/**
 * Returns one stable trust line per render context. Pass a context
 * key (e.g. "paywall" or "upgrade_prompt") plus an optional rotation
 * key (defaults to the local day) so the same surface in the same
 * day gets the same line — no flicker between renders or between
 * the paywall and the prompt that opened it on the same day.
 */
export function pickTrustLine(opts?: {
  context?: string;
  rotationKey?: string;
}): TrustLineCopy {
  const key = `${opts?.context ?? "default"}::${
    opts?.rotationKey ?? localDateKey(new Date())
  }`;
  return TRUST_LINES[hashIndex(key, TRUST_LINES.length)]!;
}

// ── Profile insight line ─────────────────────────────────────────────────
//
// Encouraging, data-driven sentence based on local on-device stats.
// Returns `null` when there's nothing real to say — the caller must
// hide the line (or substitute a safe placeholder) rather than
// fabricate numbers.

export type ProfileInsightStats = {
  /** Listening minutes accumulated in the user's local current ISO week. */
  thisWeekMinutes: number;
  /** Listening minutes accumulated in the user's local previous ISO week. */
  lastWeekMinutes: number;
  /** Lifetime sessions completed (≥0). */
  lifetimeSessions: number;
  /** Current daily streak (≥0). */
  currentStreak: number;
};

/**
 * Pick one calm, encouraging insight string. Every branch is
 * deterministic given its inputs so unit tests can pin the output
 * for each shape.
 *
 * Rules:
 *   • If both weeks are zero AND lifetime is zero AND streak is zero
 *     → return `null`. Caller hides the line.
 *   • If thisWeek > lastWeek (and thisWeek > 0) → "more this week".
 *   • If thisWeek < lastWeek (and lastWeek > 0) → "your consistency".
 *   • If thisWeek === lastWeek (and either > 0) → "steady".
 *   • If only lifetime/streak signals exist → calm encouragement
 *     keyed off whichever is stronger.
 *   • Never includes a fabricated count.
 */
export function pickProfileInsight(stats: ProfileInsightStats): string | null {
  const {
    thisWeekMinutes,
    lastWeekMinutes,
    lifetimeSessions,
    currentStreak,
  } = stats;

  const hasThisWeek = thisWeekMinutes > 0;
  const hasLastWeek = lastWeekMinutes > 0;
  const hasHistory = lifetimeSessions > 0 || currentStreak > 0;

  if (!hasThisWeek && !hasLastWeek && !hasHistory) {
    return null;
  }

  if (hasThisWeek && thisWeekMinutes > lastWeekMinutes) {
    return "You listened more this week than last week.";
  }
  if (hasLastWeek && thisWeekMinutes < lastWeekMinutes) {
    return "Your consistency is growing — pick back up where you left off.";
  }
  if (hasThisWeek && thisWeekMinutes === lastWeekMinutes) {
    return "Steady week — your practice is taking root.";
  }

  if (currentStreak >= 3) {
    return "Your streak is building — keep going.";
  }
  if (lifetimeSessions > 0) {
    return "Every session is a step forward.";
  }
  return null;
}

/**
 * Safe placeholder for the Profile insight slot when
 * `pickProfileInsight` returns `null`. Lets callers render *something*
 * without inventing numbers; they may also choose to render nothing.
 */
export const PROFILE_INSIGHT_PLACEHOLDER =
  "Every session is a step forward.";

// ── Internals ────────────────────────────────────────────────────────────

function hasUsableAggregate(d: CommunityAggregateData | undefined): boolean {
  if (!d) return false;
  return typeof d.dailyActiveUsers === "number" && d.dailyActiveUsers > 0;
}

/**
 * Tiny string-keyed hash → index. Deterministic, dependency-free,
 * well-distributed enough for a handful of copy entries. djb2 variant.
 */
function hashIndex(key: string, modulo: number): number {
  if (modulo <= 0) return 0;
  let h = 5381;
  for (let i = 0; i < key.length; i++) {
    h = ((h << 5) + h + key.charCodeAt(i)) | 0;
  }
  return Math.abs(h) % modulo;
}

/**
 * Local YYYY-MM-DD. Mirrors the helper used in `streakTracker` and
 * `listeningTracker` so rotation matches their notion of "today".
 */
function localDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
