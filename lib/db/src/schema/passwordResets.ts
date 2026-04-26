import { index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { usersTable } from "./users";

/**
 * Password-reset tokens (Task #292).
 *
 * Each row represents one outstanding "Forgot password?" request. The
 * raw token is sent to the user via email — only its sha-256 hash is
 * persisted here so a database breach cannot be used to take over
 * accounts. `expiresAt` puts an upper bound on the validity window
 * (1h); `usedAt` makes the token single-use even before it expires.
 *
 * Rows are deleted when the user is deleted (cascade) but otherwise
 * kept for audit / retry inspection — the auth route invalidates any
 * unused prior rows for a user before issuing a new one rather than
 * deleting them outright.
 */
export const passwordResetsTable = pgTable(
  "password_resets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("password_resets_user_idx").on(table.userId)],
);

export const insertPasswordResetSchema = createInsertSchema(
  passwordResetsTable,
).omit({
  id: true,
  createdAt: true,
});
export type InsertPasswordReset = z.infer<typeof insertPasswordResetSchema>;
export type PasswordReset = typeof passwordResetsTable.$inferSelect;
