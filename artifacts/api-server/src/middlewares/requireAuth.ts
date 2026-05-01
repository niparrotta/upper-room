import type { Request, Response, NextFunction } from "express";
import { db, sessionsTable, usersTable, type User } from "@workspace/db";
import { eq } from "drizzle-orm";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: User;
      sessionToken?: string;
    }
  }
}

export async function loadUserFromToken(token: string): Promise<User | null> {
  const [row] = await db
    .select({ user: usersTable })
    .from(sessionsTable)
    .innerJoin(usersTable, eq(usersTable.id, sessionsTable.userId))
    .where(eq(sessionsTable.token, token))
    .limit(1);
  return row?.user ?? null;
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header) return null;
  const [scheme, token] = header.split(" ");
  if (scheme?.toLowerCase() !== "bearer" || !token) return null;
  return token;
}

/**
 * Best-effort bump of the session's `lastUsedAt` so the device list in
 * the Profile section can sort by recency and the user can spot stale
 * devices to revoke (Task #427). Fired off without `await` so the
 * authenticated request never pays for the extra round-trip; failures
 * are logged at debug level only.
 */
function bumpSessionLastUsed(token: string): void {
  void db
    .update(sessionsTable)
    .set({ lastUsedAt: new Date() })
    .where(eq(sessionsTable.token, token))
    .catch(() => {
      // Swallow — recency is a soft signal, not a correctness one.
    });
}

/**
 * Best-effort bump of the user's `lastActiveDate` (Task #514). Same
 * fire-and-forget shape as `bumpSessionLastUsed` so the authenticated
 * request never pays for the extra round-trip. Future re-engagement
 * queries (and consent-list exports) read this column to find users
 * who haven't opened the app recently.
 */
function bumpUserLastActive(userId: string): void {
  void db
    .update(usersTable)
    .set({ lastActiveDate: new Date() })
    .where(eq(usersTable.id, userId))
    .catch(() => {
      // Swallow — recency is a soft signal, not a correctness one.
    });
}

export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: "unauthorized", message: "Missing bearer token" });
    return;
  }
  const user = await loadUserFromToken(token);
  if (!user) {
    res.status(401).json({ error: "unauthorized", message: "Invalid or expired session" });
    return;
  }
  req.user = user;
  req.sessionToken = token;
  bumpSessionLastUsed(token);
  bumpUserLastActive(user.id);
  next();
}
