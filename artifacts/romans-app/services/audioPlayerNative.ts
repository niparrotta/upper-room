/**
 * Native audio queue engine — react-native-track-player wrapper.
 * ──────────────────────────────────────────────────────────────
 * Replaces the previous expo-av silent-pad / setTimeout handoff. RNTP
 * runs the entire queue inside a long-lived native foreground service
 * (Android) / AVAudioSession (iOS) so playback survives lock-screen
 * and app-switch on its own — JS can be suspended without stalling
 * audio. See task-328.
 *
 * Web does NOT use this module — `MeditationContext` keeps the
 * existing HTMLAudioElement path on web. RNTP exposes a web shim, but
 * the bug we're fixing is iOS / Android specific and the web path is
 * already simple and reliable.
 *
 * Inter-track gap implementation:
 *   We don't rely on a JS setTimeout between tracks (would be
 *   suspended in the background on iOS). Instead we splice a bundled
 *   1-second silence MP3 between every pair of meditations. RNTP plays
 *   it from the same native queue with no JS involvement, so the gap
 *   is exactly preserved across lock-screen / background. The asset
 *   length is the only knob for the native gap — to change the gap,
 *   replace the bundled silence MP3 with a longer/shorter one.
 *
 * Loop modes (LoopMode → RNTP RepeatMode):
 *   off   → RepeatMode.Off    (queue ends after the last meditation)
 *   one   → RepeatMode.Track  (RNTP repeats whatever track is active)
 *   queue → RepeatMode.Queue  (RNTP wraps to index 0 after the end)
 *
 *   The "one" mode has one subtlety: if the active item is a silence
 *   pad (rare — only ~1s window between tracks), `RepeatMode.Track`
 *   would loop silence forever. The MeditationContext setLoopMode
 *   wrapper checks for this and skips off the silence pad first.
 */
import { Platform } from "react-native";
import Constants from "expo-constants";
import type {
  AddTrack,
  Track,
  RepeatMode as RepeatModeType,
  State as StateType,
} from "react-native-track-player";

// In Expo Go (Replit dev preview), `react-native-track-player`'s native
// module isn't bundled — touching the real module crashes immediately
// at import with `new NativeEventEmitter(null)`. Swap in a no-op stub
// so the rest of the app can still boot for visual / flow testing in
// the dev preview. Real builds (EAS development client, EAS production,
// TestFlight, App Store) link the real native module and use it.
const _IS_EXPO_GO_RNTP =
  Constants.executionEnvironment === "storeClient";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const _RNTP: any = _IS_EXPO_GO_RNTP
  ? require("./trackPlayerStub.web.js")
  : require("react-native-track-player");
const TrackPlayer: any = _RNTP.default ?? _RNTP;
const AppKilledPlaybackBehavior: any = _RNTP.AppKilledPlaybackBehavior;
const Capability: any = _RNTP.Capability;
const Event: any = _RNTP.Event;
const IOSCategory: any = _RNTP.IOSCategory;
const IOSCategoryMode: any = _RNTP.IOSCategoryMode;
const RepeatMode: any = _RNTP.RepeatMode;
const State: any = _RNTP.State;

import type { LoopMode, Meditation } from "@/context/MeditationContext";

// Bundled inter-track silence pad. Loaded as a Metro require so RNTP's
// `resolveAssetSource` can hand the audio engine a file:// URL to the
// bundled resource. The asset's duration IS the inter-track gap on
// native (RNTP plays it like any other track) — keep encoding (MPEG
// layer III, mono, 44.1 kHz, ~56 kbps) identical to other meditations
// so the audio engine doesn't have to re-init on the boundary.
//
// eslint-disable-next-line @typescript-eslint/no-var-requires
const SILENCE_PAD_MODULE = require("@/assets/audio/silence_1s.mp3");

