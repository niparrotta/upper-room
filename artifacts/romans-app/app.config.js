/**
 * Dynamic Expo config — extends `app.json` with plugins whose values
 * must be read from environment variables / secrets at prebuild time.
 *
 * Currently a passthrough: no dynamic plugins are needed at this time.
 *
 * REMOVED:
 *  - `react-native-fbsdk-next` (Facebook SDK) — caused SIGABRT on
 *    iOS launch when required Info.plist keys were missing.
 *  - `expo-tracking-transparency@55.0.13` — version mismatched with
 *    Expo SDK 54 (expected ~6.0.8). Loaded as a TurboModule at
 *    startup, the version skew crashed the JS bridge with
 *    EXC_BAD_ACCESS on `com.meta.react.turbomodulemanager.queue`.
 *    The ATT prompt is no longer needed because the Facebook SDK is
 *    gone and PostHog/RevenueCat do not use IDFA.
 *
 * The static config in `app.json` is loaded first and passed in as
 * `config`; this function only adds dynamic plugins on top.
 */

module.exports = ({ config }) => config;
