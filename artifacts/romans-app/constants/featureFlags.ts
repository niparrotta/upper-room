/**
 * Crash-isolation kill switch for native startup services.
 *
 * ⚠️ MUST ship as `true`. The `false` mode disables AsyncStorage
 * hydration, SecureStore reads, RevenueCat, push notifications,
 * PostHog, and the Meta SDK — which means auth, onboarding, playlists
 * and the subscription context never resolve, and almost every button
 * in the app silently no-ops because it's wired to state that never
 * arrives. This caused the "buttons don't do anything" TestFlight
 * regression — see task-259.
 *
 * Why the flag still exists:
 * Previously TestFlight build 6 crashed on iOS launch with a Hermes
 * memory-corruption fault inside `addOp_RJS`, traced to native
 * TurboModule calls (PostHog + RevenueCat) firing at module load
 * before the JS bridge was ready. That root cause is now fixed in
 * `app/_layout.tsx` by deferring both initialisers into a `useEffect`
 * inside `RootLayout`, so they run after first render. The kill
 * switch is kept ONLY as a debugging escape hatch in case a future
 * regression reintroduces a similar startup crash and we need to
 * isolate it without re-shipping a broken-buttons build.
 *
 * If you ever set this to `false`, re-enable in this staged order so
 * you can isolate the culprit:
 *   1. AsyncStorage (Auth + Onboarding + Playlists hydration)
 *   2. analytics (PostHog)
 *   3. RevenueCat configure
 *   4. SubscriptionProvider auto-queries (customerInfo + offerings)
 *   5. Meta SDK
 *   6. notifications + tracking permissions
 */
export const ENABLE_STARTUP_SERVICES = true;