// Custom marker we attach to every track in the queue so the JS side
// can tell silence pads apart from real meditations when reacting to
// `PlaybackActiveTrackChanged` events.
type TrackKind = "meditation" | "silence";

interface TrackMetaBase {
  kind: TrackKind;
}

interface MeditationTrackMeta extends TrackMetaBase {
  kind: "meditation";
  meditationId: string;
  /** Index into the user-facing queue of meditation indices. */
  queuePos: number;
}

interface SilenceTrackMeta extends TrackMetaBase {
  kind: "silence";
}

export type TrackMeta = MeditationTrackMeta | SilenceTrackMeta;

/**
 * Per-meditation input for `setQueue`. The caller has already resolved
 * each meditation to a playable URI (custom voice cache, bundled
 * narrator, downloaded asset, etc.) and is responsible for surfacing
 * an empty/null URL as a skip — the queue builder drops them.
 */
export interface MeditationQueueItem {
  meditation: Meditation;
  /** Playable URI (file:// for local cache, https:// for streamed). */
  uri: string | null;
  /** 0-based index into the user-facing meditation index queue. */
  queuePos: number;
}

let setupPromise: Promise<void> | null = null;

/**
 * Idempotent player setup. Safe to call from many sites; only the
 * first call does work, the rest await the same promise. RNTP's
 * `setupPlayer` will throw if called twice — this wrapper hides that.
 */
export async function ensurePlayerReady(): Promise<void> {
  if (Platform.OS === "web") return;
  if (setupPromise) return setupPromise;
  setupPromise = (async () => {
    try {
      await TrackPlayer.setupPlayer({
        // iOS: Playback category + DoNotMix mirrors the old expo-av
        // setAudioModeAsync({ playsInSilentModeIOS: true,
        // staysActiveInBackground: true, interruptionModeIOS:
        // DoNotMix }) so existing user expectations carry over.
        iosCategory: IOSCategory.Playback,
        iosCategoryMode: IOSCategoryMode.SpokenAudio,
        // SpokenAudio category lets the OS treat us like a podcast app:
        // ducking, AirPlay, and CarPlay all behave correctly.
        autoHandleInterruptions: true,
      });
    } catch (err: unknown) {
      // setupPlayer throws "player_already_initialized" on a second
      // invocation (e.g. Fast Refresh in dev). That's a successful
      // no-op for us. Re-throw any other error so the caller sees it.
      const code =
        typeof err === "object" && err && "code" in err
          ? String((err as { code: unknown }).code)
          : "";
      if (
        code !== "player_already_initialized" &&
        !String(err).includes("already")
      ) {
        throw err;
      }
    }

    await TrackPlayer.updateOptions({
      // Lock-screen / Now Playing controls. Play, Pause, Skip ±, Seek.
      // Stop is intentionally omitted — there's no UX surface for it
      // and it can't be hidden from the Android compact notification
      // if listed.
      capabilities: [
        Capability.Play,
        Capability.Pause,
        Capability.SkipToNext,
        Capability.SkipToPrevious,
        Capability.SeekTo,
      ],
      compactCapabilities: [
        Capability.Play,
        Capability.Pause,
        Capability.SkipToNext,
        Capability.SkipToPrevious,
      ],
      notificationCapabilities: [
        Capability.Play,
        Capability.Pause,
        Capability.SkipToNext,
        Capability.SkipToPrevious,
        Capability.SeekTo,
      ],
      progressUpdateEventInterval: 0.5,
      android: {
        // Continue audio when the user swipes the app away. RNTP keeps
        // the foreground service / notification alive so the user can
        // pause from the lock screen even with the app process gone.
        // This mirrors the previous expo-av behavior where playback
        // simply kept going as long as the OS allowed it.
        appKilledPlaybackBehavior:
          AppKilledPlaybackBehavior.ContinuePlayback,
      },
    });
  })();
  return setupPromise;
}

