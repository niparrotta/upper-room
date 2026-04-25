import { Router } from "express";
import { db, sessionsTable, usersTable, type User } from "@workspace/db";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { generateToken, hashPassword, verifyPassword } from "../lib/auth";
import { requireAuth } from "../middlewares/requireAuth";
import {
  getUserTier,
  isTestAccountEmail,
  isUnlimitedEmail,
  TEST_ACCOUNT_EMAIL,
} from "../lib/access";
import { deleteUserAudioCache } from "../lib/audioCache";
import { deleteAllUserAudioAssets } from "../lib/userAudioStore";

const router = Router();

const ELEVENLABS_API_KEY =
  process.env.ELEVEN_API_KEY || process.env.ELEVENLABS_API_KEY || "";
const ELEVENLABS_BASE = "https://api.elevenlabs.io";

const credentialsSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(6, "Password must be at least 6 characters"),
});

// Sign-up additionally requires a non-empty display name (Task #269). Kept
// separate from the shared `credentialsSchema` so the sign-in path stays
// strictly email + password.
const signUpSchema = credentialsSchema.extend({
  name: z
    .string()
    .trim()
    .min(1, "Name is required")
    .max(80, "Name is too long"),
});

// Profile updates currently only carry the display name. Defined as its own
// schema so future fields (e.g. preferred default voice) can be added here
// without leaking into auth payloads.
const updateProfileSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Name is required")
    .max(80, "Name is too long"),
});

/**
 * Mirror of `hasUsedFreeGeneration` in routes/meditations.ts so the public
 * user payload can carry an authoritative server-computed lock flag. We
 * include this separately from the raw markers so allowlisted "unlimited"
 * accounts always read as not-locked even when they DO have a stored
 * meditationGeneratedAt timestamp.
 *
 * Lock state is driven solely by `meditationGeneratedAt`. `customVoiceId`
 * and `chosenMeditationId` are set by clone-voice BEFORE the generation
 * actually runs, so they cannot be used as a lock signal — doing so would
 * 403 every brand-new user mid-flow between cloning and generating.
 */
function freeGenerationUsed(user: User): boolean {
  if (isUnlimitedEmail(user.email)) return false;
  return Boolean(user.meditationGeneratedAt);
}

async function publicUser(user: User) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    customVoiceId: user.customVoiceId,
    customVoiceName: user.customVoiceName,
    chosenMeditationId: user.chosenMeditationId,
    meditationGeneratedAt: user.meditationGeneratedAt,
    freeGenerationUsed: freeGenerationUsed(user),
    /**
     * Tier label derived server-side from `isPremiumUser` (which
     * queries RevenueCat for the active `premium` entitlement, cached
     * for 60s per user). The client uses this to render "Free" vs
     * "Premium" indicators across the app without having to talk to
     * RevenueCat itself for gating decisions. Newer servers always
     * include it; older clients can fall back to the existing client
     * mirror in services/access.ts.
     */
    tier: await getUserTier(user),
    createdAt: user.createdAt,
  };
}

router.post("/signup", async (req, res) => {
  const parsed = signUpSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation_failed",
      message: parsed.error.issues[0]?.message ?? "Invalid sign-up details",
    });
    return;
  }

  const { email, password, name } = parsed.data;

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
      .values({ email, passwordHash, name })
      .returning();

    const token = generateToken();
    await db.insert(sessionsTable).values({ token, userId: user.id });

    res.json({ token, user: await publicUser(user) });
  } catch (err) {
    req.log.error({ err }, "signup error");
    res.status(500).json({ error: "internal_error", message: "Could not sign you up" });
  }
});

/**
 * Reset the configured test account back to a brand-new-user state. Wipes
 * voice + meditation markers in the DB, deletes server-side cached audio,
 * best-effort deletes the previously cloned ElevenLabs voice, and clears
 * any prior session tokens so the new sign-in starts from a clean slate.
 *
 * Always returns the freshly-loaded user row so the caller can issue a
 * new session token tied to the reset state.
 */
