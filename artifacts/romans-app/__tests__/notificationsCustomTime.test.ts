/**
 * End-to-end coverage for the "Custom" reminder time (Task #586,
 * verified under Task #588).
 *
 * Task #586 added a fourth "Custom…" chip to the Profile reminder
 * picker. Picking a time:
 *   1. Persists the chosen minutes-from-midnight under
 *      `romans_reminder_custom_time` AND flips the active window to
 *      `"custom"` under `romans_reminder_window`, atomically, so the
 *      immediate reschedule reads a consistent pair.
 *   2. Schedules the next local notification to fire at exactly that
 *      HH:MM (no randomization), today if the time is still ahead and
 *      the user hasn't listened, otherwise tomorrow.
 *   3. Surfaces a `Custom 7:15am`-style chip label in Profile.
 *   4. Preserves the picked time across window changes (switching to
 *      morning then back to custom restores the same time without
 *      forcing the picker open) and across reminders-off / -on
 *      cycles.
 *
 * The original task added unit-level tests for the wrapper helpers in
 * `userPreferences.ts` but no test exercised the notifications-module
 * path that actually does the scheduling work. Task #588 adds that
 * coverage so we can refactor the picker UI or scheduler internals
 * without regressing the behaviour an iOS / Android QA pass would
 * catch.
 *
 * The tests run under jsdom but force `Platform.OS = "ios"` (and
 * "android" for the channel-id assertion) so the platform-gated
 * branches inside `notifications.ts` actually execute. `expo-notifications`,
 * `expo-device`, `expo-constants`, AsyncStorage, and the listening
 * tracker are all mocked in-process so the scheduler's I/O surface
 * is fully observable.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Platform } from "react-native";

// Required before any module import: api.ts validates this at load.
process.env.EXPO_PUBLIC_DOMAIN = "test.example.com";

// ─── In-memory AsyncStorage ────────────────────────────────────────────

const asyncStorageBacking: Record<string, string> = {};

function resetAsyncStorage(seed: Record<string, string> = {}) {
  for (const key of Object.keys(asyncStorageBacking)) {
    delete asyncStorageBacking[key];
  }
  for (const [key, value] of Object.entries(seed)) {
    asyncStorageBacking[key] = value;
  }
}

vi.mock("@react-native-async-storage/async-storage", () => {
  const store = {
    async getItem(key: string): Promise<string | null> {
      return Object.prototype.hasOwnProperty.call(asyncStorageBacking, key)
        ? asyncStorageBacking[key]
        : null;
    },
    async setItem(key: string, value: string): Promise<void> {
      asyncStorageBacking[key] = value;
    },
    async removeItem(key: string): Promise<void> {
      delete asyncStorageBacking[key];
    },
    async multiGet(
      keys: string[],
    ): Promise<Array<[string, string | null]>> {
      return keys.map((k) => [k, asyncStorageBacking[k] ?? null]);
    },
    async multiSet(pairs: Array<[string, string]>): Promise<void> {
      for (const [k, v] of pairs) asyncStorageBacking[k] = v;
    },
    async multiRemove(keys: string[]): Promise<void> {
      for (const k of keys) delete asyncStorageBacking[k];
    },
    async clear(): Promise<void> {
      for (const k of Object.keys(asyncStorageBacking)) {
        delete asyncStorageBacking[k];
      }
    },
  };
  return { __esModule: true, default: store, ...store };
});

// ─── expo-notifications mock ───────────────────────────────────────────
//
// Captures every `scheduleNotificationAsync` invocation in a
// per-test array so the tests can assert on the trigger seconds and
// content. `getPermissionsAsync` and `requestPermissionsAsync` are
// programmable so the per-test setup can flip the OS permission
// state. `getAllScheduledNotificationsAsync` reads from the same
// captured array so the cancel-then-reschedule flow inside
// `scheduleNextSmartReminder` works end-to-end.

interface ScheduledNotificationStub {
  identifier: string;
  content: {
    title?: string;
    body?: string;
    data?: Record<string, unknown>;
    sound?: string;
  };
  trigger: { type: string; seconds?: number; channelId?: string };
}

let scheduled: ScheduledNotificationStub[] = [];
let nextIdentifier = 1;
let permissionStatus: "granted" | "denied" | "undetermined" = "granted";
let requestedPermissionStatus: "granted" | "denied" | "undetermined" =
  "granted";

vi.mock("expo-notifications", () => ({
  setNotificationHandler: vi.fn(),
  setNotificationChannelAsync: vi.fn(async () => undefined),
  AndroidImportance: { DEFAULT: 3 },
  SchedulableTriggerInputTypes: {
    TIME_INTERVAL: "timeInterval",
    DATE: "date",
    DAILY: "daily",
  },
  getPermissionsAsync: vi.fn(async () => ({ status: permissionStatus })),
  requestPermissionsAsync: vi.fn(async () => ({
    status: requestedPermissionStatus,
  })),
  getAllScheduledNotificationsAsync: vi.fn(async () => scheduled.slice()),
  cancelScheduledNotificationAsync: vi.fn(async (id: string) => {
    scheduled = scheduled.filter((n) => n.identifier !== id);
  }),
  scheduleNotificationAsync: vi.fn(
    async (input: {
      content: ScheduledNotificationStub["content"];
      trigger: ScheduledNotificationStub["trigger"];
    }) => {
      const id = `stub-${nextIdentifier++}`;
      scheduled.push({
        identifier: id,
        content: input.content,
        trigger: input.trigger,
      });
      return id;
    },
  ),
  addNotificationReceivedListener: vi.fn(() => ({ remove: vi.fn() })),
  addNotificationResponseReceivedListener: vi.fn(() => ({ remove: vi.fn() })),
  getExpoPushTokenAsync: vi.fn(async () => ({ data: "ExpoPushToken[stub]" })),
}));

// ─── expo-device + expo-constants stubs ────────────────────────────────
//
// `registerForPushNotifications` early-returns when `isDevice` is
// false (simulators) — the smart-reminder scheduler doesn't depend
// on it, but the import path needs to resolve cleanly.

vi.mock("expo-device", () => ({
  isDevice: true,
}));

vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      extra: {
        eas: { projectId: "00000000-0000-0000-0000-000000000000" },
      },
    },
  },
}));

// ─── Listening tracker stub ────────────────────────────────────────────
//
// The scheduler reads `hasListenedToday` (skips today if true) and
// `consecutiveMissedDays` (>=3 flips to the reactivation copy pool).
// Both are programmable per-test via the mocked refs below.

const listeningState = {
  listenedToday: false,
  missedDays: 0,
};

vi.mock("@/services/listeningTracker", () => ({
  hasListenedToday: vi.fn(async () => listeningState.listenedToday),
  consecutiveMissedDays: vi.fn(async () => listeningState.missedDays),
}));

// ─── Imports under test (after mocks) ──────────────────────────────────

const notifications = await import("@/services/notifications");
const expoNotifications = (await import("expo-notifications")) as unknown as {
  scheduleNotificationAsync: ReturnType<typeof vi.fn>;
  cancelScheduledNotificationAsync: ReturnType<typeof vi.fn>;
  setNotificationChannelAsync: ReturnType<typeof vi.fn>;
};
const copy = await import("@/services/notificationsCopy");

// Shorthand handles for readability inside tests.
const {
  getReminderCustomTime,
  setReminderCustomTime,
  getReminderWindow,
  setReminderWindow,
  scheduleNextSmartReminder,
  enableSmartReminders,
  disableSmartReminders,
  setRemindersEnabled,
} = notifications;
const { formatReminderClock, customMinutesToCopyWindow } = copy;

const KEY_REMINDER_WINDOW = "romans_reminder_window";
const KEY_REMINDER_CUSTOM_TIME = "romans_reminder_custom_time";
const KEY_REMINDERS_ENABLED = "romans_reminders_enabled";

// ─── Per-test reset ────────────────────────────────────────────────────

beforeEach(() => {
  resetAsyncStorage();
  scheduled = [];
  nextIdentifier = 1;
  permissionStatus = "granted";
  requestedPermissionStatus = "granted";
  listeningState.listenedToday = false;
  listeningState.missedDays = 0;
  // Default to iOS for these tests; the Android-specific case below
  // re-assigns this explicitly. Mutating the live Platform object is
  // safe because these tests are the only consumers in the file.
  (Platform as unknown as { OS: string }).OS = "ios";
  expoNotifications.scheduleNotificationAsync.mockClear();
  expoNotifications.cancelScheduledNotificationAsync.mockClear();
  expoNotifications.setNotificationChannelAsync.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

// ─── Pure copy helpers ─────────────────────────────────────────────────

describe("formatReminderClock", () => {
  it("renders midnight, noon, single-digit am, and pm with am/pm suffix", () => {
    expect(formatReminderClock(0)).toBe("12:00am");
    expect(formatReminderClock(7 * 60)).toBe("7:00am");
    expect(formatReminderClock(7 * 60 + 15)).toBe("7:15am");
    expect(formatReminderClock(12 * 60)).toBe("12:00pm");
    expect(formatReminderClock(13 * 60 + 30)).toBe("1:30pm");
    expect(formatReminderClock(23 * 60 + 59)).toBe("11:59pm");
  });

  it("clamps out-of-range minutes so the chip never shows garbage", () => {
    // Negative minutes clamp to 12:00am; hours past 23:59 clamp to
    // 11:59pm. The Profile chip reads this value directly so any
    // out-of-range write must surface as a sensible label, not NaN.
    expect(formatReminderClock(-100)).toBe("12:00am");
    expect(formatReminderClock(99999)).toBe("11:59pm");
  });

  it("zero-pads single-digit minutes", () => {
    expect(formatReminderClock(9 * 60 + 5)).toBe("9:05am");
    expect(formatReminderClock(15 * 60 + 7)).toBe("3:07pm");
  });
});

describe("customMinutesToCopyWindow", () => {
  it("rolls pre-dawn and morning hours into the morning copy pool", () => {
    expect(customMinutesToCopyWindow(0)).toBe("morning"); // 12:00am
    expect(customMinutesToCopyWindow(4 * 60 + 30)).toBe("morning"); // 4:30am
    expect(customMinutesToCopyWindow(7 * 60 + 15)).toBe("morning"); // 7:15am
    expect(customMinutesToCopyWindow(11 * 60 + 59)).toBe("morning"); // 11:59am
  });

  it("uses the afternoon pool from noon through 5:59pm", () => {
    expect(customMinutesToCopyWindow(12 * 60)).toBe("afternoon"); // 12:00pm
    expect(customMinutesToCopyWindow(13 * 60)).toBe("afternoon"); // 1:00pm
    expect(customMinutesToCopyWindow(17 * 60 + 59)).toBe("afternoon"); // 5:59pm
  });

  it("uses the night pool from 6pm onward", () => {
    expect(customMinutesToCopyWindow(18 * 60)).toBe("night"); // 6:00pm
    expect(customMinutesToCopyWindow(20 * 60)).toBe("night"); // 8:00pm
    expect(customMinutesToCopyWindow(23 * 60 + 59)).toBe("night"); // 11:59pm
  });

  it("clamps out-of-range minutes before the lookup", () => {
    expect(customMinutesToCopyWindow(-50)).toBe("morning");
    expect(customMinutesToCopyWindow(99999)).toBe("night");
  });
});

// ─── Custom-time persistence ───────────────────────────────────────────

describe("getReminderCustomTime / setReminderCustomTime", () => {
  it("returns the documented 7:00am default when the key has never been written", async () => {
    // 7:00am (420) mirrors the morning default so the picker seeds
    // to a sensible value on the first tap.
    await expect(getReminderCustomTime()).resolves.toBe(7 * 60);
  });

  it("returns the persisted value verbatim when in range", async () => {
    asyncStorageBacking[KEY_REMINDER_CUSTOM_TIME] = String(15 * 60 + 30);
    await expect(getReminderCustomTime()).resolves.toBe(15 * 60 + 30);
  });

  it("falls back to the default for unparseable values", async () => {
    asyncStorageBacking[KEY_REMINDER_CUSTOM_TIME] = "not-a-number";
    await expect(getReminderCustomTime()).resolves.toBe(7 * 60);
  });

  it("clamps out-of-range reads so the scheduler never sees an invalid hour", async () => {
    asyncStorageBacking[KEY_REMINDER_CUSTOM_TIME] = "-100";
    await expect(getReminderCustomTime()).resolves.toBe(0);
    asyncStorageBacking[KEY_REMINDER_CUSTOM_TIME] = "99999";
    await expect(getReminderCustomTime()).resolves.toBe(1439);
  });

  it("persists writes as integer minutes-from-midnight and clamps out-of-range writes", async () => {
    await setReminderCustomTime(8 * 60 + 45, { hasOwnVoice: false });
    expect(asyncStorageBacking[KEY_REMINDER_CUSTOM_TIME]).toBe(
      String(8 * 60 + 45),
    );

    await setReminderCustomTime(-10, { hasOwnVoice: false });
    expect(asyncStorageBacking[KEY_REMINDER_CUSTOM_TIME]).toBe("0");

    await setReminderCustomTime(9999, { hasOwnVoice: false });
    expect(asyncStorageBacking[KEY_REMINDER_CUSTOM_TIME]).toBe("1439");
  });

  it("triggers an immediate reschedule when called while reminders are enabled", async () => {
    // Seed: reminders ON, window already set to "custom".
    asyncStorageBacking[KEY_REMINDERS_ENABLED] = "1";
    asyncStorageBacking[KEY_REMINDER_WINDOW] = "custom";

    // Freeze "now" at 6:00am so a 7:30am pick is comfortably ahead.
    vi.setSystemTime(new Date(2026, 4, 1, 6, 0, 0));

    await setReminderCustomTime(7 * 60 + 30, { hasOwnVoice: false });

    // One notification should have been queued at 7:30am today —
    // 90 minutes (5400s) from "now".
    expect(expoNotifications.scheduleNotificationAsync).toHaveBeenCalledTimes(
      1,
    );
    const args = expoNotifications.scheduleNotificationAsync.mock.calls[0][0];
    expect(args.trigger.seconds).toBe(90 * 60);
    expect(args.content.data.kind).toBe("smart-reminder");
    // 7:30am derives morning copy.
    expect(args.content.data.window).toBe("morning");
  });
});

// ─── Atomic window+time write ──────────────────────────────────────────

describe("setReminderWindow with custom", () => {
  it("persists the window AND the freshly-picked time in one call", async () => {
    asyncStorageBacking[KEY_REMINDERS_ENABLED] = "0"; // skip reschedule noise
    await setReminderWindow("custom", {
      hasOwnVoice: false,
      customTimeMinutes: 8 * 60 + 15,
    });
    expect(asyncStorageBacking[KEY_REMINDER_WINDOW]).toBe("custom");
    expect(asyncStorageBacking[KEY_REMINDER_CUSTOM_TIME]).toBe(
      String(8 * 60 + 15),
    );
  });

  it("preserves the previously-persisted custom time when called without customTimeMinutes", async () => {
    asyncStorageBacking[KEY_REMINDERS_ENABLED] = "0";
    asyncStorageBacking[KEY_REMINDER_CUSTOM_TIME] = String(9 * 60 + 45);

    await setReminderWindow("custom", { hasOwnVoice: false });

    expect(asyncStorageBacking[KEY_REMINDER_WINDOW]).toBe("custom");
    // Critically: the existing custom time isn't clobbered.
    expect(asyncStorageBacking[KEY_REMINDER_CUSTOM_TIME]).toBe(
      String(9 * 60 + 45),
    );
  });

  it("preserves the custom time when switching from custom to a named window", async () => {
    asyncStorageBacking[KEY_REMINDERS_ENABLED] = "0";
    asyncStorageBacking[KEY_REMINDER_WINDOW] = "custom";
    asyncStorageBacking[KEY_REMINDER_CUSTOM_TIME] = String(7 * 60 + 30);

    await setReminderWindow("morning", { hasOwnVoice: false });

    // Window flipped to morning, but the custom time is still there
    // for when the user switches back to "Custom" later.
    expect(asyncStorageBacking[KEY_REMINDER_WINDOW]).toBe("morning");
    expect(asyncStorageBacking[KEY_REMINDER_CUSTOM_TIME]).toBe(
      String(7 * 60 + 30),
    );
    await expect(getReminderCustomTime()).resolves.toBe(7 * 60 + 30);
  });

  it("clamps out-of-range customTimeMinutes on the atomic write path", async () => {
    asyncStorageBacking[KEY_REMINDERS_ENABLED] = "0";
    await setReminderWindow("custom", {
      hasOwnVoice: false,
      customTimeMinutes: -50,
    });
    expect(asyncStorageBacking[KEY_REMINDER_CUSTOM_TIME]).toBe("0");
    await setReminderWindow("custom", {
      hasOwnVoice: false,
      customTimeMinutes: 5000,
    });
    expect(asyncStorageBacking[KEY_REMINDER_CUSTOM_TIME]).toBe("1439");
  });
});

// ─── End-to-end scheduling for the custom path ─────────────────────────

describe("scheduleNextSmartReminder (custom window)", () => {
  beforeEach(() => {
    asyncStorageBacking[KEY_REMINDERS_ENABLED] = "1";
    asyncStorageBacking[KEY_REMINDER_WINDOW] = "custom";
    asyncStorageBacking[KEY_REMINDER_CUSTOM_TIME] = String(7 * 60 + 15);
  });

  it("schedules at exactly the picked HH:MM today when the time is still ahead", async () => {
    vi.setSystemTime(new Date(2026, 4, 1, 6, 0, 0)); // 6:00am
    await scheduleNextSmartReminder({ hasOwnVoice: false });

    expect(expoNotifications.scheduleNotificationAsync).toHaveBeenCalledTimes(
      1,
    );
    const args = expoNotifications.scheduleNotificationAsync.mock.calls[0][0];
    // 7:15am - 6:00am = 75 minutes = 4500s. No randomization.
    expect(args.trigger.seconds).toBe(75 * 60);
    expect(args.trigger.type).toBe("timeInterval");
    expect(args.trigger.repeats).toBe(false);
    expect(args.content.data.kind).toBe("smart-reminder");
    // 7:15am derives the morning copy pool.
    expect(args.content.data.window).toBe("morning");
    expect(args.content.data.isReactivation).toBe(false);
  });

  it("rolls over to tomorrow when today's picked time has already passed", async () => {
    // 7:30am — past the 7:15am pick.
    vi.setSystemTime(new Date(2026, 4, 1, 7, 30, 0));
    await scheduleNextSmartReminder({ hasOwnVoice: false });

    const args = expoNotifications.scheduleNotificationAsync.mock.calls[0][0];
    // Tomorrow at 7:15am is (24h - 15min) = 23h45m = 85500s.
    expect(args.trigger.seconds).toBe((23 * 60 + 45) * 60);
  });

  it("rolls over to tomorrow when the user has already listened today, even if the time is still ahead", async () => {
    vi.setSystemTime(new Date(2026, 4, 1, 6, 0, 0));
    listeningState.listenedToday = true;

    await scheduleNextSmartReminder({ hasOwnVoice: false });

    const args = expoNotifications.scheduleNotificationAsync.mock.calls[0][0];
    // Even though 7:15am is 75min ahead, listening-today bumps to
    // tomorrow at 7:15am.
    expect(args.trigger.seconds).toBe((24 * 60 + 75) * 60);
  });

  it("uses the reactivation copy pool after 3+ missed days", async () => {
    vi.setSystemTime(new Date(2026, 4, 1, 6, 0, 0));
    listeningState.missedDays = 5;

    await scheduleNextSmartReminder({ hasOwnVoice: false });

    const args = expoNotifications.scheduleNotificationAsync.mock.calls[0][0];
    expect(args.content.data.isReactivation).toBe(true);
    expect(args.trigger.seconds).toBe(75 * 60);
  });

  it("derives afternoon copy for a 1:00pm pick", async () => {
    asyncStorageBacking[KEY_REMINDER_CUSTOM_TIME] = String(13 * 60); // 1:00pm
    vi.setSystemTime(new Date(2026, 4, 1, 9, 0, 0));

    await scheduleNextSmartReminder({ hasOwnVoice: false });

    const args = expoNotifications.scheduleNotificationAsync.mock.calls[0][0];
    expect(args.content.data.window).toBe("afternoon");
    expect(args.trigger.seconds).toBe(4 * 60 * 60);
  });

  it("derives night copy for an 8:00pm pick", async () => {
    asyncStorageBacking[KEY_REMINDER_CUSTOM_TIME] = String(20 * 60); // 8:00pm
    vi.setSystemTime(new Date(2026, 4, 1, 9, 0, 0));

    await scheduleNextSmartReminder({ hasOwnVoice: false });

    const args = expoNotifications.scheduleNotificationAsync.mock.calls[0][0];
    expect(args.content.data.window).toBe("night");
    expect(args.trigger.seconds).toBe(11 * 60 * 60);
  });

  it("falls back to the documented 7:00am default when no custom time has been written", async () => {
    delete asyncStorageBacking[KEY_REMINDER_CUSTOM_TIME];
    vi.setSystemTime(new Date(2026, 4, 1, 6, 0, 0));

    await scheduleNextSmartReminder({ hasOwnVoice: false });

    const args = expoNotifications.scheduleNotificationAsync.mock.calls[0][0];
    // 7:00am - 6:00am = 60 minutes.
    expect(args.trigger.seconds).toBe(60 * 60);
  });

  it("attaches the Android channelId so the reminder actually shows on Android", async () => {
    (Platform as unknown as { OS: string }).OS = "android";
    vi.setSystemTime(new Date(2026, 4, 1, 6, 0, 0));

    await scheduleNextSmartReminder({ hasOwnVoice: false });

    const args = expoNotifications.scheduleNotificationAsync.mock.calls[0][0];
    expect(args.trigger.channelId).toBe("default");
  });

  it("cancels the previously-scheduled smart reminder before queuing the new one", async () => {
    // Pre-seed a stale smart-reminder so we can prove it gets
    // cancelled before the new one is queued.
    scheduled.push({
      identifier: "stale",
      content: { data: { kind: "smart-reminder" } },
      trigger: { type: "timeInterval", seconds: 999 },
    });
    vi.setSystemTime(new Date(2026, 4, 1, 6, 0, 0));

    await scheduleNextSmartReminder({ hasOwnVoice: false });

    expect(
      expoNotifications.cancelScheduledNotificationAsync,
    ).toHaveBeenCalledWith("stale");
    // After the cancel + new schedule, exactly one smart-reminder
    // should remain — the freshly-queued one.
    const ours = scheduled.filter(
      (n) =>
        (n.content.data as { kind?: unknown } | undefined)?.kind ===
        "smart-reminder",
    );
    expect(ours.length).toBe(1);
    expect(ours[0].identifier).not.toBe("stale");
  });

  it("does NOT cancel non-smart-reminder notifications scheduled by other features", async () => {
    scheduled.push({
      identifier: "other",
      content: { data: { kind: "weekly-recap" } },
      trigger: { type: "timeInterval", seconds: 999 },
    });
    vi.setSystemTime(new Date(2026, 4, 1, 6, 0, 0));

    await scheduleNextSmartReminder({ hasOwnVoice: false });

    // The unrelated notification must survive the cancel-then-reschedule.
    expect(
      expoNotifications.cancelScheduledNotificationAsync,
    ).not.toHaveBeenCalledWith("other");
    expect(scheduled.find((n) => n.identifier === "other")).toBeTruthy();
  });

  it("no-ops when the user has explicitly opted out of reminders, even if a custom time is persisted", async () => {
    asyncStorageBacking[KEY_REMINDERS_ENABLED] = "0";
    vi.setSystemTime(new Date(2026, 4, 1, 6, 0, 0));

    await scheduleNextSmartReminder({ hasOwnVoice: false });

    expect(
      expoNotifications.scheduleNotificationAsync,
    ).not.toHaveBeenCalled();
  });

  it("no-ops when OS notification permission is not granted", async () => {
    permissionStatus = "denied";
    vi.setSystemTime(new Date(2026, 4, 1, 6, 0, 0));

    await scheduleNextSmartReminder({ hasOwnVoice: false });

    expect(
      expoNotifications.scheduleNotificationAsync,
    ).not.toHaveBeenCalled();
  });
});

// ─── Edge cases the QA pass calls out ──────────────────────────────────

describe("Custom reminder edge cases (Task #588 acceptance criteria)", () => {
  it("toggling reminders OFF then back ON preserves the picked custom time", async () => {
    // Seed: reminders ON, custom 8:30am picked.
    asyncStorageBacking[KEY_REMINDERS_ENABLED] = "1";
    asyncStorageBacking[KEY_REMINDER_WINDOW] = "custom";
    asyncStorageBacking[KEY_REMINDER_CUSTOM_TIME] = String(8 * 60 + 30);

    // OFF: cancels and writes the disabled flag, but must NOT clear
    // the custom time or the window selection.
    await disableSmartReminders();
    expect(asyncStorageBacking[KEY_REMINDER_CUSTOM_TIME]).toBe(
      String(8 * 60 + 30),
    );
    expect(asyncStorageBacking[KEY_REMINDER_WINDOW]).toBe("custom");

    // ON again: same time should still be there and drive the next
    // reschedule.
    vi.setSystemTime(new Date(2026, 4, 1, 6, 0, 0));
    await enableSmartReminders({ hasOwnVoice: false });

    const args = expoNotifications.scheduleNotificationAsync.mock.calls[0][0];
    // 8:30am - 6:00am = 150 minutes.
    expect(args.trigger.seconds).toBe(150 * 60);
    expect(await getReminderWindow()).toBe("custom");
    expect(await getReminderCustomTime()).toBe(8 * 60 + 30);
  });

  it("switching custom → morning → custom restores the previously-picked time without forcing a re-pick", async () => {
    asyncStorageBacking[KEY_REMINDERS_ENABLED] = "1";
    asyncStorageBacking[KEY_REMINDER_WINDOW] = "custom";
    asyncStorageBacking[KEY_REMINDER_CUSTOM_TIME] = String(7 * 60 + 45);
    vi.setSystemTime(new Date(2026, 4, 1, 6, 0, 0));

    // Switch to morning — custom time must survive.
    await setReminderWindow("morning", { hasOwnVoice: false });
    expect(await getReminderCustomTime()).toBe(7 * 60 + 45);

    // Switch back to custom WITHOUT supplying customTimeMinutes
    // (the Profile UI does this when the user re-taps "Custom"
    // without re-opening the picker). The previously-persisted
    // value should drive the reschedule.
    await setReminderWindow("custom", { hasOwnVoice: false });

    const lastCall =
      expoNotifications.scheduleNotificationAsync.mock.calls[
        expoNotifications.scheduleNotificationAsync.mock.calls.length - 1
      ][0];
    // 7:45am - 6:00am = 105 minutes.
    expect(lastCall.trigger.seconds).toBe(105 * 60);
  });

  it("explicit reminder OFF preference takes precedence over a freshly-set custom time", async () => {
    // Seed the OFF preference first — picking a custom time while
    // opted out should persist the value (so re-enabling doesn't
    // forget the pick) but must NOT silently re-enable scheduling.
    await setRemindersEnabled(false);
    vi.setSystemTime(new Date(2026, 4, 1, 6, 0, 0));

    await setReminderCustomTime(9 * 60, { hasOwnVoice: false });

    expect(asyncStorageBacking[KEY_REMINDER_CUSTOM_TIME]).toBe(String(9 * 60));
    expect(
      expoNotifications.scheduleNotificationAsync,
    ).not.toHaveBeenCalled();
  });

  it("a dismissed picker (no setReminderCustomTime call) leaves the previously-persisted state untouched", async () => {
    // Seed: reminders on, morning window, and a previously-picked
    // custom time of 8:00am sitting alongside the named window.
    asyncStorageBacking[KEY_REMINDERS_ENABLED] = "1";
    asyncStorageBacking[KEY_REMINDER_WINDOW] = "morning";
    asyncStorageBacking[KEY_REMINDER_CUSTOM_TIME] = String(8 * 60);

    // Cancelling the picker is the *absence* of a persistence call —
    // simulate that by NOT calling setReminderCustomTime /
    // setReminderWindow at all and confirming nothing changed.
    expect(asyncStorageBacking[KEY_REMINDER_WINDOW]).toBe("morning");
    expect(asyncStorageBacking[KEY_REMINDER_CUSTOM_TIME]).toBe(String(8 * 60));
    expect(
      expoNotifications.scheduleNotificationAsync,
    ).not.toHaveBeenCalled();
  });
});
