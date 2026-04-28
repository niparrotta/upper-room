/**
 * HTTP-level coverage for the support intake + owner inbox routes
 * (Task #409).
 *
 * Mocks the Postgres + auth seam so the suite stays offline. The
 * security-critical contract this guards:
 *   • POST /api/support is open to anyone (no auth required) and
 *     stores one row carrying the form data + best-effort signed-in
 *     user id when a valid bearer is on the request.
 *   • Validation rejects empty messages and obviously invalid emails
 *     before any DB write.
 *   • GET /api/admin/support is owner-only and returns submissions
 *     newest-first.
 *   • Non-owners can never read the inbox.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface SupportRow {
  id: string;
  userId: string | null;
  name: string;
  replyEmail: string;
  message: string;
  appVersion: string;
  platform: string;
  createdAt: Date;
}

interface UserRow {
  id: string;
  email: string;
}

interface SentEmail {
  to: string;
  subject: string;
  html: string;
  text: string;
}

const H = vi.hoisted(() => {
  const requests: SupportRow[] = [];
  const users: UserRow[] = [];
  const sentEmails: Array<{
    to: string;
    subject: string;
    html: string;
    text: string;
  }> = [];
  // Lets individual tests force the email helper into a non-delivered
  // result without breaking the contract that submission still returns
  // 200. Reset in beforeEach.
  const emailBehavior: { mode: "ok" | "not_delivered" | "throw" } = {
    mode: "ok",
  };

  let nextId = 0;
  function uuid(): string {
    nextId += 1;
    return `support-${nextId}`;
  }

  const supportRequestsTable = { _table: "support_requests" } as const;

  const db = {
    insert: (_table: unknown) => ({
      values: (vals: {
        userId: string | null;
        name: string;
        replyEmail: string;
        message: string;
        appVersion: string;
        platform: string;
      }) => {
        const row: SupportRow = {
          id: uuid(),
          userId: vals.userId,
          name: vals.name,
          replyEmail: vals.replyEmail,
          message: vals.message,
          appVersion: vals.appVersion,
          platform: vals.platform,
          createdAt: new Date(Date.now() + requests.length),
        };
        requests.push(row);
        return Object.assign(Promise.resolve(undefined), {
          returning: async () => [row],
        });
      },
    }),
    select: (_cols?: unknown) => ({
      from: (_table: unknown) => ({
        orderBy: (_o: unknown) => ({
          limit: async (n: number) => {
            // Newest first by createdAt.
            return [...requests]
              .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
              .slice(0, n);
          },
        }),
      }),
    }),
  };

  return {
    requests,
    users,
    sentEmails,
    emailBehavior,
    db,
    supportRequestsTable,
  };
});

vi.mock("drizzle-orm", () => ({
  desc: (col: unknown) => ({ kind: "desc", col }),
}));

vi.mock("@workspace/db", () => ({
  db: H.db,
  supportRequestsTable: H.supportRequestsTable,
}));

vi.mock("../lib/access", () => ({
  OWNER_EMAIL: "owner@example.com",
  isOwnerEmail: (email: string | null | undefined) =>
    String(email ?? "").toLowerCase() === "owner@example.com",
}));

vi.mock("../lib/email", () => ({
  sendEmail: vi.fn(async (_log: unknown, params: SentEmail) => {
    if (H.emailBehavior.mode === "throw") {
      throw new Error("simulated email crash");
    }
    H.sentEmails.push(params);
    if (H.emailBehavior.mode === "not_delivered") {
      return { ok: true, delivered: false, reason: "not_configured" };
    }
    return { ok: true, delivered: true };
  }),
}));

// Stub the auth helpers so the public POST can resolve a "valid"
// bearer to a user without needing a real DB join. The test owns the
// `users` array — any token that matches a user id is "valid".
vi.mock("../middlewares/requireAuth", () => ({
  extractBearerToken: (req: { headers: Record<string, string> }) => {
    const auth = req.headers.authorization ?? "";
    const m = /^Bearer\s+(.+)$/i.exec(auth);
    return m ? m[1]! : null;
  },
  loadUserFromToken: async (token: string) => {
    return H.users.find((u) => u.id === token) ?? null;
  },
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

// Disable rate-limiting for the suite so individual tests don't trip
// the per-IP cap.
vi.mock("../middlewares/rateLimiter", () => ({
  ipRateLimiter: () => (_req: unknown, _res: unknown, next: () => void) =>
    next(),
}));

import express from "express";
import request from "supertest";
import supportRouter from "./support";

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { log: Console }).log = console;
    next();
  });
  app.use(supportRouter);
  return app;
}

beforeEach(() => {
  H.requests.length = 0;
  H.users.length = 0;
  H.sentEmails.length = 0;
  H.emailBehavior.mode = "ok";
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("POST /support", () => {
  it("accepts an anonymous submission and stores it without a userId", async () => {
    const app = buildApp();
    const res = await request(app).post("/support").send({
      name: "Anon",
      email: "anon@example.com",
      message: "I need help with the app.",
      appVersion: "1.2.3",
      platform: "iOS",
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true });
    expect(typeof res.body.id).toBe("string");
    expect(H.requests).toHaveLength(1);
    expect(H.requests[0]).toMatchObject({
      userId: null,
      name: "Anon",
      replyEmail: "anon@example.com",
      message: "I need help with the app.",
      appVersion: "1.2.3",
      platform: "iOS",
    });
  });

  it("attaches the signed-in user id when a valid bearer is provided", async () => {
    H.users.push({ id: "user-42", email: "u@example.com" });
    const app = buildApp();
    const res = await request(app)
      .post("/support")
      .set("Authorization", "Bearer user-42")
      .send({
        name: "Real User",
        email: "u@example.com",
        message: "Hello.",
      });
    expect(res.status).toBe(200);
    expect(H.requests[0]?.userId).toBe("user-42");
  });

  it("treats an invalid bearer as anonymous (does not 401 the user)", async () => {
    const app = buildApp();
    const res = await request(app)
      .post("/support")
      .set("Authorization", "Bearer not-a-real-token")
      .send({
        name: "Anon",
        email: "anon@example.com",
        message: "Hello.",
      });
    expect(res.status).toBe(200);
    expect(H.requests[0]?.userId).toBeNull();
  });

  it("rejects an empty message with 400", async () => {
    const app = buildApp();
    const res = await request(app).post("/support").send({
      name: "Anon",
      email: "anon@example.com",
      message: "   ",
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("validation_failed");
    expect(H.requests).toHaveLength(0);
  });

  it("rejects an obviously invalid reply email with 400", async () => {
    const app = buildApp();
    const res = await request(app).post("/support").send({
      name: "Anon",
      email: "not-an-email",
      message: "Hello.",
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("validation_failed");
    expect(H.requests).toHaveLength(0);
  });

  it("rejects a missing name with 400", async () => {
    const app = buildApp();
    const res = await request(app).post("/support").send({
      name: "",
      email: "anon@example.com",
      message: "Hello.",
    });
    expect(res.status).toBe(400);
  });

  it("emails the owner with the submitter's name, reply email, and message", async () => {
    const app = buildApp();
    const res = await request(app).post("/support").send({
      name: "Jamie",
      email: "jamie@example.com",
      message: "I can't sign in on Android.",
      appVersion: "1.4.0",
      platform: "Android",
    });
    expect(res.status).toBe(200);
    expect(H.sentEmails).toHaveLength(1);
    const sent = H.sentEmails[0]!;
    expect(sent.to).toBe("owner@example.com");
    expect(sent.subject).toContain("Jamie");
    expect(sent.text).toContain("jamie@example.com");
    expect(sent.text).toContain("I can't sign in on Android.");
    expect(sent.text).toContain("Android");
    expect(sent.text).toContain("1.4.0");
    expect(sent.html).toContain("jamie@example.com");
  });

  it("attaches the signed-in account id in the owner notification when known", async () => {
    H.users.push({ id: "user-77", email: "u@example.com" });
    const app = buildApp();
    const res = await request(app)
      .post("/support")
      .set("Authorization", "Bearer user-77")
      .send({
        name: "U",
        email: "u@example.com",
        message: "Hello.",
      });
    expect(res.status).toBe(200);
    expect(H.sentEmails[0]?.text).toContain("user-77");
  });

  it("escapes HTML-special characters in the owner notification body", async () => {
    const app = buildApp();
    const res = await request(app).post("/support").send({
      name: "<script>alert(1)</script>",
      email: "x@example.com",
      message: "5 < 10 & 10 > 5",
    });
    expect(res.status).toBe(200);
    const html = H.sentEmails[0]?.html ?? "";
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("5 &lt; 10 &amp; 10 &gt; 5");
  });

  it("still saves the row and returns 200 when the email helper throws", async () => {
    H.emailBehavior.mode = "throw";
    const app = buildApp();
    const res = await request(app).post("/support").send({
      name: "Anon",
      email: "anon@example.com",
      message: "Hello.",
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true });
    expect(H.requests).toHaveLength(1);
    expect(H.sentEmails).toHaveLength(0);
  });

  it("still returns 200 when the email helper reports a non-delivered result", async () => {
    H.emailBehavior.mode = "not_delivered";
    const app = buildApp();
    const res = await request(app).post("/support").send({
      name: "Anon",
      email: "anon@example.com",
      message: "Hello.",
    });
    expect(res.status).toBe(200);
    expect(H.requests).toHaveLength(1);
    // Helper was still called (and the row stored) — only delivery
    // outcome differs.
    expect(H.sentEmails).toHaveLength(1);
  });

  it("defaults missing appVersion / platform to empty strings", async () => {
    const app = buildApp();
    const res = await request(app).post("/support").send({
      name: "Anon",
      email: "anon@example.com",
      message: "Hello.",
    });
    expect(res.status).toBe(200);
    expect(H.requests[0]).toMatchObject({ appVersion: "", platform: "" });
  });
});

describe("GET /admin/support", () => {
  it("rejects an unauthenticated caller with 401", async () => {
    const app = buildApp();
    const res = await request(app).get("/admin/support");
    expect(res.status).toBe(401);
  });

  it("rejects a non-owner caller with 403", async () => {
    H.users.push({ id: "tok-non-owner", email: "regular@example.com" });
    const app = buildApp();
    const res = await request(app)
      .get("/admin/support")
      .set("Authorization", "Bearer tok-non-owner");
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("forbidden");
  });

  it("returns submissions newest-first for the owner", async () => {
    H.users.push({ id: "tok-owner", email: "owner@example.com" });
    // Seed three rows with deliberately offset createdAt.
    H.requests.push(
      {
        id: "r1",
        userId: null,
        name: "Older",
        replyEmail: "a@example.com",
        message: "first",
        appVersion: "1.0.0",
        platform: "iOS",
        createdAt: new Date("2026-04-20T00:00:00Z"),
      },
      {
        id: "r2",
        userId: "user-9",
        name: "Newest",
        replyEmail: "b@example.com",
        message: "third",
        appVersion: "1.0.2",
        platform: "Android",
        createdAt: new Date("2026-04-22T00:00:00Z"),
      },
      {
        id: "r3",
        userId: null,
        name: "Middle",
        replyEmail: "c@example.com",
        message: "second",
        appVersion: "1.0.1",
        platform: "Web",
        createdAt: new Date("2026-04-21T00:00:00Z"),
      },
    );
    const app = buildApp();
    const res = await request(app)
      .get("/admin/support")
      .set("Authorization", "Bearer tok-owner");
    expect(res.status).toBe(200);
    const requests = res.body.requests as Array<{ name: string }>;
    expect(requests.map((r) => r.name)).toEqual(["Newest", "Middle", "Older"]);
    // Confirm createdAt is serialized as an ISO string.
    expect(typeof res.body.requests[0].createdAt).toBe("string");
  });
});
