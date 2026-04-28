/**
 * In-process rate limiter (fixed window). Keyed by an arbitrary
 * string (IP, user id, or any combination thereof). Designed for the
 * abuse-protection task — every limit lives in `lib/abuseLimits.ts`;
 * this module is the enforcement seam.
 *
 * Why in-process instead of Redis?
 *   • The API server runs as a single Node process today, so a per-
 *     process Map is sufficient and avoids a new external dependency.
 *   • If we ever scale horizontally, swap the bucket store here for a
 *     Redis-backed store and every call site keeps working.
 *
 * The limiter responds with HTTP 429 + `Retry-After` (seconds) when a
 * key exhausts its bucket. Routes that cost real money are layered:
 * a cheap per-IP gate runs first, then a per-user gate runs after auth
 * resolves. That way a single user behind a NAT can't be locked out by
 * a different abuser sharing the same IP, but a script firing
 * unauthenticated requests still trips the per-IP wall.
 *
 * Fixed-window vs sliding-window: chosen for simplicity. A user who
 * rolls over the boundary at exactly the right moment can effectively
 * issue `2 * max` calls in `windowMs`, which is fine for the abuse
 * ceilings we care about (the cap exists to stop runaway scripts, not
 * to be a precise QoS knob).
 */

import type { Request, Response, NextFunction, RequestHandler } from "express";
import type { RateLimit } from "../lib/abuseLimits";

interface BucketEntry {
  count: number;
  /** Unix ms when this bucket resets to 0. */
  resetAt: number;
}

/**
 * One Map per limiter so different limits don't collide on the same key
 * (e.g. an IP could be used by both signup and generate limiters at
 * the same time without one cannibalising the other's budget).
 *
 * Tracked in a Set so the test-only reset hook can `.clear()` every
 * bucket without enumerating WeakMap entries.
 */
const limiterStores = new Map<RateLimit, Map<string, BucketEntry>>();

function getStore(limit: RateLimit): Map<string, BucketEntry> {
  let store = limiterStores.get(limit);
  if (!store) {
    store = new Map();
    limiterStores.set(limit, store);
  }
  return store;
}

/**
 * Return the IP the request originated from. Express's `req.ip` honours
 * the `trust proxy` setting we configure in app.ts so this is safe to
 * use directly when the server sits behind a reverse proxy that sets
 * `X-Forwarded-For`. Falls back to the socket address if Express can't
 * determine an IP.
 */
function getClientIp(req: Request): string {
  return req.ip || req.socket?.remoteAddress || "unknown";
}

/**
 * Try to consume one token from `bucketKey` under the given limit.
 * Returns `{ ok: true }` on success and `{ ok: false, retryAfterSec }`
 * when the bucket is exhausted.
 */
export function consumeToken(
  limit: RateLimit,
  bucketKey: string,
  now: number = Date.now(),
): { ok: true } | { ok: false; retryAfterSec: number } {
  const store = getStore(limit);
  const entry = store.get(bucketKey);
  if (!entry || entry.resetAt <= now) {
    store.set(bucketKey, { count: 1, resetAt: now + limit.windowMs });
    return { ok: true };
  }
  if (entry.count >= limit.max) {
    return {
      ok: false,
      retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }
  entry.count += 1;
  return { ok: true };
}

/**
 * Test-only: clear every limiter bucket so tests don't leak state into
 * each other.
 */
export function _resetAllRateLimiters(): void {
  for (const store of limiterStores.values()) {
    store.clear();
  }
}

interface MiddlewareOptions {
  /** The limit to enforce. */
  limit: RateLimit;
  /**
   * Builds the bucket key for a request. Default: client IP. Returning
   * `null` from the builder means "skip this limiter for this request"
   * (used by per-user limiters on unauthenticated requests).
   */
  keyFn?: (req: Request) => string | null;
  /** Optional human-readable label included in the JSON response. */
  scope?: string;
}

/**
 * Build an Express middleware that consumes one token per request from
 * the given limiter. On exhaustion responds with 429 + Retry-After.
 */
export function createRateLimiter(options: MiddlewareOptions): RequestHandler {
  const { limit, keyFn, scope = "request" } = options;
  return function rateLimiterMiddleware(
    req: Request,
    res: Response,
    next: NextFunction,
  ): void {
    const rawKey = keyFn ? keyFn(req) : `ip:${getClientIp(req)}`;
    if (rawKey === null) {
      next();
      return;
    }
    const result = consumeToken(limit, rawKey);
    if (!result.ok) {
      res.setHeader("Retry-After", String(result.retryAfterSec));
      res.status(429).json({
        error: "rate_limited",
        scope,
        message: `Too many requests. Try again in ${result.retryAfterSec}s.`,
        retryAfterSec: result.retryAfterSec,
      });
      return;
    }
    next();
  };
}

/** Convenience: limiter keyed by IP. */
export function ipRateLimiter(
  limit: RateLimit,
  scope?: string,
): RequestHandler {
  return createRateLimiter({
    limit,
    keyFn: (req) => `ip:${getClientIp(req)}`,
    scope,
  });
}

/**
 * Convenience: limiter keyed by authenticated user id. Skips
 * (passes through) if the request is unauthenticated, on the
 * assumption that an `ipRateLimiter` mounted alongside catches the
 * unauthenticated case.
 */
export function userRateLimiter(
  limit: RateLimit,
  scope?: string,
): RequestHandler {
  return createRateLimiter({
    limit,
    keyFn: (req) => (req.user?.id ? `user:${req.user.id}` : null),
    scope,
  });
}

/** Exposed for tests. */
export function _getClientIp(req: Request): string {
  return getClientIp(req);
}
