/**
 * RevenueCat public API keys — the single source of truth for the app.
 *
 * These are PUBLISHABLE CLIENT keys, not secrets. RevenueCat designed
 * them to be embedded in shipped app binaries, so committing them to
 * the repo is safe and is the standard pattern. Equivalent to the
 * Stripe publishable key or a Firebase web API key.
 *
 * Where to find these:
 *   https://app.revenuecat.com → Project Settings → API Keys
 *   - iOS:     "Public app-specific API key" starting with `appl_`
 *   - Android: "Public app-specific API key" starting with `goog_`
 *   - Test:    Test Store key starting with `rcb_` or `test_`
 *             (used in Expo Go, web preview, and dev builds)
 *
 * Why this file exists:
 *   The previous home for these values was `.env.local`, which is
 *   gitignored. Every time the project was zipped and re-downloaded,
 *   the keys vanished and the paywall failed on the next Xcode build
 *   with "Subscription service isn't reachable" (an RC
 *   `INVALID_CREDENTIALS_ERROR`). Storing them as committed string
 *   constants means every fresh download already has them — there is
 *   nothing to re-paste.
 *
 * Override path:
 *   `lib/revenuecat.tsx` still honours `EXPO_PUBLIC_REVENUECAT_*`
 *   environment variables when set, so EAS environment variables can
 *   override these per build profile if you ever need to. A missing
 *   env var no longer breaks anything.
 */

export const iosApiKey = "appl_gPLQMEiyNLOeQJccEcLeVQAIrqs";
export const androidApiKey = "goog_NOT_CONFIGURED";
export const testApiKey = "test_GTzoUKfXYUioOncEbtgOMHUeEFO";
