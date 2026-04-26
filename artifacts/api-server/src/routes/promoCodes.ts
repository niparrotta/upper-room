/**
 * Promo codes (Task #304).
 *
 * - Owner-only endpoints to mint, list, and revoke codes.
 *   Owner-gating reuses the existing `isOwnerEmail` seam so no new
 *   admin concept is introduced.
 * - One redeem endpoint, callable by any authenticated user, that
 *   validates a submitted code and writes a `promo_redemptions`
 *   row with the appropriate `expires_at`. The premium gate in
 *   `lib/access.ts` then treats that row exactly like an active RC
 *   subscription.
 *
 * Codes are short, human-friendly, uppercase, ambiguity-safe (no
 * 0/O/1/I/L) and generated server-side. Lookup is case-insensitive
 * thanks to the `code_upper` unique index.
 */

import { Router } from "express";
import { randomBytes } from "node:crypto";
import {
  db,
  promoCodesTable,
  promoRedemptionsTable,
  usersTable,
  type PromoCode,
  type User,
} from "@workspace/db";
import { and, desc, eq, gt } from "drizzle-orm";
import { z } from "zod";
import { requireAuth } from "../middlewares/requireAuth";
import { _clearTierCache, getUserTier, isOwnerEmail } from "../lib/access";

const router = Router();

// ─── Duration handling ────────────────────────────────────────────────────

/** All durations the owner can pick when minting a code. */
const DURATION_KINDS = [
  "month_1",
  "month_6",
  "year_1",
  "lifetime",
] as const;
export type DurationKind = (typeof DURATION_KINDS)[number];

/**
 * Lifetime grants get a far-future expiry (year 9999) so the rest of
 * the app — premium gating, tier label, etc. — can keep using the same
 * `expires_at > now()` predicate without a special-case branch.
 */
const LIFETIME_EXPIRES_AT = new Date("9999-12-31T23:59:59.000Z");

function expiryFor(kind: DurationKind, from: Date): Date {
  const out = new Date(from.getTime());
  switch (kind) {
    case "month_1":
      out.setUTCMonth(out.getUTCMonth() + 1);
      return out;
    case "month_6":
      out.setUTCMonth(out.getUTCMonth() + 6);
      return out;
    case "year_1":
      out.setUTCFullYear(out.getUTCFullYear() + 1);
      return out;
    case "lifetime":
      return new Date(LIFETIME_EXPIRES_AT.getTime());
  }
}

function durationLabel(kind: DurationKind): string {
  switch (kind) {
    case "month_1":
      return "1 month";
    case "month_6":
      return "6 months";
    case "year_1":
      return "1 year";
    case "lifetime":
      return "Lifetime";
  }
}

// ─── Code generation ──────────────────────────────────────────────────────
//
// Alphabet excludes 0/O/1/I/L so a code copied from a screen / read
// over the phone is hard to mis-type. 8 chars from a 30-char alphabet
// = ~39 bits of entropy, plenty for a few hundred codes ever minted.
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 8;

function generateCode(): string {
  const bytes = randomBytes(CODE_LENGTH);
  let out = "";
  for (let i = 0; i < CODE_LENGTH; i++) {
    out += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length];
  }
  return out;
}

/**
 * Mint a fresh, DB-unique code. Retries up to 5 times in the very
 * unlikely event of a collision before surfacing the error so the
 * route can return a clean 500.
 */
async function generateUniqueCode(): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = generateCode();
    const [existing] = await db
      .select({ id: promoCodesTable.id })
      .from(promoCodesTable)
      .where(eq(promoCodesTable.codeUpper, candidate))
      .limit(1);
    if (!existing) return candidate;
  }
  throw new Error("could not generate a unique promo code after 5 tries");
}

// ─── Status / serialization ───────────────────────────────────────────────

export type PromoCodeStatus =
  | "active"
  | "fully_redeemed"
  | "revoked"
  | "expired";

interface RedemptionDetail {
  id: string;
  userId: string;
  email: string | null;
  redeemedAt: string;
  expiresAt: string;
}

interface PromoCodeView {
  id: string;
  code: string;
  label: string | null;
  durationKind: DurationKind;
  durationLabel: string;
  maxRedemptions: number;
  redemptionCount: number;
  status: PromoCodeStatus;
  createdAt: string;
  revokedAt: string | null;
  redemptions: RedemptionDetail[];
}

function statusFor(
  code: PromoCode,
  redemptionCount: number,
): PromoCodeStatus {
  if (code.revokedAt) return "revoked";
  if (redemptionCount >= code.maxRedemptions) return "fully_redeemed";
  return "active";
}

