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

function normalize(email: string | null | undefined): string {
  return (email ?? "").trim().toLowerCase();
}

export function isUnlimitedEmail(email: string | null | undefined): boolean {
  return UNLIMITED_EMAILS.has(normalize(email));
}

/**
 * Single seam for "is this user a premium user?" — used everywhere on the
 * client to decide whether premium-only meditations are visible/playable.
 *
 * For now this is backed by the existing unlimited-emails allowlist so the
 * owner can preview premium content during testing. The day we wire a real
 * subscription system (Stripe / RevenueCat / Apple IAP / etc.), this is
 * the ONE place to swap the implementation — every gating helper funnels
 * through it. Do NOT inline `isUnlimitedEmail` at any other client call
 * site for premium decisions; future readers should be able to grep
 * `isPremiumUser` and find every piece of code that depends on premium
 * status.
 *
 * KEEP IN SYNC WITH: artifacts/api-server/src/lib/access.ts (`isPremiumUser`).
 * The server is the source of truth and enforces premium gating on the
 * generate endpoint; this client mirror is only for visibility decisions.
 */
export function isPremiumUser(
  user: { email: string | null | undefined } | null | undefined,
): boolean {
  if (!user) return false;
  return isUnlimitedEmail(user.email);
}
