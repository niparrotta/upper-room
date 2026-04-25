/**
 * Crash-isolation kill switch for native startup services.
 *
 * Set to `false` to ship a build that renders the UI with ZERO native
 * startup side-effects: no AsyncStorage hydration, no SecureStore read,
 * no PostHog init, no RevenueCat configure, no Meta SDK beacon, no
 * notification listener wiring, no push token registration. Used to
 * confirm whether the iOS launch crash is being caused by one of these
 * native calls vs. something deeper in React Native / Hermes.
 *
 * Re-enable order once the false build boots:
 *   1. AsyncStorage (Auth + Onboarding + Playlists hydration)
 *   2. analytics (PostHog)
 *   3. RevenueCat configure
 *   4. SubscriptionProvider auto-queries (customerInfo + offerings)
 *   5. Meta SDK
 *   6. notifications + tracking permissions
 */
export const ENABLE_STARTUP_SERVICES = false;
