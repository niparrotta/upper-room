import {
  boolean,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const usersTable = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  // Optional display name shown on the Profile card. Nullable so existing
  // accounts (created before this column existed) keep working until they
  // set a name from the inline editor on the profile page. New sign-ups
  // collect this in the auth form and always populate it.
  name: text("name"),
  passwordHash: text("password_hash").notNull(),
  customVoiceId: text("custom_voice_id"),
  customVoiceName: text("custom_voice_name"),
  chosenMeditationId: text("chosen_meditation_id"),
  meditationGeneratedAt: timestamp("meditation_generated_at", {
    withTimezone: true,
  }),
  // Free tier cap: number of successful TTS generations a free user has
  // ever burned. Under Task #530 the rule is "1 forever" — once this
  // is >= 1 a free user can no longer generate, with NO cycle reset.
  // Unlimited emails bypass this check entirely.
  freeGenerationsUsed: integer("free_generations_used").notNull().default(0),
  // Paid tier cap: per-cycle generation count and the cycle key the
  // count belongs to (ISO timestamp of cycleStart — see
  // `lib/quotaCycle.ts`). When the stored key no longer matches the
  // current cycle key the count is treated as 0 on next generate.
  // Unlimited emails bypass this check entirely.
  paidGenerationsCount: integer("paid_generations_count")
    .notNull()
    .default(0),
  paidGenerationsMonthKey: text("paid_generations_month_key"),
  // The cycle key (ISO cycleStart) of the user's FIRST paid generation
  // ever (Task #530). Stamped atomically inside the /generate
  // reservation transaction the first time a paid user successfully
  // burns a slot. Drives the "first cycle gets 3 generations, every
  // cycle after gets 1" rule:
  //   • null OR equal to current cycleKey → first paid cycle, cap = 3
  //   • differs from current cycleKey     → past first cycle, cap = 1
  // Never reset; carries the lifetime "have you ever generated as a
  // paid user" signal. Unlimited emails bypass cap math entirely so
  // this field is irrelevant for them.
  firstPaidCycleKey: text("first_paid_cycle_key"),
  expoPushToken: text("expo_push_token"),
  pushTokenUpdatedAt: timestamp("push_token_updated_at", {
    withTimezone: true,
  }),
  // Communication preferences (Task #514, default flipped in Task #540).
  // Foundational data plumbing only — no marketing emails are sent
  // today. Both consent flags are additive booleans defaulted to
  // `true` (Task #540) so every channel in the Profile →
  // Communication Preferences section starts ON, matching the
  // default-on push reminder posture. The matching `*UpdatedAt`
  // timestamps are stamped server-side at signup AND every time the
  // user flips the toggle so a future export can prove the consent
  // moment. Existing pre-#540 rows are flipped + stamped by the
  // one-time backfill in `lib/userConsentBackfill.ts`, which is
  // gated on a marker row in `system_migrations` so it cannot
  // re-trigger and undo a user's later OFF toggle.
  //
  // FUTURE: when an email service provider (Mailchimp / Klaviyo /
  // ConvertKit / SendGrid / Resend marketing) is wired in, publish a
  // consent-changed event from the PATCH preferences route below, and
  // export this table joined with the user email as the seed list.
  marketingEmailConsent: boolean("marketing_email_consent")
    .notNull()
    .default(true),
  marketingEmailConsentUpdatedAt: timestamp(
    "marketing_email_consent_updated_at",
    { withTimezone: true },
  ),
  productEmailConsent: boolean("product_email_consent")
    .notNull()
    .default(true),
  productEmailConsentUpdatedAt: timestamp(
    "product_email_consent_updated_at",
    { withTimezone: true },
  ),
  // First time we saw this account. Defaults to now() so existing
  // rows pick up a sensible value on the next read after migration.
  // Used by future onboarding-day cohort analysis without changing
  // anything about the existing `createdAt` semantics.
  onboardingDate: timestamp("onboarding_date", { withTimezone: true })
    .defaultNow()
    .notNull(),
  // Bumped by `requireAuth` on every authenticated request so future
  // re-engagement queries can find users who haven't opened the app
  // recently. Nullable for the brief window after the column lands
  // and before the user makes their first authenticated request.
  lastActiveDate: timestamp("last_active_date", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const sessionsTable = pgTable("sessions", {
  token: text("token").primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .references(() => usersTable.id, { onDelete: "cascade" }),
  // Stable per-install identifier supplied by the client (Task #427 —
  // device-cap enforcement). Nullable for backwards-compat with rows
  // created before the column existed; new sign-ins always populate it.
  // The cap counts every active session row regardless of whether
  // deviceId is set, so a legacy row still occupies a slot.
  deviceId: text("device_id"),
  // Human-readable label for the device, shown in the "Your devices"
  // Profile section (e.g. "iPhone 15 — iOS 17.2"). Capped to 80 chars
  // server-side. Nullable for the same back-compat reason as deviceId.
  deviceLabel: text("device_label"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  // Updated by `requireAuth` on every authenticated request so the
  // device list can sort by recency and surface stale devices the user
  // might want to revoke. Defaults to `createdAt` semantics via now().
  lastUsedAt: timestamp("last_used_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const insertUserSchema = createInsertSchema(usersTable).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type InsertUser = z.infer<typeof insertUserSchema>;
export type User = typeof usersTable.$inferSelect;
export type Session = typeof sessionsTable.$inferSelect;
