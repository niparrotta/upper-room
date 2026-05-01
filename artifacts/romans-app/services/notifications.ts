/**
 * Push notification client service.
 *
 * Responsibilities:
 *   - Configure the foreground notification handler so banners + sounds
 *     show even while the app is open.
 *   - Request notification permissions (graceful no-op on web and on
 *     simulators that can't receive remote pushes anyway).
 *   - Get the device's Expo push token using the EAS project id from
 *     `app.json.extra.eas.projectId`.
 *   - POST that token to the backend so it can send pushes to this user.
 *   - Cache the most recently registered token in AsyncStorage so we
 *     don't re-POST the same value on every app cold-start.
 *
 * Higher-level callers (root layout, AuthContext) only see
 * `registerForPushNotifications`, `unregisterPushNotifications`, and
 * `addNotificationListeners`.
 */

import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { BASE_URL } from "@/services/api";
import {
  consecutiveMissedDays,
  hasListenedToday,
} from "@/services/listeningTracker";
import {
  customMinutesToCopyWindow,
  pickMessage,
  type CopyWindow,
  type ReminderWindow,
} from "@/services/notificationsCopy";

const TOKEN_CACHE_KEY = "romans_expo_push_token";

/** Marker we attach to every locally-scheduled smart reminder so we can
 *  cancel only the ones owned by this feature without touching push
 *  notifications scheduled by other parts of the app. */
const SMART_REMINDER_KIND = "smart-reminder";

/** Persists the user's "Daily reminders" toggle. When `false` the
 *  scheduler is a no-op until the user re-enables. */
const KEY_REMINDERS_ENABLED = "romans_reminders_enabled";

/** Persists whether we've already shown the calm in-app permission
 *  prompt so it never re-appears once the user dismissed or accepted. */
const KEY_PROMPT_SHOWN = "romans_reminder_prompt_shown";

/** Persists the most recently used copy key so the next reminder
 *  doesn't repeat the same line back-to-back. */
const KEY_LAST_COPY_KEY = "romans_reminder_last_copy_key";

/** Persists the user's preferred reminder window (Task #511).
 *  Defaults to `morning` when unset; the scheduler always honors
 *  this value, randomizing the minute inside the chosen window.
 *  Accepts the `custom` value introduced by Task #586, which pairs
 *  with `KEY_REMINDER_CUSTOM_TIME` below. */
const KEY_REMINDER_WINDOW = "romans_reminder_window";

/** Persists the user's chosen custom reminder time (Task #586),
 *  stored as minutes-from-midnight (0–1439) in device-local time.
 *  Only meaningful when `KEY_REMINDER_WINDOW === "custom"`; when the
 *  user is on a named window we still keep the last custom value so
 *  switching back restores their pick instead of forcing them through
 *  the time picker again. Defaults to 7:00am (420) when unset. */
const KEY_REMINDER_CUSTOM_TIME = "romans_reminder_custom_time";

/** Default custom time for users who switch to "custom" without
 *  having picked one yet — 7:00am, mirroring the morning default. */
const DEFAULT_CUSTOM_REMINDER_MINUTES = 7 * 60;

/** Persists the email-reminder preference scaffold (Task #511).
 *  Defaults to `false`. No email is ever sent today — this key
 *  exists so a future "Email me too" toggle can be wired up
 *  without another storage migration. */
const KEY_EMAIL_REMINDERS_ENABLED = "romans_email_reminders_enabled";

let foregroundHandlerSet = false;

