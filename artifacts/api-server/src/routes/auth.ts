import { Router } from "express";
import { db, sessionsTable, usersTable, type User } from "@workspace/db";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { generateToken, hashPassword, verifyPassword } from "../lib/auth";
import { requireAuth } from "../middlewares/requireAuth";

const router = Router();

const credentialsSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(6, "Password must be at least 6 characters"),
});

function publicUser(user: User) {
  return {
    id: user.id,
    email: user.email,
    customVoiceId: user.customVoiceId,
    customVoiceName: user.customVoiceName,
    chosenMeditationId: user.chosenMeditationId,
    meditationGeneratedAt: user.meditationGeneratedAt,
    createdAt: user.createdAt,
  };
}

router.post("/signup", async (req, res) => {
  const parsed = credentialsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation_failed",
      message: parsed.error.issues[0]?.message ?? "Invalid email or password",
    });
    return;
  }

  const { email, password } = parsed.data;

  try {
    const existing = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.email, email))
      .limit(1);
    if (existing.length > 0) {
      res
        .status(409)
        .json({ error: "email_in_use", message: "An account already exists for that email" });
      return;
    }

    const passwordHash = await hashPassword(password);
    const [user] = await db
      .insert(usersTable)
      .values({ email, passwordHash })
      .returning();

    const token = generateToken();
    await db.insert(sessionsTable).values({ token, userId: user.id });

    res.json({ token, user: publicUser(user) });
  } catch (err) {
    req.log.error({ err }, "signup error");
    res.status(500).json({ error: "internal_error", message: "Could not sign you up" });
  }
});

router.post("/signin", async (req, res) => {
  const parsed = credentialsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation_failed",
      message: parsed.error.issues[0]?.message ?? "Invalid email or password",
    });
    return;
  }

  const { email, password } = parsed.data;

  try {
    const [user] = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.email, email))
      .limit(1);
    if (!user) {
      res.status(401).json({
        error: "invalid_credentials",
        message: "Email or password is incorrect",
      });
      return;
    }
    const ok = await verifyPassword(password, user.passwordHash);
    if (!ok) {
      res.status(401).json({
        error: "invalid_credentials",
        message: "Email or password is incorrect",
      });
      return;
    }

    const token = generateToken();
    await db.insert(sessionsTable).values({ token, userId: user.id });

    res.json({ token, user: publicUser(user) });
  } catch (err) {
    req.log.error({ err }, "signin error");
    res.status(500).json({ error: "internal_error", message: "Could not sign you in" });
  }
});

router.get("/me", requireAuth, (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  res.json({ user: publicUser(req.user) });
});

router.post("/signout", requireAuth, async (req, res) => {
  if (!req.sessionToken) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  try {
    await db.delete(sessionsTable).where(eq(sessionsTable.token, req.sessionToken));
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ err }, "signout error");
    res.status(500).json({ error: "internal_error" });
  }
});

export default router;
