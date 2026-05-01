/**
 * Unified user communication preferences (Task #514)
 * ───────────────────────────────────────────────────
 * Single source of truth for everything the rest of the app reads or
 * writes about how the user wants us to talk to them — push reminders
 * (toggle + window), marketing/product email consents, and a small
 * set of profile/activity fields the future marketing channel will
 * want (subscription tier, onboarding date, last-active date, streak,
 * lifetime listening totals).
 *
 * The shape this module exposes is the union of:
 *   • server-owned fields from `/api/auth/me` (email, consents,
 *     tier→subscriptionStatus/planType, onboardingDate, lastActiveDate),
 *   • locally-persisted reminder fields from `services/notifications.ts`
 *     (push toggle + window), and
 *   • locally-persisted activity fields from `services/streakTracker.ts`
 *     (currentStreak, bestStreak, totalListeningMinutes,
 *     totalSessionsCompleted).
 *
 * Callers that previously poked at any of those three substrates
 * directly should now go through this module so there's one chokepoint
 * — adding a new preference key in three places is a recipe for drift.
 *
 * FUTURE: this is the seam where a marketing email service provider
 * (Mailchimp, Klaviyo, ConvertKit, SendGrid, Resend marketing API)
 * would be wired in. The recommended approach:
 *
 *   1.  Add a `publishConsentChange(profile)` call inside
 *       `setMarketingEmailConsent` / `setProductEmailConsent` (after
 *       the API write succeeds) that POSTs the updated profile to a
 *       new server route which forwards to the provider's API.
 *   2.  The matching server route should ALSO write to a
 *       `consent_log` table so an export can prove the consent moment
 *       even if the provider relationship later changes. The data
 *       needed is already on `usersTable` — see the
 *       `marketingEmailConsentUpdatedAt` / `productEmailConsentUpdatedAt`
 *       columns added in this same task.
 *   3.  An export (CSV/JSON) of opt-ins can be built from
 *       `SELECT email, marketing_email_consent, product_email_consent,
 *               onboarding_date, last_active_date FROM users
 *        WHERE marketing_email_consent = TRUE OR product_email_consent = TRUE`
 *       — no schema changes needed.
 *
 * No marketing or product-update emails are sent today; this module
 * is foundational data plumbing only.
 */

import { useAuth } from "@/context/AuthContext";
import { useCallback, useEffect, useState } from "react";
import type * as Notifications from "expo-notifications";
import { apiUpdatePreferences, type PublicUser } from "@/services/api";
import {
  disableSmartReminders,
  enableSmartReminders,
  getNotificationPermissionStatus,
  getReminderCustomTime,
  getRemindersPreference,
  getReminderWindow,
  setReminderCustomTime,
  setReminderWindow,
  type RemindersPreference,
} from "@/services/notifications";
import {
  getStreakSummary,
  subscribeToStreak,
} from "@/services/streakTracker";
import type { ReminderWindow } from "@/services/notificationsCopy";

/**
 * Re-exports so reminder consumers only ever import from this module.
 * Importing `RemindersPreference` / `ReminderWindow` from the
 * lower-level notifications layer would re-introduce the same
 * two-paths-to-the-same-state drift this module is meant to prevent.
 */
export type { RemindersPreference, ReminderWindow };

/**
 * Canonical, app-wide user-communication profile. Composed from the
 * three substrates (server `/me`, notifications, streakTracker) so
 * callers never have to know which subsystem owns which field.
 */
export interface UserCommunicationProfile {
  /** Stable unique id for the signed-in user. `null` when signed-out. */
  userId: string | null;
  /** Email on file. `null` when signed-out. */
  email: string | null;
  /**
   * Subscription tier mirrored from the server. Same value as
   * `planType`; both fields are kept so future code can key on
   * whichever name reads more naturally at the call site.
   */
  subscriptionStatus: "free" | "premium";
  planType: "free" | "premium";
  /** Whether the daily push reminder is currently enabled. */
  pushRemindersEnabled: boolean;
  /** Which named window the reminder fires inside. */
  pushReminderTime: ReminderWindow;
  /** Marketing-email consent (foundational; no emails sent today). */
  marketingEmailConsent: boolean;
  /** Product-update email consent (foundational; no emails sent today). */
  productEmailConsent: boolean;
  /**
   * First time the server saw this account. Falls back to the
   * user's `createdAt` when the server didn't supply
   * `onboardingDate` (older bundles).
   */
  onboardingDate: string | null;
  /** Most recent authenticated request timestamp. */
  lastActiveDate: string | null;
  /** Local-only daily streak, surfaced for one unified shape. */
  currentStreak: number;
  /** Local-only best-ever daily streak. */
  bestStreak: number;
  /** Lifetime listening minutes (local-only). */
  totalListeningMinutes: number;
  /** Lifetime sessions completed (local-only). */
  totalSessionsCompleted: number;
}