function ensureForegroundHandler() {
  if (foregroundHandlerSet) return;
  foregroundHandlerSet = true;
  // Show banners + play sound when a notification arrives while the app
  // is in the foreground. Without this, foreground pushes are silently
  // delivered to listeners only, which makes the test endpoint look like
  // it's broken when actually it's working.
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

interface AppExtra {
  eas?: { projectId?: string };
}

function getEasProjectId(): string | null {
  const extra = (Constants.expoConfig?.extra ?? {}) as AppExtra;
  const id = extra.eas?.projectId;
  if (!id || typeof id !== "string") return null;
  // Accept any non-placeholder UUID. The bootstrap value lives in
  // app.json so the build doesn't fail before the user has run their
  // own `eas init`. When that placeholder is present we silently skip
  // token registration rather than crash.
  if (id === "00000000-0000-0000-0000-000000000000") return null;
  return id;
}

async function postTokenToServer(
  token: string,
  authToken: string,
  platform: "ios" | "android" | "web",
): Promise<void> {
  const cached = await AsyncStorage.getItem(TOKEN_CACHE_KEY);
  if (cached === token) return;
  const res = await fetch(`${BASE_URL}/api/notifications/register-token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${authToken}`,
    },
    body: JSON.stringify({ token, platform }),
  });
  if (!res.ok) {
    throw new Error(
      `register-token failed: ${res.status} ${await res.text().catch(() => "")}`,
    );
  }
  await AsyncStorage.setItem(TOKEN_CACHE_KEY, token);
}

/**
 * Full registration flow:
 *   1. Skip on web (we don't support web push) and on simulators (can't
 *      receive remote pushes — Expo would error).
 *   2. Ask the OS for permission (one-time prompt; subsequent calls are
 *      cheap no-ops).
 *   3. Resolve the Expo push token using the project's EAS id.
 *   4. POST it to our backend, deduped against AsyncStorage so repeated
 *      calls within a single auth session are free.
 *
 * Returns the registered token on success, or `null` when registration
 * was skipped for any reason (denied permission, simulator, missing
 * project id, web, etc.). All failure modes are swallowed so the app
 * keeps working — push is a non-essential feature.
 */
export async function registerForPushNotifications(
  authToken: string,
): Promise<string | null> {
  try {
    if (Platform.OS === "web") return null;
    if (!Device.isDevice) {
      // iOS Simulator + Android emulators can't receive remote pushes.
      // Bail silently so dev loops on simulators don't show errors.
      return null;
    }

    ensureForegroundHandler();

    // Android requires a notification channel for any push to show.
    // Configure a default channel up front so iOS-first development
    // doesn't break Android in the future.
    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync("default", {
        name: "default",
        importance: Notifications.AndroidImportance.DEFAULT,
        sound: "default",
      });
    }

    const existing = await Notifications.getPermissionsAsync();
    let status = existing.status;
    if (status !== "granted") {
      const requested = await Notifications.requestPermissionsAsync();
      status = requested.status;
    }
    if (status !== "granted") {
      console.log("[Notifications] permission not granted:", status);
      return null;
    }

    const projectId = getEasProjectId();
    if (!projectId) {
      console.warn(
        "[Notifications] EAS projectId is missing/placeholder in app.json — skipping token registration. Run `eas init` and update app.json to enable push.",
      );
      return null;
    }

    const tokenResult = await Notifications.getExpoPushTokenAsync({
      projectId,
    });
    const expoToken = tokenResult.data;

    await postTokenToServer(
      expoToken,
      authToken,
      Platform.OS as "ios" | "android",
    );
    return expoToken;
  } catch (err) {
    console.warn("[Notifications] registerForPushNotifications failed:", err);
    return null;
  }
}

/**
 * Sign-out cleanup: tells the server to forget the token so this device
 * stops getting pushes for the previous account, and clears the local
 * dedupe cache so the next sign-in re-registers fresh.
 */
