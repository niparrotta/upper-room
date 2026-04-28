import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./revenuecatClient", () => ({
  getUncachableRevenueCatClient: vi.fn(async () => ({})),
}));

vi.mock("@replit/revenuecat-sdk", () => ({
  listCustomerActiveEntitlements: vi.fn(),
}));

import { listCustomerActiveEntitlements } from "@replit/revenuecat-sdk";

import {
  _clearTierCache,
  getUserTier,
  isMeditationLockedForUser,
  isPremiumUser,
} from "./access";

const mockedList = vi.mocked(listCustomerActiveEntitlements);

function premiumActive() {
  return {
    data: { items: [{ entitlement_id: "premium" }] },
    error: undefined,
    response: undefined,
  } as never;
}

function noEntitlements() {
  return {
    data: { items: [] },
    error: undefined,
    response: undefined,
  } as never;
}

function rcNotFound() {
  return {
    data: undefined,
    error: { message: "not found" },
    response: { status: 404 } as Response,
  } as never;
}

beforeEach(() => {
  _clearTierCache();
  mockedList.mockReset();
});

describe("isPremiumUser", () => {
  it("treats unlimited emails as premium without calling RevenueCat", async () => {
    const result = await isPremiumUser({
      id: "user-unlimited",
      email: "niparrotta@gmail.com",
    });

    expect(result).toBe(true);
    expect(mockedList).not.toHaveBeenCalled();
  });

  it("returns true when RevenueCat reports an active premium entitlement", async () => {
    mockedList.mockResolvedValueOnce(premiumActive());

    const result = await isPremiumUser({
      id: "user-premium",
      email: "premium@example.com",
    });

    expect(result).toBe(true);
    expect(mockedList).toHaveBeenCalledTimes(1);
  });

  it("returns false when the customer holds no entitlements", async () => {
    mockedList.mockResolvedValueOnce(noEntitlements());

    const result = await isPremiumUser({
      id: "user-free",
      email: "free@example.com",
    });

    expect(result).toBe(false);
  });

  it("returns false when RevenueCat replies 404 (customer never seen)", async () => {
    mockedList.mockResolvedValueOnce(rcNotFound());

    const result = await isPremiumUser({
      id: "user-new",
      email: "new@example.com",
    });

    expect(result).toBe(false);
  });

  it("caches the tier per user so repeat calls skip the second RC round-trip", async () => {
    mockedList.mockResolvedValueOnce(premiumActive());

    const first = await isPremiumUser({
      id: "user-cached",
      email: "cached@example.com",
    });
    const second = await isPremiumUser({
      id: "user-cached",
      email: "cached@example.com",
    });

    expect(first).toBe(true);
    expect(second).toBe(true);
    expect(mockedList).toHaveBeenCalledTimes(1);
  });

  it("re-queries RevenueCat after _clearTierCache forces a refresh", async () => {
    mockedList
      .mockResolvedValueOnce(noEntitlements())
      .mockResolvedValueOnce(premiumActive());

    const before = await isPremiumUser({
      id: "user-refresh",
      email: "refresh@example.com",
    });
    expect(before).toBe(false);
    expect(mockedList).toHaveBeenCalledTimes(1);

    _clearTierCache();

    const after = await isPremiumUser({
      id: "user-refresh",
      email: "refresh@example.com",
    });
    expect(after).toBe(true);
    expect(mockedList).toHaveBeenCalledTimes(2);
  });

  it("returns false when no user is supplied", async () => {
    expect(await isPremiumUser(null)).toBe(false);
    expect(await isPremiumUser(undefined)).toBe(false);
    expect(mockedList).not.toHaveBeenCalled();
  });
});

describe("getUserTier", () => {
  it("mirrors isPremiumUser by returning 'premium' for active entitlements", async () => {
    mockedList.mockResolvedValueOnce(premiumActive());

    const tier = await getUserTier({
      id: "user-tier-premium",
      email: "tier-premium@example.com",
    });

    expect(tier).toBe("premium");
  });

  it("returns 'free' when the user has no premium entitlement", async () => {
    mockedList.mockResolvedValueOnce(noEntitlements());

    const tier = await getUserTier({
      id: "user-tier-free",
      email: "tier-free@example.com",
    });

    expect(tier).toBe("free");
  });

  it("returns 'premium' for unlimited emails without an RC call", async () => {
    const tier = await getUserTier({
      id: "user-tier-unlimited",
      email: "niparrotta@gmail.com",
    });

    expect(tier).toBe("premium");
    expect(mockedList).not.toHaveBeenCalled();
  });
});

describe("isMeditationLockedForUser", () => {
  it("never locks anything for a premium user", async () => {
    mockedList.mockResolvedValue(premiumActive());

    const user = { id: "premium-user", email: "premium@example.com" };

    expect(
      await isMeditationLockedForUser(
        { isFree: false, isPremium: true },
        user,
      ),
    ).toBe(false);
    expect(
      await isMeditationLockedForUser(
        { isFree: true, isPremium: false },
        user,
      ),
    ).toBe(false);
  });

  it("locks premium meditations for a non-premium user", async () => {
    mockedList.mockResolvedValueOnce(noEntitlements());

    const locked = await isMeditationLockedForUser(
      { isFree: false, isPremium: true },
      { id: "free-user", email: "free@example.com" },
    );

    expect(locked).toBe(true);
  });

  it("does not lock free meditations for a non-premium user", async () => {
    mockedList.mockResolvedValueOnce(noEntitlements());

    const locked = await isMeditationLockedForUser(
      { isFree: true, isPremium: false },
      { id: "free-user", email: "free@example.com" },
    );

    expect(locked).toBe(false);
  });

  // Regression for task-403: a "user just upgraded" round-trip on the
  // server must flip a previously-locked premium meditation to unlocked
  // the moment the per-user tier cache is busted (which is what
  // `/api/auth/me?refresh=1` and `/api/auth/refresh-tier` do under the
  // hood after a successful purchase / restore on mobile). Without that
  // behaviour the user would keep getting `premium_required` on
  // /generate and 403s on /audio/:meditationId until the 60s TTL
  // elapsed naturally — exactly the gap the audit was meant to close.
  it("flips a premium meditation from locked to unlocked after _clearTierCache when the entitlement is now active (just-upgraded user)", async () => {
    mockedList
      .mockResolvedValueOnce(noEntitlements())
      .mockResolvedValueOnce(premiumActive());

    const user = { id: "just-upgraded-user", email: "upgraded@example.com" };
    const premiumMeditation = { isFree: false, isPremium: true };

    const beforeUpgrade = await isMeditationLockedForUser(
      premiumMeditation,
      user,
    );
    expect(beforeUpgrade).toBe(true);
    expect(mockedList).toHaveBeenCalledTimes(1);

    // Simulate the server-side cache invalidation that fires when the
    // mobile client calls `/api/auth/me?refresh=1` after a successful
    // RC purchase / restore.
    _clearTierCache(user.id);

    const afterUpgrade = await isMeditationLockedForUser(
      premiumMeditation,
      user,
    );
    expect(afterUpgrade).toBe(false);
    // Two RC round-trips total: one before cache-clear, one after.
    expect(mockedList).toHaveBeenCalledTimes(2);
  });
});
