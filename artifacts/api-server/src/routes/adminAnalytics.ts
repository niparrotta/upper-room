/**
 * Owner-only analytics summary route.
 * ───────────────────────────────────
 * One endpoint, one response — a flat snapshot of the headline
 * counters the owner cares about: how many users have signed up, how
 * many meditations were started / completed (and the resulting
 * completion rate), and how many subscriptions have been kicked off.
 *
 * Reads come straight from the existing `analytics_events` table
 * populated by `routes/analytics.ts`. No new storage, no caching, no
 * pre-aggregation — the numbers are tiny and a single SQL pass with
 * `count(*) FILTER (...)` is plenty fast for the foreseeable lifetime
 * of the table. Total user count comes from the `users` table directly.
 *
 * Owner-gating mirrors the established pattern (`isOwnerEmail` →
 * `ensureOwner`) used by `routes/adminUsers.ts` so non-owners always
 * get a 403 from the server even if they somehow reach the route.
 */

import { Router } from "express";
import {
  db,
  analyticsEventsTable,
  usersTable,
  type User,
} from "@workspace/db";
import { sql } from "drizzle-orm";

import { requireAuth } from "../middlewares/requireAuth";
import { isOwnerEmail } from "../lib/access";

const router = Router();

function ensureOwner(user: User | undefined): user is User {
  return Boolean(user && isOwnerEmail(user.email));
}

interface AnalyticsSummary {
  totalUsers: number;
  totalMeditationsStarted: number;
  totalMeditationsCompleted: number;
  /** Ratio in [0, 1]. `0` when there are no started events yet. */
  completionRate: number;
  totalSubscriptionsStarted: number;
  /** Distinct signed-in users with any analytics event in the last 24h. */
  activeUsers24h: number;
  /** Distinct signed-in users with any analytics event in the last 7 days. */
  activeUsers7d: number;
}

router.get("/summary", requireAuth, async (req, res) => {
  if (!ensureOwner(req.user)) {
    return res.status(403).json({ error: "forbidden" });
  }

  try {
    // One scan over `analytics_events` aggregating all three counters
    // via FILTER clauses, plus a separate count on `users`. Both fire
    // in parallel so total wall time is max(events_scan, users_count).
    const [eventsRow, usersRow] = await Promise.all([
      db
        .select({
          totalStarted: sql<number>`count(*) filter (where ${analyticsEventsTable.eventType} = 'meditation_started')::int`,
          totalCompleted: sql<number>`count(*) filter (where ${analyticsEventsTable.eventType} = 'meditation_completed')::int`,
          totalSubscriptions: sql<number>`count(*) filter (where ${analyticsEventsTable.eventType} = 'subscription_started')::int`,
          // Active = at least one event in the window. `count(distinct
          // user_id)` already ignores NULL rows (anonymous events),
          // so we don't need an explicit IS NOT NULL guard. Both
          // windows tally in the same scan via FILTER.
          activeUsers24h: sql<number>`count(distinct ${analyticsEventsTable.userId}) filter (where ${analyticsEventsTable.createdAt} >= now() - interval '24 hours')::int`,
          activeUsers7d: sql<number>`count(distinct ${analyticsEventsTable.userId}) filter (where ${analyticsEventsTable.createdAt} >= now() - interval '7 days')::int`,
        })
        .from(analyticsEventsTable)
        .then((rows) => rows[0]),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(usersTable)
        .then((rows) => rows[0]),
    ]);

    const totalUsers = usersRow?.count ?? 0;
    const totalMeditationsStarted = eventsRow?.totalStarted ?? 0;
    const totalMeditationsCompleted = eventsRow?.totalCompleted ?? 0;
    const totalSubscriptionsStarted = eventsRow?.totalSubscriptions ?? 0;
    const activeUsers24h = eventsRow?.activeUsers24h ?? 0;
    const activeUsers7d = eventsRow?.activeUsers7d ?? 0;

    // Completion rate is `completed / started`. Defined as 0 when no
    // meditations have been started yet — distinguishes "no data" from
    // "100% completion of one meditation" without an extra null branch
    // in every downstream renderer. Cap at 1 defensively in case the
    // table ever drifts (e.g. completion logged without a matching
    // start during a backfill).
    const completionRate =
      totalMeditationsStarted > 0
        ? Math.min(
            1,
            totalMeditationsCompleted / totalMeditationsStarted,
          )
        : 0;

    const summary: AnalyticsSummary = {
      totalUsers,
      totalMeditationsStarted,
      totalMeditationsCompleted,
      completionRate,
      totalSubscriptionsStarted,
      activeUsers24h,
      activeUsers7d,
    };

    return res.json(summary);
  } catch (err) {
    req.log.error({ err }, "admin analytics summary failed");
    return res.status(500).json({ error: "internal_error" });
  }
});

export default router;
