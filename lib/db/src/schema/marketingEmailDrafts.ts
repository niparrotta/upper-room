import {
  index,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { usersTable } from "./users";

/**
 * Saved marketing-email composer drafts (Task #524).
 *
 * The owner composes campaigns from scratch in the admin UI; this
 * table lets them save the current composer state under a name and
 * reload it later, so recurring sends (e.g. weekly encouragement
 * emails) don't have to be retyped from memory.
 *
 * Stored server-side rather than in AsyncStorage so a draft saved on
 * one device shows up on another, and so swapping phones doesn't
 * lose the saved copy.
 *
 * Only rows whose `created_by_user_id` matches the requesting owner
 * are listed by the API — the column is set null on user delete to
 * keep the audit trail intact, but the API filters those orphaned
 * rows out so they don't accidentally leak to a future owner.
 */
export const marketingEmailDraftsTable = pgTable(
  "marketing_email_drafts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    // "marketing" or "product" — same discriminator the /send route
    // uses. Stored as free-form text so a future campaign type can be
    // added without a migration.
    type: text("type").notNull(),
    subject: text("subject").notNull(),
    headline: text("headline").notNull(),
    body: text("body").notNull(),
    // CTA fields are only meaningful for product updates, but we keep
    // them on the row regardless so the UI can round-trip the full
    // composer state.
    ctaLabel: text("cta_label"),
    ctaUrl: text("cta_url"),
    createdByUserId: uuid("created_by_user_id").references(
      () => usersTable.id,
      { onDelete: "set null" },
    ),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("marketing_email_drafts_created_by_idx").on(table.createdByUserId),
    index("marketing_email_drafts_updated_at_idx").on(table.updatedAt),
  ],
);

export const insertMarketingEmailDraftSchema = createInsertSchema(
  marketingEmailDraftsTable,
).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type InsertMarketingEmailDraft = z.infer<
  typeof insertMarketingEmailDraftSchema
>;
export type MarketingEmailDraft =
  typeof marketingEmailDraftsTable.$inferSelect;
