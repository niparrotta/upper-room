/**
 * Dynamic Expo config — extends `app.json` with plugins whose values
 * must be read from environment variables / secrets at prebuild time.
 *
 * Currently used to:
 *   - Register the `expo-tracking-transparency` plugin so iOS gets a
 *     proper `NSUserTrackingUsageDescription` for the ATT prompt.
 *
 * The Facebook SDK plugin (`react-native-fbsdk-next`) was REMOVED
 * because the native module crashed the iOS app on launch (SIGABRT)
 * when its required Info.plist keys (`FacebookAppID`,
 * `FacebookClientToken`) were missing. To re-enable Meta App Events
 * see the recovery steps in `services/metaAnalytics.ts`.
 *
 * The static config in `app.json` is loaded first and passed in as
 * `config`; this function only adds the dynamic plugins on top.
 */

const ATT_PERMISSION_TEXT =
  "This identifier will be used to deliver personalized ads to you and to measure ad performance.";

module.exports = ({ config }) => {
  const plugins = Array.isArray(config.plugins) ? [...config.plugins] : [];

  plugins.push([
    "expo-tracking-transparency",
    { userTrackingPermission: ATT_PERMISSION_TEXT },
  ]);

  return {
    ...config,
    plugins,
  };
};
