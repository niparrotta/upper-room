/**
 * Per-user quota cycle (Task #475, semantics extended in Task #530).
 * ───────────────────────────────────────────────────────────────────
 * Replaces the old `YYYY-MM`-UTC bucketing with a per-user anniversary
 * cycle so a paying customer who subscribes on April 28 sees their
 * cycle run April 28 → May 28, not "subscribe today, reset Apr 30".
 *
 * Where the cycle bound MATTERS under Task #530:
 *   • Free tier:  cycle is irrelevant for cap math — the rule is
 *                 "1 generation, EVER" (no reset). The cycle is still
 *                 surfaced on /me as `generationsResetAt` for
 *                 back-compat with older clients but should not be
 *                 rendered as a "resets on …" sub-label for free
 *                 users (the `freeGenerationUsedForever` flag is the
 *                 cleanest signal — see `routes/auth.ts`).
 *   • Paid tier:  cycle drives BOTH (a) the per-cycle counter
 *                 (`paidGenerationsCount` / `paidGenerationsMonthKey`)
 *                 AND (b) whether we're still in the user's "first
 *                 paid cycle" (cap=3 instead of 1) via the
 *                 `firstPaidCycleKey` user column.
 *
 * Anchor selection:
 *   • Premium users  → the active RevenueCat subscription's
 *     `current_period_starts_at` / `current_period_ends_at`. This is
 *     the source of truth: the storefront already worked out the
 *     end-of-month clamping for billing, and we just mirror it.
 *   • Premium users with no surfaced RC subscription (e.g. unlimited
 *     allowlist, RC outage, promotional grant) fall back to the same
 *     signup-anniversary rule as free users so the cycle is always
 *     defined.
 *   • Free users    → their account `createdAt`, anniversary-anchored
 *     month over month with end-of-month clamping (Jan 31 → Feb 28
 *     in non-leap years, then back to Mar 31 → Apr 30 → May 31, …).
 *
 * Storage:
 *   The existing `paidGenerationsMonthKey` text column is REUSED as
 *   the cycle key — it now stores the ISO timestamp of the cycle's
 *   start instead of a `YYYY-MM` string. Old `YYYY-MM` values won't
 *   match the new ISO format, so the first /generate call after
 *   deploy resets the counter to 0 for every user. That's the
 *   intentional "lower-risk" migration: no schema change, one-time
 *   counter reset documented in the task. See task-475 for the
 *   trade-off.
 */

import {
  listSubscriptions,
  type Subscription,
} from "@replit/revenuecat-sdk";
import { getUncachableRevenueCatClient } from "./revenuecatClient";
import { isPremiumUser, isUnlimitedEmail } from "./access";

const REVENUECAT_PROJECT_ID = process.env.REVENUECAT_PROJECT_ID ?? "";

export interface QuotaCycle {
  cycleStart: Date;
  cycleEnd: Date;
  /**
   * Where we anchored the cycle. `subscription` means the RC active
   * subscription's billing period drove the math; `signup` means the
   * user's account `createdAt` did. Diagnostic-only; callers should
   * not branch on it.
   */
  anchor: "subscription" | "signup";
}

/**
 * Storage key derived from the cycle. Stored in the
 * `paidGenerationsMonthKey` text column (kept for back-compat on the
 * field name) so a row whose stored key doesn't match the current
 * cycleStart's ISO is treated as "0 used this cycle."
 */
export function cycleKeyFromStart(cycleStart: Date): string {
  return cycleStart.toISOString();
}

/**
 * Add `months` to `base` with end-of-month clamping. Mirrors how
 * billing engines handle anchors like Jan 31 → Feb 28 → Mar 31.
 *
 * Examples:
 *   • addMonthsClamp(2025-01-31, 1) → 2025-02-28
 *   • addMonthsClamp(2025-01-31, 2) → 2025-03-31
 *   • addMonthsClamp(2024-01-31, 1) → 2024-02-29 (leap year)
 *   • addMonthsClamp(2025-04-28, 1) → 2025-05-28
 */
export function addMonthsClamp(base: Date, months: number): Date {
  const y = base.getUTCFullYear();
  const m = base.getUTCMonth() + months;
  const d = base.getUTCDate();
  const h = base.getUTCHours();
  const min = base.getUTCMinutes();
  const s = base.getUTCSeconds();
  const ms = base.getUTCMilliseconds();
  // Last day of the target month: day 0 of the *next* month wraps to
  // the previous month's last day. UTC throughout so DST never enters
  // the math.
  const lastDayOfTargetMonth = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const useDay = Math.min(d, lastDayOfTargetMonth);
  return new Date(Date.UTC(y, m, useDay, h, min, s, ms));
}

/**
 * Find the cycle window `[cycleStart, cycleEnd)` containing `now`,
 * anchored on month-anniversaries of `anchor`. Always returns a
 * window where `cycleStart <= now < cycleEnd`.
 *
 * For a defensive case where `anchor` is in the future relative to
 * `now` (shouldn't happen with createdAt or RC dates, but still), we
 * use the anchor itself as the start so we never produce a backwards
 * window.
 */
