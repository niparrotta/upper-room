/**
 * Unit tests for the per-user anniversary quota cycle helpers
 * (Task #475).
 *
 * Covers:
 *   • End-of-month clamping math (Jan 31 → Feb 28/29 → Mar 31).
 *   • `computeAnniversaryCycle` always brackets `now` correctly,
 *     including the edge cases where the naive monthsDiff arithmetic
 *     is off by one because of clamping.
 *   • `getQuotaCycleForUser` picks the RC subscription period for
 *     premium users, falls back to signup-anniversary when no active
 *     subscription is surfaced (or for free users), and bypasses the
 *     RC lookup entirely for the unlimited allowlist.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./revenuecatClient", () => ({
  getUncachableRevenueCatClient: vi.fn(async () => ({})),
}));

vi.mock("@replit/revenuecat-sdk", () => ({
  listCustomerActiveEntitlements: vi.fn(),
  listSubscriptions: vi.fn(),
}));

import {
  listCustomerActiveEntitlements,
  listSubscriptions,
} from "@replit/revenuecat-sdk";
import { _clearTierCache } from "./access";
import {
  _clearPremiumPeriodCache,
  addMonthsClamp,
  computeAnniversaryCycle,
  cycleKeyFromStart,
  getQuotaCycleForUser,
} from "./quotaCycle";

const mockedEntitlements = vi.mocked(listCustomerActiveEntitlements);
const mockedSubscriptions = vi.mocked(listSubscriptions);

const ORIGINAL_PROJECT_ID = process.env.REVENUECAT_PROJECT_ID;

beforeEach(() => {
  // The quotaCycle module reads REVENUECAT_PROJECT_ID at import time
  // (cached in the module scope), but the test suite that hits these
  // paths needs a non-empty project id so the SDK call is actually
  // attempted. The module reads the env var at call time too, so
  // setting it here is sufficient.
  process.env.REVENUECAT_PROJECT_ID = "proj_test";
  _clearTierCache();
  _clearPremiumPeriodCache();
  mockedEntitlements.mockReset();
  mockedSubscriptions.mockReset();
});

afterEach(() => {
  if (ORIGINAL_PROJECT_ID === undefined) {
    delete process.env.REVENUECAT_PROJECT_ID;
  } else {
    process.env.REVENUECAT_PROJECT_ID = ORIGINAL_PROJECT_ID;
  }
});

describe("addMonthsClamp", () => {
  it("adds whole months without clamping when the day-of-month exists", () => {
    const result = addMonthsClamp(new Date("2025-04-28T15:00:00.000Z"), 1);
    expect(result.toISOString()).toBe("2025-05-28T15:00:00.000Z");
  });

  it("clamps Jan 31 → Feb 28 in a non-leap year", () => {
    const result = addMonthsClamp(new Date("2025-01-31T00:00:00.000Z"), 1);
    expect(result.toISOString()).toBe("2025-02-28T00:00:00.000Z");
  });

  it("clamps Jan 31 → Feb 29 in a leap year", () => {
    const result = addMonthsClamp(new Date("2024-01-31T00:00:00.000Z"), 1);
    expect(result.toISOString()).toBe("2024-02-29T00:00:00.000Z");
  });

  it("recovers Jan 31 → Mar 31 (passes through Feb's clamp un-stuck)", () => {
    const result = addMonthsClamp(new Date("2025-01-31T00:00:00.000Z"), 2);
    expect(result.toISOString()).toBe("2025-03-31T00:00:00.000Z");
  });

  it("handles negative offsets too", () => {
    const result = addMonthsClamp(new Date("2025-03-31T00:00:00.000Z"), -1);
    expect(result.toISOString()).toBe("2025-02-28T00:00:00.000Z");
  });

  it("crosses year boundaries cleanly", () => {
    const result = addMonthsClamp(new Date("2025-12-15T00:00:00.000Z"), 1);
    expect(result.toISOString()).toBe("2026-01-15T00:00:00.000Z");
  });
});

describe("computeAnniversaryCycle", () => {
  it("returns the cycle containing `now` for a mid-month anchor", () => {
    const anchor = new Date("2025-04-28T00:00:00.000Z");
    const now = new Date("2025-05-15T12:00:00.000Z");
    const { cycleStart, cycleEnd } = computeAnniversaryCycle(anchor, now);
    expect(cycleStart.toISOString()).toBe("2025-04-28T00:00:00.000Z");
    expect(cycleEnd.toISOString()).toBe("2025-05-28T00:00:00.000Z");
  });

  it("rolls forward when `now` is past the next anniversary", () => {
    const anchor = new Date("2025-04-28T00:00:00.000Z");
    const now = new Date("2025-06-01T00:00:00.000Z");
    const { cycleStart, cycleEnd } = computeAnniversaryCycle(anchor, now);
    expect(cycleStart.toISOString()).toBe("2025-05-28T00:00:00.000Z");
    expect(cycleEnd.toISOString()).toBe("2025-06-28T00:00:00.000Z");
  });

  it("returns [anchor, anchor+1mo) when now < anchor (defensive)", () => {
    const anchor = new Date("2025-04-28T00:00:00.000Z");
    const now = new Date("2025-04-01T00:00:00.000Z");
    const { cycleStart, cycleEnd } = computeAnniversaryCycle(anchor, now);
    expect(cycleStart.toISOString()).toBe("2025-04-28T00:00:00.000Z");
    expect(cycleEnd.toISOString()).toBe("2025-05-28T00:00:00.000Z");
  });

  it("Jan 31 anchor → Feb cycle uses the Feb 28 clamp as cycleEnd", () => {
    const anchor = new Date("2025-01-31T00:00:00.000Z");
    const now = new Date("2025-02-10T00:00:00.000Z");
    const { cycleStart, cycleEnd } = computeAnniversaryCycle(anchor, now);
    expect(cycleStart.toISOString()).toBe("2025-01-31T00:00:00.000Z");
    expect(cycleEnd.toISOString()).toBe("2025-02-28T00:00:00.000Z");
  });

  it("Jan 31 anchor → Mar cycle reverts to Mar 31 after the Feb clamp", () => {
    const anchor = new Date("2025-01-31T00:00:00.000Z");
    const now = new Date("2025-03-15T00:00:00.000Z");
    const { cycleStart, cycleEnd } = computeAnniversaryCycle(anchor, now);
    expect(cycleStart.toISOString()).toBe("2025-02-28T00:00:00.000Z");
    expect(cycleEnd.toISOString()).toBe("2025-03-31T00:00:00.000Z");
  });

  it("Jan 31 anchor → Apr cycle clamps Apr 30, then May 31", () => {
    const anchor = new Date("2025-01-31T00:00:00.000Z");
    const now = new Date("2025-04-15T00:00:00.000Z");
    const { cycleStart, cycleEnd } = computeAnniversaryCycle(anchor, now);
    expect(cycleStart.toISOString()).toBe("2025-03-31T00:00:00.000Z");
    expect(cycleEnd.toISOString()).toBe("2025-04-30T00:00:00.000Z");
  });

  it("multi-year-old anchor still brackets correctly (no drift)", () => {
    const anchor = new Date("2020-04-28T08:30:00.000Z");
    const now = new Date("2025-05-01T00:00:00.000Z");
    const { cycleStart, cycleEnd } = computeAnniversaryCycle(anchor, now);
    expect(cycleStart.toISOString()).toBe("2025-04-28T08:30:00.000Z");
    expect(cycleEnd.toISOString()).toBe("2025-05-28T08:30:00.000Z");
  });

  it("end-of-cycle instant rolls into the NEXT cycle (cycleStart > previous end)", () => {
    const anchor = new Date("2025-04-28T00:00:00.000Z");
    // The exact instant the previous cycle ends — must belong to the
    // NEW cycle, not the closed-on-the-right old one.
    const now = new Date("2025-05-28T00:00:00.000Z");
    const { cycleStart, cycleEnd } = computeAnniversaryCycle(anchor, now);
    expect(cycleStart.toISOString()).toBe("2025-05-28T00:00:00.000Z");
    expect(cycleEnd.toISOString()).toBe("2025-06-28T00:00:00.000Z");
  });
});

describe("cycleKeyFromStart", () => {
  it("uses ISO timestamp so it never collides with the legacy YYYY-MM key", () => {
    const key = cycleKeyFromStart(new Date("2025-04-28T15:00:00.000Z"));
    expect(key).toBe("2025-04-28T15:00:00.000Z");
    expect(key).not.toMatch(/^\d{4}-\d{2}$/);
  });
});

describe("getQuotaCycleForUser", () => {
  function noEntitlements() {
    return {
      data: { items: [] },
      error: undefined,
      response: undefined,
    } as never;
  }
  function premiumActive() {
    return {
      data: { items: [{ entitlement_id: "premium" }] },
      error: undefined,
      response: undefined,
    } as never;
  }
  function subscriptionPeriod(start: string, end: string) {
    return {
      data: {
        items: [
          {
            gives_access: true,
            current_period_starts_at: new Date(start).getTime(),
            current_period_ends_at: new Date(end).getTime(),
          },
        ],
      },
      error: undefined,
      response: undefined,
    } as never;
  }
  function noSubscriptions() {
    return {
      data: { items: [] },
      error: undefined,
      response: undefined,
    } as never;
  }

  it("uses the signup-anniversary cycle for free users (no RC subscription call)", async () => {
    mockedEntitlements.mockResolvedValueOnce(noEntitlements());
    const cycle = await getQuotaCycleForUser({
      user: {
        id: "user-free",
        email: "free@example.com",
        createdAt: new Date("2025-01-15T00:00:00.000Z"),
      },
      now: new Date("2025-04-20T00:00:00.000Z"),
    });
    expect(cycle.anchor).toBe("signup");
    expect(cycle.cycleStart.toISOString()).toBe("2025-04-15T00:00:00.000Z");
    expect(cycle.cycleEnd.toISOString()).toBe("2025-05-15T00:00:00.000Z");
    expect(mockedSubscriptions).not.toHaveBeenCalled();
  });

  it("uses the RC subscription billing period for premium users", async () => {
    mockedEntitlements.mockResolvedValueOnce(premiumActive());
    mockedSubscriptions.mockResolvedValueOnce(
      subscriptionPeriod(
        "2025-04-28T15:00:00.000Z",
        "2025-05-28T15:00:00.000Z",
      ),
    );
    const cycle = await getQuotaCycleForUser({
      user: {
        id: "user-premium",
        email: "premium@example.com",
        createdAt: new Date("2024-01-01T00:00:00.000Z"),
      },
      now: new Date("2025-05-01T00:00:00.000Z"),
    });
    expect(cycle.anchor).toBe("subscription");
    expect(cycle.cycleStart.toISOString()).toBe("2025-04-28T15:00:00.000Z");
    expect(cycle.cycleEnd.toISOString()).toBe("2025-05-28T15:00:00.000Z");
    expect(mockedSubscriptions).toHaveBeenCalledTimes(1);
  });

  it("falls back to signup-anniversary when RC reports no active subscription for a premium user", async () => {
    mockedEntitlements.mockResolvedValueOnce(premiumActive());
    mockedSubscriptions.mockResolvedValueOnce(noSubscriptions());
    const cycle = await getQuotaCycleForUser({
      user: {
        id: "user-promo",
        email: "promo@example.com",
        createdAt: new Date("2025-01-31T00:00:00.000Z"),
      },
      now: new Date("2025-04-15T00:00:00.000Z"),
    });
    expect(cycle.anchor).toBe("signup");
    // Jan 31 anchor → Mar 31 → Apr 30 cycle.
    expect(cycle.cycleStart.toISOString()).toBe("2025-03-31T00:00:00.000Z");
    expect(cycle.cycleEnd.toISOString()).toBe("2025-04-30T00:00:00.000Z");
  });

  it("bypasses the RC subscription lookup for unlimited-allowlist users", async () => {
    const cycle = await getQuotaCycleForUser({
      user: {
        id: "owner",
        email: "niparrotta@gmail.com",
        createdAt: new Date("2024-04-28T00:00:00.000Z"),
      },
      now: new Date("2025-05-01T00:00:00.000Z"),
    });
    // Unlimited emails are premium without an RC call, AND they fall
    // through to the signup-anniversary cycle (we don't have an RC
    // subscription to look up).
    expect(cycle.anchor).toBe("signup");
    expect(cycle.cycleStart.toISOString()).toBe("2025-04-28T00:00:00.000Z");
    expect(cycle.cycleEnd.toISOString()).toBe("2025-05-28T00:00:00.000Z");
    expect(mockedSubscriptions).not.toHaveBeenCalled();
    expect(mockedEntitlements).not.toHaveBeenCalled();
  });

  it("picks the subscription with the latest current_period_ends_at when multiple are live", async () => {
    mockedEntitlements.mockResolvedValueOnce(premiumActive());
    mockedSubscriptions.mockResolvedValueOnce({
      data: {
        items: [
          {
            gives_access: true,
            current_period_starts_at: new Date(
              "2025-04-01T00:00:00.000Z",
            ).getTime(),
            current_period_ends_at: new Date(
              "2025-05-01T00:00:00.000Z",
            ).getTime(),
          },
          {
            gives_access: true,
            current_period_starts_at: new Date(
              "2025-04-15T00:00:00.000Z",
            ).getTime(),
            current_period_ends_at: new Date(
              "2025-05-15T00:00:00.000Z",
            ).getTime(),
          },
          {
            // Expired sub — not eligible despite being most recent in
            // the fixture order.
            gives_access: false,
            current_period_starts_at: new Date(
              "2025-04-20T00:00:00.000Z",
            ).getTime(),
            current_period_ends_at: new Date(
              "2025-05-20T00:00:00.000Z",
            ).getTime(),
          },
        ],
      },
      error: undefined,
      response: undefined,
    } as never);
    const cycle = await getQuotaCycleForUser({
      user: {
        id: "user-stacked",
        email: "stacked@example.com",
        createdAt: new Date("2024-01-01T00:00:00.000Z"),
      },
      now: new Date("2025-04-25T00:00:00.000Z"),
    });
    expect(cycle.anchor).toBe("subscription");
    expect(cycle.cycleStart.toISOString()).toBe("2025-04-15T00:00:00.000Z");
    expect(cycle.cycleEnd.toISOString()).toBe("2025-05-15T00:00:00.000Z");
  });
});