/**
 * Compose a profile object from the substrates. Used both directly
 * (in non-React entry points) and by `useUserCommunicationProfile`
 * inside React components.
 *
 * The function is intentionally small and synchronous on the
 * already-loaded server user — the only async work is reading the
 * locally-persisted reminder + streak fields. Failure to read either
 * substrate falls back to safe defaults so the returned shape is
 * always populated.
 */
export async function getUserProfile(
  user: PublicUser | null,
): Promise<UserCommunicationProfile> {
  const [reminderPref, reminderWindow, streakSummary] = await Promise.all([
    getRemindersPreference().catch<RemindersPreference>(() => "unset"),
    getReminderWindow().catch<ReminderWindow>(() => "morning"),
    getStreakSummary().catch(() => ({
      currentStreak: 0,
      bestStreak: 0,
      totalListeningMinutes: 0,
      totalSessionsCompleted: 0,
    })),
  ]);

  const tier: "free" | "premium" =
    user?.subscriptionStatus ?? user?.planType ?? user?.tier ?? "free";

  return {
    userId: user?.id ?? null,
    email: user?.email ?? null,
    subscriptionStatus: tier,
    planType: tier,
    // `unset` is treated as ON (matches `getRemindersEnabled` —
    // default-on for new installs from Task #485). The Profile UI
    // re-reads OS permission separately so we don't double-gate here.
    pushRemindersEnabled: reminderPref !== "off",
    pushReminderTime: reminderWindow,
    // Defensive `?? true` fallbacks (Task #540): the schema default
    // and the server's `publicUser()` serializer both default to ON,
    // so a missing/null read should also resolve to ON instead of
    // silently flipping the toggle OFF in the Profile UI.
    marketingEmailConsent: user?.marketingEmailConsent ?? true,
    productEmailConsent: user?.productEmailConsent ?? true,
    onboardingDate: user?.onboardingDate ?? user?.createdAt ?? null,
    lastActiveDate: user?.lastActiveDate ?? null,
    currentStreak: streakSummary.currentStreak,
    bestStreak: streakSummary.bestStreak,
    totalListeningMinutes: streakSummary.totalListeningMinutes,
    totalSessionsCompleted: streakSummary.totalSessionsCompleted,
  };
}

/**
 * Subscribe to changes in any of the local substrates that feed the
 * unified profile. Server-owned fields (consents, tier, etc.) flow
 * in via `AuthContext`'s existing user object — there's no separate
 * subscription needed for those.
 *
 * Returns an unsubscribe function. Today only the streak tracker
 * publishes changes (push toggle / window mutate via the explicit
 * setters below, which already trigger UI re-renders through their
 * own state). If a future substrate gains a publisher, hook it in
 * here so the single subscribe call in any consumer keeps working.
 */
export function subscribeToUserProfile(listener: () => void): () => void {
  return subscribeToStreak(listener);
}

/**
 * Persist the marketing email consent. Writes to the server first
 * (so the persisted-on-the-database side is authoritative), then
 * returns the freshly serialized public user so the caller can
 * optimistically swap their in-memory copy. Throws on network /
 * validation failure — UI should surface a calm error.
 *
 * FUTURE: when an email service provider is wired in, the server
 * route this calls already has a `// FUTURE:` marker for publishing
 * a consent-changed event. No changes needed here.
 */
export async function setMarketingEmailConsent(
  authToken: string,
  value: boolean,
): Promise<PublicUser> {
  return apiUpdatePreferences(authToken, { marketingEmailConsent: value });
}

/**
 * Persist the product-update email consent. Same shape as
 * `setMarketingEmailConsent` above.
 */
export async function setProductEmailConsent(
  authToken: string,
  value: boolean,
): Promise<PublicUser> {
  return apiUpdatePreferences(authToken, { productEmailConsent: value });
}

/**
 * Toggle the daily push reminder. Wraps the existing
 * notifications-module `enableSmartReminders` / `disableSmartReminders`
 * helpers so the rest of the app can flip the toggle through a single
 * chokepoint.
 *
 * Returns the resolved OS permission status so the caller can keep
 * its own UI in sync without a follow-up read:
 *   • `granted`      — the user is opted in AND the OS will deliver
 *   • `denied`       — the OS will silently swallow notifications
 *   • `undetermined` — the OS hasn't been asked yet (rare here, since
 *     enabling triggers the prompt; possible after the OFF path)
 *
 * `hasOwnVoice` lets the caller pick the personalization pool — pass
 * `Boolean(user.customVoiceId)` from the auth context.
 */
export async function setPushRemindersEnabled(
  value: boolean,
  opts: { hasOwnVoice: boolean },
): Promise<Notifications.PermissionStatus> {
  if (value) {
    return await enableSmartReminders({ hasOwnVoice: opts.hasOwnVoice });
  }
  await disableSmartReminders();
  // Turning OFF doesn't change the OS-level grant — surface the
  // current value so the caller's `pushStatus` stays accurate.
  return await getNotificationPermissionStatus();
}

