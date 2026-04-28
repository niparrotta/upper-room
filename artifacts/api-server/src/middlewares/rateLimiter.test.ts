/**
 * Unit tests for the rate-limiter primitive (task-383).
 *
 * Covers the bucket math directly so a regression in the limiter
 * surfaces here long before any integration test would notice. The
 * Express middleware is exercised in `routes/abuseLimits.test.ts`.
 */

import { beforeEach, describe, expect, it } from "vitest";
import {
  consumeToken,
  _resetAllRateLimiters,
} from "./rateLimiter";

beforeEach(() => {
  _resetAllRateLimiters();
});

describe("consumeToken (fixed-window bucket)", () => {
  it("allows up to `max` requests then rejects with Retry-After", () => {
    const limit = { windowMs: 1000, max: 3 };
    const now = 1_000_000;
    expect(consumeToken(limit, "k", now).ok).toBe(true);
    expect(consumeToken(limit, "k", now + 100).ok).toBe(true);
    expect(consumeToken(limit, "k", now + 200).ok).toBe(true);
    const blocked = consumeToken(limit, "k", now + 300);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.retryAfterSec).toBeGreaterThanOrEqual(1);
    }
  });

  it("resets the window once `windowMs` elapses", () => {
    const limit = { windowMs: 1000, max: 1 };
    const now = 2_000_000;
    expect(consumeToken(limit, "k", now).ok).toBe(true);
    expect(consumeToken(limit, "k", now + 500).ok).toBe(false);
    // After windowMs passes, the bucket is fresh.
    expect(consumeToken(limit, "k", now + 1500).ok).toBe(true);
  });

  it("isolates buckets by key", () => {
    const limit = { windowMs: 1000, max: 1 };
    const now = 3_000_000;
    expect(consumeToken(limit, "alice", now).ok).toBe(true);
    expect(consumeToken(limit, "bob", now).ok).toBe(true);
    expect(consumeToken(limit, "alice", now).ok).toBe(false);
    expect(consumeToken(limit, "bob", now).ok).toBe(false);
  });

  it("isolates buckets by limiter even when keys collide", () => {
    // Same string key under two different limiter objects must not
    // share a bucket — otherwise a tight-window limit would steal
    // budget from a wider one.
    const tight = { windowMs: 1000, max: 1 };
    const wide = { windowMs: 60_000, max: 100 };
    const now = 4_000_000;
    expect(consumeToken(tight, "ip:1.2.3.4", now).ok).toBe(true);
    expect(consumeToken(tight, "ip:1.2.3.4", now).ok).toBe(false);
    // The wide limiter should still have all its tokens.
    expect(consumeToken(wide, "ip:1.2.3.4", now).ok).toBe(true);
  });

  it("returns retryAfterSec >= 1 even when the remaining window is tiny", () => {
    const limit = { windowMs: 1000, max: 1 };
    const now = 5_000_000;
    expect(consumeToken(limit, "k", now).ok).toBe(true);
    // 999ms after the open: floor would be 0 seconds; clamp to >= 1.
    const blocked = consumeToken(limit, "k", now + 999);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.retryAfterSec).toBeGreaterThanOrEqual(1);
  });

  it("_resetAllRateLimiters wipes every bucket across every limiter", () => {
    const a = { windowMs: 1000, max: 1 };
    const b = { windowMs: 1000, max: 1 };
    const now = 6_000_000;
    expect(consumeToken(a, "x", now).ok).toBe(true);
    expect(consumeToken(b, "y", now).ok).toBe(true);
    _resetAllRateLimiters();
    expect(consumeToken(a, "x", now).ok).toBe(true);
    expect(consumeToken(b, "y", now).ok).toBe(true);
  });
});
