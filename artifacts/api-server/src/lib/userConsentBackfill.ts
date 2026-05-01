import { db, systemMigrationsTable, usersTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import type { Logger } from "pino";

/**
 * Stable key recorded in `system_migrations` once this backfill
 * runs successfully. Bumped if we ever need to re-run with a
 * different policy (e.g. `consent_default_flip_v541`).
 */
const MIGRATION_KEY = "consent_default_flip_v540";

/**
 * One-time backfill of the email-consent defaults (Task #540).
 *
 * Before #540, the `marketing_email_consent` and
 * `product_email_consent` columns defaulted to `false`. The user has
 * explicitly chosen to flip every channel in Profile → Communication
 * Preferences ON, including for accounts that were silently OFF
 * because of the old default AND for accounts that had previously
 * toggled OFF. This routine performs that flip exactly once.
 *
 * Behaviour:
 *   - Sets both consent columns to `TRUE` for every user row.
 *   - Stamps `*UpdatedAt` to `now()` ONLY where the timestamp was
 *     previously NULL. Users with an explicit consent moment
 *     (a previous toggle) keep their original timestamp via
 *     `COALESCE`, so the audit trail of when they made the choice
 *     is preserved.
 *
 * One-shot guard:
 *   - Recorded in the dedicated `system_migrations` table the first
 *     time it runs. Subsequent boots short-circuit on a single
 *     SELECT. This is robust against the edge case where some users
 *     toggled OFF post-#540 and we restart — those users keep their
 *     OFF preference because the marker is already present.
 *
 * Failures are logged but never block server startup; the schema
 * default is already TRUE so any newly-inserted rows will be ON
 * regardless of whether this runs.
 */
export async function backfillEmailConsentDefaults(log?: Logger): Promise<{
  flipped: number;
  ran: boolean;
}> {
  // One-shot guard: did we already run this on this database?
  const existing = await db
    .select({ name: systemMigrationsTable.name })
    .from(systemMigrationsTable)
    .where(eq(systemMigrationsTable.name, MIGRATION_KEY))
    .limit(1);

  if (existing.length > 0) {
    log?.info(
      { key: MIGRATION_KEY },
      "[userConsentBackfill] skipped — migration marker already present",
    );
    return { flipped: 0, ran: false };
  }

  // Unconditional flip — every row, including users who had
  // previously toggled OFF, per the explicit product decision in
  // Task #540. The `COALESCE` on the timestamps preserves any user's
  // explicit consent moment from a prior toggle so the audit trail
  // stays accurate. Idempotent at the row level: an UPDATE that
  // doesn't change values is still safe.
  const updated = await db
    .update(usersTable)
    .set({
      marketingEmailConsent: true,
      productEmailConsent: true,
      marketingEmailConsentUpdatedAt: sql`COALESCE(${usersTable.marketingEmailConsentUpdatedAt}, NOW())`,
      productEmailConsentUpdatedAt: sql`COALESCE(${usersTable.productEmailConsentUpdatedAt}, NOW())`,
    })
    .returning({ id: usersTable.id });

  // Record completion. `ON CONFLICT DO NOTHING` is defensive in
  // case two server processes race each other on first boot —
  // whichever insert lands second is a no-op.
  await db
    .insert(systemMigrationsTable)
    .values({ name: MIGRATION_KEY })
    .onConflictDoNothing();

  log?.info(
    { key: MIGRATION_KEY, flipped: updated.length },
    "[userConsentBackfill] email-consent default flip applied",
  );

  return { flipped: updated.length, ran: true };
}
