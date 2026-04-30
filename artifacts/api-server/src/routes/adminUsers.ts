/**
 * Owner-only "Manage users" routes (Task #370).
 * ───────────────────────────────────────────────
 * Small support-and-testing surface that lets the owner look any user
 * up by email and perform two destructive actions:
 *   1. reset their password to a value the owner sets, and
 *   2. zero their generation quotas.
 *
 * Owner-gating mirrors the pattern already used by
 * `routes/adminMeditations.ts` — the same `isOwnerEmail` seam, the
 * same `requireAuth` order, the same `ensureOwner` helper. Non-owners
 * always get a 403 from the server, and the mobile UI hides the entry
 * row so they never even reach this router in the first place.
 *
 * The third action (reset quotas) is intentionally NOT implemented
 * here — the existing `/api/admin/meditations/reset-user-generations`
 * endpoint already does the work and already returns the refreshed
 * counters in its response. The mobile screen simply calls into it.
 */

import { Router } from "express";
import { db, sessionsTable, usersTable, type User } from "@workspace/db";
import { desc, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { requireAuth } from "../middlewares/requireAuth";
import { hashPassword } from "../lib/auth";
import { getUserTier, isOwnerEmail } from "../lib/access";

const router = Router();

function ensureOwner(user: User | undefined): user is User {
  return Boolean(user && isOwnerEmail(user.email));
}

// ─── Shared serializer ─────────────────────────────────────────────────────
//
// The mobile admin screen needs enough to render a "result card" for
// the matched user: identity (id, email, name), tier label, and the
// two quota counters with the month key. We deliberately do NOT echo
// the password hash, custom voice id, or any other field the owner
// has no business poking at from this screen.

interface AdminUserView {
  id: string;
  email: string;
  name: string | null;
  tier: "free" | "premium";
  freeGenerationsUsed: number;
  paidGenerationsCount: number;
  paidGenerationsMonthKey: string | null;
}

async function serializeUser(user: User): Promise<AdminUserView> {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    tier: await getUserTier(user),
    freeGenerationsUsed: user.freeGenerationsUsed ?? 0,
    paidGenerationsCount: user.paidGenerationsCount ?? 0,
    paidGenerationsMonthKey: user.paidGenerationsMonthKey ?? null,
  };
}

// ─── Schemas ──────────────────────────────────────────────────────────────

const lookupQuerySchema = z.object({
  email: z
    .string()
    .trim()
    .min(3, "Email is required")
    .max(254, "Email is too long")
    .email("Enter a valid email"),
});

// Listing schema for GET /. Fixed page size keeps the contract narrow;
// the only knob the caller has is `offset`. Cap is generous (100k) — at
// that scale the owner is past the point of pageable lists anyway.
const LIST_PAGE_SIZE = 50;
const listQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

// Separate view shape for the list endpoint so we can add new fields
// (createdAt, grouped usage object) without touching the existing
// AdminUserView contract that the lookup / set-password responses
// already return. Lookup callers keep their narrower shape; list
// callers get the richer shape they need.
interface AdminUserListItem {
  id: string;
  email: string;
  name: string | null;
  tier: "free" | "premium";
  createdAt: string;
  usage: {
    freeGenerationsUsed: number;
    paidGenerationsCount: number;
    paidGenerationsMonthKey: string | null;
  };
}

async function serializeUserListItem(user: User): Promise<AdminUserListItem> {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    tier: await getUserTier(user),
    createdAt: user.createdAt.toISOString(),
    usage: {
      freeGenerationsUsed: user.freeGenerationsUsed ?? 0,
      paidGenerationsCount: user.paidGenerationsCount ?? 0,
      paidGenerationsMonthKey: user.paidGenerationsMonthKey ?? null,
    },
  };
}

// Password rule mirrors the signup / reset-password rule in routes/auth.ts —
// a single `min(6)` check. Kept literal here (rather than imported from
// auth.ts) to avoid an import cycle and to make it obvious at the
// schema boundary what the contract is.
const setPasswordSchema = z.object({
  email: z
    .string()
    .trim()
    .min(3, "Email is required")
    .max(254, "Email is too long")
    .email("Enter a valid email"),
  password: z.string().min(6, "Password must be at least 6 characters"),
});

// ─── Routes ───────────────────────────────────────────────────────────────

