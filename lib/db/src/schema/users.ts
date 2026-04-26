import { integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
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
  // burned on their chosen meditation. Lifetime cap is 2 (see
  // FREE_GENERATIONS_LIFETIME_CAP in routes/meditations.ts). Unlimited
  // emails bypass this check entirely.
  freeGenerationsUsed: integer("free_generations_used").notNull().default(0),
  // Paid tier cap: rolling per-calendar-month generation count and the
  // month key (YYYY-MM, UTC) the count belongs to. When the key no
  // longer matches "now" the count is reset to 0 on next generate.
  // Unlimited emails bypass this check entirely.
  paidGenerationsCount: integer("paid_generations_count")
    .notNull()
    .default(0),
  paidGenerationsMonthKey: text("paid_generations_month_key"),
  expoPushToken: text("expo_push_token"),
  pushTokenUpdatedAt: timestamp("push_token_updated_at", {
    withTimezone: true,
  }),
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
  createdAt: timestamp("created_at", { withTimezone: true })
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
