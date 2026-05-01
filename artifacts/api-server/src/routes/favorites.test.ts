/**
 * HTTP-level coverage for the server-backed favorites routes (Task #536).
 *
 * Mocks the Postgres + auth seam so the suite stays offline. The
 * contract this guards:
 *   • GET /api/favorites returns the signed-in user's ids, sorted.
 *   • PUT /api/favorites/:id is idempotent (no duplicate row on
 *     repeated calls) and only affects the calling user's bucket.
 *   • DELETE /api/favorites/:id is idempotent (returns ok even if
 *     the row never existed).
 *   • All three routes 401 without a valid bearer.
 *   • The :id param validation rejects empty / oversize / weird-char
 *     ids before any DB write.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface FavoriteRow {
  userId: string;
  meditationId: string;
  createdAt: Date;
}

interface UserRow {
  id: string;
  email: string;
}

const H = vi.hoisted(() => {
  const favorites: FavoriteRow[] = [];
  const users: UserRow[] = [];

  const userFavoritesTable = {
    _table: "user_favorites",
    userId: { col: "userId" },
    meditationId: { col: "meditationId" },
  } as const;

  // Tiny pseudo-Drizzle that understands just enough of the
  // queries the favorites router builds: a select+where+orderBy on
  // userId, an insert+onConflictDoNothing, and a delete+where on
  // (userId, meditationId).
  type Pred =
    | { kind: "eq"; col: string; value: unknown }
    | { kind: "and"; parts: Pred[] };

  function evalPred(row: FavoriteRow, pred: Pred): boolean {
    if (pred.kind === "eq") {
      const k = pred.col as keyof FavoriteRow;
      return row[k] === pred.value;
    }
    return pred.parts.every((p) => evalPred(row, p));
  }

  const db = {
    select: (_cols?: unknown) => ({
      from: (_table: unknown) => ({
        where: (pred: Pred) => ({
          orderBy: async (_o: unknown) => {
            return favorites
              .filter((r) => evalPred(r, pred))
              .sort((a, b) => a.meditationId.localeCompare(b.meditationId))
              .map((r) => ({ meditationId: r.meditationId }));
          },
        }),
      }),
    }),
    insert: (_table: unknown) => ({
      values: (vals: { userId: string; meditationId: string }) => ({
        onConflictDoNothing: async () => {
          const existing = favorites.find(
            (r) =>
              r.userId === vals.userId && r.meditationId === vals.meditationId,
          );
          if (!existing) {
            favorites.push({
              userId: vals.userId,
              meditationId: vals.meditationId,
              createdAt: new Date(),
            });
          }
        },
      }),
    }),
    delete: (_table: unknown) => ({
      where: async (pred: Pred) => {
        for (let i = favorites.length - 1; i >= 0; i -= 1) {
          if (evalPred(favorites[i]!, pred)) favorites.splice(i, 1);
        }
      },
    }),
  };

  return { favorites, users, userFavoritesTable, db };
});

vi.mock("drizzle-orm", () => ({
  eq: (col: { col: string }, value: unknown) => ({
    kind: "eq",
    col: col.col,
    value,
  }),
  and: (...parts: unknown[]) => ({ kind: "and", parts }),
  asc: (col: unknown) => ({ kind: "asc", col }),
}));

vi.mock("@workspace/db", () => ({
  db: H.db,
  userFavoritesTable: H.userFavoritesTable,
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
    const user = H.users.find((u) => u.id === m[1]);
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
import favoritesRouter from "./favorites";

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { log: Console }).log = console;
    next();
  });
  app.use("/favorites", favoritesRouter);
  return app;
}

beforeEach(() => {
  H.favorites.length = 0;
  H.users.length = 0;
  H.users.push({ id: "user-1", email: "one@example.com" });
  H.users.push({ id: "user-2", email: "two@example.com" });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("GET /favorites", () => {
  it("returns this user's favorited ids sorted alphabetically", async () => {
    H.favorites.push(
      { userId: "user-1", meditationId: "z-last", createdAt: new Date() },
      { userId: "user-1", meditationId: "a-first", createdAt: new Date() },
      { userId: "user-1", meditationId: "m-mid", createdAt: new Date() },
      // Other user's row should not leak.
      { userId: "user-2", meditationId: "other", createdAt: new Date() },
    );
    const app = buildApp();
    const res = await request(app)
      .get("/favorites")
      .set("Authorization", "Bearer user-1");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ favoriteIds: ["a-first", "m-mid", "z-last"] });
  });

  it("returns an empty list for users with no favorites", async () => {
    const app = buildApp();
    const res = await request(app)
      .get("/favorites")
      .set("Authorization", "Bearer user-1");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ favoriteIds: [] });
  });

  it("401s without a bearer", async () => {
    const app = buildApp();
    const res = await request(app).get("/favorites");
    expect(res.status).toBe(401);
  });
});

describe("PUT /favorites/:meditationId", () => {
  it("inserts a row and returns ok=true", async () => {
    const app = buildApp();
    const res = await request(app)
      .put("/favorites/romans-12-2")
      .set("Authorization", "Bearer user-1");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(H.favorites).toHaveLength(1);
    expect(H.favorites[0]).toMatchObject({
      userId: "user-1",
      meditationId: "romans-12-2",
    });
  });

  it("is idempotent (no duplicate row on repeat call)", async () => {
    const app = buildApp();
    await request(app)
      .put("/favorites/romans-12-2")
      .set("Authorization", "Bearer user-1");
    const res = await request(app)
      .put("/favorites/romans-12-2")
      .set("Authorization", "Bearer user-1");
    expect(res.status).toBe(200);
    expect(H.favorites).toHaveLength(1);
  });

  it("scopes the row to the calling user, not someone else", async () => {
    const app = buildApp();
    await request(app)
      .put("/favorites/m1")
      .set("Authorization", "Bearer user-1");
    await request(app)
      .put("/favorites/m1")
      .set("Authorization", "Bearer user-2");
    expect(H.favorites).toHaveLength(2);
    expect(H.favorites.map((r) => r.userId).sort()).toEqual([
      "user-1",
      "user-2",
    ]);
  });

  it("rejects ids with invalid characters before touching the db", async () => {
    const app = buildApp();
    const res = await request(app)
      .put("/favorites/" + encodeURIComponent("bad id with spaces"))
      .set("Authorization", "Bearer user-1");
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("validation_failed");
    expect(H.favorites).toHaveLength(0);
  });

  it("rejects oversize ids", async () => {
    const app = buildApp();
    const big = "a".repeat(200);
    const res = await request(app)
      .put(`/favorites/${big}`)
      .set("Authorization", "Bearer user-1");
    expect(res.status).toBe(400);
    expect(H.favorites).toHaveLength(0);
  });

  it("401s without a bearer", async () => {
    const app = buildApp();
    const res = await request(app).put("/favorites/romans-12-2");
    expect(res.status).toBe(401);
  });
});

describe("DELETE /favorites/:meditationId", () => {
  it("removes only this user's row and leaves others alone", async () => {
    H.favorites.push(
      { userId: "user-1", meditationId: "m1", createdAt: new Date() },
      { userId: "user-2", meditationId: "m1", createdAt: new Date() },
    );
    const app = buildApp();
    const res = await request(app)
      .delete("/favorites/m1")
      .set("Authorization", "Bearer user-1");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(H.favorites).toEqual([
      expect.objectContaining({ userId: "user-2", meditationId: "m1" }),
    ]);
  });

  it("is idempotent (returns ok even when the row never existed)", async () => {
    const app = buildApp();
    const res = await request(app)
      .delete("/favorites/never-favorited")
      .set("Authorization", "Bearer user-1");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it("401s without a bearer", async () => {
    const app = buildApp();
    const res = await request(app).delete("/favorites/m1");
    expect(res.status).toBe(401);
  });
});
