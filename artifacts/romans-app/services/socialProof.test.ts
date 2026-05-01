/**
 * Tests for `services/socialProof.ts` (Task #517).
 *
 * Locks in the contract that the qualitative copy pool never lets a
 * numeric variant ("Thousands are renewing daily.") leak through
 * unless real aggregate data is supplied — and that the Profile
 * insight helper returns `null` (not a fake number) when local
 * stats provide nothing usable.
 */

import { describe, expect, it } from "vitest";

import {
  pickCommunityCardCopy,
  pickProfileInsight,
  pickTrustLine,
  type ProfileInsightStats,
} from "./socialProof";

describe("pickCommunityCardCopy", () => {
  it("returns the same line for the same rotation key (deterministic)", () => {
    const a = pickCommunityCardCopy({ rotationKey: "2026-05-01" });
    const b = pickCommunityCardCopy({ rotationKey: "2026-05-01" });
    expect(a.id).toBe(b.id);
    expect(a.text).toBe(b.text);
  });

  it("never returns a numeric variant when no aggregate data is supplied", () => {
    // Sweep many rotation keys to make sure the qualitative-only
    // pool is honored across every hash bucket.
    for (let i = 0; i < 365; i++) {
      const copy = pickCommunityCardCopy({ rotationKey: `key-${i}` });
      expect(copy.numeric).not.toBe(true);
    }
  });

  it("never returns a numeric variant when aggregate data has no usable count", () => {
    for (let i = 0; i < 100; i++) {
      const copy = pickCommunityCardCopy({
        rotationKey: `key-${i}`,
        aggregateData: { dailyActiveUsers: 0 },
      });
      expect(copy.numeric).not.toBe(true);
    }
  });

  it("unlocks numeric variants once real aggregate data is supplied", () => {
    let sawNumeric = false;
    for (let i = 0; i < 365; i++) {
      const copy = pickCommunityCardCopy({
        rotationKey: `key-${i}`,
        aggregateData: { dailyActiveUsers: 12_345 },
      });
      if (copy.numeric) {
        sawNumeric = true;
        break;
      }
    }
    expect(sawNumeric).toBe(true);
  });

  it("rotates across different rotation keys", () => {
    // Across a year of keys we should see at least two distinct
    // lines — the hash isn't required to be perfectly uniform but a
    // single bucket would mean rotation is broken.
    const seen = new Set<string>();
    for (let i = 0; i < 365; i++) {
      seen.add(pickCommunityCardCopy({ rotationKey: `2026-${i}` }).id);
    }
    expect(seen.size).toBeGreaterThan(1);
  });
});

describe("pickTrustLine", () => {
  it("is deterministic by context + rotation key", () => {
    const a = pickTrustLine({ context: "paywall", rotationKey: "2026-05-01" });
    const b = pickTrustLine({ context: "paywall", rotationKey: "2026-05-01" });
    expect(a.id).toBe(b.id);
  });

  it("rotates across days", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 60; i++) {
      seen.add(
        pickTrustLine({ context: "paywall", rotationKey: `day-${i}` }).id,
      );
    }
    expect(seen.size).toBeGreaterThan(1);
  });
});

describe("pickProfileInsight", () => {
  const empty: ProfileInsightStats = {
    thisWeekMinutes: 0,
    lastWeekMinutes: 0,
    lifetimeSessions: 0,
    currentStreak: 0,
  };

  it("returns null when both weeks are zero and no history exists", () => {
    expect(pickProfileInsight(empty)).toBeNull();
  });

  it("returns 'more this week' when this week beats last week", () => {
    const result = pickProfileInsight({
      ...empty,
      thisWeekMinutes: 30,
      lastWeekMinutes: 10,
      lifetimeSessions: 4,
      currentStreak: 1,
    });
    expect(result).not.toBeNull();
    expect(result).toMatch(/more this week/i);
  });

  it("returns the consistency line when last week beats this week", () => {
    const result = pickProfileInsight({
      ...empty,
      thisWeekMinutes: 5,
      lastWeekMinutes: 20,
      lifetimeSessions: 4,
      currentStreak: 0,
    });
    expect(result).not.toBeNull();
    expect(result).toMatch(/consistency/i);
  });

  it("returns the steady line when this week ties last week (both > 0)", () => {
    const result = pickProfileInsight({
      ...empty,
      thisWeekMinutes: 15,
      lastWeekMinutes: 15,
      lifetimeSessions: 6,
      currentStreak: 2,
    });
    expect(result).not.toBeNull();
    expect(result).toMatch(/steady/i);
  });

  it("returns the streak line when only the streak signals activity", () => {
    const result = pickProfileInsight({
      ...empty,
      currentStreak: 5,
    });
    expect(result).not.toBeNull();
    expect(result).toMatch(/streak/i);
  });

  it("returns the calm encouragement when only lifetime sessions exist", () => {
    const result = pickProfileInsight({
      ...empty,
      lifetimeSessions: 1,
    });
    expect(result).not.toBeNull();
    expect(result).toMatch(/step forward/i);
  });

  it("never invents a number in any branch", () => {
    const samples: ProfileInsightStats[] = [
      { thisWeekMinutes: 30, lastWeekMinutes: 10, lifetimeSessions: 5, currentStreak: 3 },
      { thisWeekMinutes: 5, lastWeekMinutes: 20, lifetimeSessions: 5, currentStreak: 0 },
      { thisWeekMinutes: 15, lastWeekMinutes: 15, lifetimeSessions: 6, currentStreak: 2 },
      { thisWeekMinutes: 0, lastWeekMinutes: 0, lifetimeSessions: 1, currentStreak: 0 },
      { thisWeekMinutes: 0, lastWeekMinutes: 0, lifetimeSessions: 0, currentStreak: 4 },
    ];
    for (const stats of samples) {
      const result = pickProfileInsight(stats);
      if (result == null) continue;
      // No raw digits should appear anywhere in the encouraging copy.
      expect(result).not.toMatch(/\d/);
    }
  });
});
