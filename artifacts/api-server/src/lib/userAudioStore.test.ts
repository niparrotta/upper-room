import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ─── Module mocks ──────────────────────────────────────────────────────
//
// `userAudioStore.ts` constructs the GCS client at module-load and goes
// straight through Drizzle for the asset row. Both must be mocked before
// the SUT is imported so we exercise the persist/list/download contract
// without touching real cloud infrastructure or a Postgres instance.

const mockSave = vi.fn(async () => undefined);
const mockExists = vi.fn(async () => [true]);
const mockDownload = vi.fn(async () => [Buffer.from("audio-bytes")]);
const mockDelete = vi.fn(async () => undefined);

const mockFile = vi.fn(() => ({
  save: mockSave,
  exists: mockExists,
  download: mockDownload,
  delete: mockDelete,
}));
const mockBucket = vi.fn(() => ({ file: mockFile }));

vi.mock("@google-cloud/storage", () => ({
  Storage: class {
    bucket = mockBucket;
  },
}));

// In-memory stand-in for the user_audio_assets table. Keyed by the
// composite uniqueness tuple the real DB enforces. Behaves the way the
// actual upsert/select calls do — onConflictDoUpdate replaces the row,
// select+where filters reduce by tuple match, etc.
type Row = {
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
const tableRows: Row[] = [];

function findRow(args: {
  userId: string;
  voiceId: string;
  meditationId: string;
  textHash: string;
  renderVersion: number;
}): Row | undefined {
  return tableRows.find(
    (r) =>
      r.userId === args.userId &&
      r.voiceId === args.voiceId &&
      r.meditationId === args.meditationId &&
      r.textHash === args.textHash &&
      r.renderVersion === args.renderVersion,
  );
}

vi.mock("@workspace/db", () => {
  const dbStub = {
    select: () => ({
      from: () => ({
        where: (predicate: { userId?: string; tuple?: Row }) => ({
          limit: async (_n: number) => {
            if (predicate.tuple) {
              const r = findRow(predicate.tuple);
              return r ? [r] : [];
            }
            return [];
          },
          orderBy: async (_o: unknown) => {
            if (predicate.userId) {
              return tableRows
                .filter((r) => r.userId === predicate.userId)
                .sort(
                  (a, b) =>
                    b.createdAt.getTime() - a.createdAt.getTime(),
                );
            }
            return [];
          },
        }),
      }),
    }),
    insert: () => ({
      values: (vals: Omit<Row, "id" | "createdAt" | "updatedAt">) => ({
        onConflictDoUpdate: (_cfg: unknown) => ({
          returning: async () => {
            const existing = findRow(vals);
            if (existing) {
              existing.storageKey = vals.storageKey;
              existing.mimeType = vals.mimeType;
              existing.sizeBytes = vals.sizeBytes;
              existing.updatedAt = new Date();
              return [existing];
            }
            const row: Row = {
              id: `row-${tableRows.length + 1}`,
              ...vals,
              createdAt: new Date(),
              updatedAt: new Date(),
            };
            tableRows.push(row);
            return [row];
          },
        }),
      }),
    }),
    delete: () => ({
      where: (predicate: { userId: string }) => ({
        returning: async () => {
          const before = tableRows.length;
          for (let i = tableRows.length - 1; i >= 0; i--) {
            if (tableRows[i].userId === predicate.userId) {
              tableRows.splice(i, 1);
            }
          }
          return Array.from({ length: before - tableRows.length }, (_, i) => ({
            id: `deleted-${i}`,
          }));
        },
      }),
    }),
  };

  // Build predicate objects so the SUT's drizzle calls can be inspected.
  // The SUT composes them via and(eq(...), eq(...), ...). We don't care
  // what the and/eq helpers actually return — only that the where()
  // callback above receives something we can pattern-match on.
  return {
    db: dbStub,
    userAudioAssetsTable: {
      userId: "userId",
      voiceId: "voiceId",
      meditationId: "meditationId",
      textHash: "textHash",
      renderVersion: "renderVersion",
      createdAt: "createdAt",
    },
  };
});

// drizzle-orm helpers — the SUT calls and(eq(col, val), …). We rebuild
// the lookup tuple the same way the real query plan would, so the
// mocked db's `where()` receives a usable shape.
vi.mock("drizzle-orm", () => {
  return {
    and: (...preds: Array<Record<string, unknown>>) => {
      // Merge { col: val } shards into either a `tuple` or a `userId`
      // shape depending on which columns were referenced.
      const merged: Record<string, unknown> = {};
      for (const p of preds) Object.assign(merged, p);
      if (merged.userId && merged.voiceId && merged.meditationId) {
        return {
          tuple: {
            userId: merged.userId,
            voiceId: merged.voiceId,
            meditationId: merged.meditationId,
            textHash: merged.textHash,
            renderVersion: merged.renderVersion,
          },
        };
      }
      return merged;
    },
    eq: (col: string, val: unknown) => ({ [col]: val }),
    desc: (col: string) => ({ desc: col }),
  };
});

beforeEach(() => {
  process.env.PRIVATE_OBJECT_DIR = "/test-bucket/.private";
  tableRows.length = 0;
  mockSave.mockReset().mockResolvedValue(undefined);
  mockExists.mockReset().mockResolvedValue([true]);
  mockDownload
    .mockReset()
    .mockResolvedValue([Buffer.from("audio-bytes")]);
  mockDelete.mockReset().mockResolvedValue(undefined);
  mockBucket.mockClear();
  mockFile.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

// Lazy-import after the mocks are wired so the SUT picks them up.
async function loadStore() {
  return await import("./userAudioStore");
}

describe("persistUserAudioAsset", () => {
  it("uploads bytes and inserts a row on first persist", async () => {
    const store = await loadStore();
    const row = await store.persistUserAudioAsset({
      userId: "user-1",
      voiceId: "voice-1",
      meditationId: "med-1",
      textHash: "hash-1",
      renderVersion: 3,
      bytes: Buffer.from("hello"),
    });
    expect(row).toBeTruthy();
    expect(row?.userId).toBe("user-1");
    expect(row?.storageKey.startsWith("/objects/user-audio/user-1/")).toBe(
      true,
    );
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(tableRows).toHaveLength(1);
  });

  it("is idempotent — a second persist with the same key returns the same row without re-uploading", async () => {
    const store = await loadStore();
    const args = {
      userId: "user-1",
      voiceId: "voice-1",
      meditationId: "med-1",
      textHash: "hash-1",
      renderVersion: 3,
      bytes: Buffer.from("hello"),
    };
    const first = await store.persistUserAudioAsset(args);
    const second = await store.persistUserAudioAsset(args);
    expect(second?.id).toBe(first?.id);
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(tableRows).toHaveLength(1);
  });

  it("returns null and does NOT insert a row if GCS upload fails", async () => {
    mockSave.mockRejectedValueOnce(new Error("gcs down"));
    const store = await loadStore();
    const row = await store.persistUserAudioAsset({
      userId: "user-1",
      voiceId: "voice-1",
      meditationId: "med-1",
      textHash: "hash-1",
      renderVersion: 3,
      bytes: Buffer.from("hello"),
    });
    expect(row).toBeNull();
    expect(tableRows).toHaveLength(0);
  });
});

describe("persistUserAudioAssetWithRetry", () => {
  it("recovers from a transient GCS failure within the attempt budget", async () => {
    mockSave
      .mockRejectedValueOnce(new Error("transient"))
      .mockRejectedValueOnce(new Error("transient"))
      .mockResolvedValueOnce(undefined);
    const store = await loadStore();
    const row = await store.persistUserAudioAssetWithRetry({
      userId: "user-1",
      voiceId: "voice-1",
      meditationId: "med-1",
      textHash: "hash-1",
      renderVersion: 3,
      bytes: Buffer.from("hello"),
      attempts: 3,
      baseDelayMs: 1,
    });
    expect(row).toBeTruthy();
    expect(mockSave).toHaveBeenCalledTimes(3);
    expect(tableRows).toHaveLength(1);
  });

  it("returns null after exhausting retries — caller must NOT advance the lock", async () => {
    mockSave.mockRejectedValue(new Error("gcs hard down"));
    const warn = vi.fn();
    const store = await loadStore();
    const row = await store.persistUserAudioAssetWithRetry({
      userId: "user-1",
      voiceId: "voice-1",
      meditationId: "med-1",
      textHash: "hash-1",
      renderVersion: 3,
      bytes: Buffer.from("hello"),
      attempts: 3,
      baseDelayMs: 1,
      log: { warn },
    });
    expect(row).toBeNull();
    expect(tableRows).toHaveLength(0);
    expect(mockSave).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalled();
  });
});

describe("list + download (rehydrate path)", () => {
  it("after persist, list returns the row and download streams the bytes", async () => {
    const store = await loadStore();
    const persisted = await store.persistUserAudioAsset({
      userId: "user-1",
      voiceId: "voice-1",
      meditationId: "med-1",
      textHash: "hash-1",
      renderVersion: 3,
      bytes: Buffer.from("payload"),
    });
    expect(persisted).toBeTruthy();

    const list = await store.listUserAudioAssets("user-1");
    expect(list).toHaveLength(1);
    expect(list[0].meditationId).toBe("med-1");

    const bytes = await store.downloadUserAudioAsset(list[0]);
    expect(bytes?.toString()).toBe("audio-bytes");
  });

  it("download returns null when the underlying GCS object is missing", async () => {
    mockExists.mockResolvedValueOnce([false]);
    const store = await loadStore();
    const bytes = await store.downloadUserAudioAsset({
      storageKey: "/objects/user-audio/user-1/voice-1/missing.mp3",
    });
    expect(bytes).toBeNull();
  });
});

describe("findUserAudioAsset (self-heal precondition)", () => {
  it("returns null when the user has no row for this exact tuple — the legacy state that triggers self-heal", async () => {
    const store = await loadStore();
    const found = await store.findUserAudioAsset({
      userId: "legacy-locked-user",
      voiceId: "voice-9",
      meditationId: "med-9",
      textHash: "hash-9",
      renderVersion: 3,
    });
    expect(found).toBeNull();
  });

  it("returns the row once a re-render has seeded it (self-heal completed)", async () => {
    const store = await loadStore();
    await store.persistUserAudioAsset({
      userId: "legacy-locked-user",
      voiceId: "voice-9",
      meditationId: "med-9",
      textHash: "hash-9",
      renderVersion: 3,
      bytes: Buffer.from("seed"),
    });
    const found = await store.findUserAudioAsset({
      userId: "legacy-locked-user",
      voiceId: "voice-9",
      meditationId: "med-9",
      textHash: "hash-9",
      renderVersion: 3,
    });
    expect(found).toBeTruthy();
    expect(found?.meditationId).toBe("med-9");
  });
});
