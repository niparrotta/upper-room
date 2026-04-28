/**
 * Paywall screen smoke-tests.
 *
 * Covers the four behaviours premium revenue depends on:
 *   - Price renders from the RC offering's monthly package.
 *   - In test mode, Subscribe surfaces the in-app confirmation modal,
 *     and confirming triggers `purchase` + refreshes auth/customerInfo.
 *   - Restore tap calls into the RC restore flow.
 *   - When no offering is available, the screen renders a graceful
 *     "couldn't load" message instead of an empty CTA.
 */

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const refreshMock = vi.fn();
const refreshCustomerInfoMock = vi.fn();
const refreshOfferingsMock = vi.fn();
const purchaseMock = vi.fn();
const restoreMock = vi.fn();

let subscriptionState: ReturnType<typeof buildSubscriptionState>;

function buildSubscriptionState(overrides: Partial<SubscriptionShape> = {}) {
  const base: SubscriptionShape = {
    customerInfo: { entitlements: { active: {} } },
    offerings: { current: defaultOffering() },
    currentOffering: defaultOffering(),
    isSubscribed: false,
    isLoading: false,
    isFetching: false,
    purchase: purchaseMock,
    restore: restoreMock,
    refreshCustomerInfo: refreshCustomerInfoMock,
    refreshOfferings: refreshOfferingsMock,
    isPurchasing: false,
    isRestoring: false,
    purchaseError: null,
    restoreError: null,
    customerInfoError: null,
    offeringsError: null,
  };
  return { ...base, ...overrides };
}

interface SubscriptionShape {
  customerInfo: { entitlements: { active: Record<string, unknown> } };
  offerings: { current: ReturnType<typeof defaultOffering> | null } | null;
  currentOffering: ReturnType<typeof defaultOffering> | null;
  isSubscribed: boolean;
  isLoading: boolean;
  isFetching: boolean;
  purchase: typeof purchaseMock;
  restore: typeof restoreMock;
  refreshCustomerInfo: typeof refreshCustomerInfoMock;
  refreshOfferings: typeof refreshOfferingsMock;
  isPurchasing: boolean;
  isRestoring: boolean;
  purchaseError: Error | null;
  restoreError: Error | null;
  customerInfoError: Error | null;
  offeringsError: Error | null;
}

function defaultOffering() {
  const monthly = {
    identifier: "$rc_monthly",
    packageType: "MONTHLY",
    product: {
      identifier: "premium_monthly",
      title: "Romans 12:2 Premium",
      priceString: "$9.99",
      price: 9.99,
      currencyCode: "USD",
    },
  };
  return {
    identifier: "default",
    serverDescription: "Romans 12:2 Premium",
    monthly,
    availablePackages: [monthly],
  };
}

const isTestModeMock = vi.fn(() => true);

vi.mock("@/lib/revenuecat", () => ({
  useSubscription: () => subscriptionState,
  isRevenueCatTestMode: () => isTestModeMock(),
  getRevenueCatApiKeyMode: () => "test",
  getRevenueCatDiagnostics: () => ({
    mode: "test",
    platform: "ios",
    isDev: true,
    executionEnvironment: "storeClient",
    apiKeyPresent: true,
    apiKeyPrefix: "rcb_t",
    apiKeyLooksValid: true,
    initialised: true,
    bundleId: "com.niparrotta.romans122",
    appVersion: "1.0.0",
  }),
  REVENUECAT_ENTITLEMENT_IDENTIFIER: "premium",
  // Shared post-purchase / post-restore tier-flip helper. We mimic
  // the real helper's first iteration (one cache-busting `refresh`
  // call) and then return `false` synchronously, which keeps the
  // existing "refreshMock called once" assertions intact while
  // skipping the real 1.2s poll delays.
  waitForPremiumTier: vi.fn(
    async (
      refresh: (opts?: { force?: boolean }) => Promise<unknown>,
    ) => {
      await refresh({ force: true });
      return false;
    },
  ),
  PREMIUM_TIER_PROPAGATING_MESSAGE:
    "Premium is taking a moment to propagate. We'll unlock everything within a minute.",
  // The paywall now imports these two helpers from `@/lib/revenuecat`
  // for friendly error rendering. Tests don't care about exact wording,
  // only that the screen mounts and the empty-state copy still appears,
  // so we return shapes that match the real exports' interfaces.
  extractRevenueCatErrorDetails: (err: unknown) => ({
    code: null,
    readableErrorCode: null,
    underlyingErrorMessage: null,
    message:
      err && typeof err === "object" && "message" in err
        ? String((err as { message?: unknown }).message ?? "")
        : err == null
          ? null
          : String(err),
  }),
  classifyRevenueCatError: (err: unknown) => ({
    kind: "unknown" as const,
    // Intentionally distinct from the screen's headline copy
    // ("We couldn't load Premium right now.") so the empty-state
    // test's getByText still matches a single element.
    friendlyMessage: "Subscription service unavailable.",
    details: {
      code: null,
      readableErrorCode: null,
      underlyingErrorMessage: null,
      message:
        err && typeof err === "object" && "message" in err
          ? String((err as { message?: unknown }).message ?? "")
          : err == null
            ? null
            : String(err),
    },
    userCancelled: false,
  }),
}));

vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ refresh: refreshMock }),
}));

vi.mock("@/hooks/useColors", () => ({
  useColors: () => ({
    deepNavy: "#0A0E1A",
    midNavy: "#11182A",
    cream: "#F4EBD0",
    creamMuted: "#A8A092",
    gold: "#D4AF37",
  }),
}));

vi.mock("expo-haptics", () => ({
  notificationAsync: vi.fn(async () => {}),
  impactAsync: vi.fn(async () => {}),
  selectionAsync: vi.fn(async () => {}),
  NotificationFeedbackType: { Success: "success" },
  ImpactFeedbackStyle: { Medium: "medium" },
}));

