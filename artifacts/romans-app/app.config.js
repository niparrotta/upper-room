/**
 * Dynamic Expo config — extends `app.json` with plugins whose values
 * must be read from environment variables / secrets at prebuild time.
 *
 * Currently used to:
 *   - Register the Facebook SDK config plugin (`react-native-fbsdk-next`)
 *     with the four required values: App ID, Client Token, Display Name,
 *     and a derived URL scheme. Only registered when all four env vars
 *     are present so local dev / PR previews keep building.
 *   - Register the `expo-tracking-transparency` plugin so iOS gets a
 *     proper `NSUserTrackingUsageDescription` for the ATT prompt even
 *     when the FB plugin is disabled.
 *
 * The static config in `app.json` is loaded first and passed in as
 * `config`; this function only adds the dynamic plugins on top.
 *
 * Env vars consumed (also documented in the README):
 *   - EXPO_PUBLIC_FB_APP_ID         — Facebook App ID
 *   - EXPO_PUBLIC_FB_CLIENT_TOKEN   — Facebook Client Token
 *   - EXPO_PUBLIC_FB_DISPLAY_NAME   — App display name (matches FB dashboard)
 *   - EXPO_PUBLIC_FB_PIXEL_ID       — Web Pixel ID (consumed by the landing page server)
 */

const ATT_PERMISSION_TEXT =
  "This identifier will be used to deliver personalized ads to you and to measure ad performance.";

module.exports = ({ config }) => {
  const plugins = Array.isArray(config.plugins) ? [...config.plugins] : [];

  // Always wire the ATT permission prompt text. Safe to register even
  // when the FB plugin is disabled — the prompt is a generic iOS
  // mechanism we may use for other SDKs later.
  plugins.push([
    "expo-tracking-transparency",
    { userTrackingPermission: ATT_PERMISSION_TEXT },
  ]);

  const fbAppId = process.env.EXPO_PUBLIC_FB_APP_ID;
  const fbClientToken = process.env.EXPO_PUBLIC_FB_CLIENT_TOKEN;
  const fbDisplayName = process.env.EXPO_PUBLIC_FB_DISPLAY_NAME;

  if (fbAppId && fbClientToken && fbDisplayName) {
    plugins.push([
      "react-native-fbsdk-next",
      {
        appID: fbAppId,
        clientToken: fbClientToken,
        displayName: fbDisplayName,
        // Facebook's URL scheme convention is "fb" + App ID. Required on
        // iOS so the SDK can complete deferred deep-links.
        scheme: `fb${fbAppId}`,
        // We initialize the SDK ourselves in `services/metaAnalytics.ts`
        // after the ATT prompt has been answered, so disable autoInit.
        isAutoInitEnabled: false,
        // Auto-log the install + activate events. The SDK guards these
        // by the ATT / advertiser-tracking flags we set at runtime.
        autoLogAppEventsEnabled: true,
        advertiserIDCollectionEnabled: true,
        iosUserTrackingPermission: ATT_PERMISSION_TEXT,
      },
    ]);
  }

  return {
    ...config,
    plugins,
  };
};
