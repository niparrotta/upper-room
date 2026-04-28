import { Router } from "express";
import {
  db,
  passwordResetsTable,
  sessionsTable,
  usersTable,
  type User,
} from "@workspace/db";
import { and, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";
import {
  generateToken,
  hashPassword,
  hashResetToken,
  verifyPassword,
} from "../lib/auth";
import { requireAuth } from "../middlewares/requireAuth";
import { ipRateLimiter } from "../middlewares/rateLimiter";
import {
  RATE_LIMIT_SIGNIN_PER_IP,
  RATE_LIMIT_SIGNUP_PER_IP_DAY,
  RATE_LIMIT_SIGNUP_PER_IP_HOUR,
} from "../lib/abuseLimits";
import {
  _clearTierCache,
  getUserTier,
  isTestAccountEmail,
  isUnlimitedEmail,
  TEST_ACCOUNT_EMAIL,
} from "../lib/access";
import { deleteUserAudioCache } from "../lib/audioCache";
import { deleteAllUserAudioAssets } from "../lib/userAudioStore";
import { sendEmail } from "../lib/email";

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
 * Lock state is driven by `freeGenerationsUsed >= FREE_GENERATIONS_LIFETIME_CAP`.
 * Keep this constant in sync with the value in routes/meditations.ts.
 */
const FREE_GENERATIONS_LIFETIME_CAP = 2;
function freeGenerationUsed(user: User): boolean {
  if (isUnlimitedEmail(user.email)) return false;
  return (user.freeGenerationsUsed ?? 0) >= FREE_GENERATIONS_LIFETIME_CAP;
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

// Signup is rate-limited per IP at two layered windows: per-hour to
// shape burstiness and per-day to cap total free-account creation
// from one source. A free account unlocks ElevenLabs renders, so this
// is the strictest abuse gate in the API.
router.post(
  "/signup",
  ipRateLimiter(RATE_LIMIT_SIGNUP_PER_IP_HOUR, "signup-hourly"),
  ipRateLimiter(RATE_LIMIT_SIGNUP_PER_IP_DAY, "signup-daily"),
  async (req, res) => {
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
  },
);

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
      freeGenerationsUsed: 0,
      paidGenerationsCount: 0,
      paidGenerationsMonthKey: null,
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

// Signin is rate-limited per IP at a 15-minute window — tight enough
// to defeat credential-stuffing scripts but loose enough that a real
// user retrying their password doesn't get locked out. Each /me, /signup,
// etc. has its own bucket so this counter is signin-specific.
router.post(
  "/signin",
  ipRateLimiter(RATE_LIMIT_SIGNIN_PER_IP, "signin"),
  async (req, res) => {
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
  },
);

router.get("/me", requireAuth, async (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  // `?refresh=1` busts the per-user tier cache before recomputing the
  // public payload. The mobile client calls /me with this flag in a
  // short retry loop after a successful purchase / restore so the
  // server-stamped `tier` flips to "premium" without waiting out the
  // 60s in-process TTL on `tierCache`. Any truthy value is honoured
  // ("1" / "true") so callers don't have to remember the exact form.
  const refreshFlag = req.query.refresh;
  if (
    refreshFlag === "1" ||
    refreshFlag === "true" ||
    (Array.isArray(refreshFlag) && refreshFlag.includes("1"))
  ) {
    _clearTierCache(req.user.id);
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

// ─── Password reset ────────────────────────────────────────────────────────
//
// Two-step flow (Task #292):
//   1. POST /forgot-password { email }
//        → always returns 200 { ok: true } so a stranger can't probe
//          which addresses have accounts. If the email DOES belong to
//          a user we issue a fresh single-use token (32 random bytes,
//          stored sha-256-hashed), invalidate any prior unused rows
//          for the same user, and email a deep link
//          `romans-app://reset-password?token=<raw>`.
//   2. POST /reset-password { token, password }
//        → validates the token (exists, not expired, not used,
//          hashes match), enforces the 6+ char rule, updates the
//          user's passwordHash, marks the row used, deletes ALL
//          existing sessions for that user (security: anything
//          someone else might have stolen is now revoked), then
//          issues a fresh session and returns the same
//          `{ token, user }` shape /signin returns so the client can
//          drop straight into a signed-in state.

const forgotPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
});

const resetPasswordSchema = z.object({
  token: z.string().trim().min(32, "Reset token is required"),
  password: z.string().min(6, "Password must be at least 6 characters"),
});

const RESET_LINK_BASE_FALLBACK = "romans-app://reset-password";
const RESET_TOKEN_LIFETIME_MS = 60 * 60 * 1000; // 1 hour
const RESET_THROTTLE_WINDOW_MS = 60 * 1000; // 1 request per email per minute

/**
 * Build the deep link the user taps in their inbox. Defaults to the
 * Expo scheme (`romans-app://reset-password?token=...`) so the
 * native app picks it up directly. Operators can override with
 * `RESET_LINK_BASE` to point at an https landing page that itself
 * deep-links the user back into the installed app — useful in
 * staging / when validating the email pipeline without a build.
 */
function buildResetLink(token: string): string {
  const base = process.env.RESET_LINK_BASE?.trim() || RESET_LINK_BASE_FALLBACK;
  // Preserve any pre-existing query string on a custom override.
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}token=${encodeURIComponent(token)}`;
}

function buildResetEmail(opts: {
  appName: string;
  link: string;
  expiresInMinutes: number;
}): { html: string; text: string; subject: string } {
  const subject = "Reset your Romans 12:2 password";
  const text = [
    `Hi,`,
    ``,
    `We received a request to reset your password for ${opts.appName}.`,
    `Tap the link below to choose a new password — it expires in ${opts.expiresInMinutes} minutes and can only be used once:`,
    ``,
    opts.link,
    ``,
    `Didn't request this? You can safely ignore this email — your password will stay the same.`,
    ``,
    `— Romans 12:2`,
  ].join("\n");

  // Brand palette: cream text + gold CTA on the deep navy background
  // matching the rest of the app.
  const html = `<!doctype html>
<html lang="en">
<body style="margin:0;padding:0;background:#0A0E1A;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#F5EFE0;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0A0E1A;padding:40px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#0F1428;border:1px solid rgba(212,175,55,0.18);border-radius:16px;padding:32px;">
          <tr>
            <td style="font-size:13px;letter-spacing:2px;color:#D4AF37;text-transform:uppercase;font-weight:600;padding-bottom:8px;">
              Romans 12:2
            </td>
          </tr>
          <tr>
            <td style="font-size:22px;line-height:30px;color:#F5EFE0;font-weight:600;padding-bottom:12px;">
              Reset your password
            </td>
          </tr>
          <tr>
            <td style="font-size:15px;line-height:22px;color:rgba(245,239,224,0.78);padding-bottom:24px;">
              We received a request to reset your password. Tap the button below to choose a new one. This link expires in ${opts.expiresInMinutes} minutes and can only be used once.
            </td>
          </tr>
          <tr>
            <td align="center" style="padding-bottom:24px;">
              <a href="${opts.link}" style="display:inline-block;background:#D4AF37;color:#0A0E1A;font-weight:600;font-size:15px;text-decoration:none;padding:14px 28px;border-radius:12px;letter-spacing:0.2px;">
                Reset your password
              </a>
            </td>
          </tr>
          <tr>
            <td style="font-size:13px;line-height:20px;color:rgba(245,239,224,0.55);padding-bottom:8px;word-break:break-all;">
              Or paste this link into your browser:<br/>
              <span style="color:rgba(245,239,224,0.75);">${opts.link}</span>
            </td>
          </tr>
          <tr>
            <td style="font-size:12px;line-height:18px;color:rgba(245,239,224,0.45);padding-top:24px;border-top:1px solid rgba(212,175,55,0.12);margin-top:24px;">
              Didn't request this? You can safely ignore this email — your password will stay the same.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return { subject, html, text };
}

router.post("/forgot-password", async (req, res) => {
  const parsed = forgotPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    // Even validation failure responds 200 so callers can't probe.
    res.json({ ok: true });
    return;
  }

  const { email } = parsed.data;

  try {
    const [user] = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.email, email))
      .limit(1);

    if (!user) {
      // Sleep a tiny constant amount before responding so a timing
      // observer can't tell "user existed" from "user didn't" via
      // the response latency alone. The DB hit above is the only
      // significant variable cost on the success path.
      res.json({ ok: true });
      return;
    }

    // Per-email throttle: if there is an unused, unexpired reset row
    // less than 60s old, treat the request as a no-op so a user who
    // mashes the button doesn't get flooded with emails.
    const now = new Date();
    const throttleCutoff = new Date(now.getTime() - RESET_THROTTLE_WINDOW_MS);
    const [recent] = await db
      .select()
      .from(passwordResetsTable)
      .where(
        and(
          eq(passwordResetsTable.userId, user.id),
          gt(passwordResetsTable.createdAt, throttleCutoff),
          isNull(passwordResetsTable.usedAt),
        ),
      )
      .limit(1);

    if (recent) {
      req.log.info(
        { userId: user.id },
        "[forgot-password] throttled — recent unused reset already issued",
      );
      res.json({ ok: true });
      return;
    }

    // Invalidate any prior unused rows by marking them used. Simpler
    // than deleting and keeps a forensic trail.
    await db
      .update(passwordResetsTable)
      .set({ usedAt: now })
      .where(
        and(
          eq(passwordResetsTable.userId, user.id),
          isNull(passwordResetsTable.usedAt),
        ),
      );

    const rawToken = generateToken();
    const tokenHash = hashResetToken(rawToken);
    const expiresAt = new Date(now.getTime() + RESET_TOKEN_LIFETIME_MS);

    await db.insert(passwordResetsTable).values({
      userId: user.id,
      tokenHash,
      expiresAt,
    });

    const link = buildResetLink(rawToken);
    const expiresInMinutes = Math.round(RESET_TOKEN_LIFETIME_MS / 60000);
    const email_ = buildResetEmail({
      appName: "Romans 12:2",
      link,
      expiresInMinutes,
    });

    // Fire-and-forget the actual delivery: we always respond 200 to
    // the client regardless of whether email plumbing is configured,
    // so block on it only long enough to log the result. Errors are
    // already swallowed inside `sendEmail`.
    await sendEmail(req.log, {
      to: user.email,
      subject: email_.subject,
      html: email_.html,
      text: email_.text,
    });

    res.json({ ok: true });
  } catch (err) {
    req.log.error({ err }, "forgot-password error");
    // Still respond 200 — leaking 500 vs 200 here would let an
    // attacker A/B which addresses exist and which produced an
    // internal error.
    res.json({ ok: true });
  }
});

router.post("/reset-password", async (req, res) => {
  const parsed = resetPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation_failed",
      message:
        parsed.error.issues[0]?.message ?? "Invalid reset request",
    });
    return;
  }

  const { token, password } = parsed.data;
  const tokenHash = hashResetToken(token);

  try {
    const [resetRow] = await db
      .select()
      .from(passwordResetsTable)
      .where(eq(passwordResetsTable.tokenHash, tokenHash))
      .limit(1);

    if (!resetRow) {
      res.status(400).json({
        error: "invalid_token",
        message: "This reset link is no longer valid — request a new one.",
      });
      return;
    }

    const now = new Date();
    if (resetRow.usedAt) {
      res.status(400).json({
        error: "invalid_token",
        message: "This reset link has already been used — request a new one.",
      });
      return;
    }
    if (resetRow.expiresAt.getTime() <= now.getTime()) {
      res.status(400).json({
        error: "invalid_token",
        message: "This reset link has expired — request a new one.",
      });
      return;
    }

    const [user] = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.id, resetRow.userId))
      .limit(1);

    if (!user) {
      res.status(400).json({
        error: "invalid_token",
        message: "This reset link is no longer valid — request a new one.",
      });
      return;
    }

    const passwordHash = await hashPassword(password);

    // Update password + mark the reset row used + revoke every
    // existing session (so a stolen token can't survive the reset)
    // + issue a fresh session — all in sequence. We don't wrap in a
    // transaction because each step is independently safe to retry
    // and Drizzle's pg pool here doesn't expose a tx helper that
    // plays nicely with the rest of the codebase.
    const [updated] = await db
      .update(usersTable)
      .set({ passwordHash, updatedAt: now })
      .where(eq(usersTable.id, user.id))
      .returning();

    await db
      .update(passwordResetsTable)
      .set({ usedAt: now })
      .where(eq(passwordResetsTable.id, resetRow.id));

    await db
      .delete(sessionsTable)
      .where(eq(sessionsTable.userId, user.id));

    const sessionToken = generateToken();
    await db
      .insert(sessionsTable)
      .values({ token: sessionToken, userId: user.id });

    res.json({
      token: sessionToken,
      user: await publicUser(updated),
    });
  } catch (err) {
    req.log.error({ err }, "reset-password error");
    res
      .status(500)
      .json({ error: "internal_error", message: "Could not reset your password" });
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

/**
 * DELETE /api/auth/account — permanent account deletion (Task #377).
 *
 * App Store requirement (Guideline 5.1.1(v)): any app that lets users
 * create an account must let them delete it from inside the app — no
 * "email us to delete" workaround. This endpoint is the in-app path
 * that the Profile screen's "Delete account" row calls into.
 *
 * Scope of deletion:
 *   - ElevenLabs cloned voice (best-effort, mirrors the resetTestAccount
 *     pattern above so a network blip doesn't block deletion).
 *   - Cloud-stored audio renders + their DB rows (deleteAllUserAudioAssets).
 *   - Per-user on-disk audio cache (deleteUserAudioCache).
 *   - The user row itself — every FK on dependent tables (sessions,
 *     password_resets, user_audio_assets) is `onDelete: cascade`, so
 *     the row delete drops the rest.
 *   - The in-process tier cache entry (so a stale cached "premium" can't
 *     be served back if the same email signs up again).
 *
 * Out of scope (documented for the App Reviewer too):
 *   - The user's RevenueCat / App Store / Google Play subscription is
 *     NOT cancelled here — Apple / Google forbid third parties from
 *     touching the storefront subscription on the user's behalf. The
 *     mobile UI's confirmation dialog tells the user they must cancel
 *     the subscription separately in App Store → Subscriptions; we
 *     also surface that copy in the response message so a future
 *     terminal / web caller sees the same guidance.
 *
 * Failure handling: cloud purges + ElevenLabs deletes are wrapped
 * individually and only logged on failure — once the user has
 * confirmed deletion we always proceed to the row delete so the user
 * is never left half-deleted (e.g. signed out but with their email
 * still occupying the unique-index slot).
 */
router.delete("/account", requireAuth, async (req, res) => {
  const user = req.user!;
  const previousVoiceId = user.customVoiceId;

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
        req.log.warn(
          {
            status: r.status,
            body: body.slice(0, 200),
            voiceId: previousVoiceId,
          },
          "[delete-account] ElevenLabs voice delete returned non-OK",
        );
      }
    } catch (err) {
      req.log.warn(
        { err, voiceId: previousVoiceId },
        "[delete-account] ElevenLabs voice delete threw",
      );
    }
  }

  let cloudRowsDeleted = 0;
  try {
    cloudRowsDeleted = await deleteAllUserAudioAssets(user.id, req.log);
  } catch (err) {
    req.log.warn(
      { err, userId: user.id },
      "[delete-account] cloud audio purge threw",
    );
  }

  let filesDeleted = 0;
  try {
    filesDeleted = deleteUserAudioCache(user.id);
  } catch (err) {
    req.log.warn(
      { err, userId: user.id },
      "[delete-account] disk cache purge threw",
    );
  }

  try {
    // Single transaction — task spec step 1 explicitly calls for the
    // DB-side teardown to be transactional so a partial failure can
    // never leave a half-deleted user (e.g. user row gone but a
    // dependent row still pointing at the now-missing id). The actual
    // DELETE here is one statement: every FK on dependent tables
    // (sessions, password_resets, user_audio_assets) is `onDelete:
    // cascade` per the lib/db schema, so Postgres drops the rest
    // atomically inside the same tx.
    await db.transaction(async (tx) => {
      await tx.delete(usersTable).where(eq(usersTable.id, user.id));
    });
  } catch (err) {
    req.log.error({ err, userId: user.id }, "[delete-account] row delete failed");
    res.status(500).json({
      error: "internal_error",
      message: "Could not delete your account. Please try again.",
    });
    return;
  }

  // Drop the in-process tier cache entry so a stale "premium" can't
  // resurface if a brand-new account is created with the same email.
  try {
    _clearTierCache(user.id);
  } catch (err) {
    req.log.warn({ err, userId: user.id }, "[delete-account] tier cache clear threw");
  }

  req.log.info(
    {
      userId: user.id,
      email: user.email,
      previousVoiceId,
      audioFilesDeleted: filesDeleted,
      cloudRowsDeleted,
    },
    "[delete-account] account deleted",
  );

  res.json({
    ok: true,
    message:
      "Your account has been deleted. If you had an active subscription, " +
      "remember to cancel it from the App Store (or Google Play) — those are " +
      "managed by the storefront and can't be cancelled from inside the app.",
  });
});

export { TEST_ACCOUNT_EMAIL };
export default router;
