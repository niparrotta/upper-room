/**
 * "Meditations updated" push notification fan-out (Task #385).
 *
 * Whenever an admin creates a new active meditation or edits the text of
 * an existing one, we want every paid user who has a saved custom voice
 * AND a registered Expo push token to be nudged: their existing custom-
 * voice library now has at least one stale render that needs to be
 * regenerated in their own voice. The mobile app handles the tap by
 * routing to Profile and showing a banner with a one-tap "Update now"
 * affordance (see `MeditationContext.refreshNeedsUpdate`).
 *
 * Two coalescing knobs:
 *
 *   • DEBOUNCE_MS (burst window): rapid back-to-back admin edits within
 *     this window collapse to a SINGLE fan-out. Implemented by holding a
 *     timer in process memory and resetting it on every call.
 *
 *   • COOLDOWN_MS (per-user): once a user has been pushed, they will not
 *     receive another "meditations updated" push for at least this long,
 *     no matter how many subsequent admin edits happen. Tracked in an
 *     in-memory Map keyed by user id.
 *
 * Both are intentionally process-local. We have a single API server
 * instance and a 2-3 second debounce / 30-minute cooldown is plenty for
 * the workload (small-batch admin edits). A multi-instance deployment
 * would need to back the cooldown with a shared store (Redis), but
 * everything that fans out is idempotent at the user level so the
 * worst-case duplicate push is harmless.
 *
 * Free users are NEVER notified — the feature only meaningfully applies
 * to users who have a custom voice and a premium entitlement.
 */

import { db, usersTable } from "@workspace/db";
import { and, isNotNull } from "drizzle-orm";
import type { Logger } from "pino";

import { isPremiumUser } from "./access";
import { sendPushToTokens } from "./notifications";

/** Burst-debounce window. Multiple admin edits inside this window
 *  collapse to a single fan-out. Long enough to absorb a "save
 *  meditation, then immediately edit the next one" rhythm; short enough
 *  that the user perceives the push as immediate. */
const DEBOUNCE_MS = 5_000;

/** Per-user cooldown. Once a user is pushed, suppresses further
 *  "meditations updated" pushes to them for this long. The mobile app
 *  re-fetches needs-update on every foreground / sign-in regardless,
 *  so a user who opens the app sees the current count even if no push
 *  arrived. */
const COOLDOWN_MS = 30 * 60 * 1000;

/** Per-user last-sent timestamps. Cleared at process restart, which is
 *  acceptable — see file-level note. */
const lastSentByUser = new Map<string, number>();

/** Timer holding the pending fan-out. `null` when nothing is queued. */
let pendingTimer: NodeJS.Timeout | null = null;

interface NotifyArgs {
  log: Logger;
  /** Override for tests: skip the debounce timer and run synchronously. */
  immediate?: boolean;
}

/**
 * Schedule a fan-out push to all eligible paid users. Safe to call
 * multiple times in a tight loop — the debounce / cooldown logic
 * coalesces bursts down to at most one push per user per cooldown window.
 *
 * Fire-and-forget; never throws to the caller. Failures are logged.
 */
export function notifyUsersOfMeditationUpdate(args: NotifyArgs): void {
  if (args.immediate) {
    void runFanOut(args.log).catch((err) =>
      args.log.error(
        { err },
        "[meditationUpdateNotifier] immediate fan-out failed",
      ),
    );
    return;
  }
  if (pendingTimer) clearTimeout(pendingTimer);
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    void runFanOut(args.log).catch((err) =>
      args.log.error({ err }, "[meditationUpdateNotifier] fan-out failed"),
    );
  }, DEBOUNCE_MS);
}

async function runFanOut(log: Logger): Promise<void> {
  // Candidate set: every user who has BOTH a custom voice on file AND a
  // registered Expo push token. We additionally premium-gate each user
  // before sending so a downgraded subscriber doesn't get nudged about
  // a feature they no longer use.
  const candidates = await db
    .select({
      id: usersTable.id,
      email: usersTable.email,
      expoPushToken: usersTable.expoPushToken,
    })
    .from(usersTable)
    .where(
      and(
        isNotNull(usersTable.expoPushToken),
        isNotNull(usersTable.customVoiceId),
      ),
    );

  if (candidates.length === 0) {
    log.info(
      "[meditationUpdateNotifier] no eligible users (no push tokens + custom voices)",
    );
    return;
  }

  const now = Date.now();
  const toSend: { userId: string; token: string }[] = [];
  for (const u of candidates) {
    if (!u.expoPushToken) continue;
    const last = lastSentByUser.get(u.id) ?? 0;
    if (now - last < COOLDOWN_MS) continue;
    // Premium check is async (RevenueCat) but cached for 60s in
    // `access.ts`, so a fan-out across all paid users is bounded.
    if (!(await isPremiumUser({ id: u.id, email: u.email }))) continue;
    toSend.push({ userId: u.id, token: u.expoPushToken });
  }

  if (toSend.length === 0) {
    log.info(
      { candidates: candidates.length },
      "[meditationUpdateNotifier] no users eligible after premium + cooldown gate",
    );
    return;
  }

  log.info(
    { recipients: toSend.length },
    "[meditationUpdateNotifier] sending meditations-updated push",
  );

  const result = await sendPushToTokens(
    toSend.map((u) => u.token),
    {
      title: "Meditations updated",
      body: "New text is available — tap to refresh in your own voice.",
      data: { kind: "meditations_to_update" },
    },
    log,
  );

  // Stamp lastSent for every recipient we attempted, regardless of
  // per-ticket outcome. A failed ticket is more often than not a stale
  // token (which `sendPushToTokens` already cleared) and we don't want
  // the cooldown to evaporate on transient failures and retry-spam the
  // same user.
  for (const u of toSend) lastSentByUser.set(u.userId, now);

  log.info(
    {
      sent: result.sent,
      invalid: result.invalidTokens.length,
      errored: result.errorTickets.length,
    },
    "[meditationUpdateNotifier] fan-out complete",
  );
}

/**
 * Test-only: drop all in-memory state (pending timer + cooldown map).
 * Lets unit tests exercise the fan-out repeatedly without bleeding
 * state across cases.
 */
export function _resetMeditationUpdateNotifier(): void {
  if (pendingTimer) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  lastSentByUser.clear();
}
