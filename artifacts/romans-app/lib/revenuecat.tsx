/**
 * RevenueCat client wiring for the Expo app.
 *
 * Single source of truth for:
 *   - Picking the right public API key per platform / build mode.
 *   - Configuring RC at app boot (idempotent).
 *   - Caching `customerInfo` and `offerings` via React Query so screens
 *     don't each hit the SDK independently.
 *   - Identifying / de-identifying the RC customer when our auth user
 *     changes (sign-in, sign-out, account swap).
 *
 * The "premium" entitlement gates access to premium meditations and
 * unlimited voice generation. Server-side gating in
 * `artifacts/api-server/src/lib/access.ts` is the actual enforcement
 * point — this module just drives the paywall UI and offers an
 * optimistic local mirror of the entitlement.
 */

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { Platform } from "react-native";
import Constants from "expo-constants";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CustomerInfo,
  PurchasesOffering,
  PurchasesOfferings,
  PurchasesPackage,
} from "react-native-purchases";

// `react-native-purchases` instantiates `new NativeEventEmitter(RNPurchases)`
// at module load. In Expo Go (Replit dev preview) the RNPurchases native
// module is null and the constructor throws, crashing the JS thread before
// React mounts. Swap to a no-op stub for the dev / Expo Go preview so the
// app can boot for visual / flow testing — `disabled` below already short-
// circuits all real RC calls in dev. EAS builds (development client,
// production, TestFlight, App Store) link the real native module and use
// the full SDK as before.
const _IS_EXPO_GO_RC =
  Constants.executionEnvironment === "storeClient";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const _RC_MOD: any = _IS_EXPO_GO_RC
  ? require("../services/purchasesStub.js")
  : require("react-native-purchases");
const Purchases: any = _RC_MOD.default ?? _RC_MOD;

import {
  androidApiKey as BAKED_ANDROID_API_KEY,
  iosApiKey as BAKED_IOS_API_KEY,
  testApiKey as BAKED_TEST_API_KEY,
} from "@/constants/revenuecatKeys";
import { useAuth } from "@/context/AuthContext";
import { trackEvent } from "@/services/analytics";

/**
 * Resolve a key by preferring the EAS-provided env var (per-build-profile
 * override) and falling back to the committed constant. Either source
 * may legitimately be empty; we normalise empty strings to `null` so
 * callers can use a simple boolean check.
 */
function _pickKey(envValue: string | undefined, baked: string): string | null {
  const env = envValue?.trim();
  if (env) return env;
  const trimmed = baked.trim();
  return trimmed.length > 0 ? trimmed : null;
}

const REVENUECAT_TEST_API_KEY = _pickKey(
  process.env.EXPO_PUBLIC_REVENUECAT_TEST_API_KEY,
  BAKED_TEST_API_KEY,
);
const REVENUECAT_IOS_API_KEY = _pickKey(
  process.env.EXPO_PUBLIC_REVENUECAT_IOS_API_KEY,
  BAKED_IOS_API_KEY,
);
const REVENUECAT_ANDROID_API_KEY = _pickKey(
  process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY,
  BAKED_ANDROID_API_KEY,
);

export const REVENUECAT_ENTITLEMENT_IDENTIFIER = "premium";

/**
 * Minimal shape `convergeServerTierInBackground` needs from the auth
 * `refresh` function. Defined structurally so callers don't have to
 * import the full `PublicUser` type just to satisfy the signature.
 */
type RefreshForTier = (
  opts?: { force?: boolean },
) => Promise<{ tier?: "free" | "premium" } | null>;

/**
 * Fire-and-forget background loop (Task #461) that nudges the server
 * to converge its per-user `tier` to `"premium"` after a successful
 * purchase or restore. The client unlocks everything immediately on
 * the strength of the RevenueCat SDK's confirmation (see
 * `setRcPremiumActive` on AuthContext) — this loop just keeps the
 * server-stamped tier in sync so any cold reads on this device, or
 * other devices the same user signs into, see the right tier as soon
 * as RevenueCat's webhook lands and the 60-second per-user cache is
 * cleared.
 *
 * Defaults are tuned to the server's 60s `tierCache` TTL: the first
 * nudge happens almost immediately so the local user payload picks
 * up the new monthly cap promptly, then a small handful of follow-up
 * attempts spread over ~30s so a slow webhook still lands in this
 * window. Errors are swallowed — this is best-effort background
 * convergence and must never surface a failure to the user.
 *
 * Stops as soon as the server reports `tier === "premium"`. Never
 * blocks the UI: callers should invoke without `await`.
 */