export async function unregisterPushNotifications(
  authToken: string,
): Promise<void> {
  try {
    await fetch(`${BASE_URL}/api/notifications/register-token`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${authToken}` },
    });
  } catch (err) {
    console.warn("[Notifications] unregister network error:", err);
  }
  try {
    await AsyncStorage.removeItem(TOKEN_CACHE_KEY);
  } catch {
    // Best effort.
  }
}

/**
 * Shape of the per-listener callbacks the root layout passes in.
 *
 *   • `onReceived`  — fires for both foreground pushes AND the
 *                     foreground delivery of a tapped background push.
 *                     Used to refresh in-app state (e.g. re-fetch the
 *                     "needs update" list) without waiting for the user
 *                     to tap.
 *   • `onResponse`  — fires when the user TAPS a notification (any
 *                     state). Used for navigation/routing.
 *
 * The Expo SDK invokes these with the raw `data` payload we attached
 * server-side; we forward it as `Record<string, unknown>` so callers
 * can switch on `data.kind` without the SDK's typed shape leaking
 * into product code.
 */
export interface NotificationHandlers {
  onReceived?: (data: Record<string, unknown> | null) => void;
  onResponse?: (data: Record<string, unknown> | null) => void;
}

/**
 * Wire the foreground/response listeners. Forwards each push's `data`
 * payload to the supplied handlers so callers can react to product
 * events (e.g. "meditations updated" → refresh + route to Profile)
 * without duplicating the listener wiring.
 *
 * Returns a cleanup function the caller should run on unmount.
 */
export function addNotificationListeners(
  handlers?: NotificationHandlers,
): () => void {
  ensureForegroundHandler();

  const receivedSub = Notifications.addNotificationReceivedListener(
    (notification) => {
      const data = (notification.request.content.data ?? null) as
        | Record<string, unknown>
        | null;
      console.log(
        "[Notifications] received foreground:",
        notification.request.content.title,
        data,
      );
      try {
        handlers?.onReceived?.(data);
      } catch (err) {
        console.warn("[Notifications] onReceived handler threw:", err);
      }
    },
  );
  const responseSub = Notifications.addNotificationResponseReceivedListener(
    (response) => {
      const data = (response.notification.request.content.data ?? null) as
        | Record<string, unknown>
        | null;
      console.log(
        "[Notifications] tapped:",
        response.notification.request.content.title,
        data,
      );
      try {
        handlers?.onResponse?.(data);
      } catch (err) {
        console.warn("[Notifications] onResponse handler threw:", err);
      }
    },
  );

  return () => {
    receivedSub.remove();
    responseSub.remove();
  };
}

// ────────────────────────────────────────────────────────────────────────────
// Smart reminders (Task #371)
// ────────────────────────────────────────────────────────────────────────────
//
// A small local-notification scheduler that nudges the user once per
// day to come back, only on days they haven't already listened. It
// uses `expo-notifications`' local scheduling (no server cron) and
// always cancels-then-reschedules so we can never queue more than one
// pending reminder. The "smart" part is:
//   • Window-aware copy: morning / afternoon / night / reactivation.
//   • Personalization variants: with-own-voice vs no-own-voice.
//   • Skips today if the user already listened today.
//   • Switches to the reactivation pool after 3+ missed days.
//
// Web is a no-op (we don't ship web push).

/** Inclusive start hour and exclusive end hour, in 24h device-local
 *  time, for each named reminder window. The `custom` window doesn't
 *  appear here — it's driven by the user's chosen
 *  minutes-from-midnight (see `computeCustomFireTime`). */
const NAMED_WINDOWS: Record<CopyWindow, { start: number; end: number }> = {
  morning: { start: 7, end: 10 },
  afternoon: { start: 12, end: 17 },
  night: { start: 20, end: 23 },
};

const WINDOW_ORDER: CopyWindow[] = ["morning", "afternoon", "night"];

/** Pick a random minute (0-59) inside the half-open [start, end)
 *  window in device-local time. Returns the resulting Date. */
function randomTimeInWindow(
  base: Date,
  window: CopyWindow,
): Date {
  const { start, end } = NAMED_WINDOWS[window];
  // Random hour in [start, end). When end === start + 1 this is a
  // single hour and the math collapses to that one hour, which is
  // intentional — the windows above all span at least 3 hours.
  const hour = start + Math.floor(Math.random() * (end - start));
  const minute = Math.floor(Math.random() * 60);
  const out = new Date(base);
  out.setHours(hour, minute, 0, 0);
  return out;
}

/**
 * Compute the next eligible reminder fire time + copy window for the
 * three named windows, given the current device-local time, whether
 * the user has already listened today, and the user's preferred
 * named window.
 *
 *   • Always schedule into the user's preferred window.
 *   • If the user has NOT listened today and `now` is before the
 *     end of the preferred window today, schedule today.
 *   • Otherwise (already listened, or past today's preferred window)
 *     schedule for tomorrow's preferred window.
 */
function computeNextNamedWindow(
  now: Date,
  alreadyListenedToday: boolean,
  preferredWindow: CopyWindow,
): { fireAt: Date; window: CopyWindow } {
  const hour = now.getHours();
  const { end } = NAMED_WINDOWS[preferredWindow];
  if (!alreadyListenedToday && hour < end) {
    const fireAt = randomTimeInWindow(now, preferredWindow);
    // If the random minute landed in the past (e.g. now=08:30,
    // window=morning [7,10), random=08:10), bump to a fresh
    // random minute strictly after `now`.
    if (fireAt.getTime() <= now.getTime()) {
      const minRemaining = (end - hour) * 60;
      const minutesAhead = Math.max(
        1,
        Math.floor(Math.random() * Math.max(1, minRemaining)),
      );
      fireAt.setTime(now.getTime() + minutesAhead * 60 * 1000);
    }
    return { fireAt, window: preferredWindow };
  }
  // Either already listened today, or past today's preferred window.
  // Schedule for tomorrow at the preferred window.
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const fireAt = randomTimeInWindow(tomorrow, preferredWindow);
  return { fireAt, window: preferredWindow };
}

/**
 * Compute the next fire time when the user has chosen a precise
 * custom time (Task #586). Unlike the named windows there's no
 * randomization — the reminder always lands exactly at the user's
 * picked HH:MM. If the user already listened today, or if today's
 * fire time has already passed, we schedule for tomorrow's same
 * HH:MM. The copy pool is derived from the hour so a 7:15am pick
 * still gets morning-flavored copy.
 */
function computeCustomFireTime(
  now: Date,
  alreadyListenedToday: boolean,
  customMinutes: number,
): { fireAt: Date; window: CopyWindow } {
  const safe = Math.max(0, Math.min(1439, Math.floor(customMinutes)));
  const targetHour = Math.floor(safe / 60);
  const targetMinute = safe % 60;
  const todayFire = new Date(now);
  todayFire.setHours(targetHour, targetMinute, 0, 0);
  let fireAt: Date;
  if (!alreadyListenedToday && todayFire.getTime() > now.getTime()) {
    fireAt = todayFire;
  } else {
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(targetHour, targetMinute, 0, 0);
    fireAt = tomorrow;
  }
  return { fireAt, window: customMinutesToCopyWindow(safe) };
}

/** Cancel every pending local notification owned by the smart-reminder
 *  feature. Identifies them by the `data.kind === "smart-reminder"`
 *  marker so push notifications scheduled by other features stay
 *  intact. */
export async function cancelSmartReminders(): Promise<void> {
  if (Platform.OS === "web") return;
  try {
    const scheduled = await Notifications.getAllScheduledNotificationsAsync();
    const ours = scheduled.filter((n) => {
      const data = n.content?.data as { kind?: unknown } | undefined;
      return data?.kind === SMART_REMINDER_KIND;
    });
    await Promise.all(
      ours.map((n) =>
        Notifications.cancelScheduledNotificationAsync(n.identifier).catch(
          () => {},
        ),
      ),
    );
  } catch (err) {
    console.warn("[Notifications] cancelSmartReminders failed:", err);
  }
}

/**
 * Tri-state for the persisted daily-reminders preference (Task #485):
 *   • `unset` — the user has never explicitly chosen. Treated as ON
 *     for scheduling purposes so new installs that grant the OS
 *     notification permission start receiving reminders right away.
 *   • `on`    — the user explicitly enabled reminders (Profile toggle
 *     or the in-app prompt).
 *   • `off`   — the user explicitly disabled reminders. Always
 *     respected; the default-on behavior never silently re-enables
 *     reminders for someone who opted out.
 *
 * The legacy storage scheme (`"1"` / `"0"`) maps to `on` / `off`
 * respectively, so existing users keep the exact choice they made
 * before this change shipped.
 */
export type RemindersPreference = "unset" | "on" | "off";

export async function getRemindersPreference(): Promise<RemindersPreference> {
  try {
    const v = await AsyncStorage.getItem(KEY_REMINDERS_ENABLED);
    if (v === "1") return "on";
    if (v === "0") return "off";
    return "unset";
  } catch {
    return "unset";
  }
}

/** Whether the daily-reminders feature should be treated as enabled
 *  for scheduling purposes. Returns true for both the explicit `on`
 *  state and the implicit `unset` (default-on for new users) state.
 *  Returns false only when the user has explicitly opted out.
 *
 *  This deliberately does NOT consult the OS permission status — the
 *  scheduler checks that separately so that flipping the OS setting
 *  doesn't require us to mutate the persisted preference. */
export async function getRemindersEnabled(): Promise<boolean> {
  const pref = await getRemindersPreference();
  return pref !== "off";
}

/** Persist an explicit on/off choice. Never writes the `unset` state —
 *  callers that want to clear the preference (e.g. for tests) should
 *  remove the underlying key directly. */
export async function setRemindersEnabled(enabled: boolean): Promise<void> {
  try {
    await AsyncStorage.setItem(KEY_REMINDERS_ENABLED, enabled ? "1" : "0");
  } catch {
    // best effort
  }
}

/**
 * Reminder-window preference (Task #511).
 *
 *   • `getReminderWindow()` — returns the persisted window, defaulting
 *     to `"morning"` when unset or unreadable.
 *   • `setReminderWindow(window)` — persists the new value AND triggers
 *     an immediate cancel-and-reschedule so the next reminder lands in
 *     the freshly chosen window. Pass `hasOwnVoice` so the
 *     personalization pool stays correct after the change.
 */
export async function getReminderWindow(): Promise<ReminderWindow> {
  try {
    const v = await AsyncStorage.getItem(KEY_REMINDER_WINDOW);
    if (
      v === "morning" ||
      v === "afternoon" ||
      v === "night" ||
      v === "custom"
    ) {
      return v;
    }
    return "morning";
  } catch {
    return "morning";
  }
}

export async function setReminderWindow(
  window: ReminderWindow,
  opts?: { hasOwnVoice?: boolean; customTimeMinutes?: number },
): Promise<void> {
  try {
    await AsyncStorage.setItem(KEY_REMINDER_WINDOW, window);
    // When switching to custom, allow the caller to atomically
    // persist the freshly-picked time alongside the window flip so
    // the scheduler reads a consistent pair on the immediate
    // reschedule below. When `customTimeMinutes` is omitted (e.g.
    // re-selecting "custom" without changing the time), we keep
    // whatever value was previously persisted.
    if (window === "custom" && typeof opts?.customTimeMinutes === "number") {
      await AsyncStorage.setItem(
        KEY_REMINDER_CUSTOM_TIME,
        String(
          Math.max(0, Math.min(1439, Math.floor(opts.customTimeMinutes))),
        ),
      );
    }
  } catch {
    // best effort
  }
  // Immediate reschedule so the user sees the change land without
  // waiting for the next foreground transition. If the user is opted
  // out (or OS permission is denied) `scheduleNextSmartReminder`
  // safely no-ops after cancelling any stale pending reminder.
  await scheduleNextSmartReminder({
    hasOwnVoice: Boolean(opts?.hasOwnVoice),
  });
}

/**
 * Read the persisted custom reminder time as minutes-from-midnight
 * (Task #586). Returns the documented `DEFAULT_CUSTOM_REMINDER_MINUTES`
 * (7:00am → 420) when unset, unreadable, or out of range so the
 * Profile UI always has a sensible value to seed the time picker
 * with on the first tap of "Custom".
 */
export async function getReminderCustomTime(): Promise<number> {
  try {
    const v = await AsyncStorage.getItem(KEY_REMINDER_CUSTOM_TIME);
    if (v === null) return DEFAULT_CUSTOM_REMINDER_MINUTES;
    const n = Number(v);
    if (!Number.isFinite(n)) return DEFAULT_CUSTOM_REMINDER_MINUTES;
    const safe = Math.max(0, Math.min(1439, Math.floor(n)));
    return safe;
  } catch {
    return DEFAULT_CUSTOM_REMINDER_MINUTES;
  }
}

/**
 * Persist the custom reminder time as minutes-from-midnight without
 * also flipping the window. Used when the user picks a new time while
 * already on the "custom" window. Always followed by an immediate
 * reschedule so the next reminder lands at the freshly chosen time.
 */
export async function setReminderCustomTime(
  minutes: number,
  opts?: { hasOwnVoice?: boolean },
): Promise<void> {
  const safe = Math.max(0, Math.min(1439, Math.floor(minutes)));
  try {
    await AsyncStorage.setItem(KEY_REMINDER_CUSTOM_TIME, String(safe));
  } catch {
    // best effort
  }
  await scheduleNextSmartReminder({
    hasOwnVoice: Boolean(opts?.hasOwnVoice),
  });
}

/**
 * Email-reminder preference scaffold (Task #511).
 *
 * No email is sent today. These helpers exist so a future channel can
 * be wired up without another storage migration. The Profile UI does
 * not yet expose a toggle for this — see the `// EMAIL: plug in here`
 * markers below for the three integration points (preference UI,
 * scheduler dispatch, server-side send).
 */
export async function getEmailRemindersEnabled(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(KEY_EMAIL_REMINDERS_ENABLED)) === "1";
  } catch {
    return false;
  }
}

export async function setEmailRemindersEnabled(
  enabled: boolean,
): Promise<void> {
  try {
    await AsyncStorage.setItem(
      KEY_EMAIL_REMINDERS_ENABLED,
      enabled ? "1" : "0",
    );
  } catch {
    // best effort
  }
}

/**
 * Resolve the email address future email reminders would target.
 * Currently just returns the signed-in user's existing email — we do
 * not collect a separate "send reminders to" address. Returns `null`
 * for signed-out users or users without an email on file.
 *
 * EMAIL: plug in here — when the email channel is wired up, the
 * server-side send path should fall back to this helper to resolve the
 * recipient.
 */
export function getEmailReminderAddress(
  user: { email?: string | null } | null | undefined,
): string | null {
  const email = user?.email;
  if (typeof email !== "string" || email.length === 0) return null;
  return email;
}

/** Whether the calm in-app permission prompt has been shown to (and
 *  resolved by) the user. Once `true` we never show it again. */
export async function getReminderPromptShown(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(KEY_PROMPT_SHOWN)) === "1";
  } catch {
    return false;
  }
}