/** Map our LoopMode enum to RNTP's RepeatMode. */
export function loopModeToRepeatMode(mode: LoopMode): RepeatModeType {
  switch (mode) {
    case "one":
      return RepeatMode.Track;
    case "queue":
      return RepeatMode.Queue;
    case "off":
    default:
      return RepeatMode.Off;
  }
}

let silenceUrl = "";

function getSilenceUrl(): string {
  if (silenceUrl) return silenceUrl;
  // RNTP accepts either a `require()` module id directly or a URL. We
  // resolve the asset upfront so it appears as a normal `file://` (or
  // bundled URI) entry in the queue and is identical to a remote URL
  // from the engine's POV. This keeps the code path uniform.
  //
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const resolveAssetSource = require("react-native/Libraries/Image/resolveAssetSource").default;
  const resolved = resolveAssetSource(SILENCE_PAD_MODULE);
  silenceUrl = resolved?.uri ?? "";
  return silenceUrl;
}

/**
 * Build a single silence-pad track. Each silence is given a unique id
 * so RNTP doesn't dedupe them and so our `PlaybackActiveTrackChanged`
 * listener can tell them apart from each other.
 */
function makeSilenceTrack(slot: number): AddTrack {
  return {
    id: `__silence__${slot}`,
    url: getSilenceUrl(),
    title: "",
    artist: "",
    // Custom marker — RNTP preserves arbitrary fields on the track.
    meta: { kind: "silence" } satisfies SilenceTrackMeta,
  };
}

/**
 * Build a meditation track with all the metadata the lock-screen Now
 * Playing card / Android media notification will display.
 */
function makeMeditationTrack(item: MeditationQueueItem): AddTrack {
  const { meditation, uri, queuePos } = item;
  return {
    // Unique per (meditation, queue position) so RNTP doesn't merge
    // duplicate meditations in a long queue.
    id: `${meditation.id}__${queuePos}`,
    url: uri ?? "",
    title: meditation.title,
    artist: meditation.scripture,
    album: "Romans 12:2",
    meta: {
      kind: "meditation",
      meditationId: meditation.id,
      queuePos,
    } satisfies MeditationTrackMeta,
  };
}

/**
 * Build the RNTP queue from a list of resolved meditations. Inserts a
 * silence pad between each pair of meditations (but not before the
 * first or after the last) so the inter-track gap survives
 * lock-screen / background suspension without any JS intervention.
 *
 * Items with a null URI are silently skipped — same contract as the
 * previous JS queue runner's "consecutive failures" path.
 */
export function buildTrackQueue(items: MeditationQueueItem[]): AddTrack[] {
  const playable = items.filter((it) => !!it.uri);
  if (playable.length === 0) return [];
  const out: AddTrack[] = [];
  let silenceSlot = 0;
  for (let i = 0; i < playable.length; i++) {
    out.push(makeMeditationTrack(playable[i]));
    if (i < playable.length - 1) {
      out.push(makeSilenceTrack(silenceSlot++));
    }
  }
  return out;
}

/**
 * Decode the meta tag we attached to a track at queue-build time. RNTP
 * round-trips arbitrary fields, so we can read them back here.
 */
export function readTrackMeta(track: Track | undefined | null): TrackMeta | null {
  if (!track) return null;
  const meta = (track as Track & { meta?: unknown }).meta;
  if (!meta || typeof meta !== "object") return null;
  const kind = (meta as { kind?: unknown }).kind;
  if (kind === "meditation") {
    return meta as MeditationTrackMeta;
  }
  if (kind === "silence") {
    return meta as SilenceTrackMeta;
  }
  return null;
}

/**
 * Replace the entire queue and start playback at `startQueuePos`
 * (index into the *user-facing* queue of meditations, not into the
 * RNTP track list — the latter contains silence pads).
 */
