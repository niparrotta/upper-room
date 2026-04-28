/**
 * Smoke test for `pregenDefaultAudio.ts`.
 *
 * The script's behavior we care about:
 *   - When every (voiceType, meditationId, textHash) tuple is already
 *     present in cloud storage, the script makes ZERO ElevenLabs calls
 *     and reports `skipped` for every entry.
 *   - When a tuple is missing, the script renders via ElevenLabs and
 *     uploads to cloud storage.
 *   - A failed render is reflected in the returned counts (so the
 *     real script can exit non-zero).
 *
 * GCS, the DB, and ElevenLabs are mocked so this stays fast and
 * offline. The script's `main()` is never invoked — we test the
 * exported `pregenDefaultAudio()` directly.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// ─── Mocks ─────────────────────────────────────────────────────────────

const mockSave = vi.fn(async () => undefined);
const mockExists = vi.fn(async () => [false]);
const mockDownload = vi.fn(async () => [Buffer.from("unused")]);

vi.mock("@google-cloud/storage", () => ({
  Storage: class {
    bucket() {
      return {
        file: () => ({
          save: mockSave,
          exists: mockExists,
          download: mockDownload,
        }),
      };
    }
  },
}));

// `routes/meditations.ts` pulls in @workspace/db + drizzle. We don't
// actually run any DB code in this script — its only DB-shaped
// dependency is the exported MEDITATION list, which is a plain array
// computed at module load. Stubbing the DB module keeps the import
// chain happy without spinning up Postgres.
vi.mock("@workspace/db", () => ({
  db: {},
  usersTable: {},
  sessionsTable: {},
  userAudioAssetsTable: {},
}));

// requireAuth pulls drizzle helpers; stub them so import resolves.
vi.mock("drizzle-orm", () => ({
  and: (...preds: unknown[]) => preds,
  eq: (col: string, val: unknown) => ({ [col]: val }),
  desc: (col: string) => ({ desc: col }),
}));

vi.mock("../lib/access", () => ({
  isMeditationLockedForUser: vi.fn(async () => false),
  isPremiumUser: vi.fn(async () => true),
  getUserTier: vi.fn(async () => "premium"),
  isUnlimitedEmail: vi.fn(() => false),
  isTestAccountEmail: vi.fn(() => false),
  TEST_ACCOUNT_EMAIL: "tester@romans122.app",
  isMeditationVisibleToUser: vi.fn(async () => true),
  _clearTierCache: vi.fn(),
}));

// Point the bundled-asset writer at a per-process tmp dir so the test
// never touches the real `artifacts/romans-app/assets/audio/` folder.
const TEST_BUNDLE_DIR = fs.mkdtempSync(
  path.join(os.tmpdir(), "pregen-bundle-"),
);

beforeAll(() => {
  process.env.PRIVATE_OBJECT_DIR = "/test-bucket/.private";
  process.env.ELEVENLABS_API_KEY = "test-elevenlabs-key";
  process.env.BUNDLED_AUDIO_DIR = TEST_BUNDLE_DIR;
});

beforeEach(() => {
  mockSave.mockReset().mockResolvedValue(undefined);
  mockExists.mockReset().mockResolvedValue([false]);
  mockDownload.mockReset().mockResolvedValue([Buffer.from("unused")]);
  // Reset the bundled-asset tmp dir between scenarios so a "rehydrate
  // bundle" assertion in one test doesn't see stale files from another.
  for (const f of fs.readdirSync(TEST_BUNDLE_DIR)) {
    fs.rmSync(path.join(TEST_BUNDLE_DIR, f), { force: true });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function loadScript() {
  return await import("./pregenDefaultAudio");
}

describe("pregenDefaultAudio (skip-if-exists smoke test)", () => {
  it("makes ZERO ElevenLabs calls when every tuple already exists in cloud storage", async () => {
    // Pretend every cloud-storage existence check returns true. The
    // script must short-circuit without touching ElevenLabs OR uploading.
    mockExists.mockResolvedValue([true]);

    const fetchSpy = vi
      .spyOn(global, "fetch")
      .mockResolvedValue(
        new Response(Buffer.from("should-never-be-called"), { status: 200 }),
      );

    const { pregenDefaultAudio } = await loadScript();
    const summary = await pregenDefaultAudio();

    const ttsCalls = fetchSpy.mock.calls.filter(([input]) => {
      const url = typeof input === "string" ? input : (input as URL).toString();
      return url.includes("/v1/text-to-speech/");
    });

    expect(ttsCalls).toHaveLength(0);
    expect(mockSave).not.toHaveBeenCalled();
    expect(summary.generated).toBe(0);
    expect(summary.failed).toBe(0);
    expect(summary.skipped).toBeGreaterThan(0);
    // Every result must be a skip.
    for (const r of summary.results) {
      expect(r.outcome).toBe("skipped");
    }
  });

  it("renders + uploads each missing tuple exactly once", async () => {
    // Cloud is empty: every existence check returns false → render path.
    mockExists.mockResolvedValue([false]);

    const fetchSpy = vi
      .spyOn(global, "fetch")
      .mockImplementation(async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/v1/text-to-speech/")) {
          return new Response(Buffer.from("rendered-bytes"), {
            status: 200,
            headers: { "Content-Type": "audio/mpeg" },
          });
        }
        return new Response("", { status: 404 });
      });

    const { pregenDefaultAudio } = await loadScript();
    const summary = await pregenDefaultAudio();

    const ttsCalls = fetchSpy.mock.calls.filter(([input]) => {
      const url = typeof input === "string" ? input : (input as URL).toString();
      return url.includes("/v1/text-to-speech/");
    });

    // One TTS call AND one upload per (meditation × voice).
    expect(ttsCalls.length).toBe(summary.results.length);
    expect(mockSave).toHaveBeenCalledTimes(summary.results.length);
    expect(summary.generated).toBe(summary.results.length);
    expect(summary.skipped).toBe(0);
    expect(summary.failed).toBe(0);
  });

  it("overwrites a stale free-meditation bundle file when the cloud tuple is new (text changed)", async () => {
    // Reproduce the "free meditation text was edited" flow:
    //   - Cloud returns "no, I don't have this textHash yet" → render path.
    //   - The local bundle MP3 already exists on disk from a PRIOR
    //     render under the previous textHash. Without the overwrite
    //     guard the script would skip the local write and the user
    //     would keep hearing the OLD narration on offline play.
    mockExists.mockResolvedValue([false]);

    vi.spyOn(global, "fetch").mockImplementation(
      async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/v1/text-to-speech/")) {
          return new Response(Buffer.from("FRESH-RENDER"), {
            status: 200,
            headers: { "Content-Type": "audio/mpeg" },
          });
        }
        return new Response("", { status: 404 });
      },
    );

    // Pre-seed every free meditation's bundle file with a sentinel
    // payload that would be visibly wrong if the script left it alone.
    // We import the seed list to discover the canonical free ids
    // without hard-coding them — keeps this test honest if the launch
    // free-meditation set changes.
    const { SEED_MEDITATIONS } = await import("../lib/meditationSeed");
    const freeIds = SEED_MEDITATIONS.filter((m) => m.isFree && m.isActive).map(
      (m) => m.id,
    );
    expect(freeIds.length).toBeGreaterThan(0);
    const STALE = Buffer.from("STALE-PAYLOAD");
    for (const id of freeIds) {
      for (const v of ["female", "male"] as const) {
        fs.writeFileSync(path.join(TEST_BUNDLE_DIR, `${id}_${v}.mp3`), STALE);
      }
    }

    const { pregenDefaultAudio } = await loadScript();
    const summary = await pregenDefaultAudio();

    expect(summary.failed).toBe(0);
    // Bundle write count must equal the number of free tuples (each
    // free meditation × 2 voices). Anything less means the overwrite
    // path didn't fire on a stale-on-disk file.
    expect(summary.bundled).toBe(freeIds.length * 2);

    // And the on-disk bytes are the FRESH render, not the sentinel.
    for (const id of freeIds) {
      for (const v of ["female", "male"] as const) {
        const onDisk = fs.readFileSync(
          path.join(TEST_BUNDLE_DIR, `${id}_${v}.mp3`),
        );
        expect(onDisk.equals(Buffer.from("FRESH-RENDER"))).toBe(true);
      }
    }
  });

  it("counts ElevenLabs failures as `failed` so the script can exit non-zero", async () => {
    mockExists.mockResolvedValue([false]);

    // Every TTS call returns a non-2xx — both 192 and 128 kbps attempts
    // fail, mirroring the bitrate-fallback loop in `ttsWithBitrateFallback`.
    // Use mockImplementation so each call gets a fresh Response (Response
    // bodies are single-read; the bitrate-fallback loop reads .text() on
    // every attempt).
    vi.spyOn(global, "fetch").mockImplementation(
      async () => new Response("plan denied", { status: 403 }),
    );

    const { pregenDefaultAudio } = await loadScript();
    const summary = await pregenDefaultAudio();

    expect(summary.failed).toBeGreaterThan(0);
    expect(summary.generated).toBe(0);
    // No upload should have been attempted for a failed render.
    expect(mockSave).not.toHaveBeenCalled();
  });
});
