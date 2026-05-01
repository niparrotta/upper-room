/**
 * Tests for the weekly listening rollup helper added in Task #517.
 *
 * Locks in the additive AsyncStorage shape:
 *   • `addWeeklyMinutes` only ever writes positive deltas — never
 *     decreases.
 *   • When the ISO week key changes, "this week" rolls into "last
 *     week" cleanly and the new week starts at the supplied delta.
 *   • Reads via `getWeeklyComparison` advance the snapshot in-memory
 *     (without persisting) so callers always see a consistent
 *     current/previous-week view.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// AsyncStorage is mocked at module level so the rollup helpers run
// against an in-memory store. The same shape used by the rest of
// the app — `getItem` / `setItem` returning Promises.
type Store = Record<string, string>;
let store: Store = {};

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async (key: string) => store[key] ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      store[key] = value;
    }),
    removeItem: vi.fn(async (key: string) => {
      delete store[key];
    }),
    clear: vi.fn(async () => {
      store = {};
    }),
  },
}));

const moduleP = await import("./listeningTracker");
const { addWeeklyMinutes, getWeeklyComparison, isoWeekKey } = moduleP;

beforeEach(() => {
  store = {};
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("isoWeekKey", () => {
  it("returns YYYY-Www format", () => {
    const key = isoWeekKey(new Date(2026, 4, 1));
    expect(key).toMatch(/^\d{4}-W\d{2}$/);
  });

  it("groups all days of the same ISO week under one key", () => {
    // 2026-05-04 is a Monday → ISO week starts here.
    const monday = new Date(2026, 4, 4);
    const sunday = new Date(2026, 4, 10);
    expect(isoWeekKey(monday)).toBe(isoWeekKey(sunday));
  });

  it("advances to a new key in the following week", () => {
    const sunday = new Date(2026, 4, 10);
    const nextMonday = new Date(2026, 4, 11);
    expect(isoWeekKey(sunday)).not.toBe(isoWeekKey(nextMonday));
  });
});

describe("addWeeklyMinutes + getWeeklyComparison", () => {
  it("starts at zero on a fresh install", async () => {
    const cmp = await getWeeklyComparison(new Date(2026, 4, 1));
    expect(cmp.thisWeekMinutes).toBe(0);
    expect(cmp.lastWeekMinutes).toBe(0);
  });

  it("accumulates positive deltas inside the same week", async () => {
    const day1 = new Date(2026, 4, 4);
    const day2 = new Date(2026, 4, 6);
    await addWeeklyMinutes(2, day1);
    await addWeeklyMinutes(3, day2);
    const cmp = await getWeeklyComparison(day2);
    expect(cmp.thisWeekMinutes).toBe(5);
    expect(cmp.lastWeekMinutes).toBe(0);
  });

  it("ignores negative or non-finite deltas (lifetime never decreases)", async () => {
    const day = new Date(2026, 4, 4);
    await addWeeklyMinutes(5, day);
    await addWeeklyMinutes(-1, day);
    await addWeeklyMinutes(Number.NaN, day);
    await addWeeklyMinutes(Number.POSITIVE_INFINITY, day);
    const cmp = await getWeeklyComparison(day);
    expect(cmp.thisWeekMinutes).toBe(5);
  });

  it("rolls 'this week' into 'last week' when the ISO week changes", async () => {
    const lastWeek = new Date(2026, 4, 4); // Monday
    const thisWeek = new Date(2026, 4, 11); // Following Monday
    await addWeeklyMinutes(7, lastWeek);
    await addWeeklyMinutes(2, thisWeek);
    const cmp = await getWeeklyComparison(thisWeek);
    expect(cmp.thisWeekMinutes).toBe(2);
    expect(cmp.lastWeekMinutes).toBe(7);
  });

  it("advances the in-memory view when reading after a quiet week", async () => {
    const lastWeek = new Date(2026, 4, 4);
    const thisWeek = new Date(2026, 4, 11);
    await addWeeklyMinutes(4, lastWeek);
    // No write this week — read should still show last week's
    // minutes shifted into `lastWeekMinutes`.
    const cmp = await getWeeklyComparison(thisWeek);
    expect(cmp.thisWeekMinutes).toBe(0);
    expect(cmp.lastWeekMinutes).toBe(4);
  });

  it("never goes negative across many writes", async () => {
    const day = new Date(2026, 4, 4);
    for (let i = 0; i < 50; i++) {
      await addWeeklyMinutes(0.1, day);
    }
    const cmp = await getWeeklyComparison(day);
    expect(cmp.thisWeekMinutes).toBeGreaterThan(0);
    expect(cmp.thisWeekMinutes).toBeCloseTo(5, 5);
  });
});
