/**
 * Timed-mode (Task #389) auto-stop coverage.
 *
 * MeditationContext gates four playback paths on a wall-clock end-time
 * so a "Just X minutes a day" session always stops at the next track
 * boundary after the user's window elapses (the active track always
 * finishes naturally — we never cut audio mid-sentence). These tests
 * lock in the three observable behaviours the gates exist to provide:
 *
 *   (a) auto-stop — runWebQueueFrom's between-track gate halts the
 *       queue once the window has expired, and isPlaying flips false.
 *   (b) duration reset mid-session — picking a new preset rebases the
 *       countdown to the full new window starting from "now".
 *   (c) hydration default — fresh installs seed loopMode === "timed"
 *       on first mount; existing users (sentinel OR first-launch
 *       onboarding done) keep their prior loop mode untouched.
 *
 * The provider is mounted under jsdom (Platform.OS === "web" via
 * react-native-web) so the JS-driven web queue runner is the engine
 * exercised — IS_NATIVE === false means the RNTP setup effect early-
 * returns and we don't have to mock react-native-track-player.
 */

import { act, cleanup, render } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ─── In-memory AsyncStorage ──────────────────────────────────────────────
//
// The hydration test (c) cares specifically about which keys exist on
// mount, so we replace the real module with a tiny in-memory store
// whose contents each test seeds in `beforeEach` / inline.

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

// ─── AuthContext / OnboardingContext stubs ──────────────────────────────
//
// Keep the user signed-out so the cloud-rehydrate, voice-availability,
// and needs-update effects all bail at the very first guard. None of
// the timed-mode behaviour we're testing depends on a real user.

vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: null, token: null }),
}));

vi.mock("@/context/OnboardingContext", () => ({
  useOnboarding: () => ({
    voicePreference: null,
    defaultNarrator: "female" as const,
    ready: true,
    ensureVoicePreference: async () => {},
  }),
}));

// ─── Service stubs ──────────────────────────────────────────────────────
//
// Resolve every meditation to a stable fake URL so runWebQueueFrom
// reaches the playAudioUrlWeb branch (the path that exercises the
// timed-mode gate after each track finishes).

vi.mock("@/services/listeningTracker", () => ({
  recordListened: vi.fn(async () => {}),
}));

vi.mock("@/services/notifications", () => ({
  scheduleNextSmartReminder: vi.fn(async () => {}),
}));

vi.mock("@/services/access", () => ({
  isPremiumUser: () => false,
  isUnlimitedEmail: () => false,
  isOwnerEmail: () => false,
}));

vi.mock("@/services/api", () => ({
  apiListMeditations: vi.fn(async () => []),
  apiListNeedsUpdate: vi.fn(async () => []),
  isApiHttpError: () => false,
  meditationImageAbsoluteUrl: (u: string | null) => u ?? null,
  ApiHttpError: class ApiHttpError extends Error {},
}));

vi.mock("@/services/meditationAccess", () => ({
  // Treat everything as playable so filterPlayableIndices doesn't
  // shrink the queue out from under us.
  isMeditationLockedForUser: () => false,
}));

vi.mock("@/services/audioGenerationService", () => {
  const _memCache: Record<string, string> = {};
  return {
    _memCache,
    audioCacheKey: (id: string, voice: string, version: string) =>
      `${id}|${voice}|${version}`,
    countAvailableCustomAudio: async () => ({
      count: 0,
      availableIds: [] as string[],
      voiceByMedId: {} as Record<string, string>,
    }),
    downloadAndSaveCustomAudio: async () => null,
    generateAndSaveCustomAudio: async () => null,
    getCustomVoiceUri: async () => null,
    getDefaultVoiceUri: async (id: string) => `fake://default/${id}.mp3`,
    listServerAudioForVoice: async () => [],
    meditationVersion: (text: string) => `v-${text.length}`,
    pruneDefaultAudio: async () => {},
    purgeOldCustomAudio: async () => {},
    rehydrateUserAudioFromServerWithRetry: async () => ({
      listed: 0,
      downloaded: 0,
      total: 0,
    }),
  };
});

vi.mock("@/services/bundledAudio", () => ({
  preloadBundledAudio: async () => {},
}));

// ─── Audio mock for jsdom ───────────────────────────────────────────────
//
// jsdom ships an Audio constructor that never actually plays. Replace
// it with a controllable stub so each test can drive the queue: store
// the latest instance and let the test fire `endLatestAudio()` to
// resolve playAudioUrlWeb's onended-bound promise.

interface FakeAudio {
  src: string;
  onended: (() => void) | null;
  onerror: ((err: unknown) => void) | null;
  play: () => Promise<void>;
}

