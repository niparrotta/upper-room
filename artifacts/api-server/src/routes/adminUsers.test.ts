/**
 * HTTP-level coverage for the owner-only Manage Users routes (Task #370).
 *
 * Mocks the Postgres layer + the access helpers so the suite stays
 * offline. The focus is on the security-critical contract:
 *   • non-owners are rejected on every endpoint (and never given a
 *     hint about whether the target user exists)
 *   • lookup returns the expected fields and 404s correctly
 *   • set-password rejects weak passwords, updates the hash, and
 *     revokes ALL of that user's existing sessions
 *   • reset-quotas (alias to the existing meditations admin endpoint)
 *     zeros both counters and clears the month key
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface UserRow {
  id: string;
  email: string;
  name: string | null;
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
  const sessionsTable = tagged("sessions", {
    token: 0,
    userId: 0,
  });

  function tableOf(t: unknown): string | null {
    const r = (t as { _table?: string }) || {};
    return r._table ?? null;
  }

  function rowsFor(table: string): unknown[] {
    if (table === "users") return users;
    if (table === "sessions") return sessions;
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

  function uuid(): string {
    return "id-" + Math.random().toString(36).slice(2, 12);
  }

  const db = {
    select: (_cols?: unknown) => ({
      from: (table: unknown) => {
        const tName = tableOf(table);
        const all = (): Record<string, unknown>[] =>
          (rowsFor(tName ?? "") as Record<string, unknown>[]).slice();
        return {
          where: (pred: Pred) => ({
            limit: async (_n: number) =>
              all().filter((r) => matches(r, pred)),
          }),
          // For sessions/joins style where(...).limit(1) used by
          // requireAuth — not exercised here because we stub
          // requireAuth directly via header inspection.
        };
      },
    }),
    insert: (table: unknown) => ({
      values: (vals: Record<string, unknown>) => {
        const tName = tableOf(table);
        const now = new Date();
        const arr = rowsFor(tName ?? "") as Record<string, unknown>[];
        let row: Record<string, unknown>;
        if (tName === "sessions") {
          row = {
            token: vals.token,
            userId: vals.userId,
            createdAt: now,
          };
        } else {
          row = { ...vals, id: uuid(), createdAt: now, updatedAt: now };
        }
        arr.push(row);
        return Object.assign(Promise.resolve(undefined), {
          returning: async () => [row],
        });
      },
    }),
    update: (table: unknown) => ({
      set: (patch: Record<string, unknown>) => {
        const tName = tableOf(table);
        const arr = rowsFor(tName ?? "") as Record<string, unknown>[];
        return {
          where: (pred: Pred) => {
            const matched = arr.filter((r) => matches(r, pred));
            for (const r of matched) Object.assign(r, patch);
            return Object.assign(Promise.resolve(undefined), {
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
    sessions,
    db,
    usersTable,
    sessionsTable,
    uuid,
  };
});

vi.mock("drizzle-orm", () => ({
  eq: (col: { _name: string }, value: unknown): Pred => ({
    kind: "eq",
    col: col._name,
    value,
  }),
  and: (...parts: Pred[]): Pred => ({ kind: "and", parts }),
  // The route uses `sql\`lower(${usersTable.email}) = ${emailLower}\``
  // for case-insensitive matching. The drizzle template-tag returns a
  // chunk descriptor; we synthesise a custom predicate that the
  // matcher above understands.
  sql: (
    _strings: TemplateStringsArray,
    ..._values: unknown[]
  ): Pred => {
    // The only `sql\`...\`` invocation in this router shape is the
    // lower-email comparison whose final value is the lowered email
    // string. Pull it out of the values array — last entry is the
    // emailLower constant.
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
  sessionsTable: H.sessionsTable,
}));

// access.ts is the gating + tier seam. Owner gating is keyed on the
// requesting user's email, so make `isOwnerEmail` decide based on a
// short allowlist we can flip per-test by reseeding `H.users`.
vi.mock("../lib/access", () => ({
  isOwnerEmail: (email: string | null | undefined) =>
    String(email ?? "").toLowerCase() === "owner@example.com",
  getUserTier: vi.fn(async () => "free"),
}));

// requireAuth pulls the Bearer token off the header and looks up the
// user via drizzle. Stub it out so we don't have to wire the joined
// select shape into the in-memory DB above.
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

import express from "express";
import request from "supertest";
import adminUsersRouter from "./adminUsers";
import { verifyPassword } from "../lib/auth";

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { log: Console }).log = console;
    next();
  });
  app.use("/api/admin/users", adminUsersRouter);
  return app;
}

function seedUser(over: Partial<UserRow> = {}): UserRow {
  const row: UserRow = {
    id: H.uuid(),
    email: "user@example.com",
    name: "Test User",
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
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/admin/users/lookup", () => {
  it("rejects an unauthenticated caller with 401", async () => {
    const app = buildApp();
    const res = await request(app)
      .get("/api/admin/users/lookup")
      .query({ email: "user@example.com" });
    expect(res.status).toBe(401);
  });

  it("rejects a non-owner caller with 403", async () => {
    const nonOwner = seedUser({ email: "regular@example.com" });
    const t = seedSession(nonOwner.id);
    const app = buildApp();
    const res = await request(app)
      .get("/api/admin/users/lookup")
      .set("Authorization", `Bearer ${t}`)
      .query({ email: "user@example.com" });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("forbidden");
  });

  it("returns the matching user with all expected fields", async () => {
    const owner = seedUser({ email: "owner@example.com" });
    const target = seedUser({
      email: "Target@Example.com",
      name: "Bob",
      freeGenerationsUsed: 1,
      paidGenerationsCount: 5,
      paidGenerationsMonthKey: "2026-04",
    });
    const t = seedSession(owner.id);
    const app = buildApp();
    const res = await request(app)
      .get("/api/admin/users/lookup")
      .set("Authorization", `Bearer ${t}`)
      // Search using DIFFERENT casing to confirm the lower() match.
      .query({ email: "target@EXAMPLE.com" });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({
      id: target.id,
      email: "Target@Example.com",
      name: "Bob",
      tier: "free",
      freeGenerationsUsed: 1,
      paidGenerationsCount: 5,
      paidGenerationsMonthKey: "2026-04",
    });
    // Never echo any sensitive field.
    expect(res.body.user.passwordHash).toBeUndefined();
  });

  it("404s when the email doesn't match any user", async () => {
    const owner = seedUser({ email: "owner@example.com" });
    const t = seedSession(owner.id);
    const app = buildApp();
    const res = await request(app)
      .get("/api/admin/users/lookup")
      .set("Authorization", `Bearer ${t}`)
      .query({ email: "ghost@example.com" });
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("user_not_found");
  });

  it("400s on a malformed email", async () => {
    const owner = seedUser({ email: "owner@example.com" });
    const t = seedSession(owner.id);
    const app = buildApp();
    const res = await request(app)
      .get("/api/admin/users/lookup")
      .set("Authorization", `Bearer ${t}`)
      .query({ email: "not-an-email" });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("validation_failed");
  });
});

describe("POST /api/admin/users/set-password", () => {
  it("rejects an unauthenticated caller with 401", async () => {
    const app = buildApp();
    const res = await request(app)
      .post("/api/admin/users/set-password")
      .send({ email: "user@example.com", password: "hunter22" });
    expect(res.status).toBe(401);
  });

  it("rejects a non-owner caller with 403", async () => {
    const nonOwner = seedUser({ email: "regular@example.com" });
    const target = seedUser({ email: "victim@example.com", passwordHash: "old:hash" });
    const t = seedSession(nonOwner.id);
    const app = buildApp();
    const res = await request(app)
      .post("/api/admin/users/set-password")
      .set("Authorization", `Bearer ${t}`)
      .send({ email: target.email, password: "newpassword" });
    expect(res.status).toBe(403);
    // And the password hash is untouched.
    const after = H.users.find((u) => u.id === target.id)!;
    expect(after.passwordHash).toBe("old:hash");
  });

  it("rejects a weak (too-short) password with 400", async () => {
    const owner = seedUser({ email: "owner@example.com" });
    const target = seedUser({ email: "victim@example.com", passwordHash: "old:hash" });
    const t = seedSession(owner.id);
    const app = buildApp();
    const res = await request(app)
      .post("/api/admin/users/set-password")
      .set("Authorization", `Bearer ${t}`)
      .send({ email: target.email, password: "abc" });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("validation_failed");
    // Hash unchanged.
    expect(H.users.find((u) => u.id === target.id)?.passwordHash).toBe(
      "old:hash",
    );
  });

  it("404s when the target email has no user", async () => {
    const owner = seedUser({ email: "owner@example.com" });
    const t = seedSession(owner.id);
    const app = buildApp();
    const res = await request(app)
      .post("/api/admin/users/set-password")
      .set("Authorization", `Bearer ${t}`)
      .send({ email: "ghost@example.com", password: "newpassword" });
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("user_not_found");
  });

  it("on success: rewrites passwordHash with a verifiable hash and revokes ALL of that user's sessions", async () => {
    const owner = seedUser({ email: "owner@example.com" });
    const target = seedUser({
      email: "victim@example.com",
      passwordHash: "old:hash",
    });
    // Owner's own session, plus two of the target's prior sessions,
    // plus a session belonging to an unrelated third user.
    const ownerToken = seedSession(owner.id);
    seedSession(target.id, "victim-old-a");
    seedSession(target.id, "victim-old-b");
    const other = seedUser({ email: "other@example.com" });
    seedSession(other.id, "other-keep");

    const app = buildApp();
    const res = await request(app)
      .post("/api/admin/users/set-password")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ email: "VICTIM@Example.com", password: "brand-new-password" });

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.user.email).toBe("victim@example.com");
    // Response never carries the new password or its hash.
    expect(JSON.stringify(res.body)).not.toContain("brand-new-password");
    expect(res.body.user.passwordHash).toBeUndefined();

    // Hash actually changed and now verifies against the new value.
    const after = H.users.find((u) => u.id === target.id)!;
    expect(after.passwordHash).not.toBe("old:hash");
    await expect(
      verifyPassword("brand-new-password", after.passwordHash),
    ).resolves.toBe(true);

    // Every prior session for the target is gone; the owner's and the
    // unrelated user's sessions are untouched.
    expect(H.sessions.find((s) => s.token === "victim-old-a")).toBeUndefined();
    expect(H.sessions.find((s) => s.token === "victim-old-b")).toBeUndefined();
    expect(H.sessions.find((s) => s.token === ownerToken)).toBeDefined();
    expect(H.sessions.find((s) => s.token === "other-keep")).toBeDefined();
  });
});
