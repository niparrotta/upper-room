/**
 * Unit tests for `services/userPreferences.ts` (Task #518).
 *
 * `userPreferences.ts` is the single chokepoint introduced by
 * Tasks #514 and #516 for the push-reminder toggle, reminder window,
 * and email-consent toggles. The whole point of the module is to keep
 * those reads/writes from drifting back into three separate
 * substrates, so these tests pin the wrappers to the exact lower-level
 * helpers they're supposed to call and assert the composed shape that
 * `getUserProfile` returns.
 *
 * The tests mock every substrate the module touches —
 * `services/notifications` (push toggle + window),
 * `services/api` (`apiUpdatePreferences` for email consents), and
 * `services/streakTracker` (local-only totals). `@/context/AuthContext`
 * is mocked to a no-op so importing the module under jsdom doesn't
 * pull in the full Auth tree (these tests don't exercise the React
 * hook).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Required before any module import: api.ts validates this at load.
process.env.EXPO_PUBLIC_DOMAIN = "test.example.com";

// ─── Mocks ──────────────────────────────────────────────────────────────

vi.mock("@/context/AuthContext", () => ({
  // The hook is only used inside `useUserCommunicationProfile`, which
  // we don't exercise here. Stub it so the module loads cleanly.
  useAuth: () => ({ user: null }),
}));

vi.mock("@/services/notifications", () => ({
  enableSmartReminders: vi.fn(),
  disableSmartReminders: vi.fn(),
  getNotificationPermissionStatus: vi.fn(),
  getRemindersPreference: vi.fn(),
  getReminderWindow: vi.fn(),
  setReminderWindow: vi.fn(),
  getReminderCustomTime: vi.fn(),
  setReminderCustomTime: vi.fn(),
}));

vi.mock("@/services/api", () => ({
  apiUpdatePreferences: vi.fn(),
}));

vi.mock("@/services/streakTracker", () => ({
  getStreakSummary: vi.fn(),
  subscribeToStreak: vi.fn(() => () => {}),
}));

// Imported AFTER the mocks so `vi.mock` factories take effect.
const notifications = await import("@/services/notifications");
const api = await import("@/services/api");
const streakTracker = await import("@/services/streakTracker");
const userPreferences = await import("@/services/userPreferences");

const {
  setPushRemindersEnabled,
  setPushReminderTime,
  setPushReminderCustomTime,
  getPushReminderCustomTime,
  getPushRemindersPreference,
  getPushReminderTime,
  setMarketingEmailConsent,
  setProductEmailConsent,
  getUserProfile,
} = userPreferences;

beforeEach(() => {
  vi.mocked(notifications.enableSmartReminders).mockReset();
  vi.mocked(notifications.disableSmartReminders).mockReset();
  vi.mocked(notifications.getNotificationPermissionStatus).mockReset();
  vi.mocked(notifications.getRemindersPreference).mockReset();
  vi.mocked(notifications.getReminderWindow).mockReset();
  vi.mocked(notifications.setReminderWindow).mockReset();
  vi.mocked(notifications.getReminderCustomTime).mockReset();
  vi.mocked(notifications.setReminderCustomTime).mockReset();
  vi.mocked(api.apiUpdatePreferences).mockReset();
  vi.mocked(streakTracker.getStreakSummary).mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ─── setPushRemindersEnabled ───────────────────────────────────────────

describe("setPushRemindersEnabled", () => {
  it("delegates to enableSmartReminders when toggling ON and forwards hasOwnVoice", async () => {
    vi.mocked(notifications.enableSmartReminders).mockResolvedValue(
      "granted" as never,
    );

    const status = await setPushRemindersEnabled(true, { hasOwnVoice: true });

    expect(status).toBe("granted");
    expect(notifications.enableSmartReminders).toHaveBeenCalledTimes(1);
    expect(notifications.enableSmartReminders).toHaveBeenCalledWith({
      hasOwnVoice: true,
    });
    expect(notifications.disableSmartReminders).not.toHaveBeenCalled();
  });

  it("returns 'denied' verbatim from enableSmartReminders so the caller can keep its UI honest", async () => {
    vi.mocked(notifications.enableSmartReminders).mockResolvedValue(
      "denied" as never,
    );

    const status = await setPushRemindersEnabled(true, { hasOwnVoice: false });

    expect(status).toBe("denied");
    expect(notifications.enableSmartReminders).toHaveBeenCalledWith({
      hasOwnVoice: false,
    });
  });

  it("calls disableSmartReminders and returns the OS status when toggling OFF", async () => {
    vi.mocked(notifications.disableSmartReminders).mockResolvedValue(undefined);
    vi.mocked(notifications.getNotificationPermissionStatus).mockResolvedValue(
      "granted" as never,
    );

    const status = await setPushRemindersEnabled(false, { hasOwnVoice: true });

    expect(status).toBe("granted");
    expect(notifications.disableSmartReminders).toHaveBeenCalledTimes(1);
    // OFF must NEVER call enableSmartReminders — that would re-prompt.
    expect(notifications.enableSmartReminders).not.toHaveBeenCalled();
    // OS status is read AFTER the disable so the OS grant value the
    // caller surfaces matches reality.
    expect(
      notifications.getNotificationPermissionStatus,
    ).toHaveBeenCalledTimes(1);
  });

  it("surfaces 'undetermined' from the OS status read on the OFF path", async () => {
    vi.mocked(notifications.disableSmartReminders).mockResolvedValue(undefined);
    vi.mocked(notifications.getNotificationPermissionStatus).mockResolvedValue(
      "undetermined" as never,
    );

    const status = await setPushRemindersEnabled(false, { hasOwnVoice: false });

    expect(status).toBe("undetermined");
  });
});

// ─── setPushReminderTime ───────────────────────────────────────────────

describe("setPushReminderTime", () => {
  it("persists the chosen window via setReminderWindow and forwards hasOwnVoice for the reschedule", async () => {
    vi.mocked(notifications.setReminderWindow).mockResolvedValue(undefined);

    await setPushReminderTime("afternoon", { hasOwnVoice: true });

    expect(notifications.setReminderWindow).toHaveBeenCalledTimes(1);
    expect(notifications.setReminderWindow).toHaveBeenCalledWith("afternoon", {
      hasOwnVoice: true,
    });
  });

  it("propagates failures from the underlying setter so callers can surface a calm error", async () => {
    vi.mocked(notifications.setReminderWindow).mockRejectedValue(
      new Error("scheduler offline"),
    );

    await expect(
      setPushReminderTime("night", { hasOwnVoice: false }),
    ).rejects.toThrow("scheduler offline");
  });

  // Task #586 / #588: the Profile UI uses the same `setPushReminderTime`
  // entry point to atomically flip the active window to "custom" and
  // persist the freshly-picked HH:MM in one call. The wrapper must
  // forward `customTimeMinutes` verbatim to the lower-level helper so
  // the immediate reschedule reads a consistent (window, time) pair.
  it("forwards customTimeMinutes to setReminderWindow when switching to the custom window", async () => {
    vi.mocked(notifications.setReminderWindow).mockResolvedValue(undefined);

    await setPushReminderTime("custom", {
      hasOwnVoice: true,
      customTimeMinutes: 7 * 60 + 30,
    });

    expect(notifications.setReminderWindow).toHaveBeenCalledTimes(1);
    expect(notifications.setReminderWindow).toHaveBeenCalledWith("custom", {
      hasOwnVoice: true,
      customTimeMinutes: 7 * 60 + 30,
    });
  });

  it("omits customTimeMinutes when the caller does not supply it (re-selecting Custom without re-picking)", async () => {
    vi.mocked(notifications.setReminderWindow).mockResolvedValue(undefined);

    await setPushReminderTime("custom", { hasOwnVoice: false });

    expect(notifications.setReminderWindow).toHaveBeenCalledWith("custom", {
      hasOwnVoice: false,
      customTimeMinutes: undefined,
    });
  });
});

// ─── setPushReminderCustomTime / getPushReminderCustomTime ─────────────
//
// Wrappers the Profile UI calls when the user is already on the
// "Custom" chip and re-opens the time picker to change just the time
// (Task #586). The wrappers must thread through to the lower-level
// notifications helpers without massaging the value, and the getter
// must surface the documented default so the picker always seeds to
// a sensible time on first use.

describe("setPushReminderCustomTime", () => {
  it("forwards minutes-from-midnight and hasOwnVoice to setReminderCustomTime", async () => {
    vi.mocked(notifications.setReminderCustomTime).mockResolvedValue(undefined);

    await setPushReminderCustomTime(8 * 60 + 45, { hasOwnVoice: true });

    expect(notifications.setReminderCustomTime).toHaveBeenCalledTimes(1);
    expect(notifications.setReminderCustomTime).toHaveBeenCalledWith(
      8 * 60 + 45,
      { hasOwnVoice: true },
    );
  });

  it("propagates failures so the Profile UI can roll back its optimistic state", async () => {
    vi.mocked(notifications.setReminderCustomTime).mockRejectedValue(
      new Error("storage unavailable"),
    );

    await expect(
      setPushReminderCustomTime(9 * 60, { hasOwnVoice: false }),
    ).rejects.toThrow("storage unavailable");
  });
});

describe("getPushReminderCustomTime", () => {
  it("returns the persisted custom time verbatim", async () => {
    vi.mocked(notifications.getReminderCustomTime).mockResolvedValue(
      9 * 60 + 15,
    );

    await expect(getPushReminderCustomTime()).resolves.toBe(9 * 60 + 15);
  });

  it("surfaces the documented 7:00am default that the lower-level helper falls back to", async () => {
    // The wrapper does not impose its own default — it returns
    // whatever the notifications layer provides. The notifications
    // layer is documented to fall back to 420 when unset; this test
    // pins the wrapper to that contract.
    vi.mocked(notifications.getReminderCustomTime).mockResolvedValue(7 * 60);

    await expect(getPushReminderCustomTime()).resolves.toBe(7 * 60);
  });
});

// ─── getPushRemindersPreference / getPushReminderTime ──────────────────

describe("getPushRemindersPreference", () => {
  it("returns the persisted tri-state value when set", async () => {
    vi.mocked(notifications.getRemindersPreference).mockResolvedValue("on");
    await expect(getPushRemindersPreference()).resolves.toBe("on");

    vi.mocked(notifications.getRemindersPreference).mockResolvedValue("off");
    await expect(getPushRemindersPreference()).resolves.toBe("off");
  });

  it("returns 'unset' when the preference has never been written (documented default)", async () => {
    vi.mocked(notifications.getRemindersPreference).mockResolvedValue("unset");
    await expect(getPushRemindersPreference()).resolves.toBe("unset");
  });
});

describe("getPushReminderTime", () => {
  it("returns the persisted window when set", async () => {
    vi.mocked(notifications.getReminderWindow).mockResolvedValue("night");
    await expect(getPushReminderTime()).resolves.toBe("night");
  });

  it("returns 'morning' as the documented default when unset", async () => {
    // The lower-level helper documents that it falls back to "morning"
    // when unset/unreadable; the wrapper must surface the same default.
    vi.mocked(notifications.getReminderWindow).mockResolvedValue("morning");
    await expect(getPushReminderTime()).resolves.toBe("morning");
  });
});

// ─── Email-consent setters ─────────────────────────────────────────────

describe("setMarketingEmailConsent", () => {
  it("PATCHes through apiUpdatePreferences with the marketing flag and returns the fresh user", async () => {
    const fresh = {
      id: "u1",
      email: "a@b.c",
      name: null,
      customVoiceId: null,
      customVoiceName: null,
      chosenMeditationId: null,
      meditationGeneratedAt: null,
      marketingEmailConsent: true,
      productEmailConsent: false,
      createdAt: "2025-01-01T00:00:00.000Z",
    };
    vi.mocked(api.apiUpdatePreferences).mockResolvedValue(fresh as never);

    const result = await setMarketingEmailConsent("token-1", true);

    expect(api.apiUpdatePreferences).toHaveBeenCalledTimes(1);
    expect(api.apiUpdatePreferences).toHaveBeenCalledWith("token-1", {
      marketingEmailConsent: true,
    });
    expect(result).toBe(fresh);
  });

  it("re-throws server failures so the UI can surface a calm error", async () => {
    vi.mocked(api.apiUpdatePreferences).mockRejectedValue(
      new Error("Could not update preferences"),
    );

    await expect(setMarketingEmailConsent("token-1", false)).rejects.toThrow(
      "Could not update preferences",
    );
  });
});

describe("setProductEmailConsent", () => {
  it("PATCHes through apiUpdatePreferences with the product flag and returns the fresh user", async () => {
    const fresh = {
      id: "u1",
      email: "a@b.c",
      name: null,
      customVoiceId: null,
      customVoiceName: null,
      chosenMeditationId: null,
      meditationGeneratedAt: null,
      marketingEmailConsent: false,
      productEmailConsent: true,
      createdAt: "2025-01-01T00:00:00.000Z",
    };
    vi.mocked(api.apiUpdatePreferences).mockResolvedValue(fresh as never);

    const result = await setProductEmailConsent("token-2", true);

    expect(api.apiUpdatePreferences).toHaveBeenCalledTimes(1);
    expect(api.apiUpdatePreferences).toHaveBeenCalledWith("token-2", {
      productEmailConsent: true,
    });
    expect(result).toBe(fresh);
  });

  it("re-throws server failures", async () => {
    vi.mocked(api.apiUpdatePreferences).mockRejectedValue(
      new Error("network down"),
    );

    await expect(setProductEmailConsent("token-2", true)).rejects.toThrow(
      "network down",
    );
  });
});

// ─── getUserProfile composition ────────────────────────────────────────

describe("getUserProfile", () => {
  it("composes a fully-populated profile from all three substrates", async () => {
    vi.mocked(notifications.getRemindersPreference).mockResolvedValue("on");
    vi.mocked(notifications.getReminderWindow).mockResolvedValue("afternoon");
    vi.mocked(streakTracker.getStreakSummary).mockResolvedValue({
      currentStreak: 4,
      bestStreak: 9,
      totalListeningMinutes: 123,
      totalSessionsCompleted: 17,
    });

    const user = {
      id: "u1",
      email: "user@example.com",
      name: "User",
      customVoiceId: null,
      customVoiceName: null,
      chosenMeditationId: null,
      meditationGeneratedAt: null,
      subscriptionStatus: "premium" as const,
      planType: "premium" as const,
      tier: "premium" as const,
      marketingEmailConsent: true,
      productEmailConsent: true,
      onboardingDate: "2025-02-01T00:00:00.000Z",
      lastActiveDate: "2025-04-30T12:00:00.000Z",
      createdAt: "2025-01-15T00:00:00.000Z",
    };

    const profile = await getUserProfile(user);

    expect(profile).toEqual({
      userId: "u1",
      email: "user@example.com",
      subscriptionStatus: "premium",
      planType: "premium",
      pushRemindersEnabled: true,
      pushReminderTime: "afternoon",
      marketingEmailConsent: true,
      productEmailConsent: true,
      onboardingDate: "2025-02-01T00:00:00.000Z",
      lastActiveDate: "2025-04-30T12:00:00.000Z",
      currentStreak: 4,
      bestStreak: 9,
      totalListeningMinutes: 123,
      totalSessionsCompleted: 17,
    });
  });

  it("returns safe defaults for a signed-out caller (null user)", async () => {
    vi.mocked(notifications.getRemindersPreference).mockResolvedValue("unset");
    vi.mocked(notifications.getReminderWindow).mockResolvedValue("morning");
    vi.mocked(streakTracker.getStreakSummary).mockResolvedValue({
      currentStreak: 0,
      bestStreak: 0,
      totalListeningMinutes: 0,
      totalSessionsCompleted: 0,
    });

    const profile = await getUserProfile(null);

    expect(profile).toEqual({
      userId: null,
      email: null,
      // No tier from the server → free.
      subscriptionStatus: "free",
      planType: "free",
      // `unset` is treated as ON (matches the notifications module's
      // default-on posture for new installs).
      pushRemindersEnabled: true,
      pushReminderTime: "morning",
      // Defaults flipped to ON in Task #540 — every channel in the
      // Communication Preferences section now starts ON.
      marketingEmailConsent: true,
      productEmailConsent: true,
      onboardingDate: null,
      lastActiveDate: null,
      currentStreak: 0,
      bestStreak: 0,
      totalListeningMinutes: 0,
      totalSessionsCompleted: 0,
    });
  });

  it("treats an explicitly OFF push preference as disabled, keeping the rest of the profile intact", async () => {
    vi.mocked(notifications.getRemindersPreference).mockResolvedValue("off");
    vi.mocked(notifications.getReminderWindow).mockResolvedValue("night");
    vi.mocked(streakTracker.getStreakSummary).mockResolvedValue({
      currentStreak: 1,
      bestStreak: 2,
      totalListeningMinutes: 10,
      totalSessionsCompleted: 3,
    });

    const profile = await getUserProfile({
      id: "u2",
      email: "x@y.z",
      name: null,
      customVoiceId: null,
      customVoiceName: null,
      chosenMeditationId: null,
      meditationGeneratedAt: null,
      createdAt: "2025-01-01T00:00:00.000Z",
    });

    expect(profile.pushRemindersEnabled).toBe(false);
    expect(profile.pushReminderTime).toBe("night");
    expect(profile.currentStreak).toBe(1);
  });

  it("falls back to user.createdAt for onboardingDate when the server didn't supply one", async () => {
    vi.mocked(notifications.getRemindersPreference).mockResolvedValue("unset");
    vi.mocked(notifications.getReminderWindow).mockResolvedValue("morning");
    vi.mocked(streakTracker.getStreakSummary).mockResolvedValue({
      currentStreak: 0,
      bestStreak: 0,
      totalListeningMinutes: 0,
      totalSessionsCompleted: 0,
    });

    const profile = await getUserProfile({
      id: "u3",
      email: "old@user.com",
      name: null,
      customVoiceId: null,
      customVoiceName: null,
      chosenMeditationId: null,
      meditationGeneratedAt: null,
      createdAt: "2024-06-01T00:00:00.000Z",
    });

    expect(profile.onboardingDate).toBe("2024-06-01T00:00:00.000Z");
    expect(profile.lastActiveDate).toBeNull();
  });

  it("derives tier from planType / tier when subscriptionStatus is missing", async () => {
    vi.mocked(notifications.getRemindersPreference).mockResolvedValue("unset");
    vi.mocked(notifications.getReminderWindow).mockResolvedValue("morning");
    vi.mocked(streakTracker.getStreakSummary).mockResolvedValue({
      currentStreak: 0,
      bestStreak: 0,
      totalListeningMinutes: 0,
      totalSessionsCompleted: 0,
    });

    const fromPlanType = await getUserProfile({
      id: "u4",
      email: "p@l.t",
      name: null,
      customVoiceId: null,
      customVoiceName: null,
      chosenMeditationId: null,
      meditationGeneratedAt: null,
      planType: "premium",
      createdAt: "2025-01-01T00:00:00.000Z",
    });
    expect(fromPlanType.subscriptionStatus).toBe("premium");
    expect(fromPlanType.planType).toBe("premium");

    const fromTier = await getUserProfile({
      id: "u5",
      email: "t@l.t",
      name: null,
      customVoiceId: null,
      customVoiceName: null,
      chosenMeditationId: null,
      meditationGeneratedAt: null,
      tier: "premium",
      createdAt: "2025-01-01T00:00:00.000Z",
    });
    expect(fromTier.subscriptionStatus).toBe("premium");
    expect(fromTier.planType).toBe("premium");
  });

  it("substitutes safe defaults when ANY of the three substrate reads rejects", async () => {
    vi.mocked(notifications.getRemindersPreference).mockRejectedValue(
      new Error("storage unavailable"),
    );
    vi.mocked(notifications.getReminderWindow).mockRejectedValue(
      new Error("storage unavailable"),
    );
    vi.mocked(streakTracker.getStreakSummary).mockRejectedValue(
      new Error("disk full"),
    );

    const profile = await getUserProfile(null);

    // `unset` (default) is treated as ON.
    expect(profile.pushRemindersEnabled).toBe(true);
    expect(profile.pushReminderTime).toBe("morning");
    expect(profile.currentStreak).toBe(0);
    expect(profile.bestStreak).toBe(0);
    expect(profile.totalListeningMinutes).toBe(0);
    expect(profile.totalSessionsCompleted).toBe(0);
  });
});
