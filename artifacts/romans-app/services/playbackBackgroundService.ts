/**
 * react-native-track-player background "playback service".
 * ─────────────────────────────────────────────────────────
 * RNTP runs a long-lived native foreground service (Android) /
 * AVAudioSession (iOS) that owns the audio. Whenever the OS sends a
 * remote control event — lock-screen play/pause, headset button, Siri
 * "next track", Bluetooth car-stereo skip — RNTP forwards it to JS via
 * the handler below.
 *
 * This file MUST be registered (`TrackPlayer.registerPlaybackService`)
 * once at app startup, BEFORE any UI mounts. We do that in `index.js`
 * at the artifact root so the registration runs before
 * `expo-router/entry` loads any screens.
 *
 * Keep this handler small and dependency-free — it can be invoked
 * while the JS bundle has only just been re-instantiated by the OS
 * (e.g. on Android after the app process was killed and the user hits
 * play from the lock-screen notification). Anything beyond simple
 * `TrackPlayer.*` calls is unsafe here.
 */
import TrackPlayer, { Event } from "react-native-track-player";

module.exports = async function PlaybackService(): Promise<void> {
  TrackPlayer.addEventListener(Event.RemotePlay, () => {
    TrackPlayer.play().catch(() => {});
  });

  TrackPlayer.addEventListener(Event.RemotePause, () => {
    TrackPlayer.pause().catch(() => {});
  });

  TrackPlayer.addEventListener(Event.RemoteStop, () => {
    TrackPlayer.stop().catch(() => {});
  });

  TrackPlayer.addEventListener(Event.RemoteNext, () => {
    TrackPlayer.skipToNext().catch(() => {});
  });

  TrackPlayer.addEventListener(Event.RemotePrevious, () => {
    TrackPlayer.skipToPrevious().catch(() => {});
  });

  TrackPlayer.addEventListener(Event.RemoteSeek, ({ position }) => {
    TrackPlayer.seekTo(position).catch(() => {});
  });

  TrackPlayer.addEventListener(Event.RemoteJumpForward, ({ interval }) => {
    TrackPlayer.seekBy(interval).catch(() => {});
  });

  TrackPlayer.addEventListener(Event.RemoteJumpBackward, ({ interval }) => {
    TrackPlayer.seekBy(-interval).catch(() => {});
  });
};
