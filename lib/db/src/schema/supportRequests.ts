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
 * In-app support submissions (Task #409).
 *
 * Each row is one "Contact Support" form submission from the mobile app.
 * Anyone — signed in or out — can submit; when the request carries a
 * valid bearer token the route stamps `userId` so the owner can match
 * the message back to an account. The owner reviews these via the
 * Owner Tools "Support Inbox" admin screen and replies out-of-band
 * using the email the user typed in (`replyEmail`).
 *
 * `userId` is nullable + `set null` on user delete: deleting an account
 * shouldn't wipe the support thread, only sever the link.
 *
 * `appVersion` and `platform` are auto-attached by the client so the
 * owner can see what build the user is on without having to ask. They
 * may be empty strings on very old clients that don't send them yet,
 * but new submissions always populate them.
 */
export const supportRequestsTable = pgTable(
  "support_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").references(() => usersTable.id, {
      onDelete: "set null",
    }),
    name: text("name").notNull(),
    replyEmail: text("reply_email").notNull(),
    message: text("message").notNull(),
    appVersion: text("app_version").notNull().default(""),
    platform: text("platform").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [index("support_requests_created_idx").on(table.createdAt)],
);

export const insertSupportRequestSchema = createInsertSchema(
  supportRequestsTable,
).omit({
  id: true,
  createdAt: true,
});
export type InsertSupportRequest = z.infer<typeof insertSupportRequestSchema>;
export type SupportRequest = typeof supportRequestsTable.$inferSelect;
