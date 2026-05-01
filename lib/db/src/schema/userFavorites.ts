import {
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { usersTable } from "./users";

/**
 * Server-backed favorites (Task #536).
 *
 * Each row marks a single meditation as favorited by a single user.
 * The composite primary key (`user_id`, `meditation_id`) makes the
 * "is this favorited?" lookup naturally idempotent: a `PUT /api/
 * favorites/:id` can `INSERT ... ON CONFLICT DO NOTHING` and a
 * double-tap on the heart never produces a duplicate row.
 *
 * `meditation_id` is stored as plain text to match the rest of the
 * codebase: built-in meditations live in `meditations` keyed by
 * string slugs (`"romans-12-2"` etc.), not UUIDs, so a foreign key
 * here would cost more than it would buy. If a meditation is later
 * removed from the master list its favorites row can stay — the
 * client filters against the active library it knows about.
 *
 * Cascade-deletes with the user so an account deletion cleans up.
 */
export const userFavoritesTable = pgTable(
  "user_favorites",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    meditationId: text("meditation_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.meditationId] }),
    index("user_favorites_user_idx").on(table.userId),
  ],
);

export const insertUserFavoriteSchema = createInsertSchema(
  userFavoritesTable,
).omit({
  createdAt: true,
});
export type InsertUserFavorite = z.infer<typeof insertUserFavoriteSchema>;
export type UserFavorite = typeof userFavoritesTable.$inferSelect;
