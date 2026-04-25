/**
 * Per-meditation visibility / lock rules (client side).
 *
 * Single source of truth for "is this meditation visible to this user?"
 * and "is this meditation locked for this user?". Every screen that
 * filters or displays meditations should funnel through these helpers
 * so the rule lives in exactly one place.
 *
 * INTENTIONAL CLIENT/SERVER DIVERGENCE:
 *   - Client `isMeditationVisibleToUser`: always true for active
 *     meditations. Free / signed-out users now SEE the full catalogue
 *     (including premium ones) so they know what they're missing — the
 *     rows are rendered locked instead of being hidden. The lock rule
 *     below decides which rows are non-playable.
 *   - Server `isMeditationVisibleToUser` (artifacts/api-server/src/lib/access.ts):
 *     unchanged — still filters premium meditations out for non-premium
 *     users. The server is the source of truth for generation gating
 *     (`/api/meditations/generate` keeps refusing to render premium
 *     audio for free users), so the client lock can never be bypassed
 *     by hitting the API directly.
 *
 * KEEP IN SYNC WITH: artifacts/api-server/src/lib/access.ts
 * (`isMeditationLockedForUser`). The server's `isMeditationVisibleToUser`
 * intentionally diverges from the client mirror — see above.
 *
 * To add a premium-only meditation later, set `isPremium: true` on its
 * library entry — these helpers will automatically render it as locked
 * for free users. No call sites need to change.
 */

import { isPremiumUser } from "./access";
import type { PublicUser } from "./api";

interface MeditationGate {
  isFree: boolean;
  isPremium: boolean;
}

/**
 * Should this meditation appear in the given user's library?
 *
 * Rule (client): every active meditation is visible to every user. Free
 * users see premium meditations too, just rendered as locked rows (see
 * `isMeditationLockedForUser`). Visibility decisions never need to
 * branch on the user — kept as a function for API stability and to
 * mirror the server's signature.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function isMeditationVisibleToUser(
  _meditation: MeditationGate,
  _user: PublicUser | null | undefined,
): boolean {
  return true;
}

/**
 * Is this meditation locked for the given user — i.e. should we treat it
 * as gated (no playback, no generation) even though it is visible?
 *
 * Rule: an `isPremium` meditation is locked for non-premium users. Free
 * meditations are never locked by tier here; they may still be subject
 * to the existing one-and-done free-tier generation rule, but that lives
 * elsewhere (see `hasUsedFreeGeneration` in services/api.ts).
 *
 * Locked rows are rendered with a lock icon, dimmed styling, no
 * Add-to-Playlist affordance, and tap opens the upgrade prompt instead
 * of starting playback. They are also dropped from every queue built
 * from a list (Play All, mood Play/Loop, custom playlist play).
 */
export function isMeditationLockedForUser(
  meditation: MeditationGate,
  user: PublicUser | null | undefined,
): boolean {
  if (isPremiumUser(user)) return false;
  return meditation.isPremium;
}
