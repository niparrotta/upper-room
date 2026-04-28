/**
 * No-op stand-in for `react-native-purchases` used ONLY by the dev /
 * Expo Go bundle. The real SDK calls
 * `new NativeEventEmitter(RNPurchases)` at module load — in Expo Go the
 * RNPurchases native module is null, so the constructor throws
 * `Invariant Violation: new NativeEventEmitter() requires a non-null
 * argument` and crashes the JS thread before React mounts.
 *
 * `lib/revenuecat.tsx` already short-circuits all real RC calls in
 * `__DEV__` / `executionEnvironment === "storeClient"` mode (its
 * `disabled` flag), so this stub mostly exists to make the static
 * import resolvable without crashing. Methods return harmless defaults
 * (free tier, no offerings) so any unguarded read still works.
 *
 * Real builds (EAS production / development client) link the real
 * native module — the metro/`require` swap in revenuecat.tsx selects
 * this stub strictly when `Constants.executionEnvironment ===
 * "storeClient"` (Expo Go).
 */
const noop = () => {};
const asyncNoop = async () => undefined;

const EMPTY_CUSTOMER_INFO = {
  entitlements: { active: {}, all: {} },
  activeSubscriptions: [],
  allPurchasedProductIdentifiers: [],
  nonSubscriptionTransactions: [],
  latestExpirationDate: null,
  originalApplicationVersion: null,
  originalPurchaseDate: null,
  requestDate: new Date().toISOString(),
  firstSeen: new Date().toISOString(),
  originalAppUserId: "expo-go-stub",
  managementURL: null,
  allExpirationDates: {},
  allPurchaseDates: {},
};

const EMPTY_OFFERINGS = { all: {}, current: null };

const Purchases = {
  LOG_LEVEL: { VERBOSE: "VERBOSE", DEBUG: "DEBUG", INFO: "INFO", WARN: "WARN", ERROR: "ERROR" },
  setLogLevel: noop,
  configure: noop,
  isConfigured: async () => false,
  getCustomerInfo: async () => EMPTY_CUSTOMER_INFO,
  getOfferings: async () => EMPTY_OFFERINGS,
  purchasePackage: async () => ({ customerInfo: EMPTY_CUSTOMER_INFO, productIdentifier: "stub" }),
  restorePurchases: async () => EMPTY_CUSTOMER_INFO,
  logIn: async () => ({ customerInfo: EMPTY_CUSTOMER_INFO, created: false }),
  logOut: async () => EMPTY_CUSTOMER_INFO,
  syncPurchases: asyncNoop,
  invalidateCustomerInfoCache: asyncNoop,
  setAttributes: noop,
  setEmail: noop,
  setDisplayName: noop,
  addCustomerInfoUpdateListener: () => noop,
  removeCustomerInfoUpdateListener: noop,
};

module.exports = Purchases;
module.exports.default = Purchases;
