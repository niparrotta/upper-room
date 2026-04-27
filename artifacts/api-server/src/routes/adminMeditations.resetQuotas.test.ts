/**
 * Focused HTTP test for the existing
 * `/api/admin/meditations/reset-user-generations` endpoint, which the
 * Manage Users screen reuses as its "reset quotas" action (Task #370).
 *
 * The full adminMeditations router pulls in audio + image cloud
 * helpers we don't want to exercise in unit tests, so each of those
 * is replaced with a no-op stub. The Postgres seam is replaced with
 * an in-memory implementation that understands the only two query
 * shapes this endpoint hits: `update().set().where(sql\`lower(...)
 * = ...\`).returning(...)`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface UserRow {
  id: string;
  email: string;
  passwordHash: string;
  freeGenerationsUsed: number;
  paidGenerationsCount: number;
  paidGenerationsMonthKey: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface SessionRow {
  token: string;
  userId: string;
  createdAt: Date;
}

type Pred =
  | { kind: "eq"; col: string; value: unknown }
  | { kind: "sqlEqLowerEmail"; value: string }
  | { kind: "and"; parts: Pred[] };

const H = vi.hoisted(() => {
  const users: UserRow[] = [];
  const sessions: SessionRow[] = [];
  const meditations: Record<string, unknown>[] = [];

  function tagged<T extends Record<string, unknown>>(
    name: string,
    cols: T,
  ): T & { _table: string } {
    const out = { _table: name } as T & { _table: string };
    for (const k of Object.keys(cols)) {
      Object.defineProperty(out, k, {
        enumerable: true,
        value: { _name: k, _table: name },
      });
    }
    return out;
  }

  const usersTable = tagged("users", {
    id: 0,
    email: 0,
    name: 0,
    passwordHash: 0,
    freeGenerationsUsed: 0,
    paidGenerationsCount: 0,
    paidGenerationsMonthKey: 0,
  });
  const meditationsTable = tagged("meditations", {
    id: 0,
    title: 0,
    text: 0,
  });

  function tableOf(t: unknown): string | null {
    return ((t as { _table?: string }) ?? {})._table ?? null;
  }

  function rowsFor(table: string): Record<string, unknown>[] {
    if (table === "users") return users as unknown as Record<string, unknown>[];
    if (table === "meditations") return meditations;
    return [];
  }

  function matches(
    row: Record<string, unknown>,
    pred: Pred | undefined,
  ): boolean {
    if (!pred) return true;
    if (pred.kind === "and") return pred.parts.every((p) => matches(row, p));
    if (pred.kind === "eq") return row[pred.col] === pred.value;
    if (pred.kind === "sqlEqLowerEmail") {
      const email = row.email as string | undefined;
      return typeof email === "string" && email.toLowerCase() === pred.value;
    }
    return false;
  }

  function uuid() {
    return "id-" + Math.random().toString(36).slice(2, 12);
  }

  const db = {
    select: () => ({
      from: (table: unknown) => {
        const tName = tableOf(table) ?? "";
        const all = (): Record<string, unknown>[] => rowsFor(tName).slice();
        return {
          where: (pred: Pred) => ({
            limit: async (_n: number) =>
              all().filter((r) => matches(r, pred)),
          }),
        };
      },
    }),
    insert: () => ({
      values: () =>
        Object.assign(Promise.resolve(undefined), {
          returning: async () => [],
        }),
    }),
    update: (table: unknown) => ({
      set: (patch: Record<string, unknown>) => {
        const tName = tableOf(table) ?? "";
        const arr = rowsFor(tName);
        return {
          where: (pred: Pred) => {
            const matched = arr.filter((r) => matches(r, pred));
            for (const r of matched) Object.assign(r, patch);
            return Object.assign(Promise.resolve(undefined), {
              returning: async (_cols?: unknown) => matched.slice(),
            });
          },
        };
      },
    }),
    delete: () => ({
      where: () => Promise.resolve(undefined),
    }),
  };

  return { users, sessions, meditations, db, usersTable, meditationsTable, uuid };
});

vi.mock("drizzle-orm", () => ({
  eq: (col: { _name: string }, value: unknown): Pred => ({
    kind: "eq",
    col: col._name,
    value,
  }),
  and: (...parts: Pred[]): Pred => ({ kind: "and", parts }),
  sql: (
    _strings: TemplateStringsArray,
    ..._values: unknown[]
  ): Pred => {
    const last = _values[_values.length - 1];
    return {
      kind: "sqlEqLowerEmail",
      value: typeof last === "string" ? last : String(last),
    };
  },
}));

vi.mock("@workspace/db", () => ({
  db: H.db,
  usersTable: H.usersTable,
  meditationsTable: H.meditationsTable,
}));

vi.mock("../lib/access", () => ({
  isOwnerEmail: (email: string | null | undefined) =>
    String(email ?? "").toLowerCase() === "owner@example.com",
  getUserTier: vi.fn(async () => "free"),
}));

vi.mock("../middlewares/requireAuth", () => ({
  requireAuth: (
    req: { headers: Record<string, string>; user?: UserRow },
    res: { status: (n: number) => { json: (b: unknown) => void } },
    next: () => void,
  ) => {
    const auth = req.headers.authorization ?? "";
    const m = /^Bearer\s+(.+)$/i.exec(auth);
    if (!m) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    const token = m[1]!;
    const session = H.sessions.find((s) => s.token === token);
    if (!session) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    const user = H.users.find((u) => u.id === session.userId);
    if (!user) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    req.user = user;
    next();
  },
}));

// All the heavy media + cache modules the router imports — we never
// hit any of them on the reset-quotas path, so trivial stubs keep
// the import graph happy.
vi.mock("../lib/meditationStore", () => ({
  findMeditationById: vi.fn(),
  getAllMeditations: vi.fn(async () => []),
  invalidateMeditationCache: vi.fn(),
}));
vi.mock("../lib/defaultAudioStore", () => ({
  defaultAudioExists: vi.fn(async () => false),
  defaultAudioStorageKey: vi.fn(() => "key"),
  deleteAllDefaultAudioForMeditation: vi.fn(async () => undefined),
  deleteDefaultAudio: vi.fn(async () => undefined),
  uploadDefaultAudio: vi.fn(async () => undefined),
}));
vi.mock("../lib/meditationImageStore", () => ({
  ALLOWED_IMAGE_MIME_TYPES: ["image/png"],
  buildImageStorageKey: vi.fn(() => "key"),
  deleteImage: vi.fn(async () => undefined),
  imageExists: vi.fn(async () => false),
  uploadImageBytes: vi.fn(async () => undefined),
}));
vi.mock("./meditations", () => ({
  DEFAULT_VOICES: { female: "f", male: "m" },
  hashText: (s: string) => `h(${s})`,
  meditationVersion: vi.fn(() => 1),
  ttsWithBitrateFallback: vi.fn(async () => ({ buffer: Buffer.alloc(0) })),
}));

import express from "express";
import request from "supertest";
import adminMeditationsRouter from "./adminMeditations";

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { log: Console }).log = console;
    next();
  });
  app.use("/api/admin/meditations", adminMeditationsRouter);
  return app;
}

function seedUser(over: Partial<UserRow> = {}): UserRow {
  const row: UserRow = {
    id: H.uuid(),
    email: "user@example.com",
    passwordHash: "salt:00",
    freeGenerationsUsed: 0,
    paidGenerationsCount: 0,
    paidGenerationsMonthKey: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  };
  H.users.push(row);
  return row;
}

function seedSession(userId: string, token = H.uuid()): string {
  H.sessions.push({ token, userId, createdAt: new Date() });
  return token;
}

beforeEach(() => {
  H.users.length = 0;
  H.sessions.length = 0;
  H.meditations.length = 0;
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/admin/meditations/reset-user-generations", () => {
  it("rejects an unauthenticated caller with 401", async () => {
    const app = buildApp();
    const res = await request(app)
      .post("/api/admin/meditations/reset-user-generations")
      .send({ email: "user@example.com" });
    expect(res.status).toBe(401);
  });

  it("rejects a non-owner caller with 403", async () => {
    const nonOwner = seedUser({ email: "regular@example.com" });
    const target = seedUser({
      email: "victim@example.com",
      freeGenerationsUsed: 7,
      paidGenerationsCount: 3,
      paidGenerationsMonthKey: "2026-04",
    });
    const t = seedSession(nonOwner.id);
    const app = buildApp();
    const res = await request(app)
      .post("/api/admin/meditations/reset-user-generations")
      .set("Authorization", `Bearer ${t}`)
      .send({ email: target.email });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("forbidden");
    // Counters untouched.
    const after = H.users.find((u) => u.id === target.id)!;
    expect(after.freeGenerationsUsed).toBe(7);
    expect(after.paidGenerationsCount).toBe(3);
    expect(after.paidGenerationsMonthKey).toBe("2026-04");
  });

  it("zeros free + paid counters AND clears month key on success", async () => {
    const owner = seedUser({ email: "owner@example.com" });
    const target = seedUser({
      email: "Victim@Example.com",
      freeGenerationsUsed: 9,
      paidGenerationsCount: 12,
      paidGenerationsMonthKey: "2026-04",
    });
    const ownerToken = seedSession(owner.id);
    const app = buildApp();
    const res = await request(app)
      .post("/api/admin/meditations/reset-user-generations")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ email: "victim@EXAMPLE.com" }); // case-insensitive match

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.user).toMatchObject({
      id: target.id,
      email: "Victim@Example.com",
      freeGenerationsUsed: 0,
      paidGenerationsCount: 0,
      paidGenerationsMonthKey: null,
    });
    const after = H.users.find((u) => u.id === target.id)!;
    expect(after.freeGenerationsUsed).toBe(0);
    expect(after.paidGenerationsCount).toBe(0);
    expect(after.paidGenerationsMonthKey).toBeNull();
  });

  it("404s when the email doesn't match any user", async () => {
    const owner = seedUser({ email: "owner@example.com" });
    const t = seedSession(owner.id);
    const app = buildApp();
    const res = await request(app)
      .post("/api/admin/meditations/reset-user-generations")
      .set("Authorization", `Bearer ${t}`)
      .send({ email: "ghost@example.com" });
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("user_not_found");
  });
});
