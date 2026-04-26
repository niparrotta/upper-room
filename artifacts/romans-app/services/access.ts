/**
 * Client-side mirror of the server's special-case email access rules.
 *
 * KEEP IN SYNC WITH: artifacts/api-server/src/lib/access.ts
 *
 * The server is the source of truth — it enforces the unlimited-email
 * exemption everywhere generation gating happens. This module exists only
 * so the client can decide whether to *show* owner-only affordances (e.g.
 * the "Generate all in my voice" Library button). Keeping the list
 * duplicated in exactly one well-named place — instead of importing across
 * the api-server / Expo boundary — avoids the cross-package coupling that
 * the bundler does not currently support, while still being easy to grep
 * and update alongside the server file.
 */

const UNLIMITED_EMAILS: ReadonlySet<string> = new Set([
  "niparrotta@gmail.com",
]);

/**
 * Owner email — single canonical value derived from the unlimited
 * list so the owner-only Promo Codes screen / row can gate on "is
 * this the project owner?" without growing yet another allowlist.
 * KEEP IN SYNC WITH: `OWNER_EMAIL` in artifacts/api-server/src/lib/access.ts.
 */
const OWNER_EMAIL = "niparrotta@gmail.com";

function normalize(email: string | null | undefined): string {
  return (email ?? "").trim().toLowerCase();
}

export function isUnlimitedEmail(email: string | null | undefined): boolean {
  return UNLIMITED_EMAILS.has(normalize(email));
}

export function isOwnerEmail(email: string | null | undefined): boolean {
  return normalize(email) === OWNER_EMAIL;
}

/**
 * Single seam for "is this user a premium user?" — used everywhere on the
 * client to decide whether premium-only meditations are visible/playable
 * and which tier indicators to render.
 *
 * Source of truth ordering:
 *   1. The server-stamped `tier` field on the user payload (preferred).
 *      The auth route fills this in via `getUserTier()` so the client
 *      never has to know about the email allowlist for display purposes.
 *   2. Fall back to the client-side email allowlist below for older
 *      server payloads that don't yet include `tier`, AND for callers
 *      that pass a bare `{ email }` shape (no `tier` field) — most
 *      notably the owner-only affordance check inside
 *      `MeditationContext` (`isOwnerRef`) which keys on email by design.
 *
 * The day we wire a real subscription system (Stripe / RevenueCat / Apple
 * IAP / etc.), the server's `getUserTier`/`isPremiumUser` helpers are
 * the ONE place to swap the implementation. This client mirror exists
 * only as a defensive fallback and for owner-only visibility decisions.
 *
 * KEEP IN SYNC WITH: artifacts/api-server/src/lib/access.ts
 * (`isPremiumUser` / `getUserTier`). The server is the source of truth
 * and enforces premium gating on the generate endpoint; this client
 * mirror is only for visibility decisions.
 */
export function isPremiumUser(
  user:
    | {
        email: string | null | undefined;
        tier?: "free" | "premium";
      }
    | null
    | undefined,
): boolean {
  if (!user) return false;
  if (user.tier === "premium") return true;
  if (user.tier === "free") return false;
  return isUnlimitedEmail(user.email);
}