const audioInstances: FakeAudio[] = [];

function endLatestAudio() {
  const last = audioInstances[audioInstances.length - 1];
  if (!last) throw new Error("no Audio instance to end");
  last.onended?.();
}

class FakeAudioCtor implements FakeAudio {
  src: string;
  onended: (() => void) | null = null;
  onerror: ((err: unknown) => void) | null = null;
  constructor(src?: string) {
    this.src = src ?? "";
    audioInstances.push(this);
  }
  async play(): Promise<void> {
    // Resolve immediately — onended is what advances the queue.
    return Promise.resolve();
  }
}

(globalThis as unknown as { Audio: typeof FakeAudioCtor }).Audio =
  FakeAudioCtor;

// ─── Imports under test ─────────────────────────────────────────────────
//
// Import AFTER vi.mock calls so the mocks take effect.

import {
  MeditationProvider,
  useMeditation,
  TIMED_DURATION_OPTIONS_MIN,
  DEFAULT_TIMED_DURATION_MIN,
  type LoopMode,
} from "../context/MeditationContext";

// Same storage-key constants the provider uses internally. Duplicated
// here intentionally (they're not exported — mirroring matches the
// pattern used elsewhere in the codebase to avoid a circular import).
const STORAGE_KEY_TIMED_DURATION_MIN = "romans_timed_duration_min";
const STORAGE_KEY_LOOP_MODE_INITIALIZED = "romans_loop_mode_initialized_v1";
const STORAGE_KEY_FIRST_LAUNCH_PERMISSIONS =
  "romans_first_launch_permissions_v1";

// ─── Test harness ───────────────────────────────────────────────────────
//
// A throwaway component that reads the entire context value into a
// closure-captured ref so tests can poke methods and read state without
// re-rendering between assertions.

type Ctx = ReturnType<typeof useMeditation>;
type CtxRef = { current: Ctx | null };

function Harness({ ctxRef }: { ctxRef: CtxRef }) {
  ctxRef.current = useMeditation();
  return null;
}

function mountProvider(): CtxRef {
  const ctxRef: CtxRef = { current: null };
  render(
    <MeditationProvider>
      <Harness ctxRef={ctxRef} />
    </MeditationProvider>,
  );
  return ctxRef;
}