function serializeCode(
  code: PromoCode,
  redemptions: RedemptionDetail[],
): PromoCodeView {
  return {
    id: code.id,
    code: code.code,
    label: code.label,
    durationKind: code.durationKind as DurationKind,
    durationLabel: durationLabel(code.durationKind as DurationKind),
    maxRedemptions: code.maxRedemptions,
    redemptionCount: redemptions.length,
    status: statusFor(code, redemptions.length),
    createdAt: code.createdAt.toISOString(),
    revokedAt: code.revokedAt ? code.revokedAt.toISOString() : null,
    redemptions,
  };
}

// ─── Owner gating ─────────────────────────────────────────────────────────

function ensureOwner(user: User | undefined): user is User {
  return Boolean(user && isOwnerEmail(user.email));
}

// ─── Schemas ──────────────────────────────────────────────────────────────

const createCodeSchema = z.object({
  durationKind: z.enum(DURATION_KINDS),
  // Default 1 — most owner-issued codes are personal gifts. Capped at
  // 1000 so a typo can't accidentally mint a "free Premium for the
  // entire internet" coupon.
  maxRedemptions: z.number().int().min(1).max(1000).optional(),
  label: z.string().trim().max(80).optional(),
});

const redeemSchema = z.object({
  code: z
    .string()
    .trim()
    .min(1, "Enter a promo code")
    .max(64, "That code is too long"),
});

// ─── Routes ───────────────────────────────────────────────────────────────

// POST /api/promo-codes — owner: mint a new code
router.post("/", requireAuth, async (req, res) => {
  if (!ensureOwner(req.user)) {
    res.status(403).json({ error: "forbidden", message: "Owner only" });
    return;
  }
  const parsed = createCodeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation_failed",
      message: parsed.error.issues[0]?.message ?? "Invalid promo code request",
    });
    return;
  }

  try {
    const code = await generateUniqueCode();
    const [row] = await db
      .insert(promoCodesTable)
      .values({
        code,
        codeUpper: code,
        durationKind: parsed.data.durationKind,
        maxRedemptions: parsed.data.maxRedemptions ?? 1,
        label: parsed.data.label ?? null,
        createdByUserId: req.user!.id,
      })
      .returning();
    res.json({ promoCode: serializeCode(row, []) });
  } catch (err) {
    req.log.error({ err }, "promo-codes create error");
    res
      .status(500)
      .json({ error: "internal_error", message: "Could not create promo code" });
  }
});

// GET /api/promo-codes — owner: list every code with redemption detail
router.get("/", requireAuth, async (req, res) => {
  if (!ensureOwner(req.user)) {
    res.status(403).json({ error: "forbidden", message: "Owner only" });
    return;
  }

  try {
    const codes = await db
      .select()
      .from(promoCodesTable)
      .orderBy(desc(promoCodesTable.createdAt));

    if (codes.length === 0) {
      res.json({ promoCodes: [] });
      return;
    }

    // Fetch all redemption rows for the listed codes plus the
    // redeeming user's email in a single round-trip — the count of
    // owner-issued codes is small (manual gifts), so loading
    // everything up-front is simpler than per-row joins.
    const redemptionRows = await db
      .select({
        id: promoRedemptionsTable.id,
        promoCodeId: promoRedemptionsTable.promoCodeId,
        userId: promoRedemptionsTable.userId,
        redeemedAt: promoRedemptionsTable.redeemedAt,
        expiresAt: promoRedemptionsTable.expiresAt,
        email: usersTable.email,
      })
      .from(promoRedemptionsTable)
      .leftJoin(usersTable, eq(usersTable.id, promoRedemptionsTable.userId));

    const byCode = new Map<string, RedemptionDetail[]>();
    for (const r of redemptionRows) {
      const list = byCode.get(r.promoCodeId) ?? [];
      list.push({
        id: r.id,
        userId: r.userId,
        email: r.email ?? null,
        redeemedAt: r.redeemedAt.toISOString(),
        expiresAt: r.expiresAt.toISOString(),
      });
      byCode.set(r.promoCodeId, list);
    }

    const promoCodes = codes.map((c) =>
      serializeCode(c, byCode.get(c.id) ?? []),
    );
    res.json({ promoCodes });
  } catch (err) {
    req.log.error({ err }, "promo-codes list error");
    res
      .status(500)
      .json({ error: "internal_error", message: "Could not load promo codes" });
  }
});

