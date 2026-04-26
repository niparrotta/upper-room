/**
 * Special-case email access rules + premium gating.
 *
 * - "Unlimited" emails: bypass the one-meditation-per-user free tier
 *   lock everywhere it is enforced (clone-voice, generate, upgrade
 *   status checks). They are also implicitly treated as premium so
 *   the owner can preview premium content during testing without
 *   needing an active RC subscription.
 * - Test email: every successful sign-in resets this account back to a
 *   brand-new-user state so the owner can re-test the onboarding /
 *   voice-cloning flow without manually creating a fresh account each
 *   time.
 *
 * The premium tier is the source of truth for "can this user see /
 * play / generate this premium meditation?". It funnels through
 * `isPremiumUser`, which queries RevenueCat for the user's active
 * `premium` entitlement (cached in-process for 60s per user). Every
 * call site that gates on premium status MUST go through this seam —
 * grep for `isPremiumUser` to find them all.
 */

import { listCustomerActiveEntitlements } from "@replit/revenuecat-sdk";
import { and, eq, gt } from "drizzle-orm";
import { db, promoRedemptionsTable } from "@workspace/db";
import { getUncachableRevenueCatClient } from "./revenuecatClient";

const UNLIMITED_EMAILS: ReadonlySet<string> = new Set([
  "niparrotta@gmail.com",
]);

/**
 * Owner email — kept as a single canonical value derived from the
 * unlimited list so the promo-codes screen / endpoints can gate on
 * "is this the project owner?" without growing yet another allowlist.
 * The owner is the ONLY account with an unlimited email today; if a
 * second account is ever added to `UNLIMITED_EMAILS`, only the first
 * one stays canonical for owner-only UI/routes — the others remain
 * unlimited but are not owners.
 */
export const OWNER_EMAIL = "niparrotta@gmail.com";

export const TEST_ACCOUNT_EMAIL = "tester@romans122.app";

/** RevenueCat entitlement id that grants Premium access. Must match
 *  `REVENUECAT_ENTITLEMENT_IDENTIFIER` in the mobile client and the
 *  identifier created by `scripts/seedRevenueCat`. */
const PREMIUM_ENTITLEMENT_ID = "premium";

const REVENUECAT_PROJECT_ID = process.env.REVENUECAT_PROJECT_ID ?? "";

function normalize(email: string | null | undefined): string {
  return (email ?? "").trim().toLowerCase();
}

export function isUnlimitedEmail(email: string | null | undefined): boolean {
  return UNLIMITED_EMAILS.has(normalize(email));
}

export function isOwnerEmail(email: string | null | undefined): boolean {
  return normalize(email) === OWNER_EMAIL;
}

export function isTestAccountEmail(email: string | null | undefined): boolean {
  return normalize(email) === TEST_ACCOUNT_EMAIL;
}

// ─── Premium gating ────────────────────────────────────────────────────────

export type UserTier = "free" | "premium";

interface CachedTier {
  tier: UserTier;
  expiresAt: number;
}

const TIER_CACHE_TTL_MS = 60 * 1000;
const tierCache = new Map<string, CachedTier>();

/**
 * Clear the per-user tier cache. With no arguments clears every entry
 * (used by the test suite between fixtures); with a `userId` clears
 * just that one row so a fresh promo-code redemption is reflected on
 * the *next* request without waiting out the 60s TTL.
 */
export function _clearTierCache(userId?: string): void {
  if (userId === undefined) {
    tierCache.clear();
    return;
  }
  tierCache.delete(userId);
}

/**
 * Ask RevenueCat whether a given customer currently holds the premium
 * entitlement. The customer id we send is our local user.id — the
 * mobile client calls `Purchases.logIn(userId)` with the same id so RC
 * attributes purchases to that customer.
 *
 * Returns `false` (and logs) on any error so a transient RevenueCat
 * outage cannot accidentally lock paying users out of premium content
 * for longer than the cache window — the next call retries.
 */
async function fetchPremiumFromRevenueCat(userId: string): Promise<boolean> {
  if (!REVENUECAT_PROJECT_ID) {
    console.warn(
      "[access] REVENUECAT_PROJECT_ID not set — defaulting all users to free",
    );
    return false;
  }
  try {
    const client = await getUncachableRevenueCatClient();
    const result = await listCustomerActiveEntitlements({
      client,
      path: {
        project_id: REVENUECAT_PROJECT_ID,
        customer_id: userId,
      },
    });
    if (result.error) {
      // 404 just means RC has never seen this customer — that's a
      // valid "not premium" signal, not an error worth surfacing.
      const status =
        (result.response as Response | undefined)?.status ?? null;
      if (status === 404) return false;
      console.warn(
        "[access] RevenueCat entitlement lookup failed:",
        result.error,
      );
      return false;
    }
    const items = result.data?.items ?? [];
    return items.some((item) => item.entitlement_id === PREMIUM_ENTITLEMENT_ID);
  } catch (err) {
    console.warn("[access] RevenueCat entitlement lookup threw:", err);
    return false;
  }
}

