import {
  boolean,
  index,
  integer,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

/**
 * Meditation library (Task #347).
 *
 * Owner-managed master list of every meditation the Romans 12:2 app
 * shows in its Library. Previously hardcoded in two places (server
 * route + mobile context); moving it to the DB lets the owner add,
 * edit, delete, and rerender audio for any meditation without an app
 * rebuild.
 *
 * `id` is a stable human-readable slug ("peace", "perfect-love", etc.)
 * — kept as a text PK rather than a uuid because it doubles as the
 * cache-key namespace for default-voice cloud audio (which lives at
 * `<voiceType>/<meditationId>__<textHash>.mp3`). A uuid would force a
 * cache-key migration for every existing render.
 *
 * `imageStorageKey` holds the GCS object name (relative to the bucket)
 * for the meditation cover image, or NULL when no image is uploaded.
 * Served via GET /api/meditations/image/:storageKey.
 */
export const meditationsTable = pgTable(
  "meditations",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    scripture: text("scripture").notNull(),
    text: text("text").notNull(),
    category: text("category").notNull(),
    imageStorageKey: text("image_storage_key"),
    isFree: boolean("is_free").notNull().default(false),
    isPremium: boolean("is_premium").notNull().default(true),
    isActive: boolean("is_active").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("meditations_sort_order_idx").on(table.sortOrder),
    index("meditations_active_idx").on(table.isActive),
  ],
);

export const insertMeditationSchema = createInsertSchema(meditationsTable).omit({
  createdAt: true,
  updatedAt: true,
});
export type InsertMeditation = z.infer<typeof insertMeditationSchema>;
export type Meditation = typeof meditationsTable.$inferSelect;
