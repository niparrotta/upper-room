/**
 * Special-case email access rules.
 *
 * - "Unlimited" emails: bypass the one-meditation-per-user free tier lock
 *   everywhere it is enforced (clone-voice, generate, upgrade status checks).
 * - Test email: every successful sign-in resets this account back to a
 *   brand-new-user state so the owner can re-test the onboarding/voice-cloning
 *   flow without manually creating a fresh account each time.
 *
 * Both checks are case-insensitive on the local-part as well as the domain
 * since the auth router normalizes incoming email addresses to lower case.
 */

const UNLIMITED_EMAILS: ReadonlySet<string> = new Set([
  "niparrotta@gmail.com",
]);

export const TEST_ACCOUNT_EMAIL = "tester@romans122.app";

function normalize(email: string | null | undefined): string {
  return (email ?? "").trim().toLowerCase();
}

export function isUnlimitedEmail(email: string | null | undefined): boolean {
  return UNLIMITED_EMAILS.has(normalize(email));
}

export function isTestAccountEmail(email: string | null | undefined): boolean {
  return normalize(email) === TEST_ACCOUNT_EMAIL;
}

// ─── Premium gating ────────────────────────────────────────────────────────
//
// Single seam for "is this user a premium user?" — used everywhere we need
// to gate access to premium-only meditations. For now this is backed by the
// existing unlimited-emails allowlist so the owner can preview premium
// content during testing. The day we wire a real subscription system
// (Stripe / RevenueCat / Apple IAP / etc.), this is the ONE place to swap
// the implementation — every visibility/lock helper below funnels through
// it. Do NOT inline `isUnlimitedEmail` at any other call site for premium
// decisions; future readers should be able to grep `isPremiumUser` and
// find every piece of code that depends on premium status.
export function isPremiumUser(
  user: { email: string | null | undefined } | null | undefined,
): boolean {
  if (!user) return false;
  return isUnlimitedEmail(user.email);
}

/**
 * Public-facing tier label. Mirrors `isPremiumUser` exactly — kept as a
 * separate helper so the auth route can stamp a stable `tier` field onto
 * the public user payload without leaking the email allowlist or any
 * other implementation detail to the client. Every screen that needs
 * to render "Free" vs "Premium" reads this field instead of recomputing
 * the rule client-side.
 */
export type UserTier = "free" | "premium";

export function getUserTier(
  user: { email: string | null | undefined } | null | undefined,
): UserTier {
  return isPremiumUser(user) ? "premium" : "free";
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
 * Rule: a non-premium user sees only `isFree` meditations. A premium user
 * sees every active meditation regardless of tier. With zero `isPremium`
 * meditations in the library today this is effectively a no-op for free
 * users, but the moment a premium meditation is added to the data it is
 * automatically hidden from free users via this helper.
 */
export function isMeditationVisibleToUser(
  meditation: MeditationGate,
  user: { email: string | null | undefined } | null | undefined,
): boolean {
  if (isPremiumUser(user)) return true;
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
export function isMeditationLockedForUser(
  meditation: MeditationGate,
  user: { email: string | null | undefined } | null | undefined,
): boolean {
  if (isPremiumUser(user)) return false;
  return meditation.isPremium;
}