/**
 * Persist the reminder window (morning / afternoon / night / custom)
 * and immediately reschedule. Wraps the existing `setReminderWindow`
 * helper so the central module owns the writes.
 *
 * When `value === "custom"` the caller may pass `customTimeMinutes`
 * to atomically persist a freshly-picked time alongside the window
 * flip — useful when the user opens the time picker from the
 * "Custom" chip and confirms a new value in one tap (Task #586).
 * When omitted, whatever custom time was previously persisted is
 * reused so re-selecting "Custom" doesn't clobber the user's pick.
 */
export async function setPushReminderTime(
  value: ReminderWindow,
  opts: { hasOwnVoice: boolean; customTimeMinutes?: number },
): Promise<void> {
  await setReminderWindow(value, {
    hasOwnVoice: opts.hasOwnVoice,
    customTimeMinutes: opts.customTimeMinutes,
  });
}

/**
 * Persist a freshly-chosen custom reminder time as
 * minutes-from-midnight without flipping the window selection. Used
 * when the user is already on the "Custom" chip and re-opens the
 * time picker to change the time (Task #586).
 */
export async function setPushReminderCustomTime(
  minutes: number,
  opts: { hasOwnVoice: boolean },
): Promise<void> {
  await setReminderCustomTime(minutes, { hasOwnVoice: opts.hasOwnVoice });
}

/**
 * Read the persisted custom reminder time as minutes-from-midnight
 * (0–1439). Defaults to 7:00am (420) when unset so the Profile UI
 * always has a sensible value to seed the time picker with on the
 * very first tap of "Custom".
 */
export async function getPushReminderCustomTime(): Promise<number> {
  return await getReminderCustomTime();
}

/**
 * Read the persisted push-reminder preference (`unset` / `on` / `off`).
 * Reader counterpart to `setPushRemindersEnabled` — keeps Profile and
 * onboarding from reaching past this module into `notifications.ts`.
 *
 * Note: this does NOT consult the OS permission status. Callers that
 * want the *effective* on/off state (preference + OS) should combine
 * this with `getNotificationPermissionStatus` from `notifications.ts`,
 * which intentionally still lives there because OS permission is the
 * one piece of state that genuinely belongs to the notifications layer.
 */
export async function getPushRemindersPreference(): Promise<RemindersPreference> {
  return await getRemindersPreference();
}

/**
 * Read the persisted reminder-window preference. Defaults to
 * `morning` when unset or unreadable. Reader counterpart to
 * `setPushReminderTime`.
 */
export async function getPushReminderTime(): Promise<ReminderWindow> {
  return await getReminderWindow();
}

/**
 * React hook that returns the signed-in user's communication
 * profile, kept in sync with both the AuthContext user object and
 * the local substrates. Use inside Profile / Settings screens that
 * want to render the unified shape without juggling three useEffects.
 *
 * The hook re-renders whenever:
 *   • the AuthContext user object changes (server-owned fields), or
 *   • the streak tracker emits (local-only totals + streaks).
 *
 * Push-reminder fields are read once on mount + on every AuthContext
 * change; explicit setter calls trigger their own re-render via the
 * caller's own component state, so we don't need a separate
 * subscription channel for them.
 */
export function useUserCommunicationProfile(): {
  profile: UserCommunicationProfile;
  reload: () => Promise<void>;
} {
  const { user } = useAuth();
  const tier: "free" | "premium" =
    user?.subscriptionStatus ?? user?.planType ?? user?.tier ?? "free";
  const [snapshot, setSnapshot] = useState<UserCommunicationProfile>(() => ({
    userId: user?.id ?? null,
    email: user?.email ?? null,
    subscriptionStatus: tier,
    planType: tier,
    // Default ON to match the notifications module's default-on
    // posture for new installs (Task #485). The async refresh below
    // immediately overwrites this with the persisted value.
    pushRemindersEnabled: true,
    pushReminderTime: "morning" as ReminderWindow,
    // Default ON (Task #540) so the toggles render in the ON
    // position immediately on mount, before the server response
    // lands — matching the schema/serializer default.
    marketingEmailConsent: user?.marketingEmailConsent ?? true,
    productEmailConsent: user?.productEmailConsent ?? true,
    onboardingDate: user?.onboardingDate ?? user?.createdAt ?? null,
    lastActiveDate: user?.lastActiveDate ?? null,
    currentStreak: 0,
    bestStreak: 0,
    totalListeningMinutes: 0,
    totalSessionsCompleted: 0,
  }));

  const reload = useCallback(async () => {
    const next = await getUserProfile(user);
    setSnapshot(next);
  }, [user]);

  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      const next = await getUserProfile(user);
      if (!cancelled) setSnapshot(next);
    };
    void refresh();
    const unsubscribe = subscribeToUserProfile(() => {
      void refresh();
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [user]);

  return { profile: snapshot, reload };
}
