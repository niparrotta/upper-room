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
