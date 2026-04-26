/**
 * HTTP-level coverage for the password-reset flow (Task #292).
 *
 * Mocks the Postgres layer, RevenueCat, the email helper, and the
 * userAudioStore / audioCache shims so the suite stays offline. The
 * focus is on the security-critical contract:
 *   • forgot-password always returns 200 (no enumeration)
 *   • reset-password rejects expired / used / unknown tokens
 *   • a successful reset invalidates ALL prior sessions and issues
 *     a fresh one
 *   • the 6+ char password rule is enforced
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ─── In-memory stand-ins for the DB tables touched by auth.ts ──────────
//
// `vi.mock` calls are hoisted above all other module-level code, so
// anything they reference must be created via `vi.hoisted` (which is
// also hoisted) rather than ordinary `const`s. We therefore stash the
// shared row arrays + the in-memory drizzle stub on a hoisted object
// and pull them back out for use in the test bodies below.

interface UserRow {
  id: string;
  email: string;
  name: string | null;
  passwordHash: string;
  customVoiceId: string | null;
  customVoiceName: string | null;
  chosenMeditationId: string | null;
  meditationGeneratedAt: Date | null;
  expoPushToken: string | null;
  pushTokenUpdatedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface ResetRow {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
}

interface SessionRow {
  token: string;
  userId: string;
  createdAt: Date;
}

type Pred =
  | { kind: "eq"; col: string; value: unknown }
  | { kind: "gt"; col: string; value: Date }
  | { kind: "isNull"; col: string }
  | { kind: "and"; parts: Pred[] };

const H = vi.hoisted(() => {
  const users: UserRow[] = [];
  const resets: ResetRow[] = [];
  const sessions: SessionRow[] = [];
  const sentEmails: {
    to: string;
    subject: string;
    text: string;
    html: string;
  }[] = [];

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
  });
  const sessionsTable = tagged("sessions", {
    token: 0,
    userId: 0,
  });
  const passwordResetsTable = tagged("password_resets", {
    id: 0,
    userId: 0,
    tokenHash: 0,
    expiresAt: 0,
    usedAt: 0,
    createdAt: 0,
  });

  function tableOf(t: unknown): string | null {
    const r = (t as { _table?: string }) || {};
    return r._table ?? null;
  }

  function rowsFor(table: string): unknown[] {
    if (table === "users") return users;
    if (table === "sessions") return sessions;
    if (table === "password_resets") return resets;
    return [];
  }

  function matches(
    row: Record<string, unknown>,
    pred: Pred | undefined,
  ): boolean {
    if (!pred) return true;
    if (pred.kind === "and") return pred.parts.every((p) => matches(row, p));
    if (pred.kind === "eq") return row[pred.col] === pred.value;
    if (pred.kind === "gt") {
      const v = row[pred.col] as Date | null | undefined;
      return v != null && v.getTime() > pred.value.getTime();
    }
    if (pred.kind === "isNull") return row[pred.col] == null;
    return false;
  }

  function uuid(): string {
    return "id-" + Math.random().toString(36).slice(2, 12);
  }

  const db = {
    select: () => ({
      from: (table: unknown) => {
        const tName = tableOf(table);
        const all = (): Record<string, unknown>[] =>
          (rowsFor(tName ?? "") as Record<string, unknown>[]).slice();
        return {
          where: (pred: Pred) => ({
            limit: async (_n: number) =>
              all().filter((r) => matches(r, pred)),
          }),
        };
      },
    }),
    insert: (table: unknown) => ({
      values: (vals: Record<string, unknown>) => {
        const tName = tableOf(table);
        const now = new Date();
        const arr = rowsFor(tName ?? "") as Record<string, unknown>[];
        let row: Record<string, unknown>;
        if (tName === "password_resets") {
          row = {
            id: uuid(),
            userId: vals.userId,
            tokenHash: vals.tokenHash,
            expiresAt: vals.expiresAt,
            usedAt: null,
            createdAt: now,
          };
        } else if (tName === "sessions") {
          row = {
            token: vals.token,
            userId: vals.userId,
            createdAt: now,
          };
        } else {
          row = { ...vals, id: uuid(), createdAt: now, updatedAt: now };
        }
        arr.push(row);
        const promise = Promise.resolve(undefined);
        return Object.assign(promise, {
          returning: async () => [row],
        });
      },
    }),
    update: (table: unknown) => ({
      set: (patch: Record<string, unknown>) => {
        const tName = tableOf(table);
        const arr = rowsFor(tName ?? "") as Record<string, unknown>[];
        const apply = (pred: Pred | undefined) => {
          const matched = arr.filter((r) => matches(r, pred));
          for (const r of matched) Object.assign(r, patch);
          return matched;
        };
        return {
          where: (pred: Pred) => {
            const matched = apply(pred);
            const promise: Promise<unknown> = Promise.resolve(undefined);
            return Object.assign(promise, {
              returning: async () => matched.slice(),
            });
          },
        };
      },
    }),
    delete: (table: unknown) => ({
      where: (pred: Pred) => {
        const tName = tableOf(table);
        const arr = rowsFor(tName ?? "") as Record<string, unknown>[];
        for (let i = arr.length - 1; i >= 0; i--) {
          if (matches(arr[i] as Record<string, unknown>, pred)) {
            arr.splice(i, 1);
          }
        }
        return Promise.resolve(undefined);
      },
    }),
  };

  return {
    users,
    resets,
    sessions,
    sentEmails,
    db,
    usersTable,
    sessionsTable,
    passwordResetsTable,
    uuid,
  };
});

vi.mock("drizzle-orm", () => ({
  eq: (col: { _name: string }, value: unknown): Pred => ({
    kind: "eq",
    col: col._name,
    value,
  }),
  gt: (col: { _name: string }, value: Date): Pred => ({
    kind: "gt",
    col: col._name,
    value,
  }),
  isNull: (col: { _name: string }): Pred => ({
    kind: "isNull",
    col: col._name,
  }),
  and: (...parts: Pred[]): Pred => ({ kind: "and", parts }),
}));

vi.mock("@workspace/db", () => ({
  db: H.db,
  usersTable: H.usersTable,
  sessionsTable: H.sessionsTable,
  passwordResetsTable: H.passwordResetsTable,
}));

vi.mock("../lib/access", () => ({
  getUserTier: vi.fn(async () => "free"),
  isUnlimitedEmail: vi.fn(() => false),
  isTestAccountEmail: vi.fn(() => false),
  TEST_ACCOUNT_EMAIL: "tester@romans122.app",
}));

vi.mock("../lib/audioCache", () => ({
  deleteUserAudioCache: vi.fn(() => 0),
}));

vi.mock("../lib/userAudioStore", () => ({
  deleteAllUserAudioAssets: vi.fn(async () => 0),
}));

vi.mock("../lib/email", () => ({
  sendEmail: vi.fn(async (_log: unknown, params: unknown) => {
    H.sentEmails.push(params as never);
    return { ok: true, delivered: true };
  }),
}));

const { users, resets, sessions, sentEmails, uuid } = H;

// ─── Now import the SUT and wire it into a real express app ────────────

import express from "express";
import request from "supertest";
import authRouter from "./auth";
import { hashResetToken } from "../lib/auth";

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    // Minimal req.log so the route's error logging doesn't blow up.
    (req as unknown as { log: Console }).log = console;
    next();
  });
  app.use("/api/auth", authRouter);
  return app;
}

function seedUser(over: Partial<UserRow> = {}): UserRow {
  const row: UserRow = {
    id: uuid(),
    email: "user@example.com",
    name: "Test User",
    passwordHash: "salt:00",
    customVoiceId: null,
    customVoiceName: null,
    chosenMeditationId: null,
    meditationGeneratedAt: null,
    expoPushToken: null,
    pushTokenUpdatedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  };
  users.push(row);
  return row;
}

function seedReset(over: Partial<ResetRow> & { userId: string }): {
  raw: string;
  row: ResetRow;
} {
  // Server requires `min(32)` raw token length — pad generously so the
  // randomly-generated string from `Math.random()` always clears that
  // bar regardless of how short the base36 representation comes out.
  const raw = (
    "raw-token-" + Math.random().toString(36).slice(2)
  ).padEnd(40, "x");
  const row: ResetRow = {
    id: uuid(),
    userId: over.userId,
    tokenHash: over.tokenHash ?? hashResetToken(raw),
    expiresAt: over.expiresAt ?? new Date(Date.now() + 60 * 60 * 1000),
    usedAt: over.usedAt ?? null,
    createdAt: over.createdAt ?? new Date(),
  };
  resets.push(row);
  return { raw, row };
}

function seedSession(userId: string, token = uuid()): SessionRow {
  const row: SessionRow = { token, userId, createdAt: new Date() };
  sessions.push(row);
  return row;
}

beforeEach(() => {
  users.length = 0;
  resets.length = 0;
  sessions.length = 0;
  sentEmails.length = 0;
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/auth/forgot-password", () => {
  it("returns 200 ok=true and emails the user when the address is registered", async () => {
    const u = seedUser({ email: "real@example.com" });
    const app = buildApp();

    const res = await request(app)
      .post("/api/auth/forgot-password")
      .send({ email: "real@example.com" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0]?.to).toBe("real@example.com");
    expect(sentEmails[0]?.text).toMatch(/romans-app:\/\/reset-password\?token=/);
    // Exactly one reset row issued.
    expect(resets.filter((r) => r.userId === u.id)).toHaveLength(1);
  });

  it("returns 200 ok=true and does NOT email when the address is unknown (no enumeration)", async () => {
    seedUser({ email: "real@example.com" });
    const app = buildApp();

    const res = await request(app)
      .post("/api/auth/forgot-password")
      .send({ email: "nobody@example.com" });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(sentEmails).toHaveLength(0);
    expect(resets).toHaveLength(0);
  });

  it("returns 200 even on malformed input (no validation leak)", async () => {
    const app = buildApp();
    const res = await request(app)
      .post("/api/auth/forgot-password")
      .send({ email: "not-an-email" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it("normalises email and is case-insensitive", async () => {
    seedUser({ email: "user@example.com" });
    const app = buildApp();
    const res = await request(app)
      .post("/api/auth/forgot-password")
      .send({ email: "  USER@Example.COM  " });
    expect(res.status).toBe(200);
    expect(sentEmails).toHaveLength(1);
  });

  it("invalidates prior unused reset rows when issuing a new one", async () => {
    const u = seedUser();
    seedReset({
      userId: u.id,
      // Pre-existing row is older than the throttle window so the new
      // request is not blocked by the throttle, but should still be
      // invalidated by the issuance step.
      createdAt: new Date(Date.now() - 5 * 60 * 1000),
    });
    const app = buildApp();
    const res = await request(app)
      .post("/api/auth/forgot-password")
      .send({ email: u.email });
    expect(res.status).toBe(200);
    const rows = resets.filter((r) => r.userId === u.id);
    expect(rows).toHaveLength(2);
    // The original row is now marked used; the new one is unused.
    expect(rows.filter((r) => r.usedAt == null)).toHaveLength(1);
  });

  it("throttles repeated requests within the 60s window", async () => {
    const u = seedUser();
    // Pre-existing fresh, unused reset row.
    seedReset({
      userId: u.id,
      createdAt: new Date(Date.now() - 5_000),
    });
    const app = buildApp();
    const res = await request(app)
      .post("/api/auth/forgot-password")
      .send({ email: u.email });
    expect(res.status).toBe(200);
    expect(sentEmails).toHaveLength(0);
    // No new reset row issued.
    expect(resets.filter((r) => r.userId === u.id)).toHaveLength(1);
  });
});

describe("POST /api/auth/reset-password", () => {
  it("rejects an unknown token", async () => {
    const app = buildApp();
    const res = await request(app)
      .post("/api/auth/reset-password")
      .send({ token: "x".repeat(64), password: "newpassword" });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_token");
  });

  it("rejects an expired token", async () => {
    const u = seedUser();
    const { raw } = seedReset({
      userId: u.id,
      expiresAt: new Date(Date.now() - 1000),
    });
    const app = buildApp();
    const res = await request(app)
      .post("/api/auth/reset-password")
      .send({ token: raw, password: "newpassword" });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_token");
    expect(res.body.message).toMatch(/expired/i);
  });

  it("rejects an already-used token", async () => {
    const u = seedUser();
    const { raw } = seedReset({
      userId: u.id,
      usedAt: new Date(),
    });
    const app = buildApp();
    const res = await request(app)
      .post("/api/auth/reset-password")
      .send({ token: raw, password: "newpassword" });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_token");
    expect(res.body.message).toMatch(/already been used/i);
  });

  it("enforces the 6+ char password rule", async () => {
    const u = seedUser();
    const { raw } = seedReset({ userId: u.id });
    const app = buildApp();
    const res = await request(app)
      .post("/api/auth/reset-password")
      .send({ token: raw, password: "short" });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("validation_failed");
  });

  it("on success: updates passwordHash, marks token used, kills prior sessions, issues a fresh one", async () => {
    const u = seedUser({ passwordHash: "old:hash" });
    const { raw, row: resetRow } = seedReset({ userId: u.id });
    const oldSessionA = seedSession(u.id, "old-token-a");
    const oldSessionB = seedSession(u.id, "old-token-b");
    // Another user's session must NOT be touched by the reset.
    const other = seedUser({ email: "other@example.com" });
    seedSession(other.id, "other-keep");

    const app = buildApp();
    const res = await request(app)
      .post("/api/auth/reset-password")
      .send({ token: raw, password: "brand-new-password" });

    expect(res.status).toBe(200);
    expect(typeof res.body.token).toBe("string");
    expect(res.body.token).not.toBe(oldSessionA.token);
    expect(res.body.token).not.toBe(oldSessionB.token);
    expect(res.body.user?.email).toBe(u.email);

    // Password hash actually changed.
    const updated = users.find((x) => x.id === u.id)!;
    expect(updated.passwordHash).not.toBe("old:hash");

    // Reset row is now used.
    const usedRow = resets.find((r) => r.id === resetRow.id)!;
    expect(usedRow.usedAt).toBeInstanceOf(Date);

    // All of THIS user's prior sessions are gone; the freshly-minted
    // session is the only one belonging to them.
    const userSessions = sessions.filter((s) => s.userId === u.id);
    expect(userSessions).toHaveLength(1);
    expect(userSessions[0]?.token).toBe(res.body.token);

    // The other user's session is untouched.
    expect(sessions.find((s) => s.token === "other-keep")).toBeDefined();
  });

  it("rejects token reuse on a second reset attempt", async () => {
    const u = seedUser();
    const { raw } = seedReset({ userId: u.id });
    const app = buildApp();

    const ok = await request(app)
      .post("/api/auth/reset-password")
      .send({ token: raw, password: "first-password" });
    expect(ok.status).toBe(200);

    const replay = await request(app)
      .post("/api/auth/reset-password")
      .send({ token: raw, password: "second-password" });
    expect(replay.status).toBe(400);
    expect(replay.body.error).toBe("invalid_token");
  });
});
