/**
 * Meta (Facebook) App Events sink for the Expo app.
 * ─────────────────────────────────────────────────
 * Mirrors the in-app `track()` events to the Facebook SDK so installs,
 * sessions, and a small set of high-signal in-app events (upgrade
 * prompts, upgrade started/completed) are attributed in Meta Ads
 * Manager alongside the existing PostHog stream.
 *
 * Design contract (matches `analyticsBoot.ts`):
 *   - Must NEVER throw. If env vars are missing, the SDK module is
 *     unavailable, or any SDK call rejects, the sink quietly degrades
 *     to a no-op so the app keeps running normally.
 *   - Idempotent — `initMetaAnalytics()` is safe to call more than once.
 *   - Respects iOS App Tracking Transparency (ATT). On first launch we
 *     show the prompt, then set the FB SDK's advertiser-tracking flag
 *     based on the user's choice before initialising the SDK.
 *
 * Env vars consumed (also documented in the README):
 *   - EXPO_PUBLIC_FB_APP_ID         — Facebook App ID
 *   - EXPO_PUBLIC_FB_CLIENT_TOKEN   — Facebook Client Token
 *   - EXPO_PUBLIC_FB_DISPLAY_NAME   — App display name
 *
 * If any of those are missing the sink stays uninstalled and Meta
 * tracking is silently disabled.
 */
import { Platform } from "react-native";

import { AnalyticsEvents, type AnalyticsSink } from "./analytics";

// FB SDK + ATT are only available on iOS / Android native builds. On
// web / Expo Go we keep the same module loadable but no-op everything,
// which is essential because `services/analyticsBoot.ts` runs at module
// load on every platform.
type FbSettings = {
  setAppID(id: string): void;
  setClientToken(token: string): void;
  setAppName(name: string): void;
  setAdvertiserTrackingEnabled(enabled: boolean): Promise<boolean> | void;
  setAdvertiserIDCollectionEnabled(enabled: boolean): void;
  setAutoLogAppEventsEnabled(enabled: boolean): void;
  setDataProcessingOptions(
    options: Array<string>,
    country?: number,
    state?: number,
  ): void;
  initializeSDK(): void;
};

type FbAppEventsLogger = {
  logEvent(eventName: string, parameters?: Record<string, string | number>): void;
  activateApp(): void;
};

let initialized = false;
let installed = false;
let appEventsLogger: FbAppEventsLogger | null = null;

/**
 * Map of internal event names → closest Meta standard event name. Events
 * not listed here are forwarded to Meta with their raw internal name so
 * custom funnels still work.
 *
 * Standard event names: https://developers.facebook.com/docs/app-events/reference
 */
const STANDARD_EVENT_NAMES: Record<string, string> = {
  // Free user saw the upgrade prompt — closest standard signal is
  // "ViewContent" (saw promotional content).
  [AnalyticsEvents.UPGRADE_PROMPT_SHOWN]: "fb_mobile_content_view",
  // Tapping "Upgrade" on the prompt is the start of the checkout funnel.
  [AnalyticsEvents.UPGRADE_PROMPT_UPGRADE_TAPPED]:
    "fb_mobile_initiated_checkout",
  // Entering the upgrade flow proper — also an "InitiatedCheckout" signal.
  [AnalyticsEvents.UPGRADE_STARTED]: "fb_mobile_initiated_checkout",
  // Voice clone + first custom meditation generated — terminal success of
  // the upgrade flow. Treated as a Subscribe-equivalent for attribution.
  [AnalyticsEvents.UPGRADE_COMPLETED]: "Subscribe",
};

/**
 * Strip out keys whose value is `undefined` / `null` and coerce booleans
 * to "true"/"false" — Meta App Events parameters only accept strings
 * and numbers per the SDK type signature.
 */
function normaliseParams(
  properties: Record<string, string | number | boolean | null | undefined>,
): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (value === undefined || value === null) continue;
    if (typeof value === "boolean") {
      out[key] = value ? "true" : "false";
      continue;
    }
    out[key] = value;
  }
  return out;
}

/**
 * Initialise the Meta SDK and install the App Events sink. Returns the
 * sink (so `analyticsBoot` can compose it with other sinks) or `null`
 * when Meta tracking is disabled — env vars missing, web platform, or
 * the SDK module failed to load.
 */
