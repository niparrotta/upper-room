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
 * Outbound email send log (Task #515).
 *
 * One row per email we hand off to the provider (Resend), regardless
 * of whether the provider ultimately delivered it. Used to:
 *   • prove the consent moment + the actual send for every marketing /
 *     product-update email — `consentChangedAt` mirrors the matching
 *     `marketing_email_consent_updated_at` / `product_email_consent_updated_at`
 *     column at the moment of send, so a single row is sufficient
 *     audit on its own, no JOIN required;
 *   • surface a "recent sends" view in Owner Tools so the operator
 *     can see what went out, to whom, and whether each send was
 *     delivered, skipped (provider not wired), or rejected.
 *
 * `userId` is `set null` on user delete: removing an account
 * shouldn't wipe the historical send record (we still need the
 * audit trail), it should only sever the live link.
 *
 * The `kind` column is a free-form string rather than an enum so
 * future campaign types ("nurture_day_3", "winback", ...) don't
 * need a schema migration. The current values used by the code are
 * documented on `EmailKind` in `lib/marketingEmails.ts`.
 *
 * `status` values:
 *   • `delivered` — provider accepted the send (200 from Resend)
 *   • `skipped`   — provider not configured (no-op fallback);
 *                   useful in dev so the row still records intent
 *   • `failed`    — provider rejected (4xx/5xx) or fetch threw
 */
export const emailSendLogTable = pgTable(
  "email_send_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").references(() => usersTable.id, {
      onDelete: "set null",
    }),
    // Snapshot of the recipient address at send time. Kept even if
    // the user later changes their email so the historical row stays
    // accurate.
    email: text("email").notNull(),
    // Bucket the send falls into — `marketing_*`, `product_*`, etc.
    // See `EmailKind` in `lib/marketingEmails.ts` for current values.
    kind: text("kind").notNull(),
    subject: text("subject").notNull(),
    // Full composer payload snapshotted at send time so the owner can
    // tap a recent send in the admin UI and re-populate the composer
    // ("duplicate from last send"). Nullable for backward compatibility
    // with rows written before Task #524 — those rows are still
    // tappable, they just leave the body/cta empty after load.
    headline: text("headline"),
    body: text("body"),
    ctaLabel: text("cta_label"),
    ctaUrl: text("cta_url"),
    status: text("status").notNull(),
    // For `failed` / `skipped` rows, a short machine-readable hint
    // (e.g. `not_configured`, `resend_422`, `network_error`). Mirrors
    // `SendEmailResult.reason` from `lib/email.ts`.
    reason: text("reason"),
    // The matching consent column's `*UpdatedAt` value at send time
    // — proves the user had opted in BEFORE we sent. Nullable for
    // transactional sends (password reset etc.) that aren't gated on
    // a marketing/product opt-in.
    consentChangedAt: timestamp("consent_changed_at", { withTimezone: true }),
    // Optional id assigned by the provider so a future webhook /
    // dashboard cross-reference is possible. Null when the send was
    // skipped or failed before the provider returned an id.
    providerMessageId: text("provider_message_id"),
    sentAt: timestamp("sent_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("email_send_log_sent_at_idx").on(table.sentAt),
    index("email_send_log_user_idx").on(table.userId),
  ],
);

export const insertEmailSendLogSchema = createInsertSchema(
  emailSendLogTable,
).omit({
  id: true,
  sentAt: true,
});
export type InsertEmailSendLog = z.infer<typeof insertEmailSendLogSchema>;
export type EmailSendLog = typeof emailSendLogTable.$inferSelect;