export function convergeServerTierInBackground(
  refresh: RefreshForTier,
  opts?: { attempts?: number; delayMs?: number },
): void {
  const attempts = opts?.attempts ?? 6;
  const delayMs = opts?.delayMs ?? 5000;
  let i = 0;
  const tick = async () => {
    if (i >= attempts) return;
    i += 1;
    try {
      const me = await refresh({ force: true });
      if (me?.tier === "premium") return;
    } catch {
      // Ignore — background convergence never surfaces errors.
    }
    if (i < attempts) {
      setTimeout(() => {
        void tick();
      }, delayMs);
    }
  };
  // Fire the first attempt immediately (still async/non-blocking) so
  // the local user payload and any future cold read pick up the new
  // tier as soon as the server's RevenueCat lookup catches up.
  void tick();
}

/**
 * Awaitable sibling of `convergeServerTierInBackground` (Task #498).
 *
 * Used by surfaces that need to gate a follow-up action — most
 * notably the "Create in My Voice" button on Library and the
 * "Generate all in my voice" button on Profile — on the server
 * actually reporting `tier === "premium"` before they fire the bulk
 * generate loop. Without this gate a freshly-purchased subscription
 * races the server's 60s `tierCache` and every item in the bulk
 * loop hits a 403 needlessly, which surfaces as the "Finishing up
 * your upgrade" entitlement banner being the default outcome of an
 * otherwise successful upgrade.
 *
 * Each attempt calls `refresh({ force: true })` so the per-user
 * tier cache is busted on every poll. Returns `true` as soon as the
 * server confirms premium; returns `false` after the timeout so the
 * caller can fall through to the existing entitlement banner safety
 * net rather than spinning forever.
 *
 * Defaults: ~12s total budget with mild backoff (1s → ~3s) — fits
 * inside a "felt as one tap" UI window while still giving RC's
 * webhook → server cache invalidate path a real chance to land.
 */
export async function awaitServerTierPremium(
  refresh: RefreshForTier,
  opts?: {
    timeoutMs?: number;
    initialDelayMs?: number;
    maxDelayMs?: number;
  },
): Promise<boolean> {
  const timeoutMs = opts?.timeoutMs ?? 12000;
  const initialDelayMs = opts?.initialDelayMs ?? 1000;
  const maxDelayMs = opts?.maxDelayMs ?? 3000;
  const start = Date.now();
  // First attempt is unconditional — it busts the per-user tier
  // cache and almost always resolves the common case where the
  // RevenueCat webhook already landed before this call started.
  try {
    const me = await refresh({ force: true });
    if (me?.tier === "premium") return true;
  } catch {
    // Network / refresh errors are non-fatal here — the next
    // attempt will retry, and a final timeout falls back to the
    // entitlement banner safety net on Profile.
  }
  let delay = initialDelayMs;
  while (Date.now() - start < timeoutMs) {
    const remaining = timeoutMs - (Date.now() - start);
    const wait = Math.min(delay, remaining);
    if (wait <= 0) break;
    await new Promise<void>((resolve) => setTimeout(resolve, wait));
    try {
      const me = await refresh({ force: true });
      if (me?.tier === "premium") return true;
    } catch {
      // Same as above — keep polling within the budget.
    }
    delay = Math.min(maxDelayMs, Math.round(delay * 1.5));
  }
  return false;
}

/**
 * `__DEV__` is true in Expo Go / development builds, where the App Store
 * and Play Store SDKs cannot fulfill purchases. `executionEnvironment ===
 * "storeClient"` covers Expo Go specifically. Web is also routed to the
 * test store so the same UI can be exercised from a browser preview.
 */
function getRevenueCatApiKey(): string | null {
  const useTestKey =
    __DEV__ ||
    Platform.OS === "web" ||
    Constants.executionEnvironment === "storeClient";

  if (useTestKey) return REVENUECAT_TEST_API_KEY;
  if (Platform.OS === "ios") return REVENUECAT_IOS_API_KEY;
  if (Platform.OS === "android") return REVENUECAT_ANDROID_API_KEY;
  return REVENUECAT_TEST_API_KEY;
}

