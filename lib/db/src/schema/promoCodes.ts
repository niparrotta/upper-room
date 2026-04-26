import {
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { usersTable } from "./users";

/**
 * Promo codes (Task #304).
 *
 * The owner can mint short, human-friendly codes that grant any
 * redeeming account free Premium access for a fixed duration. Lookup
 * is done via a separate `codeUpper` column populated with the
 * UPPERCASE form of the code so the unique index is effectively
 * case-insensitive without forcing every read to lower/upper the
 * column.
 *
 * `durationKind` is the business-level lever the owner picked
 * ("month_1", "month_6", "year_1", "lifetime"); the route translates
 * this into the actual `expires_at` written on each redemption row.
 * Lifetime maps to a far-future timestamp so the rest of the app
 * needs no special "is this lifetime?" branch.
 */
export const promoCodesTable = pgTable(
  "promo_codes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    code: text("code").notNull(),
    /**
     * Uppercase form of `code`. Indexed unique so all lookups stay
     * case-insensitive at the DB level (a redeemer typing "abc-123"
     * matches the row stored as "ABC-123") without functional
     * indexes. Generated server-side at insert time.
     */
    codeUpper: text("code_upper").notNull(),
    label: text("label"),
    /**
     * Business-level duration tag. Kept as a free-form text column
     * (rather than a Postgres enum) so adding "year_2" / "week_1"
     * later doesn't require a migration coordination dance. The
     * server validates it against a fixed allow-list before insert.
     */
    durationKind: text("duration_kind").notNull(),
    maxRedemptions: integer("max_redemptions").notNull().default(1),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("promo_codes_code_upper_unique_idx").on(table.codeUpper),
    index("promo_codes_created_by_idx").on(table.createdByUserId),
  ],
);

/**
 * One row per successful redemption of a promo code by a user.
 * `expiresAt` is computed from the code's duration at redemption
 * time so changing the code's duration later cannot retroactively
 * shorten or lengthen prior grants. The `(promoCodeId, userId)`
 * unique index enforces "each user can redeem a given code once" —
 * the server returns a friendly error rather than relying on the
 * raw constraint surface.
 */
export const promoRedemptionsTable = pgTable(
  "promo_redemptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    promoCodeId: uuid("promo_code_id")
      .notNull()
      .references(() => promoCodesTable.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    redeemedAt: timestamp("redeemed_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("promo_redemptions_code_user_unique_idx").on(
      table.promoCodeId,
      table.userId,
    ),
    index("promo_redemptions_user_idx").on(table.userId),
    index("promo_redemptions_code_idx").on(table.promoCodeId),
  ],
);

export const insertPromoCodeSchema = createInsertSchema(promoCodesTable).omit({
  id: true,
  createdAt: true,
});
export type InsertPromoCode = z.infer<typeof insertPromoCodeSchema>;
export type PromoCode = typeof promoCodesTable.$inferSelect;

export const insertPromoRedemptionSchema = createInsertSchema(
  promoRedemptionsTable,
).omit({
  id: true,
  redeemedAt: true,
});
export type InsertPromoRedemption = z.infer<typeof insertPromoRedemptionSchema>;
export type PromoRedemption = typeof promoRedemptionsTable.$inferSelect;