export function computeAnniversaryCycle(
  anchor: Date,
  now: Date = new Date(),
): { cycleStart: Date; cycleEnd: Date } {
  if (now.getTime() < anchor.getTime()) {
    return {
      cycleStart: anchor,
      cycleEnd: addMonthsClamp(anchor, 1),
    };
  }
  // Approximate offset from anchor → now in whole months. Calendar
  // month math (not (now - anchor) / 30d) so a user signed up Jan 31
  // doesn't drift past their anniversary.
  const yearDiff = now.getUTCFullYear() - anchor.getUTCFullYear();
  const monthDiff = now.getUTCMonth() - anchor.getUTCMonth();
  let n = yearDiff * 12 + monthDiff;
  let start = addMonthsClamp(anchor, n);
  // The approximation can land one month past `now` when the day-of-
  // month clamps differently from the anchor — back off until we're
  // at or before now.
  while (start.getTime() > now.getTime()) {
    n -= 1;
    start = addMonthsClamp(anchor, n);
  }
  // Or one month short — advance until end is strictly after now.
  let end = addMonthsClamp(anchor, n + 1);
  while (end.getTime() <= now.getTime()) {
    n += 1;
    start = end;
    end = addMonthsClamp(anchor, n + 1);
  }
  return { cycleStart: start, cycleEnd: end };
}

// ─── Premium subscription period lookup (cached) ─────────────────────

interface CachedPeriod {
  period: { start: Date; end: Date } | null;
  expiresAt: number;
}

const PERIOD_CACHE_TTL_MS = 60 * 1000;
const periodCache = new Map<string, CachedPeriod>();

/** Test seam — drops the premium period cache. */
export function _clearPremiumPeriodCache(userId?: string): void {
  if (userId === undefined) {
    periodCache.clear();
    return;
  }
  periodCache.delete(userId);
}

/**
 * Pick the active subscription that should drive the quota cycle.
 * Heuristic: prefer one that currently grants access (`gives_access`)
 * with a non-null `current_period_ends_at`; tie-break on the latest
 * `current_period_ends_at` so a user with stacked subscriptions (rare
 * but possible) lands on the one that runs longest.
 */
function pickActiveSubscription(items: Subscription[]): Subscription | null {
  const live = items.filter(
    (s) => s.gives_access && s.current_period_ends_at !== null,
  );
  if (live.length === 0) return null;
  return live.reduce<Subscription | null>((best, candidate) => {
    if (best === null) return candidate;
    const bestEnd = best.current_period_ends_at ?? 0;
    const candEnd = candidate.current_period_ends_at ?? 0;
    return candEnd > bestEnd ? candidate : best;
  }, null);
}

/**
 * Fetch the active premium subscription billing period from
 * RevenueCat for `userId`, if any. Returns null on RC errors / 404 /
 * "no active sub" — callers fall back to the signup-anniversary
 * cycle in that case. Cached per-user for 60s to keep the hot path
 * cheap (matches the tier cache TTL in `access.ts`).
 */
export async function getPremiumSubscriptionPeriod(
  userId: string,
): Promise<{ start: Date; end: Date } | null> {
  if (!REVENUECAT_PROJECT_ID) {
    return null;
  }
  const now = Date.now();
  const cached = periodCache.get(userId);
  if (cached && cached.expiresAt > now) {
    return cached.period;
  }
  let period: { start: Date; end: Date } | null = null;
  try {
    const client = await getUncachableRevenueCatClient();
    const result = await listSubscriptions({
      client,
      path: { project_id: REVENUECAT_PROJECT_ID, customer_id: userId },
      query: { limit: 25 },
    });
    if (result.error) {
      const status = (result.response as Response | undefined)?.status ?? null;
      if (status !== 404) {
        console.warn(
          "[quotaCycle] RevenueCat listSubscriptions failed:",
          result.error,
        );
      }
    } else {
      const items = result.data?.items ?? [];
      const sub = pickActiveSubscription(items);
      if (sub && sub.current_period_ends_at !== null) {
        period = {
          start: new Date(sub.current_period_starts_at),
          end: new Date(sub.current_period_ends_at),
        };
      }
    }
  } catch (err) {
    console.warn("[quotaCycle] RevenueCat listSubscriptions threw:", err);
  }
  periodCache.set(userId, {
    period,
    expiresAt: now + PERIOD_CACHE_TTL_MS,
  });
  return period;
}

// ─── Top-level cycle resolver ─────────────────────────────────────────

interface CycleLookupUser {
  id: string;
  email: string | null | undefined;
  createdAt: Date;
}

/**
 * Source-of-truth quota-cycle helper. Async because premium users
 * require an RC round-trip; the result is cached per user for 60s
 * inside `getPremiumSubscriptionPeriod`.
 *
 * Behaviour summary:
 *   • Premium with active RC subscription → cycle = subscription
 *     billing period. `[current_period_starts_at, current_period_ends_at)`.
 *   • Premium without surfaced subscription (unlimited allowlist,
 *     promo grant, RC outage) → cycle = signup-anniversary window.
 *   • Free users → cycle = signup-anniversary window.
 *
 * The signup-anniversary fallback uses end-of-month clamping so an
 * account created on the 31st rolls to the 28th/30th in shorter
 * months and back to the 31st whenever the month allows.
 */
export async function getQuotaCycleForUser(opts: {
  user: CycleLookupUser;
  now?: Date;
}): Promise<QuotaCycle> {
  const now = opts.now ?? new Date();
  const user = opts.user;
  const isPremium = await isPremiumUser({ id: user.id, email: user.email });
  if (isPremium && !isUnlimitedEmail(user.email)) {
    const period = await getPremiumSubscriptionPeriod(user.id);
    if (period) {
      return {
        cycleStart: period.start,
        cycleEnd: period.end,
        anchor: "subscription",
      };
    }
  }
  const signup = computeAnniversaryCycle(user.createdAt, now);
  return { ...signup, anchor: "signup" };
}