/** True when the active RC API key is the Test Store key. Drives the
 *  in-app confirmation modal that stands in for the real Apple / Play
 *  purchase sheet. */
export function isRevenueCatTestMode(): boolean {
  return (
    __DEV__ ||
    Platform.OS === "web" ||
    Constants.executionEnvironment === "storeClient"
  );
}

/** Which API key the SDK is currently configured against. Useful for
 *  diagnostic logging — pairs with `isRevenueCatTestMode()` to tell us
 *  which storefront the device is talking to. */
export function getRevenueCatApiKeyMode(): "test" | "ios" | "android" {
  if (isRevenueCatTestMode()) return "test";
  if (Platform.OS === "ios") return "ios";
  if (Platform.OS === "android") return "android";
  return "test";
}

/**
 * Self-contained snapshot of *which* RevenueCat configuration the app
 * actually picked up at boot. Surfaced to the paywall so we can prove
 * — from device logs or the in-app diagnostic affordance — whether the
 * binary even has the right API key baked in.
 *
 * `apiKeyPrefix` is the first five characters of the configured key
 * ("appl_" for Apple, "goog_" for Google, "rcb_" for the Test Store)
 * which is enough to confirm the key targets the right store without
 * leaking the secret portion. `apiKeyPresent` is the load-bearing
 * field: when this is `false` on a real device, the EAS build never
 * received the relevant `EXPO_PUBLIC_REVENUECAT_*_API_KEY` and the
 * SDK call would fail with a configuration error rather than a
 * network error — the original "store didn't respond" symptom.
 */
export interface RevenueCatDiagnostics {
  mode: "test" | "ios" | "android";
  platform: typeof Platform.OS;
  isDev: boolean;
  executionEnvironment: string;
  apiKeyPresent: boolean;
  apiKeyPrefix: string | null;
  apiKeyLooksValid: boolean;
  initialised: boolean;
  bundleId: string | null;
  appVersion: string | null;
}

/** Expected first-five-char prefix for the active key, by storefront.
 *  RevenueCat has used these stable prefixes since 2020. */
function _expectedKeyPrefix(mode: "test" | "ios" | "android"): string[] {
  if (mode === "ios") return ["appl_"];
  if (mode === "android") return ["goog_"];
  // Test Store keys begin with "rcb_" (RevenueCat Billing) or
  // "test_" depending on dashboard generation; accept both.
  return ["rcb_", "test_"];
}

let initialised = false;

export function getRevenueCatDiagnostics(): RevenueCatDiagnostics {
  const mode = getRevenueCatApiKeyMode();
  const apiKey = getRevenueCatApiKey();
  const prefix = apiKey ? apiKey.slice(0, 5) : null;
  const expected = _expectedKeyPrefix(mode);
  return {
    mode,
    platform: Platform.OS,
    isDev: __DEV__,
    executionEnvironment: String(Constants.executionEnvironment ?? "unknown"),
    apiKeyPresent: Boolean(apiKey),
    apiKeyPrefix: prefix,
    apiKeyLooksValid: Boolean(prefix && expected.includes(prefix)),
    initialised,
    bundleId:
      (Constants.expoConfig?.ios?.bundleIdentifier as string | undefined) ??
      (Constants.expoConfig?.android?.package as string | undefined) ??
      null,
    appVersion: (Constants.expoConfig?.version as string | undefined) ?? null,
  };
}

/**
 * Best-effort extraction of the RevenueCat-specific fields the native
 * iOS / Android bridge attaches to thrown errors. These fields are
 * undocumented on the JS error type but are reliably present on
 * `PurchasesError` shapes returned by `Purchases.getOfferings()`,
 * `purchasePackage()`, `restorePurchases()`, etc. We pluck them
 * defensively so a future SDK shape change just produces `null`s
 * rather than throwing while building the diagnostic payload.
 *
 * Lives here (instead of in the paywall screen) so every UI surface
 * that touches RC — Profile's restore row, the paywall, future
 * surfaces — translates errors the same way.
 */
export interface RevenueCatErrorDetails {
  code: string | number | null;
  readableErrorCode: string | null;
  underlyingErrorMessage: string | null;
  message: string | null;
}

