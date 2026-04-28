/**
 * Tier-rules playback coverage (Task #442).
 *
 * The Romans 12:2 mobile app gates audio playback on the user's tier:
 *
 *   • Anonymous (signed-out) and free signed-in users may only play the
 *     four free meditations. Every other meditation is treated as locked.
 *   • Premium users may play the entire ~60-meditation catalogue.
 *
 * The lock decision lives in `services/meditationAccess.ts`; this test
 * exercises every entry point in `MeditationContext` that takes a single
 * meditation index — `playMeditation`, `loopMeditation`, `addToQueue` —
 * to make sure each one rejects locked indices defensively even when the
 * caller bypasses the Library row's upgrade-prompt branch (deep-links,
 * stale state, future bugs).
 *
 * It also exercises the tier-transition rebuild effect: a premium user
 * playing a premium track who then drops back to the free tier must have
 * playback stopped immediately, not keep cycling premium audio under the
 * old queue.
 *
 * Mounted under jsdom (Platform.OS === "web" via react-native-web) so
 * the JS-driven web queue runner is the engine exercised — IS_NATIVE
 * resolves to false and the RNTP setup effect early-returns, so we
 * don't need to mock react-native-track-player.
 */

import { act, cleanup, render } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ─── In-memory AsyncStorage ──────────────────────────────────────────────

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

// ─── Auth state plumbing ─────────────────────────────────────────────────
//
// The tier-transition test needs to flip the user from premium to free
// while the provider is mounted. We expose a module-scope value the
// mocked `useAuth` hook reads on every render, and the wrapper component
// below mirrors React state into that value so a setState call also
// triggers a re-render of `MeditationProvider` (which then reruns the
// tier effect).

type AuthUser = {
  email: string | null;
  tier: "free" | "premium";
} | null;

let mockedAuth: { user: AuthUser; token: string | null } = {
  user: null,
  token: null,
};