export async function initMetaAnalytics(): Promise<AnalyticsSink | null> {
  if (initialized) return installed ? metaSink : null;
  initialized = true;

  // Meta SDK has no web target — guard early so we don't crash bundlers
  // that statically resolve the require.
  if (Platform.OS !== "ios" && Platform.OS !== "android") {
    return null;
  }

  const appID = process.env.EXPO_PUBLIC_FB_APP_ID;
  const clientToken = process.env.EXPO_PUBLIC_FB_CLIENT_TOKEN;
  const displayName = process.env.EXPO_PUBLIC_FB_DISPLAY_NAME;

  if (!appID || !clientToken || !displayName) {
    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.log(
        "[meta] EXPO_PUBLIC_FB_APP_ID / CLIENT_TOKEN / DISPLAY_NAME not set — Meta App Events disabled.",
      );
    }
    return null;
  }

  let Settings: FbSettings | null = null;
  let AppEventsLogger: FbAppEventsLogger | null = null;
  try {
    // Loaded lazily so `import` of this module from web bundles (or
    // when the package is missing in dev) does not throw.
    const fbsdk = require("react-native-fbsdk-next") as {
      Settings: FbSettings;
      AppEventsLogger: FbAppEventsLogger;
    };
    Settings = fbsdk.Settings;
    AppEventsLogger = fbsdk.AppEventsLogger;
  } catch (err) {
    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.warn(
        "[meta] react-native-fbsdk-next not available — Meta App Events disabled:",
        err,
      );
    }
    return null;
  }

  if (!Settings || !AppEventsLogger) return null;

  try {
    // Push the configured identity to the SDK before init. These also
    // come from the config plugin (Info.plist / AndroidManifest.xml),
    // but setting them here is harmless and keeps web-launched dev
    // builds sane when prebuild hasn't been re-run.
    Settings.setAppID(appID);
    Settings.setClientToken(clientToken);
    Settings.setAppName(displayName);

    // iOS App Tracking Transparency. Request the prompt (the platform
    // remembers the user's answer, so subsequent calls are no-ops) and
    // forward the result into the FB SDK's advertiser-tracking flag.
    if (Platform.OS === "ios") {
      try {
        const att = await import("expo-tracking-transparency");
        if (att.isAvailable()) {
          const current = await att.getTrackingPermissionsAsync();
          const status =
            current.status === "undetermined"
              ? (await att.requestTrackingPermissionsAsync()).status
              : current.status;
          const granted = status === "granted";
          await Promise.resolve(
            Settings.setAdvertiserTrackingEnabled(granted),
          );
          Settings.setAdvertiserIDCollectionEnabled(granted);
        }
      } catch (err) {
        if (__DEV__) {
          // eslint-disable-next-line no-console
          console.warn(
            "[meta] ATT prompt failed — defaulting advertiser tracking to disabled:",
            err,
          );
        }
        await Promise.resolve(Settings.setAdvertiserTrackingEnabled(false));
        Settings.setAdvertiserIDCollectionEnabled(false);
      }
    } else {
      // Android: the SDK uses GAID gated by the system "limit ad
      // tracking" toggle; nothing for us to prompt.
      Settings.setAdvertiserIDCollectionEnabled(true);
    }

    Settings.setAutoLogAppEventsEnabled(true);
    Settings.initializeSDK();

    appEventsLogger = AppEventsLogger;
    installed = true;

    // Standard "app launched / session started" beacon so Meta Ads
    // Manager attributes the session even when no other event fires.
    try {
      AppEventsLogger.activateApp();
    } catch (err) {
      if (__DEV__) {
        // eslint-disable-next-line no-console
        console.warn("[meta] activateApp failed at init:", err);
      }
    }

    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.log("[meta] Facebook SDK initialised.");
    }

    return metaSink;
  } catch (err) {
    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.warn("[meta] Failed to initialise Facebook SDK:", err);
    }
    appEventsLogger = null;
    installed = false;
    return null;
  }
}

/**
 * Sink wired into `services/analytics.ts`. Forwards every internal
 * event to Meta App Events, translating the name to its closest Meta
 * standard event when one is mapped in `STANDARD_EVENT_NAMES`.
 */
const metaSink: AnalyticsSink = (event, properties) => {
  if (!appEventsLogger) return;
  try {
    const fbEventName = STANDARD_EVENT_NAMES[event] ?? event;
    appEventsLogger.logEvent(fbEventName, normaliseParams(properties));
  } catch {
    // Swallow — analytics must never throw into UI code.
  }
};

/**
 * Re-emit Meta's "session active" beacon. Call from the AppState
 * "active" listener so foreground-resumes are counted as sessions.
 * Safe no-op when Meta tracking isn't installed.
 */
export function logActivateApp(): void {
  if (!appEventsLogger) return;
  try {
    appEventsLogger.activateApp();
  } catch {
    // Swallow — never crash the UI for analytics.
  }
}