export function extractRevenueCatErrorDetails(
  err: unknown,
): RevenueCatErrorDetails {
  if (!err || typeof err !== "object") {
    return {
      code: null,
      readableErrorCode: null,
      underlyingErrorMessage: null,
      message: err == null ? null : String(err),
    };
  }
  const e = err as Record<string, unknown>;
  const userInfo = (e.userInfo ?? null) as Record<string, unknown> | null;
  const code =
    typeof e.code === "string" || typeof e.code === "number"
      ? (e.code as string | number)
      : null;
  const readableErrorCode =
    (typeof e.readableErrorCode === "string" ? e.readableErrorCode : null) ??
    (userInfo && typeof userInfo.readableErrorCode === "string"
      ? (userInfo.readableErrorCode as string)
      : null);
  const underlyingErrorMessage =
    typeof e.underlyingErrorMessage === "string"
      ? (e.underlyingErrorMessage as string)
      : null;
  const message =
    typeof e.message === "string" ? (e.message as string) : String(err);
  return { code, readableErrorCode, underlyingErrorMessage, message };
}

/**
 * Coarse classification of an RC SDK error into a category we can
 * render. Drives both the friendly user-facing message and whether
 * a surface should suppress the error entirely (e.g. an active
 * Premium user does not need to see "Invalid API Key" when Restore
 * Purchases is essentially a no-op for them).
 *
 * - `credentials`: the SDK rejected our public API key — the build
 *   was shipped without a (correct) `EXPO_PUBLIC_REVENUECAT_*_API_KEY`.
 *   Includes `INVALID_CREDENTIALS_ERROR`, `CONFIGURATION_ERROR`, and
 *   the literal "Invalid API Key" string the iOS bridge produces.
 * - `network`: transient connectivity / store reachability problem.
 * - `cancelled`: user backed out of the platform purchase sheet.
 * - `unknown`: anything else — we still surface a generic friendly
 *   string and keep the raw message available for diagnostics.
 */
export type RevenueCatErrorKind =
  | "credentials"
  | "network"
  | "cancelled"
  | "unknown";

export interface RevenueCatErrorClassification {
  kind: RevenueCatErrorKind;
  /** Plain-English message safe to render in the UI. */
  friendlyMessage: string;
  details: RevenueCatErrorDetails;
  /** True when the user backed out of the platform sheet — UI should
   *  stay silent rather than showing this as an error. */
  userCancelled: boolean;
}

export function classifyRevenueCatError(
  err: unknown,
): RevenueCatErrorClassification {
  const details = extractRevenueCatErrorDetails(err);
  const userCancelled =
    typeof err === "object" &&
    err !== null &&
    (err as { userCancelled?: boolean }).userCancelled === true;
  if (userCancelled) {
    return {
      kind: "cancelled",
      friendlyMessage: "Purchase cancelled.",
      details,
      userCancelled: true,
    };
  }
  const haystack = `${details.readableErrorCode ?? ""} ${details.message ?? ""} ${details.underlyingErrorMessage ?? ""}`;
  const codeStr = details.code != null ? String(details.code) : "";
  const looksLikeCredentials =
    /INVALID_CREDENTIALS|CONFIGURATION_ERROR|invalid api key|credentials issue/i.test(
      haystack,
    ) ||
    // RevenueCat error code 7 = INVALID_CREDENTIALS_ERROR on both
    // iOS and Android. Match the numeric form too because some RN
    // builds expose the error as an integer rather than the string.
    codeStr === "7";
  if (looksLikeCredentials) {
    return {
      kind: "credentials",
      friendlyMessage:
        "Subscription service isn't reachable right now. You can still use the app.",
      details,
      userCancelled: false,
    };
  }
  if (/network|connection|offline|timeout|fetch/i.test(haystack)) {
    return {
      kind: "network",
      friendlyMessage:
        "Couldn't reach the store — check your connection and try again.",
      details,
      userCancelled: false,
    };
  }
  return {
    kind: "unknown",
    friendlyMessage: "Something went wrong. Please try again in a moment.",
    details,
    userCancelled: false,
  };
}

const _readyListeners = new Set<() => void>();

function _subscribeReady(cb: () => void): () => void {
  _readyListeners.add(cb);
  return () => {
    _readyListeners.delete(cb);
  };
}

function _isReady(): boolean {
  return initialised;
}

function _notifyReady(): void {
  for (const cb of _readyListeners) {
    try {
      cb();
    } catch {}
  }
}

