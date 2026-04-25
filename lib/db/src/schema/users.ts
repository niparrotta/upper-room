import { pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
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
