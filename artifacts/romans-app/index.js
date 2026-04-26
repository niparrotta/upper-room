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

if (Platform.OS !== "web") {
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