export async function setQueueAndPlay(
  items: MeditationQueueItem[],
  loopMode: LoopMode,
  startQueuePos = 0,
): Promise<void> {
  await ensurePlayerReady();
  const tracks = buildTrackQueue(items);
  await TrackPlayer.reset();
  if (tracks.length === 0) return;
  await TrackPlayer.add(tracks);
  await TrackPlayer.setRepeatMode(loopModeToRepeatMode(loopMode));
  // Translate user-facing queuePos (meditation count) → RNTP index
  // (meditation count + silence pads). With one silence between each
  // pair, RNTP index = queuePos * 2.
  const rntpIndex = Math.min(startQueuePos * 2, tracks.length - 1);
  if (rntpIndex > 0) {
    await TrackPlayer.skip(rntpIndex);
  }
  await TrackPlayer.play();
}

/**
 * Skip to a different meditation within the currently-loaded queue.
 *
 * Translates a user-facing queue position (the Nth meditation in
 * playback order) to the matching RNTP track index by walking the
 * queue and counting meditation-kind tracks. This is robust to
 * mid-playback queue mutations (add / remove) — we never rely on
 * a stored position field that could go stale.
 */
export async function skipToQueuePos(queuePos: number): Promise<void> {
  const queue = await TrackPlayer.getQueue();
  let count = 0;
  for (let i = 0; i < queue.length; i++) {
    const meta = readTrackMeta(queue[i]);
    if (meta?.kind === "meditation") {
      if (count === queuePos) {
        await TrackPlayer.skip(i);
        await TrackPlayer.play();
        return;
      }
      count++;
    }
  }
}

/**
 * Compute the user-facing queue position (Nth meditation in playback
 * order) of the currently-active track. Returns -1 when no track is
 * active or the active track is the inter-track silence pad.
 */
export async function computeActiveQueuePos(): Promise<number> {
  const activeIdx = await TrackPlayer.getActiveTrackIndex();
  if (typeof activeIdx !== "number") return -1;
  const queue = await TrackPlayer.getQueue();
  let count = 0;
  for (let i = 0; i <= activeIdx && i < queue.length; i++) {
    const meta = readTrackMeta(queue[i]);
    if (meta?.kind === "meditation") {
      if (i === activeIdx) return count;
      count++;
    }
  }
  return -1;
}

/**
 * Skip to the next meditation in the queue, jumping over the silence
 * pad. RNTP's built-in `skipToNext` would land on the silence track
 * itself; we want the next *meditation*. If we're already on the
 * last meditation, falls through to RNTP's default (which respects
 * the current RepeatMode).
 */
export async function skipToNextMeditation(): Promise<void> {
  const idx = await TrackPlayer.getActiveTrackIndex();
  if (typeof idx !== "number") return;
  const queue = await TrackPlayer.getQueue();
  for (let i = idx + 1; i < queue.length; i++) {
    const meta = readTrackMeta(queue[i]);
    if (meta?.kind === "meditation") {
      await TrackPlayer.skip(i);
      await TrackPlayer.play();
      return;
    }
  }
  // Past the last meditation. Defer to RNTP's repeat-mode behaviour
  // (Queue → wrap to start, Off → end of queue, Track → already
  // looping current).
  await TrackPlayer.skipToNext().catch(() => {});
}

/**
 * Skip to the previous meditation in the queue, jumping over the
 * silence pad. Symmetric counterpart of `skipToNextMeditation`.
 */
export async function skipToPreviousMeditation(): Promise<void> {
  const idx = await TrackPlayer.getActiveTrackIndex();
  if (typeof idx !== "number") return;
  const queue = await TrackPlayer.getQueue();
  for (let i = idx - 1; i >= 0; i--) {
    const meta = readTrackMeta(queue[i]);
    if (meta?.kind === "meditation") {
      await TrackPlayer.skip(i);
      await TrackPlayer.play();
      return;
    }
  }
  // Already on the first meditation; restart it from position 0 to
  // mirror typical media-player UX.
  await TrackPlayer.seekTo(0).catch(() => {});
}

