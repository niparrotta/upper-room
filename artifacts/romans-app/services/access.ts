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