// Flush microtasks + any queued zero-delay tasks so React commits the
// hydration-effect's setLoopModeState before the test asserts.
async function flushAsync() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  resetAsyncStorage();
  audioInstances.length = 0;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("MeditationContext timed-mode (Task #389)", () => {
  describe("hydration default", () => {
    it("seeds loopMode to 'timed' on a fresh install (no sentinel, no first-launch flag)", async () => {
      resetAsyncStorage(); // intentionally empty
      const ctxRef = mountProvider();
      // Provider's hydration effect runs in a microtask, then issues
      // setLoopModeState — let React commit that.
      await flushAsync();
      expect(ctxRef.current?.loopMode).toBe<LoopMode>("timed");
      // Default duration is the constant, not whatever a previous test wrote.
      expect(ctxRef.current?.timedDurationMin).toBe(
        DEFAULT_TIMED_DURATION_MIN,
      );
      // Sentinel is now flipped on so a second mount on this device
      // would skip the auto-seed branch.
      // (Asynchronously written; the effect kicks it off best-effort.)
      await flushAsync();
      expect(asyncStorageBacking[STORAGE_KEY_LOOP_MODE_INITIALIZED]).toBe(
        "1",
      );
    });

    it("leaves loopMode at 'off' when the loop-mode sentinel is already set", async () => {
      resetAsyncStorage({ [STORAGE_KEY_LOOP_MODE_INITIALIZED]: "1" });
      const ctxRef = mountProvider();
      await flushAsync();
      expect(ctxRef.current?.loopMode).toBe<LoopMode>("off");
    });

    it("leaves loopMode at 'off' when first-launch onboarding has already completed", async () => {
      // No loop-mode sentinel, but the first-launch onboarding key is
      // present — that's an existing user upgrading into the build that
      // shipped Task #389. They MUST keep the legacy default.
      resetAsyncStorage({ [STORAGE_KEY_FIRST_LAUNCH_PERMISSIONS]: "1" });
      const ctxRef = mountProvider();
      await flushAsync();
      expect(ctxRef.current?.loopMode).toBe<LoopMode>("off");
      // The hydration effect still flips the loop-mode sentinel so
      // future cold starts skip the seed branch entirely.
      expect(asyncStorageBacking[STORAGE_KEY_LOOP_MODE_INITIALIZED]).toBe(
        "1",
      );
    });

    it("hydrates the persisted timed-mode duration when present and valid", async () => {
      const persisted = TIMED_DURATION_OPTIONS_MIN.find(
        (n) => n !== DEFAULT_TIMED_DURATION_MIN,
      );
      if (typeof persisted !== "number") {
        throw new Error("expected at least one non-default duration option");
      }
      resetAsyncStorage({
        [STORAGE_KEY_TIMED_DURATION_MIN]: String(persisted),
        [STORAGE_KEY_LOOP_MODE_INITIALIZED]: "1",
      });
      const ctxRef = mountProvider();
      await flushAsync();
      expect(ctxRef.current?.timedDurationMin).toBe(persisted);
    });
  });

  describe("setTimedDurationMin mid-session", () => {
    it("rebases timedRemainingMs to the full new window when called while timed mode is active", async () => {
      resetAsyncStorage({ [STORAGE_KEY_LOOP_MODE_INITIALIZED]: "1" });
      const ctxRef = mountProvider();
      await flushAsync();

      // Switch into timed mode; armTimedSession runs synchronously
      // inside setLoopMode so timedRemainingMs reflects the full
      // current-duration window. The per-second tick effect that
      // mirrors `timedEndTimeMsRef.current - Date.now()` into
      // timedRemainingMs runs immediately on commit, so by the time
      // act() resolves the displayed value may be off by a wall-
      // clock millisecond or two — assert a tight range, not equality.
      await act(async () => {
        ctxRef.current?.setLoopMode("timed");
      });
      const startMs = DEFAULT_TIMED_DURATION_MIN * 60_000;
      const initialRemaining = ctxRef.current?.timedRemainingMs ?? 0;
      expect(initialRemaining).toBeGreaterThan(startMs - 1_000);
      expect(initialRemaining).toBeLessThanOrEqual(startMs);
      expect(ctxRef.current?.loopMode).toBe<LoopMode>("timed");

      // Pick a different (larger) preset and assert the countdown
      // jumps to the new full window — this is the picker's "I want
      // to keep going for a fresh 20 minutes" reset behaviour.
      const newDuration = TIMED_DURATION_OPTIONS_MIN.find(
        (n) => n > DEFAULT_TIMED_DURATION_MIN,
      );
      if (typeof newDuration !== "number") {
        throw new Error("expected a duration option larger than the default");
      }
      await act(async () => {
        ctxRef.current?.setTimedDurationMin(newDuration);
      });
      expect(ctxRef.current?.timedDurationMin).toBe(newDuration);
      const reset = ctxRef.current?.timedRemainingMs ?? 0;
      const newWindowMs = newDuration * 60_000;
      // Same wall-clock fudge as the initial-arm assertion above.
      expect(reset).toBeGreaterThan(newWindowMs - 1_000);
      expect(reset).toBeLessThanOrEqual(newWindowMs);
      // And the new value was persisted.
      await flushAsync();
      expect(asyncStorageBacking[STORAGE_KEY_TIMED_DURATION_MIN]).toBe(
        String(newDuration),
      );
    });

    it("rejects values outside TIMED_DURATION_OPTIONS_MIN", async () => {
      resetAsyncStorage({ [STORAGE_KEY_LOOP_MODE_INITIALIZED]: "1" });
      const ctxRef = mountProvider();
      await flushAsync();

      const before = ctxRef.current?.timedDurationMin;
      await act(async () => {
        ctxRef.current?.setTimedDurationMin(7); // not in [5, 10, 15, 20]
      });
      expect(ctxRef.current?.timedDurationMin).toBe(before);
    });

    it("does NOT touch the running countdown when called while timed mode is inactive", async () => {
      // Existing-user mount keeps loopMode === "off". Setting the
      // duration should still update the preference and persist it,
      // but timedRemainingMs stays at 0 because there's no session.
      resetAsyncStorage({ [STORAGE_KEY_LOOP_MODE_INITIALIZED]: "1" });
      const ctxRef = mountProvider();
      await flushAsync();
      expect(ctxRef.current?.loopMode).toBe<LoopMode>("off");
      expect(ctxRef.current?.timedRemainingMs).toBe(0);

      const newDuration = TIMED_DURATION_OPTIONS_MIN.find(
        (n) => n !== DEFAULT_TIMED_DURATION_MIN,
      ) as number;
      await act(async () => {
        ctxRef.current?.setTimedDurationMin(newDuration);
      });
      expect(ctxRef.current?.timedDurationMin).toBe(newDuration);
      expect(ctxRef.current?.timedRemainingMs).toBe(0);
    });
  });

  describe("auto-stop at the next track boundary", () => {
    it("stops the queue after the active track finishes once the window has elapsed", async () => {
      // Force the smallest preset so the test runs against a
      // realistic value rather than a custom one (the picker only
      // ever yields a value from TIMED_DURATION_OPTIONS_MIN).
      const smallestDurationMin = Math.min(...TIMED_DURATION_OPTIONS_MIN);
      resetAsyncStorage({
        [STORAGE_KEY_LOOP_MODE_INITIALIZED]: "1",
        [STORAGE_KEY_TIMED_DURATION_MIN]: String(smallestDurationMin),
      });

      vi.useFakeTimers();

      const ctxRef = mountProvider();
      // Hydration ran in a microtask — flush it under fake timers.
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(ctxRef.current?.timedDurationMin).toBe(smallestDurationMin);

      // Kick off a timed shuffle of the catalogue. loopAllTimed arms
      // the end-time, then funnels into startQueueWithMode →
      // runWebQueueFrom (web path because IS_NATIVE === false).
      // startQueueWithMode begins with `await new Promise(r =>
      // setTimeout(r, 0))` — under fake timers we have to advance for
      // that to resolve, otherwise the queue never starts.
      await act(async () => {
        ctxRef.current?.loopAllTimed();
        await Promise.resolve();
        vi.advanceTimersByTime(1);
        for (let i = 0; i < 12; i++) await Promise.resolve();
      });
      // First track is now playing. Confirm the engine actually
      // produced an Audio instance (i.e. the queue runner reached
      // playAudioUrlWeb instead of bailing earlier).
      expect(audioInstances.length).toBeGreaterThanOrEqual(1);
      expect(ctxRef.current?.isPlaying).toBe(true);

      // Burn past the timed window using fake timers. We're well
      // beyond the configured minute count now.
      await act(async () => {
        vi.advanceTimersByTime(smallestDurationMin * 60_000 + 1_000);
      });

      // End the active track. runWebQueueFrom resumes after the
      // `await playAudioUrlWeb(...)` and walks into the
      // BETWEEN_TRACK_PAUSE_MS setTimeout, then through the
      // timedWindowExpired() gate.
      await act(async () => {
        endLatestAudio();
        for (let i = 0; i < 4; i++) await Promise.resolve();
      });

      // Drive the 4s between-track pause to completion. The gate
      // immediately following it is what stops the queue.
      await act(async () => {
        vi.advanceTimersByTime(5_000);
        for (let i = 0; i < 8; i++) await Promise.resolve();
      });

      // The timed gate fired. No new Audio instance should appear,
      // isPlaying flips back to false, and timedRemainingMs is zero.
      const audioCountAfterStop = audioInstances.length;
      expect(ctxRef.current?.isPlaying).toBe(false);
      expect(ctxRef.current?.currentTrack).toBeNull();
      expect(ctxRef.current?.timedRemainingMs).toBe(0);

      // Belt-and-braces: another tick must not spin up a new track.
      await act(async () => {
        vi.advanceTimersByTime(10_000);
        for (let i = 0; i < 4; i++) await Promise.resolve();
      });
      expect(audioInstances.length).toBe(audioCountAfterStop);
    });

    it("keeps playing when the window has NOT yet elapsed", async () => {
      // Same setup as above, but we end the first track immediately
      // without burning past the window. The gate must NOT fire and
      // the runner should advance to the next meditation.
      const smallestDurationMin = Math.min(...TIMED_DURATION_OPTIONS_MIN);
      resetAsyncStorage({
        [STORAGE_KEY_LOOP_MODE_INITIALIZED]: "1",
        [STORAGE_KEY_TIMED_DURATION_MIN]: String(smallestDurationMin),
      });

      vi.useFakeTimers();

      const ctxRef = mountProvider();
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      await act(async () => {
        ctxRef.current?.loopAllTimed();
        await Promise.resolve();
        vi.advanceTimersByTime(1);
        for (let i = 0; i < 12; i++) await Promise.resolve();
      });
      const initialCount = audioInstances.length;
      expect(initialCount).toBeGreaterThanOrEqual(1);

      // End the active track within the first second.
      await act(async () => {
        vi.advanceTimersByTime(1_000);
        endLatestAudio();
        for (let i = 0; i < 4; i++) await Promise.resolve();
      });

      // Drive the 4s pause and let the next track spin up.
      await act(async () => {
        vi.advanceTimersByTime(5_000);
        for (let i = 0; i < 8; i++) await Promise.resolve();
      });

      // The window has not elapsed → another Audio instance must
      // have been created for the next meditation in the queue.
      expect(audioInstances.length).toBeGreaterThan(initialCount);
      expect(ctxRef.current?.isPlaying).toBe(true);
    });
  });
});