vi.mock("@/context/AuthContext", () => ({
  useAuth: () => mockedAuth,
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

vi.mock("@/services/listeningTracker", () => ({
  recordListened: vi.fn(async () => {}),
}));

vi.mock("@/services/notifications", () => ({
  scheduleNextSmartReminder: vi.fn(async () => {}),
}));

// Real `isPremiumUser` semantics — free vs premium is exactly what we
// want to drive playback gates with.
vi.mock("@/services/access", () => ({
  isPremiumUser: (
    u: { email?: string | null; tier?: "free" | "premium" } | null | undefined,
  ) => !!u && u.tier === "premium",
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

// Real lock rule: premium meditations are locked for non-premium users.
// Re-implemented inline to avoid the test pulling the real module's
// transitive imports while still matching its semantics.
vi.mock("@/services/meditationAccess", () => ({
  isMeditationLockedForUser: (
    m: { isPremium: boolean },
    u: { tier?: "free" | "premium" } | null | undefined,
  ) => {
    const isPremium = !!u && u.tier === "premium";
    if (isPremium) return false;
    return m.isPremium;
  },
}));

vi.mock("@/services/audioGenerationService", () => {
  return {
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

interface FakeAudio {
  src: string;
  onended: (() => void) | null;
  onerror: ((err: unknown) => void) | null;
  play: () => Promise<void>;
}

const audioInstances: FakeAudio[] = [];

class FakeAudioCtor implements FakeAudio {
  src: string;
  onended: (() => void) | null = null;
  onerror: ((err: unknown) => void) | null = null;
  constructor(src?: string) {
    this.src = src ?? "";
    audioInstances.push(this);
  }
  async play(): Promise<void> {
    return Promise.resolve();
  }
}

(globalThis as unknown as { Audio: typeof FakeAudioCtor }).Audio =
  FakeAudioCtor;

// ─── Imports under test ─────────────────────────────────────────────────

import {
  MEDITATIONS,
  MeditationProvider,
  useMeditation,
} from "../context/MeditationContext";

const STORAGE_KEY_LOOP_MODE_INITIALIZED = "romans_loop_mode_initialized_v1";

// ─── Test harness ───────────────────────────────────────────────────────

type Ctx = ReturnType<typeof useMeditation>;
type CtxRef = { current: Ctx | null };
type SetAuthRef = {
  current:
    | ((next: { user: AuthUser; token: string | null }) => void)
    | null;
};

function Harness({ ctxRef }: { ctxRef: CtxRef }) {
  ctxRef.current = useMeditation();
  return null;
}

function Wrapper({
  ctxRef,
  setAuthRef,
  initialAuth,
}: {
  ctxRef: CtxRef;
  setAuthRef: SetAuthRef;
  initialAuth: { user: AuthUser; token: string | null };
}) {
  const [auth, setAuth] = React.useState(initialAuth);
  // Mirror React state into the module-scope value the mocked useAuth
  // hook reads. Doing this in render (rather than in an effect) keeps
  // the value in sync with the same render that the child useAuth call
  // observes — MeditationProvider's `useEffect(..., [user])` will then
  // pick up the new identity on the next commit.
  mockedAuth = auth;
  setAuthRef.current = setAuth;
  return (
    <MeditationProvider>
      <Harness ctxRef={ctxRef} />
    </MeditationProvider>
  );
}

function mountProvider(
  initialAuth: { user: AuthUser; token: string | null } = {
    user: null,
    token: null,
  },
) {
  const ctxRef: CtxRef = { current: null };
  const setAuthRef: SetAuthRef = { current: null };
  mockedAuth = initialAuth;
  render(
    <Wrapper
      ctxRef={ctxRef}
      setAuthRef={setAuthRef}
      initialAuth={initialAuth}
    />,
  );
  return { ctxRef, setAuthRef };
}

async function flushAsync() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  resetAsyncStorage({ [STORAGE_KEY_LOOP_MODE_INITIALIZED]: "1" });
  audioInstances.length = 0;
  mockedAuth = { user: null, token: null };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

// ─── Library shape helpers ──────────────────────────────────────────────
//
// Look up real indices instead of hard-coding 0 / 1 — the bundled
// library order is owned by the meditation list and could shift, but
// the property "free index 0 + first premium index" is stable.

function findFreeIndex(): number {
  const idx = MEDITATIONS.findIndex((m) => m.isFree && !m.isPremium);
  if (idx < 0) throw new Error("expected at least one free meditation");
  return idx;
}

function findPremiumIndex(): number {
  const idx = MEDITATIONS.findIndex((m) => m.isPremium);
  if (idx < 0) throw new Error("expected at least one premium meditation");
  return idx;
}

// ─── Tests ──────────────────────────────────────────────────────────────

describe("MeditationContext tier rules (Task #442)", () => {
  describe("locked entry-point guards", () => {
    it("playMeditation refuses a premium index for an anonymous user", async () => {
      const { ctxRef } = mountProvider();
      await flushAsync();

      const premiumIdx = findPremiumIndex();
      await act(async () => {
        await ctxRef.current?.playMeditation(premiumIdx);
        for (let i = 0; i < 6; i++) await Promise.resolve();
      });

      // No audio constructed, no current track, queue empty,
      // isPlaying still false.
      expect(audioInstances.length).toBe(0);
      expect(ctxRef.current?.currentTrack).toBeNull();
      expect(ctxRef.current?.isPlaying).toBe(false);
      expect(ctxRef.current?.currentMeditationIndex).toBe(-1);
    });

    it("playMeditation refuses a premium index for a free signed-in user", async () => {
      const { ctxRef } = mountProvider({
        user: { email: "free@example.com", tier: "free" },
        token: "tok",
      });
      await flushAsync();

      const premiumIdx = findPremiumIndex();
      await act(async () => {
        await ctxRef.current?.playMeditation(premiumIdx);
        for (let i = 0; i < 6; i++) await Promise.resolve();
      });
      expect(audioInstances.length).toBe(0);
      expect(ctxRef.current?.isPlaying).toBe(false);
    });

    it("playMeditation accepts a free index for an anonymous user", async () => {
      const { ctxRef } = mountProvider();
      await flushAsync();

      const freeIdx = findFreeIndex();
      await act(async () => {
        await ctxRef.current?.playMeditation(freeIdx);
        for (let i = 0; i < 8; i++) await Promise.resolve();
      });

      // Sanity: the gate doesn't accidentally reject free tracks.
      // The web runner should have produced exactly one Audio
      // instance pointed at our fake URI.
      expect(audioInstances.length).toBeGreaterThanOrEqual(1);
      expect(ctxRef.current?.currentMeditationIndex).toBe(freeIdx);
      expect(ctxRef.current?.isPlaying).toBe(true);
    });

    it("loopMeditation refuses a premium index without flipping loopMode", async () => {
      const { ctxRef } = mountProvider();
      await flushAsync();

      // Sanity: existing-user mount keeps loopMode === "off".
      expect(ctxRef.current?.loopMode).toBe("off");
      const premiumIdx = findPremiumIndex();

      await act(async () => {
        ctxRef.current?.loopMeditation(premiumIdx);
        for (let i = 0; i < 6; i++) await Promise.resolve();
      });

      // Loop mode UNCHANGED — this is the side-effect we explicitly
      // guarded against in the implementation, since loopMeditation
      // mutates loopMode synchronously before delegating to
      // playMeditation.
      expect(ctxRef.current?.loopMode).toBe("off");
      expect(audioInstances.length).toBe(0);
    });

    it("addToQueue refuses a premium index", async () => {
      const { ctxRef } = mountProvider();
      await flushAsync();

      const premiumIdx = findPremiumIndex();
      await act(async () => {
        await ctxRef.current?.addToQueue(premiumIdx);
        for (let i = 0; i < 6; i++) await Promise.resolve();
      });

      expect(ctxRef.current?.currentQueue).toEqual([]);
      expect(audioInstances.length).toBe(0);
      expect(ctxRef.current?.isPlaying).toBe(false);
    });
  });

  describe("tier transition", () => {
    it("stops playback when a premium user playing a premium track downgrades to free", async () => {
      const { ctxRef, setAuthRef } = mountProvider({
        user: { email: "premium@example.com", tier: "premium" },
        token: "tok",
      });
      await flushAsync();

      const premiumIdx = findPremiumIndex();
      await act(async () => {
        await ctxRef.current?.playMeditation(premiumIdx);
        for (let i = 0; i < 8; i++) await Promise.resolve();
      });

      // Sanity check: premium user IS allowed to play this track.
      expect(ctxRef.current?.currentMeditationIndex).toBe(premiumIdx);
      expect(ctxRef.current?.isPlaying).toBe(true);
      const audioCountBefore = audioInstances.length;

      // Tier downgrade: this user is now free. The tier-transition
      // effect should observe the new user, see that the currently-
      // playing track is now locked, and call stopPlayback.
      await act(async () => {
        setAuthRef.current?.({
          user: { email: "premium@example.com", tier: "free" },
          token: "tok",
        });
        for (let i = 0; i < 8; i++) await Promise.resolve();
      });

      expect(ctxRef.current?.isPlaying).toBe(false);
      expect(ctxRef.current?.currentTrack).toBeNull();
      expect(ctxRef.current?.currentMeditationIndex).toBe(-1);
      expect(ctxRef.current?.currentQueue).toEqual([]);

      // Belt-and-braces: no new Audio instance was spun up by the
      // transition. Existing one is fine; we just don't want a fresh
      // playback start.
      expect(audioInstances.length).toBe(audioCountBefore);
    });
  });
});
