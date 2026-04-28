/**
 * Coverage for GET /api/meditations/needs-update (Task #385).
 *
 * The route powers the "X meditations to update" banner on Profile.
 * It MUST:
 *   • Return an empty list for free users — they have no library to keep
 *     in sync.
 *   • Return an empty list for premium users without a custom voice on
 *     file — there is nothing to re-render.
 *   • Only flag meditations the user has ALREADY rendered AND whose
 *     stored textHash no longer matches the meditation's current text.
 *     (A meditation the user has never rendered is "ungenerated", not
 *     "needs-update", and is owned by the existing bulk-generate flow.)
 *   • Restrict matching to assets stored under the user's CURRENT
 *     voiceId. A stale row from a previously-recorded voice is the
 *     re-record case, not the admin-edit-text case.
 *   • Skip meditations the user does not have visibility into (premium-
 *     gated for free users, etc.) — though as a paying user with a
 *     custom voice, they will normally see everything.
 *
 * All external dependencies (Postgres, RevenueCat, the meditation
 * library cache, the user-audio store, premium gating) are mocked so
 * the suite stays fast and offline.
 */

import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

// Mirrors the (private) hashText in routes/meditations.ts. Kept in
// sync here so the test can pre-compute textHashes for stored asset
// rows that do or don't match the seeded meditation text.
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

type Med = {
  id: string;
  title: string;
  scripture: string;
  text: string;
  category: string;
  isFree: boolean;
  isPremium: boolean;
  isActive: boolean;
  sortOrder: number;
  imageStorageKey: string | null;
};

const audioRows: AudioRow[] = [];
let meditations: Med[] = [];

const TEST_USER = {
  id: "user-test-1",
  email: "test@example.com",
  customVoiceId: "voice-test-1" as string | null,
  chosenMeditationId: null as string | null,
  meditationGeneratedAt: null as Date | null,
  customVoiceName: null,
  passwordHash: "x",
  expoPushToken: null,
  pushTokenUpdatedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};

const TEST_TOKEN = "session-token-needsupdate";

let isPremiumStub = true;

// ─── Mocks ─────────────────────────────────────────────────────────────

