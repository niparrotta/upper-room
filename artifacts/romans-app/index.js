// ============================================================
// PushNotificationIOS deprecation crash polyfill — KEEP AT TOP.
// In React Native 0.79+ the legacy PushNotificationIOS module was
// removed but `react-native`'s exports still expose a deprecation
// getter. When any library does `import * as RN from "react-native"`
// (notably react-native-track-player and expo-av on cold start),
// Metro's wildcard importer fires every getter, including this one.
// The getter then tries to construct
// `new NativeEventEmitter(NativeModules.PushNotificationManager)` —
// but PushNotificationManager is null, so the constructor throws
// `Invariant Violation: new NativeEventEmitter() requires a non-null
// argument` and crashes the JS thread before React even mounts.
// We replace the getter with a no-op stub so the wildcard import
// succeeds. Anything that actually USES PushNotificationIOS (we don't,
// and shouldn't — push goes through expo-notifications) gets a no-op
// shim. Must run before ANY import that touches react-native via *.
// A duplicate of this same polyfill lives at the top of
// `app/_layout.tsx` as a defense-in-depth — both are idempotent.
// ============================================================
// eslint-disable-next-line @typescript-eslint/no-var-requires
const _RN_FOR_PUSH_STUB = require("react-native");
try {
  Object.defineProperty(_RN_FOR_PUSH_STUB, "PushNotificationIOS", {
    configurable: true,
    get: () => ({
      addEventListener: () => {},
      removeEventListener: () => {},
      requestPermissions: () =>
        Promise.resolve({ alert: false, badge: false, sound: false }),
      abandonPermissions: () => {},
      checkPermissions: (cb) =>
        cb({ alert: false, badge: false, sound: false }),
      getInitialNotification: () => Promise.resolve(null),
      getDeliveredNotifications: (cb) => cb([]),
      removeAllDeliveredNotifications: () => {},
      removeDeliveredNotifications: () => {},
      setApplicationIconBadgeNumber: () => {},
      getApplicationIconBadgeNumber: (cb) => cb(0),
      cancelLocalNotifications: () => {},
      cancelAllLocalNotifications: () => {},
      getScheduledLocalNotifications: (cb) => cb([]),
      presentLocalNotification: () => {},
      scheduleLocalNotification: () => {},
      getAuthorizationStatus: (cb) => cb(0),
    }),
  });
} catch {
  // Property may already be non-configurable on some RN versions;
  // safe to ignore — we only need this polyfill on RN >=0.79.
}

// ============================================================
// App entry point.
//
// We MUST register the react-native-track-player playback
// service BEFORE expo-router boots — the OS may bring the JS
// bundle back up cold from a lock-screen play tap (Android
// kills the JS VM aggressively when memory is tight) and the
// playback service is what wires that remote event back into
// our `TrackPlayer.*` calls. Doing it here, at module-load
// time, guarantees the registration runs before any screen
// mounts.
//
// Skipping this on web — RNTP's web shim has no native service
// and the browser's media-session controls are wired via the
// HTMLAudioElement we already use on web.
// ============================================================
import { Platform } from "react-native";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const _Constants = require("expo-constants").default;

// Skip on web (RNTP's web shim has no native service) AND on Expo Go
// (the Replit dev preview), where the RNTP native module isn't bundled
// and `require("react-native-track-player")` crashes with
// `new NativeEventEmitter(null)` at the very first line of its index.
// Real builds (EAS development client, EAS production, TestFlight,
// App Store) link the native module and run this registration normally.
const _IS_EXPO_GO_ENTRY =
  _Constants && _Constants.executionEnvironment === "storeClient";

if (Platform.OS !== "web" && !_IS_EXPO_GO_ENTRY) {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const TrackPlayer = require("react-native-track-player").default;
  TrackPlayer.registerPlaybackService(() =>
    require("./services/playbackBackgroundService"),
  );
}

// Re-export expo-router's entry. Order matters — the line above
// MUST run first so the playback service is registered before
// any screen has a chance to call into TrackPlayer.
require("expo-router/entry");