export async function markReminderPromptShown(): Promise<void> {
  try {
    await AsyncStorage.setItem(KEY_PROMPT_SHOWN, "1");
  } catch {
    // best effort
  }
}

/** Read OS notification permission status without prompting. Returns
 *  the literal `Notifications.PermissionStatus` so callers can branch
 *  on the "undetermined" / "granted" / "denied" tri-state. */
export async function getNotificationPermissionStatus(): Promise<
  Notifications.PermissionStatus
> {
  if (Platform.OS === "web") {
    return "denied" as Notifications.PermissionStatus;
  }
  try {
    const res = await Notifications.getPermissionsAsync();
    return res.status;
  } catch {
    return "undetermined" as Notifications.PermissionStatus;
  }
}

/** Trigger the OS permission sheet and return the resulting status. */
export async function requestNotificationPermission(): Promise<
  Notifications.PermissionStatus
> {
  if (Platform.OS === "web") {
    return "denied" as Notifications.PermissionStatus;
  }
  try {
    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync("default", {
        name: "default",
        importance: Notifications.AndroidImportance.DEFAULT,
        sound: "default",
      });
    }
    const res = await Notifications.requestPermissionsAsync();
    return res.status;
  } catch (err) {
    console.warn("[Notifications] requestPermissionsAsync failed:", err);
    return "undetermined" as Notifications.PermissionStatus;
  }
}