/**
 * Apply a new loop mode. Includes the "active is silence" guard
 * described in the file header: if we're switching to RepeatMode.Track
 * while the current track is the inter-track silence pad, skipping
 * over the pad first prevents looping silence forever.
 */
export async function applyLoopMode(mode: LoopMode): Promise<void> {
  if (mode === "one") {
    const active = await TrackPlayer.getActiveTrack();
    const meta = readTrackMeta(active);
    if (meta?.kind === "silence") {
      await skipToNextMeditation();
    }
  }
  await TrackPlayer.setRepeatMode(loopModeToRepeatMode(mode));
}

/**
 * Append a single meditation to the end of the running queue,
 * preceded by an inter-track silence pad. Used by `addToQueue` when
 * playback is already running so the new track plays after the
 * current queue finishes — no interruption to the active track.
 */
export async function appendToQueue(item: MeditationQueueItem): Promise<void> {
  if (!item.uri) return;
  const queue = await TrackPlayer.getQueue();
  // Pick a silence slot id that doesn't collide with any existing
  // silence in the queue (collisions confuse RNTP's id-based dedupe).
  let slot = 0;
  for (const t of queue) {
    const m = readTrackMeta(t);
    if (m?.kind === "silence") slot++;
  }
  await TrackPlayer.add([makeSilenceTrack(slot), makeMeditationTrack(item)]);
}

/**
 * Remove every track (meditation + adjacent silence pad) belonging
 * to a given user-facing queue position. Used by `removeFromQueue`
 * to keep the TP queue in sync with the React queue when the user
 * swipes a track out.
 *
 * Removing the *current* track is the caller's responsibility — they
 * must skip away first or accept that RNTP will jump to the next
 * available track.
 */
export async function removeQueuePos(queuePos: number): Promise<void> {
  const queue = await TrackPlayer.getQueue();
  let count = 0;
  let targetIdx = -1;
  for (let i = 0; i < queue.length; i++) {
    const meta = readTrackMeta(queue[i]);
    if (meta?.kind === "meditation") {
      if (count === queuePos) {
        targetIdx = i;
        break;
      }
      count++;
    }
  }
  if (targetIdx < 0) return;
  const indices: number[] = [targetIdx];
  // Drop the adjacent silence pad too — preferring the one AFTER the
  // removed track (so the previous gap stays intact for the still-
  // present prior meditation), and falling back to the one BEFORE
  // when the removed track was the last item in the queue.
  const after = readTrackMeta(queue[targetIdx + 1]);
  if (after?.kind === "silence") {
    indices.push(targetIdx + 1);
  } else {
    const before = readTrackMeta(queue[targetIdx - 1]);
    if (before?.kind === "silence") indices.push(targetIdx - 1);
  }
  // Splice from the end so earlier indices stay valid.
  indices.sort((a, b) => b - a);
  await TrackPlayer.remove(indices);
}

// `getActiveQueuePos` was removed — see `computeActiveQueuePos` above
// for the position-counting replacement. The old version relied on a
// `meta.queuePos` field that became stale after add / remove.

/** Map an RNTP State to a {isPlaying, isPaused} pair for our UI. */
export function deriveUiPlayState(state: StateType): {
  isPlaying: boolean;
  isPaused: boolean;
} {
  switch (state) {
    case State.Playing:
    case State.Buffering:
    case State.Loading:
    case State.Ready:
      return { isPlaying: true, isPaused: false };
    case State.Paused:
      return { isPlaying: true, isPaused: true };
    case State.Stopped:
    case State.Ended:
    case State.None:
    case State.Error:
    default:
      return { isPlaying: false, isPaused: false };
  }
}

// Re-export the bits MeditationContext talks to so it doesn't have
// to import RNTP directly (keeps the contract surface in one place).
export { Event as TPEvent, RepeatMode as TPRepeatMode, State as TPState };
export { TrackPlayer };
