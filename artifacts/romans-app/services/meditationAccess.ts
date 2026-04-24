/**
 * Per-meditation visibility / lock rules (client side).
 *
 * Single source of truth for "is this meditation visible to this user?"
 * and "is this meditation locked for this user?". Every screen that
 * filters or displays meditations should funnel through these helpers
 * so the rule lives in exactly one place.
 *
 * KEEP IN SYNC WITH: artifacts/api-server/src/lib/access.ts
 * (`isMeditationVisibleToUser` / `isMeditationLockedForUser`). The server
 * is the source of truth and re-applies the same rule when generating
 * audio; this client mirror only governs what the UI shows / hides.
 *
 * To add a premium-only meditation later, set `isPremium: true` on its
 * library entry — these helpers will automatically hide it from free
 * users and report it as locked. No call sites need to change.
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
 * Rule: a non-premium user sees only `isFree` meditations. A premium user
 * sees every active meditation regardless of tier.
 */
export function isMeditationVisibleToUser(
  meditation: MeditationGate,
  user: PublicUser | null | undefined,
): boolean {
  if (isPremiumUser(user)) return true;
  return meditation.isFree;
}

/**
 * Is this meditation locked for the given user — i.e. should we treat it
 * as gated (no playback, no generation) even though it may be visible?
 *
 * Rule: an `isPremium` meditation is locked for non-premium users. Free
 * meditations are never locked by tier here; they may still be subject
 * to the existing one-and-done free-tier generation rule, but that lives
 * elsewhere (see `hasUsedFreeGeneration` in services/api.ts).
 */
export function isMeditationLockedForUser(
  meditation: MeditationGate,
  user: PublicUser | null | undefined,
): boolean {
  if (isPremiumUser(user)) return false;
  return meditation.isPremium;
}