const replaceMock = vi.fn();
const backMock = vi.fn();
const canGoBackMock = vi.fn(() => false);

vi.mock("expo-router", () => ({
  useRouter: () => ({
    replace: replaceMock,
    back: backMock,
    canGoBack: canGoBackMock,
  }),
  useLocalSearchParams: () => ({}),
  // Run the focus callback synchronously on mount so the screen
  // exercises the same auto-refetch path as a real focus event.
  useFocusEffect: (callback: () => void | (() => void)) => {
    React.useEffect(() => {
      const cleanup = callback();
      return typeof cleanup === "function" ? cleanup : undefined;
    }, [callback]);
  },
}));

vi.mock("expo-linear-gradient", () => ({
  LinearGradient: ({ children }: { children?: React.ReactNode }) =>
    React.createElement(React.Fragment, null, children ?? null),
}));

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

vi.mock("@expo/vector-icons", () => ({
  Feather: ({ name }: { name: string }) =>
    React.createElement("span", { "data-testid": `icon-${name}` }),
}));

import PaywallScreen from "../app/paywall";

beforeEach(() => {
  refreshMock.mockReset();
  refreshCustomerInfoMock.mockReset();
  refreshOfferingsMock.mockReset();
  purchaseMock.mockReset();
  restoreMock.mockReset();
  replaceMock.mockReset();
  backMock.mockReset();
  canGoBackMock.mockReset();
  canGoBackMock.mockReturnValue(false);
  isTestModeMock.mockReset();
  isTestModeMock.mockReturnValue(true);
  subscriptionState = buildSubscriptionState();
});

afterEach(() => {
  cleanup();
});

describe("PaywallScreen", () => {
  it("renders the price from currentOffering.monthly", () => {
    render(<PaywallScreen />);

    // Price label appears in both the price block and CTA copy.
    const matches = screen.getAllByText((_, node) =>
      Boolean(node?.textContent?.includes("$9.99")),
    );
    expect(matches.length).toBeGreaterThan(0);
  });

  it("opens the test-mode confirmation modal when Subscribe is tapped, then runs the purchase flow", async () => {
    purchaseMock.mockResolvedValueOnce({
      entitlements: { active: { premium: {} } },
    });
    refreshCustomerInfoMock.mockResolvedValueOnce(undefined);
    refreshMock.mockResolvedValueOnce(undefined);

    render(<PaywallScreen />);

    const subscribe = screen.getByLabelText("Subscribe to Premium");
    await act(async () => {
      fireEvent.click(subscribe);
    });

    expect(await screen.findByText(/Confirm test purchase/i)).toBeInTheDocument();

    const confirm = screen.getByLabelText("Confirm purchase");
    await act(async () => {
      fireEvent.click(confirm);
    });

    expect(purchaseMock).toHaveBeenCalledTimes(1);
    expect(purchaseMock.mock.calls[0]?.[0]).toMatchObject({
      identifier: "$rc_monthly",
    });
    // Mount fires the focus-effect refetch once; the purchase flow's
    // own post-purchase refresh is the second call.
    expect(refreshCustomerInfoMock).toHaveBeenCalledTimes(2);
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it("invokes the RC restore flow when Restore purchases is tapped", async () => {
    restoreMock.mockResolvedValueOnce({
      entitlements: { active: {} },
    });
    refreshCustomerInfoMock.mockResolvedValueOnce(undefined);
    refreshMock.mockResolvedValueOnce(undefined);

    render(<PaywallScreen />);

    const restore = screen.getByLabelText("Restore purchases");
    await act(async () => {
      fireEvent.click(restore);
    });

    expect(restoreMock).toHaveBeenCalledTimes(1);
    // Mount fires the focus-effect refetch once; the restore flow's
    // own post-restore refresh is the second call.
    expect(refreshCustomerInfoMock).toHaveBeenCalledTimes(2);
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it("renders the Terms of Use and Privacy Policy legal links", () => {
    render(<PaywallScreen />);

    const terms = screen.getByLabelText("Terms of Use");
    const privacy = screen.getByLabelText("Privacy Policy");

    expect(terms).toBeInTheDocument();
    expect(privacy).toBeInTheDocument();
    expect(terms.textContent).toMatch(/Terms of Use/i);
    expect(privacy.textContent).toMatch(/Privacy Policy/i);
  });

  it("opens the legal URLs through Linking when the legal links are tapped", async () => {
    const { Linking } = await import("react-native");
    const openSpy = vi
      .spyOn(Linking, "openURL")
      .mockResolvedValue(true as unknown as void);

    render(<PaywallScreen />);

    await act(async () => {
      fireEvent.click(screen.getByLabelText("Terms of Use"));
    });
    await act(async () => {
      fireEvent.click(screen.getByLabelText("Privacy Policy"));
    });

    expect(openSpy).toHaveBeenNthCalledWith(
      1,
      "https://www.apple.com/legal/internet-services/itunes/dev/stdeula/",
    );
    expect(openSpy).toHaveBeenNthCalledWith(
      2,
      "https://upperroomlearning.com/romans-privacy",
    );

    openSpy.mockRestore();
  });

  it("renders a graceful empty state when no offering is available", () => {
    subscriptionState = buildSubscriptionState({
      offerings: { current: null },
      currentOffering: null,
      offeringsError: new Error("offering missing"),
    });

    render(<PaywallScreen />);

    expect(
      screen.getByText(/couldn.t load Premium right now/i),
    ).toBeInTheDocument();
    // No CTA because there's no package to subscribe to.
    expect(screen.queryByLabelText("Subscribe to Premium")).toBeNull();
  });
});
