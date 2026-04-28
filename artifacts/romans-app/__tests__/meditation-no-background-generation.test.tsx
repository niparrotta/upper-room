/**
 * Task #486 — background ElevenLabs generation MUST be impossible.
 *
 * The "rehydrate on sign-in" effect inside MeditationContext used to
 * have a "self-heal" branch that, if the chosen meditation was missing
 * BOTH from local cache AND from the server's stored asset list, fired
 * `generateAndSaveCustomAudio` in the background. That is the exact
 * code path this task removes — ElevenLabs generation must only happen
 * as the direct response to a user tap.
 *
 * This test mounts the provider as a signed-in user with a recorded
 * voice and a chosen meditation whose audio is missing both locally
 * (`getCustomVoiceUri` returns null) and remotely (`listed: 0` and the
 * `onAssetsListed` callback is fired with an empty set), then asserts:
 *
 *   • The mocked `generateAndSaveCustomAudio` is never invoked.
 *   • The cheap server-pull rehydrate IS invoked exactly once.
 *   • The post-rehydrate count refresh IS invoked.
 *   • The stale-custom-audio purge IS invoked.
 *
 * The provider mounts under jsdom (Platform.OS === "web" via
 * react-native-web) so the tier-transition / RNTP-setup effects bail
 * the same way the other context tests do.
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

// ─── Auth state ─────────────────────────────────────────────────────────

type AuthUser = {
  id: string;
  email: string | null;
  tier: "free" | "premium";
  customVoiceId: string | null;
  chosenMeditationId: string | null;
};

let mockedAuth: { user: AuthUser | null; token: string | null } = {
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

vi.mock("@/services/access", () => ({
  isPremiumUser: (
    u: { tier?: "free" | "premium" } | null | undefined,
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

vi.mock("@/services/meditationAccess", () => ({
  isMeditationLockedForUser: () => false,
}));

// ─── Audio service mocks ─────────────────────────────────────────────────
//
// `vi.mock` is hoisted above all top-level statements, so the mock
// factory cannot close over plain `const` bindings declared further
// down. `vi.hoisted` is the canonical fix — it lets us define the
// `vi.fn()` instances in a block that is itself hoisted alongside
// the mock, so both the mock factory AND the test body see the same
// references.

const audioMocks = vi.hoisted(() => {
  const generateAndSaveCustomAudio = vi.fn(async () => null);
  const getCustomVoiceUri = vi.fn(async () => null);
  const downloadAndSaveCustomAudio = vi.fn(async () => null);
  const rehydrateUserAudioFromServerWithRetry = vi.fn(
    async (
      _voiceId: string,
      _token: string,
      _meds: { id: string; text: string }[],
      opts?: { onAssetsListed?: (ids: Set<string>) => void },
    ) => {
      // Mirror the real rehydrate: the asset-list callback fires even
      // on an empty list so the resolver-visible cloud inventory clears.
      opts?.onAssetsListed?.(new Set());
      return {
        listed: 0,
        eligible: 0,
        downloaded: 0,
        skippedAlreadyCached: 0,
        skippedVoiceMismatch: 0,
        skippedTextHashMismatch: 0,
        skippedUnknownMeditation: 0,
        fetchErrors: 0,
        listFailed: false,
        voiceIds: [] as string[],
      };
    },
  );
  const countAvailableCustomAudio = vi.fn(async () => ({
    count: 0,
    availableIds: [] as string[],
    voiceByMedId: {} as Record<string, string>,
  }));
  const purgeOldCustomAudio = vi.fn(async () => {});
  return {
    generateAndSaveCustomAudio,
    getCustomVoiceUri,
    downloadAndSaveCustomAudio,
    rehydrateUserAudioFromServerWithRetry,
    countAvailableCustomAudio,
    purgeOldCustomAudio,
  };
});

vi.mock("@/services/audioGenerationService", () => {
  return {
    audioCacheKey: (id: string, voice: string, version: string) =>
      `${id}|${voice}|${version}`,
    countAvailableCustomAudio: audioMocks.countAvailableCustomAudio,
    downloadAndSaveCustomAudio: audioMocks.downloadAndSaveCustomAudio,
    generateAndSaveCustomAudio: audioMocks.generateAndSaveCustomAudio,
    getCustomVoiceUri: audioMocks.getCustomVoiceUri,
    getDefaultVoiceUri: async (id: string) => `fake://default/${id}.mp3`,
    listServerAudioForVoice: async () => new Set<string>(),
    meditationVersion: (text: string) => `v-${text.length}`,
    pruneDefaultAudio: async () => {},
    purgeOldCustomAudio: audioMocks.purgeOldCustomAudio,
    rehydrateUserAudioFromServerWithRetry:
      audioMocks.rehydrateUserAudioFromServerWithRetry,
  };
});

vi.mock("@/services/bundledAudio", () => ({
  preloadBundledAudio: async () => {},
}));

// ─── Audio mock for jsdom ───────────────────────────────────────────────

class FakeAudioCtor {
  src: string;
  onended: (() => void) | null = null;
  onerror: ((err: unknown) => void) | null = null;
  constructor(src?: string) {
    this.src = src ?? "";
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
} from "../context/MeditationContext";

const STORAGE_KEY_LOOP_MODE_INITIALIZED = "romans_loop_mode_initialized_v1";

// ─── Test harness ───────────────────────────────────────────────────────

function mountProvider() {
  render(
    <MeditationProvider>
      <></>
    </MeditationProvider>,
  );
}

async function flushAsync() {
  await act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  });
}

beforeEach(() => {
  resetAsyncStorage({ [STORAGE_KEY_LOOP_MODE_INITIALIZED]: "1" });
  audioMocks.generateAndSaveCustomAudio.mockClear();
  audioMocks.getCustomVoiceUri.mockClear();
  audioMocks.downloadAndSaveCustomAudio.mockClear();
  audioMocks.rehydrateUserAudioFromServerWithRetry.mockClear();
  audioMocks.countAvailableCustomAudio.mockClear();
  audioMocks.purgeOldCustomAudio.mockClear();
});

afterEach(() => {
  cleanup();
  mockedAuth = { user: null, token: null };
});

// ─── The test ───────────────────────────────────────────────────────────

describe("MeditationContext rehydrate (Task #486)", () => {
  it("never invokes generateAndSaveCustomAudio when the chosen meditation is missing both locally and remotely", async () => {
    // Pick the first free meditation as the user's chosen meditation —
    // any id that exists in the bundled MEDITATIONS list works; the
    // rehydrate effect's old self-heal branch only required the id to
    // resolve to a meditation in the catalogue.
    const chosen = MEDITATIONS.find((m) => m.isFree);
    if (!chosen) throw new Error("expected at least one free meditation");

    mockedAuth = {
      user: {
        id: "user-486",
        email: "user@example.com",
        tier: "free",
        customVoiceId: "voice-abc",
        chosenMeditationId: chosen.id,
      },
      token: "tok-486",
    };

    mountProvider();
    await flushAsync();

    // The cheap server-pull rehydrate IS invoked exactly once for the
    // (user, tier) tuple — that's the part of the path we kept.
    expect(
      audioMocks.rehydrateUserAudioFromServerWithRetry,
    ).toHaveBeenCalledTimes(1);
    expect(
      audioMocks.rehydrateUserAudioFromServerWithRetry.mock.calls[0]?.[0],
    ).toBe("voice-abc");
    expect(
      audioMocks.rehydrateUserAudioFromServerWithRetry.mock.calls[0]?.[1],
    ).toBe("tok-486");

    // The post-rehydrate count refresh and the stale-custom-audio
    // purge are still triggered — those are the safe, no-spend parts
    // of the rehydrate flow that the task explicitly preserves.
    expect(audioMocks.countAvailableCustomAudio).toHaveBeenCalled();
    expect(audioMocks.purgeOldCustomAudio).toHaveBeenCalled();

    // The whole point of task-486: ElevenLabs generation is impossible
    // here. The chosen meditation is missing locally AND missing from
    // the server's listing — under the previous behaviour this would
    // have fired an automatic `generateAndSaveCustomAudio` call.
    expect(audioMocks.generateAndSaveCustomAudio).not.toHaveBeenCalled();

    // The removed self-heal branch also no longer probes local cache
    // for the chosen meditation here — `getCustomVoiceUri` MUST NOT
    // be called as part of the rehydrate effect (the playback resolver
    // calls it on its own path when the user actually taps Play).
    expect(audioMocks.getCustomVoiceUri).not.toHaveBeenCalled();
  });
});
