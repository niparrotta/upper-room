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
 * User-generated meditation audio renders persisted to durable cloud
 * object storage. Each row ties a single MP3 in object storage to its
 * (user, voice, meditation, textHash, renderVersion) tuple so that a
 * re-installed or brand-new device can rehydrate the user's
 * already-paid-for audio without ever calling ElevenLabs again.
 *
 * `textHash` is the raw deterministic hash of the meditation script
 * (matches the mobile client's `hashText`). `renderVersion` is the
 * server's `AUDIO_RENDER_VERSION` at the time of generation — keeping
 * it in the unique key means a render-version bump produces a *new*
 * row + new object instead of overwriting the old one, so old clients
 * don't break and a fresh render is forced when the new server reads.
 *
 * `storageKey` is the normalized `/objects/<id>` path so it can be
 * passed straight back to the GCS client to download bytes.
 */
export const userAudioAssetsTable = pgTable(
  "user_audio_assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    voiceId: text("voice_id").notNull(),
    meditationId: text("meditation_id").notNull(),
    textHash: text("text_hash").notNull(),
    renderVersion: integer("render_version").notNull(),
    storageKey: text("storage_key").notNull(),
    mimeType: text("mime_type").notNull().default("audio/mpeg"),
    sizeBytes: integer("size_bytes").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("user_audio_assets_unique_render_idx").on(
      table.userId,
      table.voiceId,
      table.meditationId,
      table.textHash,
      table.renderVersion,
    ),
    index("user_audio_assets_user_idx").on(table.userId),
  ],
);

export const insertUserAudioAssetSchema = createInsertSchema(
  userAudioAssetsTable,
).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type InsertUserAudioAsset = z.infer<typeof insertUserAudioAssetSchema>;
export type UserAudioAsset = typeof userAudioAssetsTable.$inferSelect;
