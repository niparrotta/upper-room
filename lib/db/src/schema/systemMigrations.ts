import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * One-shot marker table for ad-hoc data migrations / backfills that
 * the existing schema-level `*UpdatedAt` columns can't reliably gate
 * on their own.
 *
 * Background: Drizzle is configured with `drizzle-kit push` (no
 * generated migration files), so we don't get the
 * "applied migrations" bookkeeping that comes with a
 * migrations-folder workflow. Several backfill routines are wired
 * into API server startup (see `lib/userConsentBackfill.ts`,
 * `lib/meditationStore.ts#migrateLegacyMeditationIds`) and need a
 * way to remember "I have already applied this", separate from
 * domain-specific idempotency probes which can have edge cases.
 *
 * Usage pattern:
 *   1. Backfill checks for a row with its `name` (e.g. the task
 *      number / short tag).
 *   2. If present, skip.
 *   3. Otherwise run the backfill, then `INSERT … ON CONFLICT DO
 *      NOTHING` to record completion. The `appliedAt` timestamp is
 *      defaulted server-side so callers don't have to plumb it.
 *
 * The table is intentionally tiny and additive — never delete rows
 * from it.
 */
export const systemMigrationsTable = pgTable("system_migrations", {
  name: text("name").primaryKey(),
  appliedAt: timestamp("applied_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export type SystemMigration = typeof systemMigrationsTable.$inferSelect;