vi.mock("@google-cloud/storage", () => ({
  Storage: class {
    bucket() {
      return {
        file: () => ({
          save: vi.fn(),
          exists: vi.fn(async () => [true]),
          download: vi.fn(async () => [Buffer.from("")]),
          delete: vi.fn(),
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

vi.mock("../lib/access", () => ({
  isMeditationLockedForUser: vi.fn(async () => false),
  isPremiumUser: vi.fn(async () => isPremiumStub),
  getUserTier: vi.fn(async () => (isPremiumStub ? "premium" : "free")),
  isUnlimitedEmail: vi.fn(() => false),
  isTestAccountEmail: vi.fn(() => false),
  TEST_ACCOUNT_EMAIL: "tester@romans122.app",
  // Visibility mirrors what the real route would see for a premium
  // user with a custom voice: they see everything that is active.
  isMeditationVisibleToUser: vi.fn(async (m: Med) => m.isActive),
  _clearTierCache: vi.fn(),
}));

// Mock the meditation library directly — bypasses the in-process
// drizzle cache and lets each test set its own catalogue.
vi.mock("../lib/meditationStore", async () => {
  return {
    getActiveMeditations: vi.fn(async () => meditations.filter((m) => m.isActive)),
    getAllMeditations: vi.fn(async () => meditations),
    findMeditationById: vi.fn(async (id: string) =>
      meditations.find((m) => m.id === id) ?? null,
    ),
    findActiveMeditationById: vi.fn(async (id: string) =>
      meditations.find((m) => m.id === id && m.isActive) ?? null,
    ),
    getActiveMeditationIdSet: vi.fn(async () =>
      new Set(meditations.filter((m) => m.isActive).map((m) => m.id)),
    ),
    invalidateMeditationCache: vi.fn(),
    seedMeditationsIfEmpty: vi.fn(async () => undefined),
  };
});

// Same drizzle shim as the audio rehydrate test — turns
// `and(eq(col,val), …)` chains into pattern-matchable predicates
// the in-memory db stub can introspect.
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

vi.mock("@workspace/db", () => {
  function selectUsersByToken(token: string) {
    if (token !== TEST_TOKEN) return [];
    return [{ user: TEST_USER }];
  }

  function selectAudioRowsForUser(userId: string) {
    return audioRows
      .filter((r) => r.userId === userId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  function buildSelect(_columns?: unknown) {
    let table: string | null = null;
    let predicate: Record<string, unknown> = {};
    let joinUsers = false;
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
      orderBy(_o: unknown) {
        return builder;
      },
      limit(_n: number) {
        return runQuery();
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
        return selectAudioRowsForUser(predicate.userId as string);
      }
      return [];
    }

    return builder;
  }

  const dbStub = {
    select: (cols?: unknown) => buildSelect(cols),
    insert: () => ({
      values: () => ({
        onConflictDoUpdate: () => ({
          returning: async () => [],
        }),
      }),
    }),
    update: () => ({
      set: () => ({
        where: async () => undefined,
      }),
    }),
    delete: () => ({
      where: () => ({
        returning: async () => [],
      }),
    }),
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
    meditationsTable: {
      __tableName: "meditations",
      id: "id",
      sortOrder: "sortOrder",
      createdAt: "createdAt",
    },
  };
});

// ─── Test setup ────────────────────────────────────────────────────────

beforeAll(() => {
  process.env.PRIVATE_OBJECT_DIR = "/test-bucket/.private";
  process.env.AUDIO_CACHE_DIR = "/tmp/needsupdate-test-cache";
  process.env.ELEVENLABS_API_KEY = "test-elevenlabs-key";
});

beforeEach(() => {
  audioRows.length = 0;
  meditations = [
    {
      id: "psalm-23",
      title: "Psalm 23",
      scripture: "Psalm 23:1",
      text: "The Lord is my shepherd; I shall not want.",
      category: "psalms",
      isFree: true,
      isPremium: false,
      isActive: true,
      sortOrder: 0,
      imageStorageKey: null,
    },
    {
      id: "romans-12-2",
      title: "Romans 12:2",
      scripture: "Romans 12:2",
      text: "Be not conformed to this world, but be transformed.",
      category: "epistles",
      isFree: false,
      isPremium: true,
      isActive: true,
      sortOrder: 1,
      imageStorageKey: null,
    },
  ];
  TEST_USER.customVoiceId = "voice-test-1";
  isPremiumStub = true;
});

afterEach(() => {
  vi.useRealTimers();
});

async function loadAppAndRequest() {
  const { default: app } = await import("../app");
  const supertest = (await import("supertest")).default;
  return supertest(app);
}

// ─── Tests ─────────────────────────────────────────────────────────────

describe("GET /api/meditations/needs-update (task-385)", () => {
  it("rejects unauthenticated requests", async () => {
    const req = await loadAppAndRequest();
    const res = await req.get("/api/meditations/needs-update");
    expect(res.status).toBe(401);
  });

  it("returns empty list for free users even if they have stale rows", async () => {
    isPremiumStub = false;
    // Seed a stale row that WOULD be returned for a premium user — the
    // free-user gate has to override that.
    audioRows.push({
      id: "row-stale",
      userId: TEST_USER.id,
      voiceId: TEST_USER.customVoiceId!,
      meditationId: "psalm-23",
      textHash: "stale-hash",
      renderVersion: 3,
      storageKey: "/objects/user-audio/old.mp3",
      mimeType: "audio/mpeg",
      sizeBytes: 11,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const req = await loadAppAndRequest();
    const res = await req
      .get("/api/meditations/needs-update")
      .set("Authorization", `Bearer ${TEST_TOKEN}`);

    expect(res.status).toBe(200);
    expect(res.body.meditations).toEqual([]);
  });

  it("returns empty list for premium users without a custom voice", async () => {
    TEST_USER.customVoiceId = null;
    audioRows.push({
      id: "row-orphan",
      userId: TEST_USER.id,
      voiceId: "voice-test-1",
      meditationId: "psalm-23",
      textHash: "stale-hash",
      renderVersion: 3,
      storageKey: "/objects/user-audio/orphan.mp3",
      mimeType: "audio/mpeg",
      sizeBytes: 11,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const req = await loadAppAndRequest();
    const res = await req
      .get("/api/meditations/needs-update")
      .set("Authorization", `Bearer ${TEST_TOKEN}`);

    expect(res.status).toBe(200);
    expect(res.body.meditations).toEqual([]);
  });

  it("flags every visible meditation when user has no rendered assets at all", async () => {
    // A premium voice user with zero asset rows (e.g. they just
    // recorded a voice for the first time, or admin just added a
    // brand-new meditation they haven't yet rendered) should see
    // every visible meditation in the needs-update list. The
    // banner's "Update now" CTA then routes through the bulk-
    // generate pipeline, which is the same code path that owns
    // the post-upgrade "render the missing N" flow — so the two
    // surfaces stay consistent.
    const req = await loadAppAndRequest();
    const res = await req
      .get("/api/meditations/needs-update")
      .set("Authorization", `Bearer ${TEST_TOKEN}`);

    expect(res.status).toBe(200);
    expect(res.body.meditations).toHaveLength(2);
    const ids = res.body.meditations.map((m: { id: string }) => m.id).sort();
    expect(ids).toEqual(["psalm-23", "romans-12-2"]);
  });

  it("returns empty list when every visible meditation has a current (textHash + renderVersion) row", async () => {
    audioRows.push(
      {
        id: "row-current-1",
        userId: TEST_USER.id,
        voiceId: TEST_USER.customVoiceId!,
        meditationId: "psalm-23",
        textHash: hashText(meditations[0].text),
        renderVersion: 3,
        storageKey: "/objects/user-audio/current1.mp3",
        mimeType: "audio/mpeg",
        sizeBytes: 11,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: "row-current-2",
        userId: TEST_USER.id,
        voiceId: TEST_USER.customVoiceId!,
        meditationId: "romans-12-2",
        textHash: hashText(meditations[1].text),
        renderVersion: 3,
        storageKey: "/objects/user-audio/current2.mp3",
        mimeType: "audio/mpeg",
        sizeBytes: 11,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    );

    const req = await loadAppAndRequest();
    const res = await req
      .get("/api/meditations/needs-update")
      .set("Authorization", `Bearer ${TEST_TOKEN}`);

    expect(res.status).toBe(200);
    expect(res.body.meditations).toEqual([]);
  });

  it("flags a meditation rendered against an older renderVersion even when textHash matches", async () => {
    // A renderVersion bump (audio pipeline upgrade) invalidates the
    // user's previously-rendered asset even though the meditation's
    // text is unchanged. The banner has to surface this case so the
    // "Update now" CTA can refresh the user's library against the
    // current pipeline.
    audioRows.push({
      id: "row-old-version",
      userId: TEST_USER.id,
      voiceId: TEST_USER.customVoiceId!,
      meditationId: "psalm-23",
      textHash: hashText(meditations[0].text),
      renderVersion: 1, // older than the current AUDIO_RENDER_VERSION (3)
      storageKey: "/objects/user-audio/v1.mp3",
      mimeType: "audio/mpeg",
      sizeBytes: 11,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const req = await loadAppAndRequest();
    const res = await req
      .get("/api/meditations/needs-update")
      .set("Authorization", `Bearer ${TEST_TOKEN}`);

    expect(res.status).toBe(200);
    const ids = res.body.meditations.map((m: { id: string }) => m.id);
    expect(ids).toContain("psalm-23");
  });

  it("flags a brand-new meditation (no row for it) while leaving up-to-date rows alone", async () => {
    // The user has rendered Psalm 23 against the current text+version.
    // Admin just added a third meditation. Even though this user has
    // never rendered the new one, the route must surface it so the
    // banner count + "Update now" CTA picks it up.
    audioRows.push({
      id: "row-current",
      userId: TEST_USER.id,
      voiceId: TEST_USER.customVoiceId!,
      meditationId: "psalm-23",
      textHash: hashText(meditations[0].text),
      renderVersion: 3,
      storageKey: "/objects/user-audio/current.mp3",
      mimeType: "audio/mpeg",
      sizeBytes: 11,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    meditations.push({
      id: "fresh-meditation",
      title: "Fresh Meditation",
      scripture: "John 3:16",
      text: "For God so loved the world.",
      category: "gospels",
      isFree: false,
      isPremium: true,
      isActive: true,
      sortOrder: 2,
      imageStorageKey: null,
    });

    const req = await loadAppAndRequest();
    const res = await req
      .get("/api/meditations/needs-update")
      .set("Authorization", `Bearer ${TEST_TOKEN}`);

    expect(res.status).toBe(200);
    const ids = res.body.meditations.map((m: { id: string }) => m.id).sort();
    // Romans was never rendered → flagged. Fresh meditation was just
    // added → flagged. Psalm 23 is current → not flagged.
    expect(ids).toEqual(["fresh-meditation", "romans-12-2"]);
  });

  it("flags a meditation whose text was edited after the user rendered it", async () => {
    // User rendered BOTH meditations against the OLD Psalm 23 text and
    // the current Romans 12 text. Admin then edited Psalm 23 — so the
    // stored Psalm 23 hash no longer matches the current hash, while
    // Romans 12 stays current.
    audioRows.push(
      {
        id: "row-stale",
        userId: TEST_USER.id,
        voiceId: TEST_USER.customVoiceId!,
        meditationId: "psalm-23",
        textHash: hashText("OLD psalm 23 text"),
        renderVersion: 3,
        storageKey: "/objects/user-audio/old.mp3",
        mimeType: "audio/mpeg",
        sizeBytes: 11,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: "row-current-romans",
        userId: TEST_USER.id,
        voiceId: TEST_USER.customVoiceId!,
        meditationId: "romans-12-2",
        textHash: hashText(meditations[1].text),
        renderVersion: 3,
        storageKey: "/objects/user-audio/romans-current.mp3",
        mimeType: "audio/mpeg",
        sizeBytes: 11,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    );

    const req = await loadAppAndRequest();
    const res = await req
      .get("/api/meditations/needs-update")
      .set("Authorization", `Bearer ${TEST_TOKEN}`);

    expect(res.status).toBe(200);
    expect(res.body.meditations).toHaveLength(1);
    expect(res.body.meditations[0]).toEqual({
      id: "psalm-23",
      title: "Psalm 23",
    });
  });

  it("does NOT flag a meditation that has BOTH a stale and a current row (any current match clears it)", async () => {
    // The user re-rendered Psalm 23 after the admin edit, leaving the
    // old row in place; both Psalm 23 and Romans 12 also have rows at
    // the current text+version. Even though a stale Psalm 23 row
    // exists, the presence of a current row clears the flag — the
    // banner stays empty.
    audioRows.push(
      {
        id: "row-stale",
        userId: TEST_USER.id,
        voiceId: TEST_USER.customVoiceId!,
        meditationId: "psalm-23",
        textHash: hashText("OLD psalm 23 text"),
        renderVersion: 3,
        storageKey: "/objects/user-audio/old.mp3",
        mimeType: "audio/mpeg",
        sizeBytes: 11,
        createdAt: new Date(Date.now() - 10000),
        updatedAt: new Date(Date.now() - 10000),
      },
      {
        id: "row-current",
        userId: TEST_USER.id,
        voiceId: TEST_USER.customVoiceId!,
        meditationId: "psalm-23",
        textHash: hashText(meditations[0].text),
        renderVersion: 3,
        storageKey: "/objects/user-audio/current.mp3",
        mimeType: "audio/mpeg",
        sizeBytes: 11,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: "row-romans-current",
        userId: TEST_USER.id,
        voiceId: TEST_USER.customVoiceId!,
        meditationId: "romans-12-2",
        textHash: hashText(meditations[1].text),
        renderVersion: 3,
        storageKey: "/objects/user-audio/romans.mp3",
        mimeType: "audio/mpeg",
        sizeBytes: 11,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    );

    const req = await loadAppAndRequest();
    const res = await req
      .get("/api/meditations/needs-update")
      .set("Authorization", `Bearer ${TEST_TOKEN}`);

    expect(res.status).toBe(200);
    expect(res.body.meditations).toEqual([]);
  });

  it("ignores rows recorded under a previous voice id (treated as never-rendered against the current voice)", async () => {
    // The user re-recorded their voice ("voice-new-1"). Their old
    // voice's rows must NOT count toward "current" for the new voice
    // — every visible meditation is effectively unrendered for the
    // current voice, so all of them appear in the needs-update list.
    TEST_USER.customVoiceId = "voice-new-1";
    audioRows.push({
      id: "row-old-voice",
      userId: TEST_USER.id,
      voiceId: "voice-test-1", // previous voice
      meditationId: "psalm-23",
      textHash: hashText(meditations[0].text),
      renderVersion: 3,
      storageKey: "/objects/user-audio/old-voice.mp3",
      mimeType: "audio/mpeg",
      sizeBytes: 11,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const req = await loadAppAndRequest();
    const res = await req
      .get("/api/meditations/needs-update")
      .set("Authorization", `Bearer ${TEST_TOKEN}`);

    expect(res.status).toBe(200);
    const ids = res.body.meditations.map((m: { id: string }) => m.id).sort();
    expect(ids).toEqual(["psalm-23", "romans-12-2"]);
  });

  it("flags multiple stale meditations together when several have been edited", async () => {
    audioRows.push(
      {
        id: "row-stale-1",
        userId: TEST_USER.id,
        voiceId: TEST_USER.customVoiceId!,
        meditationId: "psalm-23",
        textHash: hashText("OLD psalm 23 text"),
        renderVersion: 3,
        storageKey: "/objects/user-audio/old1.mp3",
        mimeType: "audio/mpeg",
        sizeBytes: 11,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: "row-stale-2",
        userId: TEST_USER.id,
        voiceId: TEST_USER.customVoiceId!,
        meditationId: "romans-12-2",
        textHash: hashText("OLD romans 12 text"),
        renderVersion: 3,
        storageKey: "/objects/user-audio/old2.mp3",
        mimeType: "audio/mpeg",
        sizeBytes: 11,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    );

    const req = await loadAppAndRequest();
    const res = await req
      .get("/api/meditations/needs-update")
      .set("Authorization", `Bearer ${TEST_TOKEN}`);

    expect(res.status).toBe(200);
    expect(res.body.meditations).toHaveLength(2);
    const ids = res.body.meditations.map((m: { id: string }) => m.id).sort();
    expect(ids).toEqual(["psalm-23", "romans-12-2"]);
  });
});
