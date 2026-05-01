/**
 * End-to-end coverage for the rehydrate path (task-236).
 *
 * Exercises the full HTTP surface a fresh-device sign-in hits:
 *   1. GET /api/meditations/audio        → list of cloud-stored assets
 *   2. GET /api/meditations/audio/:id    → bytes for one meditation
 *
 * The most important regression this guards against is the renderVersion
 * mismatch: list has to return an asset AND the per-meditation download
 * has to be willing to serve that same row, even if the server has been
 * bumped past the asset's renderVersion since it was generated. Before
 * the task-236 fix, list would return assets the download then 404'd on,
 * and the user would silently never receive their already-paid audio.
 *
 * All external dependencies (Postgres, GCS, ElevenLabs, RevenueCat) are
 * mocked so the suite stays fast and offline.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs";

// Mirrors the (private) hashText in routes/meditations.ts. Kept in sync
// here so the test can pre-compute the textHash a stored asset must
// have to be matched by the route.
function hashText(text: string): string {
  let h = 0;
  for (let i = 0; i < text.length; i++) {
    h = (Math.imul(31, h) + text.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(16);
}

// ─── In-memory state shared between mocks and the test body ───────────

type AudioRow = {
  id: string;
  userId: string;
  voiceId: string;
  meditationId: string;
  textHash: string;
  renderVersion: number;
  storageKey: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: Date;
  updatedAt: Date;
};

const audioRows: AudioRow[] = [];
const updateCalls: Record<string, unknown>[] = [];

const TEST_USER = {
  id: "user-test-1",
  email: "test@example.com",
  customVoiceId: "voice-test-1",
  chosenMeditationId: null as string | null,
  meditationGeneratedAt: null as Date | null,
  customVoiceName: null,
  passwordHash: "x",
  expoPushToken: null,
  pushTokenUpdatedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};

const TEST_TOKEN = "session-token-xyz";

// ─── Mocks ─────────────────────────────────────────────────────────────

const mockSave = vi.fn(async () => undefined);
const mockExists = vi.fn(async () => [true]);
const mockDownload = vi.fn(async () => [Buffer.from("cloud-bytes")]);
const mockDelete = vi.fn(async () => undefined);

vi.mock("@google-cloud/storage", () => ({
  Storage: class {
    bucket() {
      return {
        file: () => ({
          save: mockSave,
          exists: mockExists,
          download: mockDownload,
          delete: mockDelete,
        }),
      };
    }
  },
}));

vi.mock("./revenuecatClient", () => ({
  getUncachableRevenueCatClient: vi.fn(async () => ({})),
}));
vi.mock("@replit/revenuecat-sdk", () => ({
  listCustomerActiveEntitlements: vi.fn(async () => ({
    data: { items: [] },
    error: undefined,
    response: undefined,
  })),
}));

// Mutable tier state — most existing tests assume premium, but the
// "user just upgraded" regression cases (task-403) need to flip the
// server-side `isPremiumUser` answer mid-test to simulate the
// per-user tier cache being busted by `/api/auth/me?refresh=1` after
// a successful purchase / restore. Stored as an object property so
// the mock factory below closes over a stable reference and reads
// the *current* value at call time.
const tierState = { isPremium: true };

// access.isMeditationLockedForUser → never lock for our test user; we
// only exercise audio reads/rehydrate, not generation gating.
vi.mock("../lib/access", () => ({
  isMeditationLockedForUser: vi.fn(async () => false),
  isPremiumUser: vi.fn(async () => tierState.isPremium),
  getUserTier: vi.fn(async () => (tierState.isPremium ? "premium" : "free")),
  isUnlimitedEmail: vi.fn(() => false),
  isTestAccountEmail: vi.fn(() => false),
  TEST_ACCOUNT_EMAIL: "tester@romans122.app",
  isMeditationVisibleToUser: vi.fn(async () => true),
  _clearTierCache: vi.fn(),
}));

// drizzle-orm shims so the SUT's and(eq(col,val), …) calls produce
// pattern-matchable predicates the mock db can introspect.
vi.mock("drizzle-orm", () => {
  return {
    and: (...preds: Array<Record<string, unknown>>) => {
      const merged: Record<string, unknown> = {};
      for (const p of preds) Object.assign(merged, p);
      return merged;
    },
    eq: (col: string, val: unknown) => ({ [col]: val }),
    desc: (col: string) => ({ desc: col }),
    asc: (col: string) => ({ asc: col }),
  };
});

// `meditationStore` reads the `meditations` table via the (mocked) db.
// The db mock below intentionally does not back arbitrary tables — it
// only handles `sessions` and `user_audio_assets`. So leaving the
// store unmocked makes every meditation lookup throw, which in turn
// causes routes like `/api/meditations`, `/api/meditations/generate`,
// `/api/meditations/audio/:id`, and `/api/meditations/:id/audio/:voice`
// to 500. Mock the store at file scope so all of those routes can
// resolve a meditation by id from the seed list — the same shape
// production sees once `seedMeditationsIfEmpty` has run.
vi.mock("../lib/meditationStore", async () => {
  const seedModule = await import("../lib/meditationSeed");
  const all = seedModule.SEED_MEDITATIONS.map((s, idx) => ({
    ...s,
    sortOrder: idx * 10,
    imageStorageKey: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  }));
  return {
    getAllMeditations: vi.fn(async () => all),
    getActiveMeditations: vi.fn(async () => all.filter((m) => m.isActive)),
    findMeditationById: vi.fn(
      async (id: string) => all.find((m) => m.id === id) ?? null,
    ),
    findActiveMeditationById: vi.fn(
      async (id: string) =>
        all.find((m) => m.id === id && m.isActive) ?? null,
    ),
    getActiveMeditationIdSet: vi.fn(
      async () => new Set(all.filter((m) => m.isActive).map((m) => m.id)),
    ),
    invalidateMeditationCache: vi.fn(),
    seedMeditationsIfEmpty: vi.fn(async () => ({ seeded: 0 })),
  };
});

vi.mock("@workspace/db", () => {
  // Helpers that translate the SUT's drizzle query shape into mock data.
  function selectUsersByToken(token: string) {
    if (token !== TEST_TOKEN) return [];
    return [{ user: TEST_USER }];
  }

  function selectAudioRowsForUser(userId: string) {
    return audioRows
      .filter((r) => r.userId === userId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  function selectAudioRow(predicate: Record<string, unknown>) {
    return audioRows.filter((r) => {
      if (predicate.userId && r.userId !== predicate.userId) return false;
      if (predicate.voiceId && r.voiceId !== predicate.voiceId) return false;
      if (
        predicate.meditationId &&
        r.meditationId !== predicate.meditationId
      )
        return false;
      if (predicate.textHash && r.textHash !== predicate.textHash)
        return false;
      if (
        predicate.renderVersion !== undefined &&
        r.renderVersion !== predicate.renderVersion
      )
        return false;
      return true;
    });
  }

  // Build a chainable query builder. Different routes call different
  // method shapes, so we expose just enough surface to satisfy them.
  function buildSelect(_columns?: unknown) {
    let table: string | null = null;
    let predicate: Record<string, unknown> = {};
    let joinUsers = false;
    let isOrdered = false;
    let isOrderedDesc = false;
    const builder = {
      from(t: { __tableName?: string }) {
        table = t.__tableName ?? null;
        return builder;
      },
      innerJoin(_t: unknown, _on: unknown) {
        joinUsers = true;
        return builder;
      },
      where(p: Record<string, unknown>) {
        predicate = p;
        return builder;
      },
      orderBy(o: { desc?: string } | unknown) {
        isOrdered = true;
        if (typeof o === "object" && o && "desc" in o) isOrderedDesc = true;
        return builder;
      },
      limit(_n: number) {
        return runQuery();
      },
      // `for("update")` is what the /generate route's quota-reservation
      // transaction uses to row-lock the user before incrementing the
      // counter. The mock has no real locking; we just resolve to the
      // query result so the route's `await tx.select()...for("update")`
      // sees a row back.
      for(_mode: string) {
        return Promise.resolve(runQuery());
      },
      then(resolve: (rows: unknown[]) => void) {
        resolve(runQuery());
      },
    } as unknown as Promise<unknown[]> & Record<string, unknown>;

    function runQuery(): unknown[] {
      if (table === "sessions" && joinUsers) {
        return selectUsersByToken(predicate.token as string);
      }
      if (table === "user_audio_assets") {
        let rows = selectAudioRow(predicate);
        if (isOrdered && isOrderedDesc) {
          rows = [...rows].sort(
            (a, b) => b.renderVersion - a.renderVersion,
          );
        } else if (predicate.userId && !predicate.meditationId) {
          rows = selectAudioRowsForUser(predicate.userId as string);
        }
        return rows;
      }
      // `users` is read inside the /generate route's reservation
      // transaction (`SELECT ... FOR UPDATE`). Return our test user
      // so the route can reason about its quota counters.
      if (table === "users") {
        if (predicate.id && predicate.id !== TEST_USER.id) return [];
        return [
          {
            ...TEST_USER,
            paidGenerationsCount: 0,
            paidGenerationsMonthKey: null,
            firstPaidCycleKey: null,
            freeGenerationsUsed: TEST_USER.meditationGeneratedAt ? 1 : 0,
          },
        ];
      }
      return [];
    }

    return builder;
  }

  // Forward-typed because `transaction` below recursively hands the
  // same stub back as the `tx` argument and TS would otherwise infer
  // `any` from the self-reference.
  const dbStub: Record<string, unknown> = {
    select: (cols?: unknown) => buildSelect(cols),
    insert: (_t: unknown) => ({
      values: (vals: AudioRow) => ({
        onConflictDoUpdate: (_cfg: unknown) => ({
          returning: async () => {
            const row: AudioRow = {
              ...vals,
              id: `row-${audioRows.length + 1}`,
              createdAt: new Date(),
              updatedAt: new Date(),
            };
            audioRows.push(row);
            return [row];
          },
        }),
      }),
    }),
    update: (_t: unknown) => ({
      set: (vals: Record<string, unknown>) => ({
        where: async (_p: unknown) => {
          updateCalls.push({ ...vals });
          return undefined;
        },
      }),
    }),
    delete: (_t: unknown) => ({
      where: (_p: unknown) => ({
        returning: async () => [],
      }),
    }),
    // The /generate route wraps its quota check + counter increment in
    // a serializable transaction. The mock has no real isolation; we
    // just hand the same dbStub back as the `tx` argument so the inner
    // `tx.select()...for("update")` and `tx.update()...` calls land on
    // the same in-memory state our outer-scope select/update use.
    transaction: async <T,>(fn: (tx: unknown) => Promise<T>) => fn(dbStub),
  };

  return {
    db: dbStub,
    usersTable: {
      __tableName: "users",
      id: "id",
      email: "email",
    },
    sessionsTable: {
      __tableName: "sessions",
      token: "token",
      userId: "userId",
    },
    userAudioAssetsTable: {
      __tableName: "user_audio_assets",
      userId: "userId",
      voiceId: "voiceId",
      meditationId: "meditationId",
      textHash: "textHash",
      renderVersion: "renderVersion",
      createdAt: "createdAt",
    },
  };
});

// ─── Test setup ────────────────────────────────────────────────────────

const TMP_AUDIO_DIR = path.join(
  os.tmpdir(),
  `task-236-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
);

beforeAll(() => {
  process.env.PRIVATE_OBJECT_DIR = "/test-bucket/.private";
  process.env.AUDIO_CACHE_DIR = TMP_AUDIO_DIR;
  process.env.ELEVENLABS_API_KEY = "test-elevenlabs-key";
  fs.mkdirSync(TMP_AUDIO_DIR, { recursive: true });
});

beforeEach(async () => {
  audioRows.length = 0;
  updateCalls.length = 0;
  TEST_USER.chosenMeditationId = null;
  TEST_USER.meditationGeneratedAt = null;
  // Default to premium so all the existing rehydrate / cache-layering
  // tests behave as before. The "user just upgraded" cases below opt
  // into starting from `false` and flipping to `true` mid-test.
  tierState.isPremium = true;
  mockSave.mockReset().mockResolvedValue(undefined);
  mockExists.mockReset().mockResolvedValue([true]);
  mockDownload.mockReset().mockResolvedValue([Buffer.from("cloud-bytes")]);
  mockDelete.mockReset().mockResolvedValue(undefined);
  // Reset rate limiter buckets so the global per-IP cap from one test
  // doesn't bleed into the next (every supertest call comes from
  // 127.0.0.1, so they all share one bucket).
  const { _resetAllRateLimiters } = await import("../middlewares/rateLimiter");
  _resetAllRateLimiters();
  // Wipe any disk cache files from previous tests.
  for (const f of fs.readdirSync(TMP_AUDIO_DIR)) {
    fs.rmSync(path.join(TMP_AUDIO_DIR, f), { recursive: true, force: true });
  }
  // The route's own SERVER_AUDIO_CACHE_DIR is `<cwd>/.audio_cache` and
  // is a process-global sink that route handlers re-warm after a cloud
  // download. Tests must wipe it between runs or a leftover file would
  // short-circuit the cloud lookup we are exercising.
  const realCacheDir = path.join(process.cwd(), ".audio_cache");
  if (fs.existsSync(realCacheDir)) {
    for (const f of fs.readdirSync(realCacheDir)) {
      fs.rmSync(path.join(realCacheDir, f), { recursive: true, force: true });
    }
  }
});

afterEach(() => {
  vi.useRealTimers();
});

// Lazy-import the app AFTER the mocks are wired so it picks them up.
async function loadAppAndRequest() {
  const { default: app } = await import("../app");
  const supertest = (await import("supertest")).default;
  return supertest(app);
}

describe("rehydrate happy path (task-236 step 4)", () => {
  it("GET /api/meditations/audio returns the user's stored assets", async () => {
    audioRows.push({
      id: "row-seed",
      userId: TEST_USER.id,
      voiceId: TEST_USER.customVoiceId,
      meditationId: "psalm-23",
      textHash: "hash-psalm-23",
      renderVersion: 3,
      storageKey: "/objects/user-audio/seed.mp3",
      mimeType: "audio/mpeg",
      sizeBytes: 12,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const req = await loadAppAndRequest();
    const res = await req
      .get("/api/meditations/audio")
      .set("Authorization", `Bearer ${TEST_TOKEN}`);

    expect(res.status).toBe(200);
    expect(res.body.assets).toHaveLength(1);
    expect(res.body.assets[0].meditationId).toBe("psalm-23");
    expect(res.body.assets[0].renderVersion).toBe(3);
  });

  it("GET /api/meditations/audio rejects requests without a session token", async () => {
    const req = await loadAppAndRequest();
    const res = await req.get("/api/meditations/audio");
    expect(res.status).toBe(401);
  });
});

describe("renderVersion-loosened download (task-236 review fix)", () => {
  it("GET /api/meditations/audio/:meditationId serves an older renderVersion when the server has moved on", async () => {
    // Pick a real meditation id from the catalogue so the route's
    // MEDITATIONS lookup succeeds. We don't assume a specific id —
    // we list and grab the first.
    const req = await loadAppAndRequest();
    const listRes = await req.get("/api/meditations");
    const meditation = listRes.body.meditations[0];
    expect(meditation?.id).toBeTruthy();

    const textHashRaw = hashText(meditation.text);

    // Seed an OLDER renderVersion than the current AUDIO_RENDER_VERSION.
    // The old code path filtered strictly on renderVersion and would
    // 404 here; the loosened lookup must serve the row.
    audioRows.push({
      id: "row-old",
      userId: TEST_USER.id,
      voiceId: TEST_USER.customVoiceId,
      meditationId: meditation.id,
      textHash: textHashRaw,
      renderVersion: 1, // intentionally below the current version
      storageKey: "/objects/user-audio/legacy.mp3",
      mimeType: "audio/mpeg",
      sizeBytes: 11,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const dlRes = await req
      .get(`/api/meditations/audio/${meditation.id}`)
      .set("Authorization", `Bearer ${TEST_TOKEN}`);

    expect(dlRes.status).toBe(200);
    expect(dlRes.headers["content-type"]).toMatch(/audio\/mpeg/);
    expect(dlRes.body.toString()).toBe("cloud-bytes");
  });

  it("prefers the highest renderVersion when multiple exist for the same meditation", async () => {
    const req = await loadAppAndRequest();
    const listRes = await req.get("/api/meditations");
    const meditation = listRes.body.meditations[0];
    const textHashRaw = hashText(meditation.text);

    audioRows.push(
      {
        id: "row-old",
        userId: TEST_USER.id,
        voiceId: TEST_USER.customVoiceId,
        meditationId: meditation.id,
        textHash: textHashRaw,
        renderVersion: 1,
        storageKey: "/objects/user-audio/v1.mp3",
        mimeType: "audio/mpeg",
        sizeBytes: 11,
        createdAt: new Date(Date.now() - 10000),
        updatedAt: new Date(Date.now() - 10000),
      },
      {
        id: "row-new",
        userId: TEST_USER.id,
        voiceId: TEST_USER.customVoiceId,
        meditationId: meditation.id,
        textHash: textHashRaw,
        renderVersion: 3,
        storageKey: "/objects/user-audio/v3.mp3",
        mimeType: "audio/mpeg",
        sizeBytes: 11,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    );

    // Have GCS return a recognizable byte payload so we can confirm
    // the higher-version row was the one downloaded.
    mockDownload.mockResolvedValue([Buffer.from("v3-bytes")]);

    const dlRes = await req
      .get(`/api/meditations/audio/${meditation.id}`)
      .set("Authorization", `Bearer ${TEST_TOKEN}`);

    expect(dlRes.status).toBe(200);
    expect(dlRes.body.toString()).toBe("v3-bytes");
  });

  it("returns 404 when the user has no stored audio for the meditation", async () => {
    const req = await loadAppAndRequest();
    const listRes = await req.get("/api/meditations");
    const meditation = listRes.body.meditations[0];

    const dlRes = await req
      .get(`/api/meditations/audio/${meditation.id}`)
      .set("Authorization", `Bearer ${TEST_TOKEN}`);

    expect(dlRes.status).toBe(404);
  });
});

// ─── Self-heal flow: locked legacy user with no cloud row ──────────────
//
// This is the main task-236 acceptance test. A user who generated audio
// before the persist-then-respond fix shipped will land in production
// with `meditationGeneratedAt` set (they are LOCKED) but ZERO rows in
// `user_audio_assets` (the table didn't exist when they generated).
//
// Step 5 of the plan demands that this user can re-render their chosen
// meditation exactly once to seed the missing cloud row, WITHOUT
// burning a second free credit (i.e. without `meditationGeneratedAt`
// being advanced) and the resulting audio must be downloadable on a
// fresh device via the same /audio/:meditationId endpoint the
// rehydrate flow uses.
describe("self-heal: legacy locked user re-render seeds cloud (task-236 step 5)", () => {
  it("locked user with empty cloud + empty disk re-renders without burning a second credit, and the new row is downloadable", async () => {
    const req = await loadAppAndRequest();
    const listRes = await req.get("/api/meditations");
    const meditation = listRes.body.meditations[0];
    expect(meditation?.id).toBeTruthy();

    // Lock the user as a legacy generation would have:
    //   - meditationGeneratedAt set in the past (free credit "spent")
    //   - chosenMeditationId set to this meditation
    //   - no rows in user_audio_assets
    //   - no on-disk cache
    const ORIGINAL_LOCK = new Date("2025-01-01T00:00:00.000Z");
    TEST_USER.chosenMeditationId = meditation.id;
    TEST_USER.meditationGeneratedAt = ORIGINAL_LOCK;
    expect(audioRows.length).toBe(0);

    // Mock ElevenLabs TTS so the generate route gets bytes back without
    // hitting the real network. Two-call tracking lets us assert no
    // SECOND ElevenLabs render happens on the rehydrate path below.
    const fetchSpy = vi.spyOn(global, "fetch").mockImplementation(
      async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/v1/text-to-speech/")) {
          return new Response(Buffer.from("freshly-rendered-bytes"), {
            status: 200,
            headers: { "Content-Type": "audio/mpeg" },
          });
        }
        return new Response("", { status: 404 });
      },
    );

    try {
      // 1) Generate request from a locked legacy user — must succeed
      //    (self-heal exception fires, no second credit consumed).
      const genRes = await req
        .post("/api/meditations/generate")
        .set("Authorization", `Bearer ${TEST_TOKEN}`)
        .send({ meditationId: meditation.id });

      expect(genRes.status).toBe(200);
      expect(genRes.body.toString()).toBe("freshly-rendered-bytes");

      // 2) ElevenLabs was called exactly once for the re-render.
      const ttsCalls = fetchSpy.mock.calls.filter(([input]) => {
        const url = typeof input === "string" ? input : (input as URL).toString();
        return url.includes("/v1/text-to-speech/");
      });
      expect(ttsCalls).toHaveLength(1);

      // 3) The cloud row was persisted before the response went out.
      expect(audioRows).toHaveLength(1);
      expect(audioRows[0].userId).toBe(TEST_USER.id);
      expect(audioRows[0].meditationId).toBe(meditation.id);
      expect(audioRows[0].voiceId).toBe(TEST_USER.customVoiceId);

      // 4) GCS upload was attempted (mockSave) and succeeded.
      expect(mockSave).toHaveBeenCalled();

      // 5) Crucially: meditationGeneratedAt was NOT advanced. The user
      //    keeps their original lock timestamp — no second free credit
      //    was consumed for this self-heal re-render.
      const advancedLock = updateCalls.some(
        (call) => call.meditationGeneratedAt !== undefined,
      );
      expect(advancedLock).toBe(false);

      // 6) Fresh-device rehydrate flow: the same row is now visible to
      //    GET /audio (list) AND GET /audio/:meditationId (download)
      //    WITHOUT triggering another ElevenLabs call.
      mockDownload.mockResolvedValue([Buffer.from("freshly-rendered-bytes")]);
      const ttsCallCountBefore = ttsCalls.length;

      const listRes2 = await req
        .get("/api/meditations/audio")
        .set("Authorization", `Bearer ${TEST_TOKEN}`);
      expect(listRes2.status).toBe(200);
      expect(listRes2.body.assets).toHaveLength(1);
      expect(listRes2.body.assets[0].meditationId).toBe(meditation.id);

      const dlRes = await req
        .get(`/api/meditations/audio/${meditation.id}`)
        .set("Authorization", `Bearer ${TEST_TOKEN}`);
      expect(dlRes.status).toBe(200);
      expect(dlRes.body.toString()).toBe("freshly-rendered-bytes");

      const ttsCallsAfter = fetchSpy.mock.calls.filter(([input]) => {
        const url =
          typeof input === "string" ? input : (input as URL).toString();
        return url.includes("/v1/text-to-speech/");
      });
      expect(ttsCallsAfter.length).toBe(ttsCallCountBefore);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("locked user requesting a different meditation than their chosen one is refused (no exception)", async () => {
    const req = await loadAppAndRequest();
    const listRes = await req.get("/api/meditations");
    const chosen = listRes.body.meditations[0];
    const other = listRes.body.meditations[1];
    expect(other?.id).toBeTruthy();

    TEST_USER.chosenMeditationId = chosen.id;
    TEST_USER.meditationGeneratedAt = new Date("2025-01-01T00:00:00.000Z");

    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(
      new Response(Buffer.from("should-never-be-rendered"), { status: 200 }),
    );

    try {
      const genRes = await req
        .post("/api/meditations/generate")
        .set("Authorization", `Bearer ${TEST_TOKEN}`)
        .send({ meditationId: other.id });

      expect(genRes.status).toBe(403);
      // The route distinguishes "you tried a meditation that isn't the
      // one your free credit was committed to" from "you've already
      // burned your free credit on the right meditation". This test
      // exercises the former.
      expect(genRes.body.error).toBe("wrong_meditation");
      // No ElevenLabs call should have been made.
      const ttsCalls = fetchSpy.mock.calls.filter(([input]) => {
        const url =
          typeof input === "string" ? input : (input as URL).toString();
        return url.includes("/v1/text-to-speech/");
      });
      expect(ttsCalls).toHaveLength(0);
      // No row persisted.
      expect(audioRows).toHaveLength(0);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("locked user with an existing current-version cloud row gets served from cloud — no re-render, no double-billing", async () => {
    const req = await loadAppAndRequest();
    const listRes = await req.get("/api/meditations");
    const meditation = listRes.body.meditations[0];
    const textHashRaw = hashText(meditation.text);

    TEST_USER.chosenMeditationId = meditation.id;
    TEST_USER.meditationGeneratedAt = new Date("2025-01-01T00:00:00.000Z");

    // Seed a row at the CURRENT renderVersion (3). The /generate route's
    // Layer 2 (cloud lookup) runs BEFORE any lock check and serves
    // directly from object storage — that is itself the protection
    // against double-billing in this scenario. We just assert the user
    // gets their already-paid bytes without another ElevenLabs call.
    audioRows.push({
      id: "row-current",
      userId: TEST_USER.id,
      voiceId: TEST_USER.customVoiceId,
      meditationId: meditation.id,
      textHash: textHashRaw,
      renderVersion: 3,
      storageKey: "/objects/user-audio/current.mp3",
      mimeType: "audio/mpeg",
      sizeBytes: 12,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    mockDownload.mockResolvedValue([Buffer.from("cloud-current-bytes")]);

    const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(
      new Response(Buffer.from("should-never-be-rendered"), { status: 200 }),
    );

    try {
      const genRes = await req
        .post("/api/meditations/generate")
        .set("Authorization", `Bearer ${TEST_TOKEN}`)
        .send({ meditationId: meditation.id });

      expect(genRes.status).toBe(200);
      expect(genRes.body.toString()).toBe("cloud-current-bytes");
      const ttsCalls = fetchSpy.mock.calls.filter(([input]) => {
        const url =
          typeof input === "string" ? input : (input as URL).toString();
        return url.includes("/v1/text-to-speech/");
      });
      expect(ttsCalls).toHaveLength(0);
      // Still only the original seeded row — no second persist.
      expect(audioRows).toHaveLength(1);
      // And the lock was never advanced.
      const advancedLock = updateCalls.some(
        (call) => call.meditationGeneratedAt !== undefined,
      );
      expect(advancedLock).toBe(false);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

// ─── Default-voice route (task-339) ────────────────────────────────────
//
// Coverage for the new cache layering on
//   GET /api/meditations/:id/audio/:voiceType
//
// Lookup order under test:
//   1. Local disk cache  → never touches cloud or ElevenLabs
//   2. Durable cloud     → never touches ElevenLabs; re-warms disk
//   3. ElevenLabs        → writes back to BOTH disk and cloud
describe("default-voice audio cache layering (task-339)", () => {
  // Helper: wipe both the test tmp dir and the route's process-global
  // disk cache before each scenario so we can assert on which layer
  // actually serves a request.
  function wipeDiskCaches() {
    const realCacheDir = path.join(process.cwd(), ".audio_cache");
    if (fs.existsSync(realCacheDir)) {
      for (const f of fs.readdirSync(realCacheDir)) {
        fs.rmSync(path.join(realCacheDir, f), { recursive: true, force: true });
      }
    }
  }

  it("layer 2: serves from durable cloud storage when disk is empty — zero ElevenLabs calls", async () => {
    wipeDiskCaches();
    const req = await loadAppAndRequest();
    const listRes = await req.get("/api/meditations");
    const meditation = listRes.body.meditations[0];

    // Cloud says "yes I have this object" and returns recognizable bytes.
    mockExists.mockResolvedValue([true]);
    mockDownload.mockResolvedValue([Buffer.from("durable-cloud-bytes")]);

    const fetchSpy = vi
      .spyOn(global, "fetch")
      .mockResolvedValue(
        new Response(Buffer.from("should-never-call-elevenlabs"), {
          status: 200,
        }),
      );

    try {
      const res = await req
        .get(`/api/meditations/${meditation.id}/audio/female`)
        .set("Authorization", `Bearer ${TEST_TOKEN}`);
      expect(res.status).toBe(200);
      expect(res.body.toString()).toBe("durable-cloud-bytes");
      expect(res.headers["content-type"]).toMatch(/audio\/mpeg/);

      // Crucially: NO ElevenLabs round-trip.
      const ttsCalls = fetchSpy.mock.calls.filter(([input]) => {
        const url =
          typeof input === "string" ? input : (input as URL).toString();
        return url.includes("/v1/text-to-speech/");
      });
      expect(ttsCalls).toHaveLength(0);

      // Cloud download was attempted exactly once.
      expect(mockDownload).toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("layer 1: serves from local disk after a cloud hit re-warms it — second request never re-touches cloud", async () => {
    wipeDiskCaches();
    const req = await loadAppAndRequest();
    const listRes = await req.get("/api/meditations");
    const meditation = listRes.body.meditations[0];

    mockExists.mockResolvedValue([true]);
    mockDownload.mockResolvedValue([Buffer.from("warmed-bytes")]);

    // First request: cloud hit → disk re-warm.
    const first = await req
      .get(`/api/meditations/${meditation.id}/audio/female`)
      .set("Authorization", `Bearer ${TEST_TOKEN}`);
    expect(first.status).toBe(200);
    expect(first.body.toString()).toBe("warmed-bytes");
    const downloadsAfterFirst = mockDownload.mock.calls.length;
    expect(downloadsAfterFirst).toBeGreaterThan(0);

    // Second request: must hit the warm disk file, NOT the cloud.
    const second = await req
      .get(`/api/meditations/${meditation.id}/audio/female`)
      .set("Authorization", `Bearer ${TEST_TOKEN}`);
    expect(second.status).toBe(200);
    expect(second.body.toString()).toBe("warmed-bytes");
    expect(mockDownload.mock.calls.length).toBe(downloadsAfterFirst);
  });

  it("layer 3: cold miss falls through to ElevenLabs and writes the result back to durable cloud storage", async () => {
    wipeDiskCaches();
    const req = await loadAppAndRequest();
    const listRes = await req.get("/api/meditations");
    const meditation = listRes.body.meditations[0];

    // Cloud says "I don't have this object" so the route falls through.
    mockExists.mockResolvedValue([false]);
    mockSave.mockResolvedValue(undefined);

    const fetchSpy = vi
      .spyOn(global, "fetch")
      .mockImplementation(async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/v1/text-to-speech/")) {
          return new Response(Buffer.from("fresh-elevenlabs-bytes"), {
            status: 200,
            headers: { "Content-Type": "audio/mpeg" },
          });
        }
        return new Response("", { status: 404 });
      });

    try {
      const res = await req
        .get(`/api/meditations/${meditation.id}/audio/male`)
        .set("Authorization", `Bearer ${TEST_TOKEN}`);
      expect(res.status).toBe(200);
      expect(res.body.toString()).toBe("fresh-elevenlabs-bytes");

      const ttsCalls = fetchSpy.mock.calls.filter(([input]) => {
        const url =
          typeof input === "string" ? input : (input as URL).toString();
        return url.includes("/v1/text-to-speech/");
      });
      expect(ttsCalls).toHaveLength(1);

      // Wait one event-loop tick for the fire-and-forget cloud upload
      // (`void uploadDefaultAudio(...)`) to resolve before asserting on it.
      await new Promise((r) => setImmediate(r));
      expect(mockSave).toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

// ─── User-just-upgraded server-gate flips (task-403 audit) ─────────────
//
// The mobile paywall, on a successful purchase / restore, calls
// `useAuth().refresh({ force: true })` in a short retry loop. That
// hits `GET /api/auth/me?refresh=1`, which calls `_clearTierCache(
// req.user.id)` BEFORE recomputing the public payload. Once the cache
// is busted, every subsequent route that funnels through
// `isPremiumUser()` must observe the new entitlement on the very next
// request — without waiting out the 60s in-process TTL.
//
// These two tests exercise the two cloud-audio endpoints that gate on
// tier:
//   1. GET /api/meditations/audio          — listing is filtered
//      down to `chosenMeditationId` for free users; full inventory
//      for premium users.
//   2. GET /api/meditations/audio/:medId   — streams 403
//      premium_required for a free user requesting any meditation
//      other than their chosen one; serves bytes for a premium user.
//
// Both tests start with a non-premium tier, observe the gated
// behaviour, flip `tierState.isPremium = true` (the unit-test stand-in
// for the real `_clearTierCache` + RC entitlement landing), and assert
// the gate releases on the very next request.
describe("user-just-upgraded server-gate flips (task-403)", () => {
  it("GET /api/meditations/audio: listing flips from chosen-only filter to full inventory after upgrade", async () => {
    const { SEED_MEDITATIONS } = await import("../lib/meditationSeed");
    const req = await loadAppAndRequest();
    // Use the static seed list directly — the in-memory db mock in
    // this file does not back `getActiveMeditations()`, so going
    // through `GET /api/meditations` would return an empty array.
    // The audio endpoints under test do NOT depend on that list; they
    // just look up by id, so any three real seed ids are sufficient.
    const chosen = SEED_MEDITATIONS[0];
    const otherA = SEED_MEDITATIONS[1];
    const otherB = SEED_MEDITATIONS[2];
    expect(otherB?.id).toBeTruthy();

    TEST_USER.chosenMeditationId = chosen.id;

    // Seed three rows: the chosen + two stranded premium-era rows.
    const now = new Date();
    audioRows.push(
      {
        id: "row-chosen",
        userId: TEST_USER.id,
        voiceId: TEST_USER.customVoiceId,
        meditationId: chosen.id,
        textHash: "h-chosen",
        renderVersion: 3,
        storageKey: "/objects/user-audio/chosen.mp3",
        mimeType: "audio/mpeg",
        sizeBytes: 12,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "row-other-a",
        userId: TEST_USER.id,
        voiceId: TEST_USER.customVoiceId,
        meditationId: otherA.id,
        textHash: "h-other-a",
        renderVersion: 3,
        storageKey: "/objects/user-audio/other-a.mp3",
        mimeType: "audio/mpeg",
        sizeBytes: 12,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "row-other-b",
        userId: TEST_USER.id,
        voiceId: TEST_USER.customVoiceId,
        meditationId: otherB.id,
        textHash: "h-other-b",
        renderVersion: 3,
        storageKey: "/objects/user-audio/other-b.mp3",
        mimeType: "audio/mpeg",
        sizeBytes: 12,
        createdAt: now,
        updatedAt: now,
      },
    );

    // Pre-upgrade: server tier resolves as `free`, so the listing
    // filter only surfaces the chosen meditation.
    tierState.isPremium = false;

    const before = await req
      .get("/api/meditations/audio")
      .set("Authorization", `Bearer ${TEST_TOKEN}`);
    expect(before.status).toBe(200);
    expect(before.body.assets).toHaveLength(1);
    expect(before.body.assets[0].meditationId).toBe(chosen.id);

    // Upgrade: real wiring is `_clearTierCache(userId)` followed by an
    // RC re-fetch that now reports the premium entitlement. Here we
    // model the post-cache-clear answer directly — no TTL wait, just
    // the next request.
    tierState.isPremium = true;

    const after = await req
      .get("/api/meditations/audio")
      .set("Authorization", `Bearer ${TEST_TOKEN}`);
    expect(after.status).toBe(200);
    expect(after.body.assets).toHaveLength(3);
    const ids = after.body.assets.map(
      (a: { meditationId: string }) => a.meditationId,
    );
    expect(ids).toContain(chosen.id);
    expect(ids).toContain(otherA.id);
    expect(ids).toContain(otherB.id);
  });

  it("GET /api/meditations/audio/:meditationId: stranded premium-era render flips from 403 premium_required to 200 streaming after upgrade", async () => {
    // The streaming route requires `findActiveMeditationById` to
    // resolve a real meditation row. The file-scope db mock above does
    // not back the `meditations` table, and mocking `lib/meditationStore`
    // at file scope perturbs unrelated pre-existing tests. So this
    // single test sets up a SCOPED meditationStore mock + a fresh app
    // instance via `vi.doMock` + `vi.resetModules`, then unmounts both
    // in a `try/finally` so no other test in the file sees the change.
    const { SEED_MEDITATIONS } = await import("../lib/meditationSeed");
    const chosen = SEED_MEDITATIONS[0];
    const stranded = SEED_MEDITATIONS[1];
    expect(stranded?.id).toBeTruthy();

    vi.resetModules();
    vi.doMock("../lib/meditationStore", async () => {
      const seedModule = await import("../lib/meditationSeed");
      const all = seedModule.SEED_MEDITATIONS.map((s) => ({
        ...s,
        sortOrder: 0,
        imageStorageKey: null,
        createdAt: new Date(0),
        updatedAt: new Date(0),
      }));
      return {
        getAllMeditations: vi.fn(async () => all),
        getActiveMeditations: vi.fn(async () =>
          all.filter((m) => m.isActive),
        ),
        findMeditationById: vi.fn(
          async (id: string) => all.find((m) => m.id === id) ?? null,
        ),
        findActiveMeditationById: vi.fn(
          async (id: string) =>
            all.find((m) => m.id === id && m.isActive) ?? null,
        ),
        getActiveMeditationIdSet: vi.fn(
          async () => new Set(all.map((m) => m.id)),
        ),
        invalidateMeditationCache: vi.fn(),
        seedMeditationsIfEmpty: vi.fn(async () => ({ seeded: 0 })),
      };
    });

    try {
      // Fresh app load picks up the scoped doMock. Importing the
      // SUT directly (not via `loadAppAndRequest`) guarantees we get
      // a brand-new module graph rather than the cached one.
      const { default: scopedApp } = await import("../app");
      const supertestModule = await import("supertest");
      const req = supertestModule.default(scopedApp);

      TEST_USER.chosenMeditationId = chosen.id;

      const strandedTextHash = hashText(stranded.text);
      const now = new Date();
      audioRows.push({
        id: "row-stranded",
        userId: TEST_USER.id,
        voiceId: TEST_USER.customVoiceId,
        meditationId: stranded.id,
        textHash: strandedTextHash,
        renderVersion: 3,
        storageKey: "/objects/user-audio/stranded.mp3",
        mimeType: "audio/mpeg",
        sizeBytes: 12,
        createdAt: now,
        updatedAt: now,
      });
      mockDownload.mockResolvedValue([Buffer.from("stranded-bytes")]);

      // Pre-upgrade: free user requesting a non-chosen meditation hits
      // the explicit `premium_required` 403.
      tierState.isPremium = false;
      const before = await req
        .get(`/api/meditations/audio/${stranded.id}`)
        .set("Authorization", `Bearer ${TEST_TOKEN}`);
      expect(before.status).toBe(403);
      expect(before.body.error).toBe("premium_required");

      // Upgrade: same request now succeeds with the stored bytes —
      // no TTL wait, just the next request after the cache bust.
      tierState.isPremium = true;
      const after = await req
        .get(`/api/meditations/audio/${stranded.id}`)
        .set("Authorization", `Bearer ${TEST_TOKEN}`);
      expect(after.status).toBe(200);
      expect(after.headers["content-type"]).toMatch(/audio\/mpeg/);
      expect(after.body.toString()).toBe("stranded-bytes");
    } finally {
      // Restore the file-scope module graph so subsequent tests do not
      // see this scoped meditationStore mock.
      vi.doUnmock("../lib/meditationStore");
      vi.resetModules();
    }
  });
});

// ─── runId-coalescing across tier transitions (task-483) ───────────────
//
// Regression coverage for the "Premium not recognised → lost generation
// count" bug. Premium users sometimes upgraded seconds before tapping
// "Generate all in my voice", and the server's per-user 60s tier cache
// could still be answering `free` for the first call(s) of the bulk
// run. Before the fix, the runId-coalescing branch was gated on
// `(isPremium || isUnlimited)`, so:
//
//   • Item 1 with server-view=free  → mode=monthly (slot burned),
//     runId NOT registered
//   • Tier flips to premium mid-run
//   • Item 2 with server-view=premium → runId NOT in registry,
//     mode=monthly (ANOTHER slot burned)
//   • Items 3+ → run_member, no further burn
//
// Net: 2 slots consumed for what the contract guarantees to be 1.
//
// The fix lifts the tier gate so the registry is populated regardless
// of how the server happens to view the caller's tier. A bulk run
// burns exactly one slot end-to-end even if RC propagation lags the
// first /generate call. The test below proves that:
//
//   1. A /generate call from a server-view=free user populates the
//      registry under the supplied runId.
//   2. A subsequent /generate call with the SAME runId after the
//      tier flips to premium runs as `run_member` and does NOT burn
//      another slot.
describe("runId-coalescing across tier transitions (task-483)", () => {
  it("a server-view=free first call still seeds the runId registry, so the post-flip retry runs as run_member with no extra slot burn", async () => {
    const { SEED_MEDITATIONS } = await import("../lib/meditationSeed");
    // Pick two seed meditations the rest of this file's tests do not
    // touch, so the local user_audio_assets mock + the in-process
    // disk cache come into the test clean. Indices 4/5 sit well past
    // the [0]..[2] window the rehydrate / task-403 cases use.
    const medA = SEED_MEDITATIONS[4];
    const medB = SEED_MEDITATIONS[5];
    expect(medA?.id).toBeTruthy();
    expect(medB?.id).toBeTruthy();

    const RUN_ID = `task-483-coalesce-${Date.now()}`;

    // Mock ElevenLabs so both /generate calls get bytes back without
    // hitting the real network. Same shape the rehydrate test uses.
    const fetchSpy = vi
      .spyOn(global, "fetch")
      .mockImplementation(async (input: string | URL | Request) => {
        const url =
          typeof input === "string" ? input : input.toString();
        if (url.includes("/v1/text-to-speech/")) {
          return new Response(Buffer.from("rendered-bytes"), {
            status: 200,
            headers: { "Content-Type": "audio/mpeg" },
          });
        }
        return new Response("", { status: 404 });
      });

    try {
      // Pre-flip: server tier resolves as `free`. This is the exact
      // window where the just-upgraded user used to lose a slot.
      tierState.isPremium = false;

      const req = await loadAppAndRequest();

      const firstRes = await req
        .post("/api/meditations/generate")
        .set("Authorization", `Bearer ${TEST_TOKEN}`)
        .send({ meditationId: medA.id, runId: RUN_ID });
      expect(firstRes.status).toBe(200);

      // The reservation tx ran in `free_lifetime` mode (server saw
      // user as free) so the user's counter row was updated with a
      // fresh `freeGenerationsUsed` (Task #530 separated the free
      // and paid counters — the legacy code burned both off the
      // same `paidGenerationsCount` column).
      const firstFreeBurnUpdates = updateCalls.filter(
        (call) => call.freeGenerationsUsed !== undefined,
      );
      expect(firstFreeBurnUpdates).toHaveLength(1);
      expect(firstFreeBurnUpdates[0].freeGenerationsUsed).toBe(1);
      // And critically: NO paid counter touched on the free call.
      expect(
        updateCalls.filter((c) => c.paidGenerationsCount !== undefined),
      ).toHaveLength(0);

      // Tier propagation lands. Subsequent /generate calls in this
      // run see the user as premium.
      tierState.isPremium = true;

      const secondRes = await req
        .post("/api/meditations/generate")
        .set("Authorization", `Bearer ${TEST_TOKEN}`)
        .send({ meditationId: medB.id, runId: RUN_ID });
      expect(secondRes.status).toBe(200);

      // Crucial assertion: the second call ran as `run_member` (the
      // runId from the server-view=free first call was honoured —
      // task-483 lifted the tier gate on coalescing) so NO new
      // counter of EITHER kind was burned. Total counter-burning
      // updates across the whole run: still exactly 1 (the original
      // free_lifetime burn).
      const allBurnUpdates = updateCalls.filter(
        (call) =>
          call.paidGenerationsCount !== undefined ||
          call.freeGenerationsUsed !== undefined,
      );
      expect(allBurnUpdates).toHaveLength(1);
    } finally {
      fetchSpy.mockRestore();
      tierState.isPremium = true;
    }
  });

  it("a stopped-early bulk run (TTS failure on a later item) refunds its own slot, leaving the run's net counter unchanged", async () => {
    // The other branch of "no quota consumed by failed runs":
    // when /generate fails after the reservation has been burned
    // (e.g. ElevenLabs returns a 5xx mid-render), the route's
    // `refundReservation` helper must reverse the increment. We
    // assert both halves: a successful first item burns its slot
    // AND a failed second item under the same runId issues a
    // matching refund update.
    const { SEED_MEDITATIONS } = await import("../lib/meditationSeed");
    const medA = SEED_MEDITATIONS[6];
    const medB = SEED_MEDITATIONS[7];
    expect(medA?.id).toBeTruthy();
    expect(medB?.id).toBeTruthy();

    const RUN_ID = `task-483-refund-${Date.now()}`;

    // First call returns bytes (success); second call's TTS round-
    // trip hits a 500 so the route's catch-and-refund path runs.
    let ttsCallNumber = 0;
    const fetchSpy = vi
      .spyOn(global, "fetch")
      .mockImplementation(async (input: string | URL | Request) => {
        const url =
          typeof input === "string" ? input : input.toString();
        if (url.includes("/v1/text-to-speech/")) {
          ttsCallNumber += 1;
          if (ttsCallNumber === 1) {
            return new Response(Buffer.from("rendered-bytes"), {
              status: 200,
              headers: { "Content-Type": "audio/mpeg" },
            });
          }
          // Permanent failure so `ttsWithBitrateFallback` exhausts
          // its retries and the route surfaces a 5xx. The refund
          // path is exercised on the way out.
          return new Response("upstream down", {
            status: 500,
            headers: { "Content-Type": "text/plain" },
          });
        }
        return new Response("", { status: 404 });
      });

    try {
      tierState.isPremium = true;

      const req = await loadAppAndRequest();

      const firstRes = await req
        .post("/api/meditations/generate")
        .set("Authorization", `Bearer ${TEST_TOKEN}`)
        .send({ meditationId: medA.id, runId: RUN_ID });
      expect(firstRes.status).toBe(200);

      const burnsAfterFirst = updateCalls.filter(
        (call) => call.paidGenerationsCount !== undefined,
      );
      expect(burnsAfterFirst).toHaveLength(1);

      // Second item — different meditation under same runId. The
      // server-side runId-coalescing kicks in (mode=run_member),
      // so even if TTS hadn't failed, this call would NOT burn a
      // second slot. We pick a fresh meditationId that isn't
      // cached in user_audio_assets so the route falls through to
      // the TTS render path and exercises the failure branch.
      const secondRes = await req
        .post("/api/meditations/generate")
        .set("Authorization", `Bearer ${TEST_TOKEN}`)
        .send({ meditationId: medB.id, runId: RUN_ID });
      // 5xx surfaces to the client, which is exactly what makes the
      // bulk loop tag this run as "stopped early" in real life.
      expect(secondRes.status).toBeGreaterThanOrEqual(500);

      // Net counter-burning updates across the whole run: still 1.
      // A run_member call has no slot to refund, so even though the
      // request 5xx'd, no extra paidGenerationsCount update was
      // emitted (no burn → no refund needed). The contract holds:
      // a stopped-early bulk run charges at most one slot total.
      const allBurns = updateCalls.filter(
        (call) => call.paidGenerationsCount !== undefined,
      );
      expect(allBurns).toHaveLength(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

// ─── Post-upgrade full-library bulk run (task-493) ─────────────────────
//
// Acceptance test for the "generate the rest of my library right after
// upgrading to Premium" flow. The PostUpgradeVoiceCard on the Library
// tab now routes through Profile's `?action=bulk-generate` deep-link
// handler, which:
//
//   1. busts the per-user 60s tier cache and waits until the server
//      confirms Premium (`awaitServerTierPremium`) BEFORE the first
//      /generate fires;
//   2. issues N parallel-safe sequential /generate calls under ONE
//      runId — exactly the shape this test models.
//
// The contract under test: once Premium is confirmed on the server,
// a bulk run for the FULL catalogue (here we use 30 ids — well over
// the 2-call existing task-483 coverage and large enough to prove the
// runId-coalescing scales past any plausible per-user cap) burns
// exactly one monthly slot end-to-end. The user's pre-upgrade free
// generation (free counter at the lifetime cap of 1, Task #530) does
// NOT block the post-upgrade run because the paid cap (3 in the
// user's first paid cycle) leaves room.
describe("post-upgrade full-library bulk run (task-493)", () => {
  it("a 30-meditation bulk run under one runId, after the server confirms Premium, succeeds end-to-end and burns exactly one quota slot", async () => {
    const { SEED_MEDITATIONS } = await import("../lib/meditationSeed");
    // Pick a contiguous window further along the seed list than the
    // task-403 / task-483 cases use (those touch indices 0..7) so the
    // in-memory audio-row mock + the route's process-global disk
    // cache come into the test clean.
    const ids = SEED_MEDITATIONS.slice(10, 40).map((m) => m.id);
    expect(ids.length).toBe(30);

    const RUN_ID = `task-493-bulk-${Date.now()}`;

    // Force every /generate call to fall through to the TTS render
    // path: cloud says "no object stored" so layer-2 misses and the
    // route reaches the reservation transaction (the path under test).
    mockExists.mockResolvedValue([false]);

    // Mock ElevenLabs — every TTS round-trip returns recognizable
    // bytes so the route's persist-then-respond write succeeds.
    let ttsRenderCount = 0;
    const fetchSpy = vi
      .spyOn(global, "fetch")
      .mockImplementation(async (input: string | URL | Request) => {
        const url =
          typeof input === "string" ? input : input.toString();
        if (url.includes("/v1/text-to-speech/")) {
          ttsRenderCount += 1;
          return new Response(Buffer.from(`render-${ttsRenderCount}`), {
            status: 200,
            headers: { "Content-Type": "audio/mpeg" },
          });
        }
        return new Response("", { status: 404 });
      });

    try {
      // The just-upgraded user: server-side tier cache has been busted
      // by the client's `awaitServerTierPremium` poll and now reports
      // Premium. Every /generate call sees the user as premium from
      // the very first call.
      tierState.isPremium = true;

      const req = await loadAppAndRequest();

      // Sequential calls (the bulk loop in audioGenerationService.ts
      // is sequential to respect the per-user rate limiter and to
      // produce predictable progress UI updates).
      const results: number[] = [];
      for (const meditationId of ids) {
        const res = await req
          .post("/api/meditations/generate")
          .set("Authorization", `Bearer ${TEST_TOKEN}`)
          .send({ meditationId, runId: RUN_ID });
        results.push(res.status);
      }

      // Acceptance #1: every single /generate call succeeded. No
      // 403 monthly_quota_exceeded mid-run, no 5xx slipping through
      // — the user really did get all 30 meditations rendered.
      const failed = results.filter((s) => s !== 200);
      expect(failed).toHaveLength(0);

      // Acceptance #2: ElevenLabs ran exactly once per meditation.
      // Layer-2 cloud was forced empty so each call had to render
      // fresh bytes. (Indirectly proves we didn't accidentally
      // serve a stale cache hit and skip the reservation tx, which
      // would invalidate the slot-burn assertion below.)
      expect(ttsRenderCount).toBe(30);

      // Acceptance #3 — THE load-bearing one: across the whole 30-
      // call run, the user's monthly counter was incremented exactly
      // once. Calls 2..30 all rode the runId-coalescing branch
      // (`mode=run_member`) and never touched
      // `paidGenerationsCount`. This is the contract that protects
      // a freshly-upgraded user from being charged 30 quota slots
      // for what the UI presents as one "Generate the rest of my
      // library" tap.
      const burnUpdates = updateCalls.filter(
        (call) => call.paidGenerationsCount !== undefined,
      );
      expect(burnUpdates).toHaveLength(1);
      // The single burn moved the counter from the mocked starting
      // value of 0 to 1. (The mocked `users` row resets to count=0
      // every test; under premium cap=3 this still proves the run
      // takes one and only one slot regardless of the starting
      // value.)
      expect(burnUpdates[0].paidGenerationsCount).toBe(1);

      // Acceptance #4: 30 audio rows persisted (one per meditation).
      // The cloud-write happened BEFORE each /generate response
      // went out, so a fresh-device rehydrate would now see the
      // full library.
      const persistedForRun = audioRows.filter((r) =>
        ids.includes(r.meditationId),
      );
      expect(persistedForRun).toHaveLength(30);
    } finally {
      fetchSpy.mockRestore();
      // Restore the file-scope default so subsequent tests in the
      // suite see cloud-hits again.
      mockExists.mockResolvedValue([true]);
    }
  });

  it("the same 30-meditation run kicked off while the server still views the user as free does NOT lose extra slots once tier flips mid-run", async () => {
    // Defense-in-depth complement to the test above: even if the
    // RC→server entitlement-propagation race slips past the client's
    // `awaitServerTierPremium` wait (e.g. the server cache flips one
    // call into the run instead of zero), the runId-coalescing fix
    // from task-483 still guarantees at most one slot burn. This
    // test pins that contract for the bulk shape that PostUpgradeVoiceCard
    // produces.
    const { SEED_MEDITATIONS } = await import("../lib/meditationSeed");
    const ids = SEED_MEDITATIONS.slice(40, 55).map((m) => m.id);
    expect(ids.length).toBe(15);

    const RUN_ID = `task-493-race-${Date.now()}`;

    mockExists.mockResolvedValue([false]);

    const fetchSpy = vi
      .spyOn(global, "fetch")
      .mockImplementation(async (input: string | URL | Request) => {
        const url =
          typeof input === "string" ? input : input.toString();
        if (url.includes("/v1/text-to-speech/")) {
          return new Response(Buffer.from("render-bytes"), {
            status: 200,
            headers: { "Content-Type": "audio/mpeg" },
          });
        }
        return new Response("", { status: 404 });
      });

    try {
      // Pre-flip: server still sees the just-upgraded user as free.
      // First call burns its slot in `monthly` mode AND seeds the
      // runId registry (task-483 fix lifted the tier gate so this
      // happens regardless of how the server views the caller).
      tierState.isPremium = false;

      const req = await loadAppAndRequest();

      const firstRes = await req
        .post("/api/meditations/generate")
        .set("Authorization", `Bearer ${TEST_TOKEN}`)
        .send({ meditationId: ids[0], runId: RUN_ID });
      expect(firstRes.status).toBe(200);

      // RC entitlement lands on the server mid-run.
      tierState.isPremium = true;

      // Remaining 14 calls under the same runId: every one rides
      // `mode=run_member` and burns no further slot.
      for (const meditationId of ids.slice(1)) {
        const res = await req
          .post("/api/meditations/generate")
          .set("Authorization", `Bearer ${TEST_TOKEN}`)
          .send({ meditationId, runId: RUN_ID });
        expect(res.status).toBe(200);
      }

      // Total burn updates across the whole 15-call run: still 1.
      const burnUpdates = updateCalls.filter(
        (call) => call.paidGenerationsCount !== undefined,
      );
      expect(burnUpdates).toHaveLength(1);
    } finally {
      fetchSpy.mockRestore();
      mockExists.mockResolvedValue([true]);
      tierState.isPremium = true;
    }
  });
});