/**
 * Reactively reports whether `initializeRevenueCat()` has finished.
 * Used to gate React Query auto-fetches so we never call into the
 * Purchases SDK before `Purchases.configure()` has run — calling RC
 * methods before configure throws an NSException that crashes the
 * iOS bridge during TurboModule conversion (TestFlight build 7).
 */
export function useIsRevenueCatReady(): boolean {
  return useSyncExternalStore(_subscribeReady, _isReady, _isReady);
}

/**
 * Configure RevenueCat exactly once per app process. Safe to call
 * multiple times — subsequent calls no-op. Throws synchronously if
 * env keys are missing so the caller can surface a clear error.
 */
export function initializeRevenueCat(): void {
  if (initialised) return;
  const mode = getRevenueCatApiKeyMode();
  const apiKey = getRevenueCatApiKey();
  if (!apiKey) {
    console.warn(
      `[RevenueCat] No API key found in env for mode=${mode} — skipping configure. Premium features will be inactive until the corresponding EXPO_PUBLIC_REVENUECAT_*_API_KEY is set in EAS environment variables (and the build profile has \`environment: "${mode === "test" ? "preview" : "production"}"\` so EAS pulls it).`,
    );
    return;
  }
  // Sanity check the key prefix so a wrong-store key (e.g. an Android
  // key shipped in an iOS build) surfaces in device logs instead of
  // hiding behind an opaque "store didn't respond" later.
  const expected = _expectedKeyPrefix(mode);
  const actualPrefix = apiKey.slice(0, 5);
  if (!expected.includes(actualPrefix)) {
    console.warn(
      `[RevenueCat] API key prefix "${actualPrefix}" doesn't match expected ${JSON.stringify(expected)} for mode=${mode}. The SDK will configure but offerings will likely fail — check the EXPO_PUBLIC_REVENUECAT_*_API_KEY values in EAS.`,
    );
  }
  Purchases.setLogLevel(
    __DEV__ ? Purchases.LOG_LEVEL.DEBUG : Purchases.LOG_LEVEL.WARN,
  );
  Purchases.configure({ apiKey });
  initialised = true;
  _notifyReady();
  console.log("[RevenueCat] configured", {
    mode,
    apiKeyPrefix: actualPrefix,
    bundleId:
      (Constants.expoConfig?.ios?.bundleIdentifier as string | undefined) ??
      (Constants.expoConfig?.android?.package as string | undefined) ??
      null,
  });
}

function useSubscriptionContext() {
  const queryClient = useQueryClient();
  const ready = useIsRevenueCatReady();
  const { token } = useAuth();

  const customerInfoQuery = useQuery<CustomerInfo>({
    queryKey: ["revenuecat", "customer-info"],
    queryFn: () => Purchases.getCustomerInfo(),
    enabled: ready,
    staleTime: 60 * 1000,
  });

  const offeringsQuery = useQuery<PurchasesOfferings>({
    queryKey: ["revenuecat", "offerings"],
    queryFn: () => Purchases.getOfferings(),
    enabled: ready,
    staleTime: 5 * 60 * 1000,
  });

  const purchaseMutation = useMutation<CustomerInfo, Error, PurchasesPackage>({
    mutationFn: async (packageToPurchase: PurchasesPackage) => {
      const { customerInfo } = (await Purchases.purchasePackage(
        packageToPurchase,
      )) as { customerInfo: CustomerInfo };
      return customerInfo;
    },
    onSuccess: (customerInfo, packageToPurchase) => {
      void queryClient.invalidateQueries({
        queryKey: ["revenuecat", "customer-info"],
      });
      // Fire `subscription_started` only when the purchase actually
      // produced an active premium entitlement. Restores live in a
      // separate mutation and intentionally don't fire this event.
      const entitlementActive = Boolean(
        customerInfo?.entitlements?.active?.[REVENUECAT_ENTITLEMENT_IDENTIFIER],
      );
      if (entitlementActive) {
        trackEvent(token, "subscription_started", {
          productIdentifier:
            packageToPurchase?.product?.identifier ?? null,
          packageIdentifier: packageToPurchase?.identifier ?? null,
        });
      }
    },
  });

  const restoreMutation = useMutation<CustomerInfo, Error, void>({
    mutationFn: () => Purchases.restorePurchases() as Promise<CustomerInfo>,
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: ["revenuecat", "customer-info"],
      }),
  });

  const customerInfo = customerInfoQuery.data ?? null;
  const offerings: PurchasesOfferings | null = offeringsQuery.data ?? null;
  const currentOffering: PurchasesOffering | null = offerings?.current ?? null;

  const isSubscribed = useMemo(() => {
    if (!customerInfo) return false;
    return Boolean(
      customerInfo.entitlements.active[REVENUECAT_ENTITLEMENT_IDENTIFIER],
    );
  }, [customerInfo]);

  const refreshCustomerInfo = useCallback(async () => {
    await queryClient.invalidateQueries({
      queryKey: ["revenuecat", "customer-info"],
    });
  }, [queryClient]);

  const refreshOfferings = useCallback(async () => {
    await queryClient.invalidateQueries({
      queryKey: ["revenuecat", "offerings"],
    });
  }, [queryClient]);

  return {
    customerInfo,
    offerings,
    currentOffering,
    isSubscribed,
    isLoading: customerInfoQuery.isLoading || offeringsQuery.isLoading,
    isFetching: customerInfoQuery.isFetching || offeringsQuery.isFetching,
    purchase: purchaseMutation.mutateAsync,
    restore: restoreMutation.mutateAsync,
    refreshCustomerInfo,
    refreshOfferings,
    isPurchasing: purchaseMutation.isPending,
    isRestoring: restoreMutation.isPending,
    purchaseError: purchaseMutation.error as Error | null,
    restoreError: restoreMutation.error as Error | null,
    customerInfoError: customerInfoQuery.error as Error | null,
    offeringsError: offeringsQuery.error as Error | null,
  };
}

