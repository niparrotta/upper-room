/**
 * Server-backed favorites (Task #536).
 * ─────────────────────────────────────
 * Mirrors what was previously a device-local AsyncStorage set into the
 * user's account so the heart toggle survives a reinstall and shows up
 * on every device the user signs into.
 *
 * Three routes, all `requireAuth`:
 *
 *   ▸ GET    /api/favorites
 *       Returns `{ favoriteIds: string[] }` for the signed-in user,
 *       sorted alphabetically so the response is byte-stable (the
 *       client also sorts but a stable response makes diffing /
 *       caching easier).
 *
 *   ▸ PUT    /api/favorites/:meditationId
 *       Idempotently marks the meditation as favorited. Safe to call
 *       repeatedly; uses ON CONFLICT DO NOTHING so a double-tap on a
 *       flaky network never errors. Returns `{ ok: true }`.
 *
 *   ▸ DELETE /api/favorites/:meditationId
 *       Idempotently un-favorites. Returns `{ ok: true }` regardless
 *       of whether a row was actually deleted, so the client can fire
 *       it without first checking that the row exists.
 *
 * `meditation_id` is plain text (matches the rest of the codebase —
 * built-in meditations are keyed by string slugs, not UUIDs). The
 * route validates a tight charset / length to keep the column from
 * being used as a free-form key/value store, but does NOT verify the
 * id corresponds to a known meditation: orphan rows are harmless
 * (the client filters against the active library it knows about) and
 * not validating means a brand-new meditation slug works on day one
 * without a server deploy.
 */

import { Router } from "express";
import { and, asc, eq } from "drizzle-orm";
import { db, userFavoritesTable } from "@workspace/db";
import { z } from "zod";

import { requireAuth } from "../middlewares/requireAuth";

const router = Router();

/**
 * Same shape rule the mobile app applies to a meditation id (built-in
 * slugs and admin-uploaded ids alike): non-empty, ≤ 128 chars, only
 * alphanumeric + dash/underscore/dot. Keeps the table from accepting
 * arbitrary blobs while still leaving room for any sensible id format
 * the product evolves toward.
 */
const meditationIdSchema = z
  .string()
  .trim()
  .min(1, "meditationId is required")
  .max(128, "meditationId is too long")
  .regex(/^[A-Za-z0-9._-]+$/, "meditationId has invalid characters");

router.get("/", requireAuth, async (req, res) => {
  const user = req.user!;
  try {
    const rows = await db
      .select({ meditationId: userFavoritesTable.meditationId })
      .from(userFavoritesTable)
      .where(eq(userFavoritesTable.userId, user.id))
      .orderBy(asc(userFavoritesTable.meditationId));
    res.json({ favoriteIds: rows.map((r) => r.meditationId) });
  } catch (err) {
    req.log.error({ err }, "list favorites error");
    res.status(500).json({ error: "internal_error" });
  }
});

router.put("/:meditationId", requireAuth, async (req, res) => {
  const user = req.user!;
  const parsed = meditationIdSchema.safeParse(req.params.meditationId);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation_failed",
      message: parsed.error.issues[0]?.message ?? "Invalid meditation id",
    });
    return;
  }
  try {
    await db
      .insert(userFavoritesTable)
      .values({ userId: user.id, meditationId: parsed.data })
      .onConflictDoNothing();
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ err }, "add favorite error");
    res.status(500).json({ error: "internal_error" });
  }
});

router.delete("/:meditationId", requireAuth, async (req, res) => {
  const user = req.user!;
  const parsed = meditationIdSchema.safeParse(req.params.meditationId);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation_failed",
      message: parsed.error.issues[0]?.message ?? "Invalid meditation id",
    });
    return;
  }
  try {
    await db
      .delete(userFavoritesTable)
      .where(
        and(
          eq(userFavoritesTable.userId, user.id),
          eq(userFavoritesTable.meditationId, parsed.data),
        ),
      );
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ err }, "delete favorite error");
    res.status(500).json({ error: "internal_error" });
  }
});

export default router;