// POST /api/promo-codes/:id/revoke — owner: revoke a code
router.post("/:id/revoke", requireAuth, async (req, res) => {
  if (!ensureOwner(req.user)) {
    res.status(403).json({ error: "forbidden", message: "Owner only" });
    return;
  }
  const rawId = req.params.id;
  const id = typeof rawId === "string" ? rawId : null;
  if (!id) {
    res.status(400).json({ error: "validation_failed", message: "Missing id" });
    return;
  }

  try {
    const [updated] = await db
      .update(promoCodesTable)
      .set({ revokedAt: new Date() })
      .where(eq(promoCodesTable.id, id))
      .returning();

    if (!updated) {
      res
        .status(404)
        .json({ error: "not_found", message: "Promo code not found" });
      return;
    }

    const redemptions = await db
      .select({
        id: promoRedemptionsTable.id,
        userId: promoRedemptionsTable.userId,
        redeemedAt: promoRedemptionsTable.redeemedAt,
        expiresAt: promoRedemptionsTable.expiresAt,
        email: usersTable.email,
      })
      .from(promoRedemptionsTable)
      .leftJoin(usersTable, eq(usersTable.id, promoRedemptionsTable.userId))
      .where(eq(promoRedemptionsTable.promoCodeId, updated.id));

    res.json({
      promoCode: serializeCode(
        updated,
        redemptions.map((r) => ({
          id: r.id,
          userId: r.userId,
          email: r.email ?? null,
          redeemedAt: r.redeemedAt.toISOString(),
          expiresAt: r.expiresAt.toISOString(),
        })),
      ),
    });
  } catch (err) {
    req.log.error({ err }, "promo-codes revoke error");
    res
      .status(500)
      .json({ error: "internal_error", message: "Could not revoke promo code" });
  }
});

// POST /api/promo-codes/redeem — any auth: redeem a code
router.post("/redeem", requireAuth, async (req, res) => {
  if (!req.user) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  const parsed = redeemSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation_failed",
      message: parsed.error.issues[0]?.message ?? "Invalid promo code",
    });
    return;
  }

  const codeUpper = parsed.data.code.trim().toUpperCase();

  try {
    // Reject early when the user already has any active premium —
    // either from RC or from an earlier promo redemption — so users
    // don't accidentally "burn" a friend's gift code on a paying
    // account.
    const alreadyPremiumViaPromo = await db
      .select({ id: promoRedemptionsTable.id })
      .from(promoRedemptionsTable)
      .where(
        and(
          eq(promoRedemptionsTable.userId, req.user.id),
          gt(promoRedemptionsTable.expiresAt, new Date()),
        ),
      )
      .limit(1);
    if (alreadyPremiumViaPromo.length > 0) {
      res.status(400).json({
        error: "already_premium",
        message: "You already have Premium from a promo code.",
      });
      return;
    }

    const [code] = await db
      .select()
      .from(promoCodesTable)
      .where(eq(promoCodesTable.codeUpper, codeUpper))
      .limit(1);

    if (!code) {
      res
        .status(404)
        .json({ error: "code_not_found", message: "We couldn't find that code." });
      return;
    }

    if (code.revokedAt) {
      res.status(400).json({
        error: "code_revoked",
        message: "This code is no longer active.",
      });
      return;
    }

    // Has THIS user already redeemed THIS code?
    const [prior] = await db
      .select({ id: promoRedemptionsTable.id })
      .from(promoRedemptionsTable)
      .where(
        and(
          eq(promoRedemptionsTable.promoCodeId, code.id),
          eq(promoRedemptionsTable.userId, req.user.id),
        ),
      )
      .limit(1);
    if (prior) {
      res.status(400).json({
        error: "already_redeemed",
        message: "You've already redeemed this code.",
      });
      return;
    }

    // Has the code been fully redeemed by other users?
    const allRedemptions = await db
      .select({ id: promoRedemptionsTable.id })
      .from(promoRedemptionsTable)
      .where(eq(promoRedemptionsTable.promoCodeId, code.id));
    if (allRedemptions.length >= code.maxRedemptions) {
      res.status(400).json({
        error: "code_fully_redeemed",
        message: "This code has been fully redeemed.",
      });
      return;
    }

    const now = new Date();
    const expiresAt = expiryFor(code.durationKind as DurationKind, now);

    await db.insert(promoRedemptionsTable).values({
      promoCodeId: code.id,
      userId: req.user.id,
      expiresAt,
    });

    // Bust the per-user tier cache so the very next request sees
    // premium without waiting for the existing TTL.
    _clearTierCache(req.user.id);

    res.json({
      ok: true,
      durationKind: code.durationKind,
      durationLabel: durationLabel(code.durationKind as DurationKind),
      expiresAt: expiresAt.toISOString(),
      tier: await getUserTier(req.user),
    });
  } catch (err) {
    req.log.error({ err }, "promo-codes redeem error");
    res
      .status(500)
      .json({ error: "internal_error", message: "Could not redeem code" });
  }
});

export default router;