type SubscriptionContextValue = ReturnType<typeof useSubscriptionContext>;
const Context = createContext<SubscriptionContextValue | null>(null);

export function SubscriptionProvider({
  children,
  userId,
}: {
  children: React.ReactNode;
  /** Stable identifier for the signed-in user (our DB id). When this
   *  changes we call `Purchases.logIn` so RC can attribute purchases
   *  to the correct customer. `null` triggers `Purchases.logOut`. */
  userId: string | null;
}) {
  const value = useSubscriptionContext();
  const queryClient = useQueryClient();
  const lastUserIdRef = useRef<string | null | undefined>(undefined);
  const { setRcPremiumActive } = useAuth();

  /**
   * Push the SDK-confirmed premium entitlement into AuthContext as
   * the optimistic tier override (Task #461). This is what makes
   * every `isPremiumUser(user)` / `isMeditationLockedForUser` call
   * site flip to unlocked the moment the customerInfo cache reports
   * the entitlement — without waiting on the server `/me` round-trip.
   *
   * Gated on `userId` so an anonymous RC session (signed-out device)
   * cannot ever flip the app into a "premium" state. When the user
   * signs out we explicitly clear the override too, even if the SDK
   * still reports an entitlement against the now-anonymous customer.
   */
  useEffect(() => {
    if (!userId) {
      setRcPremiumActive(false);
      return;
    }
    const hasPremium = Boolean(
      value.customerInfo?.entitlements?.active?.[
        REVENUECAT_ENTITLEMENT_IDENTIFIER
      ],
    );
    setRcPremiumActive(hasPremium);
  }, [userId, value.customerInfo, setRcPremiumActive]);

  useEffect(() => {
    if (!initialised) return;
    if (lastUserIdRef.current === userId) return;
    lastUserIdRef.current = userId;

    let cancelled = false;
    (async () => {
      try {
        if (userId) {
          await Purchases.logIn(userId);
        } else {
          // logOut throws if the current user is already anonymous; swallow.
          try {
            await Purchases.logOut();
          } catch (err) {
            console.log("[RevenueCat] logOut no-op:", err);
          }
        }
      } catch (err) {
        console.warn("[RevenueCat] identity sync failed:", err);
      } finally {
        if (!cancelled) {
          await queryClient.invalidateQueries({
            queryKey: ["revenuecat", "customer-info"],
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [userId, queryClient]);

  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useSubscription(): SubscriptionContextValue {
  const ctx = useContext(Context);
  if (!ctx) {
    throw new Error(
      "useSubscription must be used within a SubscriptionProvider",
    );
  }
  return ctx;
}