async function resetTestAccount(
  log: { info: (...args: unknown[]) => void; warn: (...args: unknown[]) => void },
  user: User,
): Promise<User> {
  const previousVoiceId = user.customVoiceId;

  // Best-effort: drop the prior cloned voice from ElevenLabs so test runs
  // don't pile up. Failures here are logged but never block sign-in.
  if (previousVoiceId && ELEVENLABS_API_KEY) {
    try {
      const r = await fetch(
        `${ELEVENLABS_BASE}/v1/voices/${previousVoiceId}`,
        {
          method: "DELETE",
          headers: { "xi-api-key": ELEVENLABS_API_KEY },
        },
      );
      if (!r.ok) {
        const body = await r.text().catch(() => "");
        log.warn(
          { status: r.status, body: body.slice(0, 200), voiceId: previousVoiceId },
          "[test-account-reset] ElevenLabs voice delete returned non-OK",
        );
      }
    } catch (err) {
      log.warn(
        { err, voiceId: previousVoiceId },
        "[test-account-reset] ElevenLabs voice delete threw",
      );
    }
  }

  // Wipe per-user cached audio renders on disk.
  const filesDeleted = deleteUserAudioCache(user.id);

  // Wipe durable cloud-stored audio + asset rows so the test account
  // really does start from a brand-new-user state — without this, the
  // sign-in rehydrate path could pull yesterday's renders back down on
  // the next test run.
  let cloudRowsDeleted = 0;
  try {
    cloudRowsDeleted = await deleteAllUserAudioAssets(user.id, log);
  } catch (err) {
    log.warn(
      { err, userId: user.id },
      "[test-account-reset] cloud audio purge threw",
    );
  }

  // Invalidate any prior sessions so old tokens cannot survive the reset.
  await db.delete(sessionsTable).where(eq(sessionsTable.userId, user.id));

  // Reset all user-state markers — looks like a brand-new account.
  const [reset] = await db
    .update(usersTable)
    .set({
      customVoiceId: null,
      customVoiceName: null,
      chosenMeditationId: null,
      meditationGeneratedAt: null,
      updatedAt: new Date(),
    })
    .where(eq(usersTable.id, user.id))
    .returning();

  log.info(
    {
      userId: user.id,
      email: user.email,
      previousVoiceId,
      audioFilesDeleted: filesDeleted,
      cloudRowsDeleted,
    },
    "[test-account-reset] reset test account to brand-new state",
  );

  return reset;
}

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
  const isTestAccount = isTestAccountEmail(email);

  try {
    const [existing] = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.email, email))
      .limit(1);

    let user: User | undefined = existing;
    let justAutoCreated = false;

    if (isTestAccount && !user) {
      // Auto-provision the test account on first sign-in. The supplied
      // password is what locks future sign-ins; whoever knows it can keep
      // re-resetting the account.
      const passwordHash = await hashPassword(password);
      const [created] = await db
        .insert(usersTable)
        .values({ email, passwordHash })
        .returning();
      user = created;
      justAutoCreated = true;
      req.log.info(
        { userId: user.id, email: user.email },
        "[test-account-reset] auto-created test account on first sign-in",
      );
    }

    if (!user) {
      res.status(401).json({
        error: "invalid_credentials",
        message: "Email or password is incorrect",
      });
      return;
    }

    // Verify the supplied password unless we just auto-created the user
    // with that exact password (in which case verification is redundant).
    if (!justAutoCreated) {
      const ok = await verifyPassword(password, user.passwordHash);
      if (!ok) {
        res.status(401).json({
          error: "invalid_credentials",
          message: "Email or password is incorrect",
        });
        return;
      }
    }

    // Reset the test account on every sign-in (including the very first
    // one — that just no-ops the DB markers but clears any stale cache /
    // lingering ElevenLabs voice state from a previous server lifecycle).
    if (isTestAccount) {
      user = await resetTestAccount(req.log, user);
    }

    const token = generateToken();
    await db.insert(sessionsTable).values({ token, userId: user.id });

    res.json({ token, user: await publicUser(user) });
  } catch (err) {
    req.log.error({ err }, "signin error");
    res.status(500).json({ error: "internal_error", message: "Could not sign you in" });
  }
});

router.get("/me", requireAuth, async (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  res.json({ user: await publicUser(req.user) });
});

/**
 * Update the signed-in user's profile (currently just the display name).
 * Trims whitespace, validates non-empty, and writes the new value to the
 * users table. Returns the freshly serialized public user so the client
 * can swap its in-memory copy without a follow-up `/me` round-trip.
 */
router.patch("/me", requireAuth, async (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  const parsed = updateProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation_failed",
      message: parsed.error.issues[0]?.message ?? "Invalid profile update",
    });
    return;
  }

  try {
    const [updated] = await db
      .update(usersTable)
      .set({ name: parsed.data.name, updatedAt: new Date() })
      .where(eq(usersTable.id, req.user.id))
      .returning();
    if (!updated) {
      res.status(404).json({ error: "not_found", message: "User not found" });
      return;
    }
    res.json({ user: await publicUser(updated) });
  } catch (err) {
    req.log.error({ err }, "profile update error");
    res
      .status(500)
      .json({ error: "internal_error", message: "Could not update your profile" });
  }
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

export { TEST_ACCOUNT_EMAIL };
export default router;