// GET /api/admin/users/lookup?email=foo@bar
router.get("/lookup", requireAuth, async (req, res) => {
  if (!ensureOwner(req.user)) {
    res.status(403).json({ error: "forbidden", message: "Owner only" });
    return;
  }
  const parsed = lookupQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation_failed",
      message: parsed.error.issues[0]?.message ?? "Invalid email",
    });
    return;
  }

  // Match case-insensitively — the users table preserves whatever was
  // posted at signup, but humans rarely remember their own casing.
  const emailLower = parsed.data.email.toLowerCase();
  try {
    const [found] = await db
      .select()
      .from(usersTable)
      .where(sql`lower(${usersTable.email}) = ${emailLower}`)
      .limit(1);
    if (!found) {
      res.status(404).json({
        error: "user_not_found",
        message: `No user found with email ${parsed.data.email}`,
      });
      return;
    }
    res.json({ user: await serializeUser(found) });
  } catch (err) {
    req.log.error({ err }, "[adminUsers] lookup failed");
    res
      .status(500)
      .json({ error: "internal_error", message: "Could not look up user" });
  }
});

// POST /api/admin/users/set-password
//
// On success the target user's password is replaced and EVERY existing
// session for that user is revoked, so any device that was signed in
// gets bounced back to the sign-in screen. We never echo the password
// (or its hash) back in the response — only the refreshed user view.
router.post("/set-password", requireAuth, async (req, res) => {
  if (!ensureOwner(req.user)) {
    res.status(403).json({ error: "forbidden", message: "Owner only" });
    return;
  }
  const parsed = setPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation_failed",
      message: parsed.error.issues[0]?.message ?? "Invalid request",
    });
    return;
  }

  const emailLower = parsed.data.email.toLowerCase();
  try {
    const [target] = await db
      .select()
      .from(usersTable)
      .where(sql`lower(${usersTable.email}) = ${emailLower}`)
      .limit(1);
    if (!target) {
      res.status(404).json({
        error: "user_not_found",
        message: `No user found with email ${parsed.data.email}`,
      });
      return;
    }

    const passwordHash = await hashPassword(parsed.data.password);
    const [updated] = await db
      .update(usersTable)
      .set({ passwordHash, updatedAt: new Date() })
      .where(eq(usersTable.id, target.id))
      .returning();
    if (!updated) {
      // Race: target row vanished between the lookup and the update.
      res.status(404).json({
        error: "user_not_found",
        message: "User no longer exists",
      });
      return;
    }

    // Kill every existing session — anything stolen / lingering on
    // another device is now revoked, matching the security posture of
    // the public reset-password flow in routes/auth.ts.
    await db.delete(sessionsTable).where(eq(sessionsTable.userId, target.id));

    req.log.info(
      {
        targetUserId: target.id,
        targetEmail: target.email,
        actorEmail: req.user?.email,
      },
      "[adminUsers] reset target user password and revoked sessions",
    );

    res.json({ ok: true, user: await serializeUser(updated) });
  } catch (err) {
    req.log.error({ err }, "[adminUsers] set-password failed");
    res
      .status(500)
      .json({ error: "internal_error", message: "Could not reset password" });
  }
});

// GET /api/admin/users?offset=0
//
// Owner-only paginated list of users, newest sign-ups first. Page size
// is fixed at 50; the only paging knob the caller has is `offset`.
// Returns `hasMore` so the client doesn't need a separate count query
// (we fetch one extra row and trim it off the response).
router.get("/", requireAuth, async (req, res) => {
  if (!ensureOwner(req.user)) {
    res.status(403).json({ error: "forbidden", message: "Owner only" });
    return;
  }
  const parsed = listQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation_failed",
      message: parsed.error.issues[0]?.message ?? "Invalid query",
    });
    return;
  }

  const offset = parsed.data.offset;
  try {
    const rows = await db
      .select()
      .from(usersTable)
      .orderBy(desc(usersTable.createdAt), desc(usersTable.id))
      .limit(LIST_PAGE_SIZE + 1)
      .offset(offset);

    const hasMore = rows.length > LIST_PAGE_SIZE;
    const page = hasMore ? rows.slice(0, LIST_PAGE_SIZE) : rows;
    const users = await Promise.all(page.map(serializeUserListItem));

    res.json({
      users,
      hasMore,
      nextOffset: hasMore ? offset + LIST_PAGE_SIZE : null,
    });
  } catch (err) {
    req.log.error({ err }, "[adminUsers] list failed");
    res
      .status(500)
      .json({ error: "internal_error", message: "Could not load users" });
  }
});

export default router;
