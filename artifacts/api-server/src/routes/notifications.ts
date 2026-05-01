import { Router } from "express";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";
import { requireAuth } from "../middlewares/requireAuth";
import { isExpoPushToken, sendPushToUser } from "../lib/notifications";

const router = Router();

const registerSchema = z.object({
  token: z.string().min(1),
  platform: z.enum(["ios", "android", "web"]).optional(),
});

/**
 * POST /api/notifications/register-token
 * Body: { token, platform? }
 *
 * Stores the Expo push token on the authenticated user's row. Validates
 * the shape with `Expo.isExpoPushToken` so we never persist garbage that
 * would just bounce on the next send.
 */
router.post("/register-token", requireAuth, async (req, res) => {
  const user = req.user!;
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation_failed",
      message: parsed.error.issues[0]?.message ?? "Invalid token payload",
    });
    return;
  }
  const { token } = parsed.data;
  if (!isExpoPushToken(token)) {
    res.status(400).json({
      error: "invalid_token",
      message: "Token is not a valid Expo push token",
    });
    return;
  }

  try {
    await db
      .update(usersTable)
      .set({
        expoPushToken: token,
        pushTokenUpdatedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(usersTable.id, user.id));
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ err }, "register-token error");
    res.status(500).json({ error: "internal_error" });
  }
});

/**
 * DELETE /api/notifications/register-token
 * Clears the authenticated user's push token (e.g. on sign-out or after
 * permission revocation).
 */
router.delete("/register-token", requireAuth, async (req, res) => {
  const user = req.user!;
  try {
    await db
      .update(usersTable)
      .set({
        expoPushToken: null,
        pushTokenUpdatedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(usersTable.id, user.id));
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ err }, "delete register-token error");
    res.status(500).json({ error: "internal_error" });
  }
});

/**
 * POST /api/notifications/test
 * Sends a "Hello from Romans 12:2" push to the current user's stored
 * token. Used to verify the full pipeline end-to-end without waiting on
 * a real product trigger.
 */
router.post("/test", requireAuth, async (req, res) => {
  const user = req.user!;
  if (!user.expoPushToken) {
    res.status(400).json({
      error: "no_token",
      message:
        "No push token is registered for this user. Open the app on a real iOS device and grant notification permission.",
    });
    return;
  }
  try {
    const result = await sendPushToUser(
      user.id,
      {
        title: "Romans 12:2",
        body: "Hello from Romans 12:2",
        data: { kind: "test" },
      },
      req.log,
    );
    if (!result) {
      res.status(400).json({ error: "no_token" });
      return;
    }
    res.json({
      ok: true,
      sent: result.sent,
      invalidTokens: result.invalidTokens.length,
      errors: result.errorTickets,
    });
  } catch (err) {
    req.log.error({ err }, "test push error");
    res.status(500).json({ error: "internal_error" });
  }
});

// EMAIL: plug in here — when the email-reminder channel ships
// (Task #511 scaffolds the client-side preference but does not send
// any email today), add a route such as `POST /api/notifications/
// email-test` that resolves the recipient from `req.user.email`
// (mirroring the client-side `getEmailReminderAddress` helper) and
// dispatches via the email provider of choice. No new dependencies
// or schema changes are needed today; this comment exists so the
// integration point is obvious when the work resumes.

export default router;