/**
 * Recompute and schedule the next smart reminder for this user.
 * Always cancels any previously-scheduled smart reminder first so we
 * never queue more than one pending notification (the "max one per
 * day" rule from the task).
 *
 * No-op when:
 *   • Platform is web (we don't support web push).
 *   • OS notification permission is not granted.
 *   • The user has explicitly opted out via the Profile toggle
 *     (preference === "off"). The default `unset` state is treated
 *     as ON so new installs that grant the OS permission start
 *     receiving reminders without an extra opt-in tap (Task #485).
 *
 * `hasOwnVoice` lets the caller pick the personalization pool — pass
 * `Boolean(user.customVoiceId)` from the auth context.
 */
export async function scheduleNextSmartReminder(opts: {
  hasOwnVoice: boolean;
}): Promise<void> {
  if (Platform.OS === "web") return;
  try {
    const enabled = await getRemindersEnabled();
    if (!enabled) {
      await cancelSmartReminders();
      return;
    }
    const status = await getNotificationPermissionStatus();
    if (status !== "granted") {
      await cancelSmartReminders();
      return;
    }

    // Always start from a clean slate so we can never accidentally
    // queue more than one pending reminder (the one-per-day rule).
    await cancelSmartReminders();

    const now = new Date();
    const listenedToday = await hasListenedToday(now);
    const preferredWindow = await getReminderWindow();
    // For named windows we randomize the minute inside the window;
    // for `custom` we fire at exactly the user's picked time. Either
    // way, `window` here is the *copy* window (one of the three
    // pools) so the existing `pickMessage` call below stays simple.
    const { fireAt, window } =
      preferredWindow === "custom"
        ? computeCustomFireTime(
            now,
            listenedToday,
            await getReminderCustomTime(),
          )
        : computeNextNamedWindow(now, listenedToday, preferredWindow);
    const missed = await consecutiveMissedDays(now);
    // Brand new user (never listened) → standard time-of-day copy.
    // Returning user with 3+ missed days → reactivation pool.
    const isReactivation = Number.isFinite(missed) && missed >= 3;

    let lastUsedKey: string | null = null;
    try {
      lastUsedKey = await AsyncStorage.getItem(KEY_LAST_COPY_KEY);
    } catch {
      // ignore
    }

    const { copy, key } = pickMessage({
      window,
      hasOwnVoice: opts.hasOwnVoice,
      isReactivation,
      lastUsedKey,
    });

    const secondsUntilFire = Math.max(
      1,
      Math.round((fireAt.getTime() - now.getTime()) / 1000),
    );

    await Notifications.scheduleNotificationAsync({
      content: {
        title: copy.title,
        body: copy.body,
        sound: "default",
        data: {
          kind: SMART_REMINDER_KIND,
          window,
          isReactivation,
          copyKey: key,
        },
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
        seconds: secondsUntilFire,
        repeats: false,
        ...(Platform.OS === "android" ? { channelId: "default" } : {}),
      } as Notifications.TimeIntervalTriggerInput,
    });

    // EMAIL: plug in here — when the email channel is wired up, dispatch
    // a parallel email to the signed-in user's `getEmailReminderAddress`
    // for the same `copy` payload, gated on `getEmailRemindersEnabled()`.
    // Today this is intentionally a no-op so the local notification
    // pipeline stays the only side effect.

    try {
      await AsyncStorage.setItem(KEY_LAST_COPY_KEY, key);
    } catch {
      // ignore
    }

    if (__DEV__) {
      console.log(
        "[Notifications] scheduled smart reminder",
        {
          fireAt: fireAt.toISOString(),
          window,
          isReactivation,
          copyKey: key,
          secondsUntilFire,
        },
      );
    }
  } catch (err) {
    console.warn("[Notifications] scheduleNextSmartReminder failed:", err);
  }
}

/**
 * Convenience: enable reminders + (re)schedule. The Profile toggle
 * and the in-app prompt both call this after the user opts in.
 *
 * Returns the resolved permission status so the caller can branch:
 * if it isn't `granted`, we leave the toggle visually-on but no
 * notifications fire — the user can fix it from system Settings.
 */
export async function enableSmartReminders(opts: {
  hasOwnVoice: boolean;
}): Promise<Notifications.PermissionStatus> {
  const status = await requestNotificationPermission();
  if (status !== "granted") {
    // Don't flip the toggle on if the user denied — keeps the
    // Profile UI honest.
    await setRemindersEnabled(false);
    return status;
  }
  await setRemindersEnabled(true);
  await scheduleNextSmartReminder(opts);
  return status;
}

/**
 * Convenience: disable reminders + cancel anything pending. Used by
 * the Profile toggle's OFF path and by sign-out.
 */
export async function disableSmartReminders(): Promise<void> {
  await setRemindersEnabled(false);
  await cancelSmartReminders();
}
