/**
 * Analytics events table.
 * ───────────────────────
 * Append-only log of user-action events. The mobile client fires
 * fire-and-forget POSTs to `/api/analytics/events`; the server inserts
 * one row per event. No reads from this table are wired up yet — it's
 * a pure data-collection sink intended to be queried ad-hoc against
 * the production database (or graduated to a dashboard later).
 *
 * Allowlisted event names (enforced at the route layer):
 *   - meditation_started
 *   - meditation_completed
 *   - user_signed_up
 *   - subscription_started
 *
 * Design notes:
 *   - `userId` is nullable + `set null` on user delete so the audit
 *     trail survives account deletion (App Store §5.1.1(v)).
 *   - `properties` is `jsonb` for flexible per-event payloads
 *     (meditation id, package id, etc.) without schema churn.
 *   - Indexed on `eventType` and `createdAt` so a `WHERE event_type =
 *     '…' AND created_at > …` scan is cheap.
 */

import {
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

import { usersTable } from "./users";

export const analyticsEventsTable = pgTable(
  "analytics_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").references(() => usersTable.id, {
      onDelete: "set null",
    }),
    eventType: text("event_type").notNull(),
    properties: jsonb("properties"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("analytics_events_event_idx").on(table.eventType),
    index("analytics_events_created_idx").on(table.createdAt),
    index("analytics_events_user_idx").on(table.userId),
  ],
);

export const insertAnalyticsEventSchema = createInsertSchema(
  analyticsEventsTable,
).omit({ id: true, createdAt: true });

export type InsertAnalyticsEvent = z.infer<typeof insertAnalyticsEventSchema>;
export type AnalyticsEvent = typeof analyticsEventsTable.$inferSelect;