interface PremiumLookupUser {
  id: string;
  email: string | null | undefined;
}

/**
 * Source-of-truth premium check. Async because it talks to RevenueCat;
 * results are cached for `TIER_CACHE_TTL_MS` per user so request bursts
 * (e.g. a single screen calling several gating helpers) hit the network
 * at most once.
 *
 * Unlimited emails always resolve as premium without an RC round-trip —
 * this is the owner-preview escape hatch and must not be removed
 * without coordinating with the test account workflow.
 */
export async function isPremiumUser(
  user: PremiumLookupUser | null | undefined,
): Promise<boolean> {
  if (!user) return false;
  if (isUnlimitedEmail(user.email)) return true;

  const cached = tierCache.get(user.id);
  const now = Date.now();
  if (cached && cached.expiresAt > now) {
    return cached.tier === "premium";
  }

  // Promo-code redemption (Task #304) — anyone holding a non-expired
  // redemption row is treated exactly the same as a paying RC
  // subscriber. Checked BEFORE RevenueCat so a successful redemption
  // flips the user to premium even when the RC sync is slow / the
  // device hasn't yet re-uploaded its receipts.
  let isPremium = await hasActivePromoRedemption(user.id);
  if (!isPremium) {
    isPremium = await fetchPremiumFromRevenueCat(user.id);
  }
  tierCache.set(user.id, {
    tier: isPremium ? "premium" : "free",
    expiresAt: now + TIER_CACHE_TTL_MS,
  });
  return isPremium;
}

/**
 * Does this user have at least one promo-code redemption whose
 * `expires_at` is still in the future? Lifetime grants are stored as
 * a far-future expiry so the same predicate covers them.
 *
 * Returns `false` (and logs) on any error so a transient DB hiccup
 * cannot accidentally lock paying users out of premium content for
 * longer than the cache window — the next call retries.
 */
async function hasActivePromoRedemption(userId: string): Promise<boolean> {
  try {
    const rows = await db
      .select({ id: promoRedemptionsTable.id })
      .from(promoRedemptionsTable)
      .where(
        and(
          eq(promoRedemptionsTable.userId, userId),
          gt(promoRedemptionsTable.expiresAt, new Date()),
        ),
      )
      .limit(1);
    return rows.length > 0;
  } catch (err) {
    console.warn("[access] promo redemption lookup threw:", err);
    return false;
  }
}

/**
 * Public-facing tier label. Mirrors `isPremiumUser` exactly — kept as a
 * separate helper so the auth route can stamp a stable `tier` field
 * onto the public user payload without leaking the entitlement source
 * to the client. Every screen that needs to render "Free" vs
 * "Premium" reads this field instead of recomputing the rule
 * client-side.
 */
export async function getUserTier(
  user: PremiumLookupUser | null | undefined,
): Promise<UserTier> {
  return (await isPremiumUser(user)) ? "premium" : "free";
}

// ─── Per-meditation visibility / lock rules ────────────────────────────────
//
// Minimal shape we need from a meditation to make the gating decision —
// kept structural so server and any test fixtures can pass plain objects.
export interface MeditationGate {
  isFree: boolean;
  isPremium: boolean;
}

/**
 * Should this meditation appear in the given user's library?
 *
 * Rule: a non-premium user sees only `isFree` meditations. A premium
 * user sees every active meditation regardless of tier.
 */
export async function isMeditationVisibleToUser(
  meditation: MeditationGate,
  user: PremiumLookupUser | null | undefined,
): Promise<boolean> {
  if (await isPremiumUser(user)) return true;
  return meditation.isFree;
}

/**
 * Is this meditation locked (i.e. visible but not playable / not
 * generatable) for the given user? A meditation is locked when it is
 * `isPremium` and the user is not a premium user. Free meditations are
 * never locked by tier — they may still be subject to the existing
 * one-and-done free-tier generation rule, but that lives elsewhere
 * (see `hasUsedFreeGeneration` in routes/meditations.ts).
 */
export async function isMeditationLockedForUser(
  meditation: MeditationGate,
  user: PremiumLookupUser | null | undefined,
): Promise<boolean> {
  if (await isPremiumUser(user)) return false;
  return meditation.isPremium;
}
