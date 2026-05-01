import { Feather } from "@expo/vector-icons";
import { Audio as ExpoAudio } from "expo-av";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Animated,
  Easing,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { GoldButton } from "@/components/ui/GoldButton";
import { shadows } from "@/constants/theme";
import { useAuth } from "@/context/AuthContext";
import { useMeditation } from "@/context/MeditationContext";
import { useUpgrade } from "@/context/UpgradeContext";
import { useColors } from "@/hooks/useColors";
import { useSafeBack } from "@/hooks/useSafeBack";
import { isPremiumUser } from "@/services/access";
import { hasUsedFreeGeneration } from "@/services/api";

const MIN_RECORDING_SECONDS = 30;

// Task #111: the cloned voice inherits the cadence of this sample, so the
// slower and calmer the user reads it, the more meditative every generated
// meditation will feel. The script is broken into short phrases — each line
// ends at a natural breath pause so the user instinctively slows down at
// the breaks. A centered dot is rendered between segments as a soft visual
// rest marker, and the on-screen pacing guide highlights one segment at a
// time at the target meditative cadence.
//
// Task #329: every segment is kept short enough (~≤ 32 chars) to render on
// one line inside the centered teleprompter on standard phone widths
// (including narrower devices like the iPhone Mini / SE) without any
// horizontal clipping. The previous longer lines were split at natural
// breath pauses so the prose itself is unchanged — only the line breaks
// move. Total word count is preserved, so the pacing math (which sums
// per-segment word counts at TARGET_WPS) still produces the same overall
// reading duration.
const SCRIPT_SEGMENTS = [
  "Hello.",
  "Take a slow breath,",
  "and read this gently —",
  "as if you were comforting yourself",
  "at the end of a long day.",
  "Picture a quiet morning,",
  "soft light through the window,",
  "a warm cup in your hand,",
  "and nothing at all",
  "you need to rush toward.",
  "Let each word land softly.",
  "Pause between sentences.",
  "Speak the way you would speak",
  "to someone you love,",
  "who simply needs to feel safe.",
  "There is no hurry here.",
  "Your meditations will sound",
  "the way you sound right now,",
  "so let your voice be calm,",
  "steady, and unhurried.",
];

function countWords(text: string): number {
  return text.split(/\s+/).filter((w) => /[A-Za-z']/.test(w)).length;
}

// Task #329 guardrail. Each script segment must fit on one centered line in
// the teleprompter at the default font size on standard phone widths
// (including narrow devices like iPhone Mini / SE). 36 chars is the empirical
// safe upper bound for Inter_500Medium 16px inside the current 24-px-padded
// ScrollView + 16-px-padded segment row. Going above this risks the
// horizontal clipping we just fixed. We only warn in dev so that an
// accidental copy edit surfaces in the console immediately, without breaking
// the production app if someone intentionally wants a slightly longer line.
if (__DEV__) {
  const MAX_SEGMENT_CHARS = 36;
  for (const segment of SCRIPT_SEGMENTS) {
    if (segment.length > MAX_SEGMENT_CHARS) {
      console.warn(
        `[record.tsx] Script segment "${segment}" is ${segment.length} chars ` +
          `(> ${MAX_SEGMENT_CHARS}). It may clip in the teleprompter on ` +
          `narrow phone widths. Split it at a natural breath pause.`,
      );
    }
  }
}

const SEGMENT_WORD_COUNTS = SCRIPT_SEGMENTS.map(countWords);
const TOTAL_SCRIPT_WORDS = SEGMENT_WORD_COUNTS.reduce((a, b) => a + b, 0);

// Target meditative cadence — ~102 words per minute. Slow, calm, the kind
// of pace a meditation app should sound like. The on-screen pacing guide
// advances at this rate.
const TARGET_WPS = 1.7;
// Above this rate (~144 wpm) we surface a friendly "that came out a bit
// fast" nudge after the recording so the user can re-record at a calmer
// pace. We deliberately never block them from proceeding.
const FAST_THRESHOLD_WPS = 2.4;

// Pre-recording breathing countdown. Total ~5.3s — long enough to land
// the user in a calm headspace, short enough not to feel tedious.
const COUNTDOWN_STEPS: { label: string; ms: number }[] = [
  { label: "Breathe in…", ms: 2200 },
  { label: "Breathe out…", ms: 2200 },
  { label: "Begin", ms: 900 },
];

// Teleprompter geometry. Each script line occupies a fixed-height row so
// we can translate the inner stack to keep the active line vertically
// centered in the focus window. The window is sized to show ~5 lines so
// the user always has a couple of upcoming lines fading in below and a
// short trail of past lines fading out above — calmer than reading the
// full 14-line passage as one stacked card.
const SEGMENT_HEIGHT = 38;
const VISIBLE_LINES = 5;
const TELEPROMPTER_HEIGHT = SEGMENT_HEIGHT * VISIBLE_LINES;
const TELEPROMPTER_FADE = SEGMENT_HEIGHT * 1.6;

type RecState = "idle" | "preparing" | "recording" | "recorded";

export default function UpgradeRecordScreen() {
  const colors = useColors();
  const router = useRouter();
  const { goBack } = useSafeBack();
  const { user } = useAuth();

  // Safe back: if the user lands on this screen cold (deep link,
  // fresh launch onto /upgrade/record) the back stack is empty and
  // the chevron would be a no-op, so the shared `goBack` helper
  // falls back to the Library tab.
  const handleBack = () => {
    goBack();
  };
  const {
    chosenMeditationId,
    setRecordingUri,
    recordingUri,
    reset: resetUpgradeContext,
  } = useUpgrade();
  // Task #428: pull `pause` from the meditation context so we can
  // politely interrupt the mini-player before grabbing the audio
  // session for recording. Without this, starting a recording while a
  // meditation is playing collides on the iOS audio session and
  // `Recording.createAsync` throws — surfaced to the user as the
  // generic "Could not start recording" alert.
  const { pause: pauseMeditation, isPlaying, isPaused } = useMeditation();

  // Voice-only mode (Task #342): Premium users entering from Profile's
  // "Record your voice" / "Re-record" buttons skip the meditation
  // picker and the post-record "generate one meditation" step. They
  // just want to save (or replace) their cloned voice. The mode is
  // declared by `?mode=voice-only` so we can keep the existing
  // free-trial flow (record → generate one meditation) untouched and
  // route the new entry point through the same recording UI.
  const params = useLocalSearchParams<{ mode?: string }>();
  const isVoiceOnly =
    (Array.isArray(params.mode) ? params.mode[0] : params.mode) === "voice-only";
  const premium = isPremiumUser(user);

  // Default upload mime by platform — matches the on-disk format produced
  // by each recording branch below. Sent up to /clone-voice (Task #74) so
  // ElevenLabs labels the multipart upload accurately instead of
  // re-decoding it from a generic webm guess.
  //   web      → audio/webm   (MediaRecorder default container)
  //   ios      → audio/mp4    (expo-av HIGH_QUALITY = AAC-in-MP4)
  //   android  → audio/mp4    (expo-av HIGH_QUALITY = AAC-in-MP4)
  const defaultMimeForPlatform =
    Platform.OS === "web" ? "audio/webm" : "audio/mp4";

  const [state, setState] = useState<RecState>(
    recordingUri ? "recorded" : "idle",
  );
  const [seconds, setSeconds] = useState(0);
  const [countdownIndex, setCountdownIndex] = useState(0);
  const [activeSegment, setActiveSegment] = useState(-1);

  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recordingRef = useRef<ExpoAudio.Recording | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  // Task #428: gate `beginRecordingCapture` against re-entry. The
  // record button can fire it via the countdown effect or via a quick
  // double-tap; without this, two `createAsync` calls can race and the
  // second one fails with an audio-session-in-use error that surfaces
  // as the generic "Could not start recording" alert.
  const inFlightRef = useRef(false);
  // Set true if the user taps Cancel during the breathing countdown
  // *while* a `createAsync` call is already in flight (the brief
  // window between the last countdown tick and the recorder actually
  // starting). On resolution we tear the just-created recorder down
  // instead of leaking it as a phantom in-flight capture.
  const cancelledRef = useRef(false);
  // Tracks whether the screen is still mounted so async paths can
  // bail out cleanly instead of touching React state on an unmounted
  // component (which would also leak a recorder instance).
  const isMountedRef = useRef(true);
  const pulseAnim = useRef(new Animated.Value(0)).current;
  // Drives the teleprompter scroll position and per-line emphasis. We
  // animate this single value toward the current `activeSegment` index
  // so the translateY of the script stack and each line's opacity/scale
  // all share the same easing — no per-segment timer juggling, no
  // abrupt color/weight snap when the active line advances.
  const activeAnim = useRef(new Animated.Value(0)).current;
  // Gentle entrance on mount: header and teleprompter fade and slide
  // up together so the screen feels intentionally composed instead of
  // popping in.
  const mountAnim = useRef(new Animated.Value(0)).current;
  // Soft ambient ring around the record button while idle so the
  // screen has a small heartbeat before the user taps.
  const idleGlowAnim = useRef(new Animated.Value(0)).current;

  const stopTimer = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const startTimer = useCallback(() => {
    stopTimer();
    setSeconds(0);
    timerRef.current = setInterval(() => setSeconds((s) => s + 1), 1000);
  }, [stopTimer]);

  useEffect(() => () => stopTimer(), [stopTimer]);

  // Task #428: best-effort teardown of any leftover recorder. Called
  // before starting a new capture (so a leaked instance from a prior
  // failed/cancelled attempt can't fight us for the audio session)
  // and on screen unmount (so back-navigating mid-recording doesn't
  // strand a recorder + audio session).
  const teardownNativeRecorder = useCallback(async () => {
    const rec = recordingRef.current;
    recordingRef.current = null;
    if (!rec) return;
    try {
      const status = await rec.getStatusAsync().catch(() => null);
      if (status && (status.canRecord || status.isRecording)) {
        await rec.stopAndUnloadAsync();
      }
    } catch (err) {
      console.warn(
        "[upgrade/record] native recorder teardown failed:",
        (err as Error)?.name,
        (err as Error)?.message,
      );
    }
  }, []);

  const teardownWebRecorder = useCallback(() => {
    const mr = mediaRecorderRef.current;
    const stream = mediaStreamRef.current;
    mediaRecorderRef.current = null;
    mediaStreamRef.current = null;
    try {
      if (mr && mr.state !== "inactive") {
        // Drop our handlers first so the leftover `onstop` from a
        // previous attempt can't accidentally write a half-written
        // blob into upgrade context as we tear it down.
        mr.ondataavailable = null;
        mr.onstop = null;
        mr.stop();
      }
    } catch (err) {
      console.warn(
        "[upgrade/record] web recorder teardown failed:",
        (err as Error)?.name,
        (err as Error)?.message,
      );
    }
    try {
      stream?.getTracks().forEach((t) => t.stop());
    } catch {}
  }, []);

  // Always restore the playback-friendly audio mode when we're done
  // with the mic. Wrapped so we can call it from every exit path
  // (success, failure, cancellation, unmount) without repeating the
  // catch boilerplate. iOS-only (no-op on Android/web).
  const restorePlaybackAudioMode = useCallback(async () => {
    if (Platform.OS !== "ios") return;
    try {
      await ExpoAudio.setAudioModeAsync({ allowsRecordingIOS: false });
    } catch (err) {
      console.warn(
        "[upgrade/record] restore audio mode failed:",
        (err as Error)?.name,
        (err as Error)?.message,
      );
    }
  }, []);

  // Unmount cleanup. Best-effort — the screen is going away regardless.
  // Keeps a back-navigated recording from continuing to capture in the
  // background, and frees the audio session so the mini-player can
  // resume cleanly the next time the user hits play.
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      cancelledRef.current = true;
      if (Platform.OS === "web") {
        teardownWebRecorder();
      } else {
        // Fire-and-forget; the component is gone, no state to update.
        void teardownNativeRecorder().then(restorePlaybackAudioMode);
      }
    };
  }, [teardownNativeRecorder, teardownWebRecorder, restorePlaybackAudioMode]);

  useEffect(() => {
    // Voice-only mode (Premium re-record from Profile) does not need a
    // chosen meditation — the user is just saving their cloned voice.
    if (isVoiceOnly) return;
    if (!chosenMeditationId) {
      router.replace("/upgrade");
    }
  }, [chosenMeditationId, router, isVoiceOnly]);

  // Locked users can never reach the recording step in the FREE flow —
  // the picker should already short-circuit, but if a user lands here
  // via deep link or back stack, redirect them straight to the paywall
  // (the only forward path for someone who has already used their free
  // generation). Premium users (and unlimited-email accounts) bypass
  // this gate entirely — `hasUsedFreeGeneration` returns false for
  // unlimited emails and the explicit `premium` check covers paying
  // RC subscribers who exhausted their free generations before
  // upgrading (Task #342).
  useEffect(() => {
    if (premium) return;
    if (hasUsedFreeGeneration(user)) {
      router.replace("/paywall");
    }
  }, [user, router, premium]);

  // Slow breathing pulse — drives the dot the user can read along with
  // during the pre-recording countdown, and a subtle pulse inside the
  // record button while capturing. Kept gentle and unobtrusive (no
  // metronome ticks, no harsh colors).
  useEffect(() => {
    if (state !== "preparing" && state !== "recording") {
      pulseAnim.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: 1,
          duration: 2200,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(pulseAnim, {
          toValue: 0,
          duration: 2200,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [state, pulseAnim]);

  // Pre-recording countdown driver. Advances through the breathing
  // prompts, and when the final "Begin" cue elapses kicks off the
  // actual recording capture.
  useEffect(() => {
    if (state !== "preparing") return;
    if (countdownIndex >= COUNTDOWN_STEPS.length) {
      void beginRecordingCapture();
      return;
    }
    const t = setTimeout(() => {
      setCountdownIndex((i) => i + 1);
    }, COUNTDOWN_STEPS[countdownIndex].ms);
    return () => clearTimeout(t);
    // beginRecordingCapture is stable enough for this effect; we don't
    // want to re-trigger the countdown on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, countdownIndex]);

  // Entrance animation — header + teleprompter ease in together when
  // the screen first mounts. Kept short and gentle so it feels like a
  // composed reveal, not a bouncy splash.
  useEffect(() => {
    Animated.timing(mountAnim, {
      toValue: 1,
      duration: 700,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [mountAnim]);

  // Smoothly track the active segment in the teleprompter. We animate a
  // single shared value toward the active index; the inner stack's
  // translateY and every line's opacity/scale interpolate off this
  // value, so the scroll movement and the emphasis hand-off are
  // perfectly in sync and never snap. While idle/recorded we settle
  // back to 0 so the "preview" view always centers the opening line.
  useEffect(() => {
    const target =
      state === "recording" && activeSegment >= 0 ? activeSegment : 0;
    Animated.timing(activeAnim, {
      toValue: target,
      duration: state === "recording" ? 700 : 450,
      easing: Easing.inOut(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [activeSegment, state, activeAnim]);

  // Idle ambient ring — a soft, slow halo around the record button
  // when nothing is happening. Stops the moment the user taps so the
  // active states (countdown / recording) own the visual rhythm.
  useEffect(() => {
    if (state !== "idle") {
      idleGlowAnim.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(idleGlowAnim, {
          toValue: 1,
          duration: 2200,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(idleGlowAnim, {
          toValue: 0,
          duration: 2200,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [state, idleGlowAnim]);

  // Pacing guide — advances the highlighted segment at the target
  // meditative cadence so the user has a "read at this speed" reference
  // instead of racing through on their own.
  useEffect(() => {
    if (state !== "recording") {
      setActiveSegment(-1);
      return;
    }
    const segmentEndsMs: number[] = [];
    let cumulative = 0;
    for (const wc of SEGMENT_WORD_COUNTS) {
      cumulative += (wc / TARGET_WPS) * 1000;
      segmentEndsMs.push(cumulative);
    }
    const start = Date.now();
    setActiveSegment(0);
    const tick = setInterval(() => {
      const elapsed = Date.now() - start;
      let idx = 0;
      for (let i = 0; i < segmentEndsMs.length; i++) {
        if (elapsed >= segmentEndsMs[i]) idx = i + 1;
      }
      setActiveSegment(Math.min(idx, SCRIPT_SEGMENTS.length - 1));
    }, 200);
    return () => clearInterval(tick);
  }, [state]);

  const handleMicPress = async () => {
    // Task #428: only kick off the countdown when we're genuinely idle
    // (or re-recording from the post-record review state). A quick
    // double-tap that fires before React commits the first
    // `setState("preparing")` would otherwise re-enter this handler
    // and re-trigger the countdown effect.
    if (state !== "idle" && state !== "recorded") return;
    if (inFlightRef.current) return;
    try {
      await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    } catch {}
    cancelledRef.current = false;
    setSeconds(0);
    setCountdownIndex(0);
    setState("preparing");
  };

  const cancelPreparing = () => {
    // If a `createAsync` is already in flight (the brief window between
    // the last countdown tick and the recorder actually starting), mark
    // the attempt cancelled so its resolution path tears the recorder
    // down instead of stranding it on the audio session.
    cancelledRef.current = true;
    setCountdownIndex(0);
    setState("idle");
  };

  // Task #432: Skip the recording step entirely. Available only while
  // the user hasn't started a take yet (state === "idle") so an
  // accidental tap can't throw away a recording in progress or one
  // they just finished. Dismisses the upgrade modal stack and lands
  // back on the screen the user came from — Profile for the
  // voice-only entry (Premium re-record), Library for the free
  // upgrade flow. The user's saved default voice (Male/Female/own
  // voice) is left untouched and no audio generation is triggered:
  // we only clear the transient UpgradeContext so a future entry
  // into the flow starts clean.
  const handleSkip = useCallback(() => {
    try {
      void Haptics.selectionAsync();
    } catch {}
    resetUpgradeContext();
    router.dismissAll();
    router.navigate(isVoiceOnly ? "/(tabs)/profile" : "/");
  }, [router, isVoiceOnly, resetUpgradeContext]);

  // Task #369: surface the existing "please grant mic access" alert
  // with a clear "Open Settings" affordance and reset the recording
  // state machine cleanly so the screen never ends up needing a
  // reload after a denied prompt. Used by both the native
  // already-denied branch and the web getUserMedia rejection path.
  const showMicDeniedAlert = useCallback(() => {
    setState("idle");
    setCountdownIndex(0);
    setActiveSegment(-1);
    stopTimer();
    if (Platform.OS === "web") {
      Alert.alert(
        "Microphone access",
        "Please allow microphone access in your browser to record your voice.",
      );
      return;
    }
    Alert.alert(
      "Microphone access needed",
      "Recording needs permission to use the microphone. Open Settings to allow access, then come back and try again.",
      [
        { text: "Not now", style: "cancel" },
        {
          text: "Open Settings",
          onPress: () => {
            void Linking.openSettings().catch(() => {});
          },
        },
      ],
    );
  }, [stopTimer]);

  const beginRecordingCapture = async () => {
    // Task #428: re-entry guard. The countdown effect can fire while a
    // previous capture is still tearing down (failed attempt, rapid
    // re-tap), and without this gate two `createAsync` calls would
    // race for the audio session — the second always loses with the
    // generic alert.
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      try {
        await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
      } catch {}

      if (Platform.OS === "web") {
        // Tear down any leftover recorder/stream from a prior attempt
        // before we ask for the mic again — a stranded `MediaRecorder`
        // keeps the audio track in use and would block re-acquire.
        teardownWebRecorder();
        let stream: MediaStream | null = null;
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          if (cancelledRef.current || !isMountedRef.current) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          mediaStreamRef.current = stream;
          audioChunksRef.current = [];
          // Task #74: pin a sensible 128 kbps constant Opus bitrate so
          // cross-browser uploads land at consistent quality. Default
          // MediaRecorder bitrates vary wildly (Chrome ~40-64 kbps mono,
          // Firefox ~24 kbps), and the ElevenLabs clone quality drops
          // noticeably below ~96 kbps. `audioBitrateMode` is recent
          // (Chromium-only at time of writing) — browsers that don't
          // recognise the option just ignore it, so this is a safe
          // additive change.
          const mr = new MediaRecorder(stream, {
            mimeType: "audio/webm",
            audioBitsPerSecond: 128_000,
            audioBitrateMode: "constant",
          } as MediaRecorderOptions & {
            audioBitrateMode?: "constant" | "variable";
          });
          mediaRecorderRef.current = mr;
          const capturedStream = stream;
          mr.ondataavailable = (e) => {
            if (e.data.size > 0) audioChunksRef.current.push(e.data);
          };
          mr.onstop = () => {
            const blob = new Blob(audioChunksRef.current, {
              type: "audio/webm",
            });
            const url = URL.createObjectURL(blob);
            setRecordingUri(url, "audio/webm");
            capturedStream.getTracks().forEach((t) => t.stop());
            if (mediaStreamRef.current === capturedStream) {
              mediaStreamRef.current = null;
            }
          };
          mr.start(1000);
          setState("recording");
          startTimer();
        } catch (err) {
          // Make sure we don't strand the just-acquired stream if the
          // MediaRecorder constructor itself threw after getUserMedia
          // resolved (e.g. unsupported mimeType on this browser).
          stream?.getTracks().forEach((t) => t.stop());
          mediaStreamRef.current = null;
          // Task #439: if the user already cancelled the countdown
          // (or the screen unmounted) while getUserMedia / the
          // MediaRecorder constructor were in flight, the failure is
          // expected fallout from the cancellation — bail silently
          // instead of logging or alerting on a recoverable race.
          if (cancelledRef.current || !isMountedRef.current) {
            return;
          }
          handleWebRecorderError(err);
        }
        return;
      }

      try {
        // Task #369: check the OS state first instead of always calling
        // `requestPermissionsAsync`. When permission has already been
        // denied (returned silently as "denied" by iOS without showing
        // a prompt), surface our in-app alert with an "Open Settings"
        // button and reset the screen state cleanly so no reload is
        // needed. The first-launch permissions intro screen normally
        // moves the prompt out of this flow entirely, but this branch
        // still has to handle returning users who denied previously.
        const existing = await ExpoAudio.getPermissionsAsync();
        let status = existing.status;
        if (status !== "granted" && existing.canAskAgain) {
          const requested = await ExpoAudio.requestPermissionsAsync();
          status = requested.status;
        }
        if (status !== "granted") {
          showMicDeniedAlert();
          return;
        }

        // Task #428: tear down any leftover recorder from a prior
        // failed/cancelled attempt BEFORE we ask the OS for the audio
        // session. Without this, `createAsync` below would fight the
        // stranded recorder for the session and fail.
        await teardownNativeRecorder();

        // Task #428: politely pause any in-app playback before we
        // grab the mic. The mini-player owns the audio session via
        // RNTP; without pausing first, requesting recording on iOS
        // can race the playback session and surface as the generic
        // alert. We only pause (not stop) so the user's queue + cursor
        // survive the recording — they can resume from the mini-player
        // when they're done.
        if (isPlaying && !isPaused) {
          try {
            pauseMeditation();
          } catch (err) {
            console.warn(
              "[upgrade/record] pause meditation before record failed:",
              (err as Error)?.message,
            );
          }
        }

        await ExpoAudio.setAudioModeAsync({
          allowsRecordingIOS: true,
          playsInSilentModeIOS: true,
        });
        const { recording } = await ExpoAudio.Recording.createAsync(
          ExpoAudio.RecordingOptionsPresets.HIGH_QUALITY,
        );
        // If the user cancelled the countdown (or unmounted the screen)
        // while createAsync was in flight, throw the just-created
        // recorder away instead of leaving it running silently in the
        // background.
        if (cancelledRef.current || !isMountedRef.current) {
          recordingRef.current = recording;
          await teardownNativeRecorder();
          await restorePlaybackAudioMode();
          return;
        }
        recordingRef.current = recording;
        setState("recording");
        startTimer();
      } catch (err) {
        // Restore playback-mode audio session before surfacing the
        // alert so the mini-player isn't left starved when the user
        // dismisses and goes back.
        await restorePlaybackAudioMode();
        // Task #439: if the user already cancelled the countdown (or
        // the screen unmounted) while permissions / setAudioModeAsync
        // / createAsync were in flight, the failure is the expected
        // fallout from the cancellation losing the session race —
        // bail silently instead of alerting on a recoverable race
        // the user already abandoned.
        if (cancelledRef.current || !isMountedRef.current) {
          return;
        }
        handleNativeRecorderError(err);
      }
    } finally {
      inFlightRef.current = false;
    }
  };

  const stopRecording = async () => {
    try {
      await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    } catch {}
    stopTimer();

    if (Platform.OS === "web") {
      const mr = mediaRecorderRef.current;
      mediaRecorderRef.current = null;
      try {
        if (mr && mr.state !== "inactive") {
          mr.stop();
        }
        setState("recorded");
      } catch (err) {
        // Task #439: this failure is already surfaced to the user via
        // the in-app "Couldn't save recording" alert below — keep the
        // log for dev console visibility, but as a warn so Expo's
        // LogBox doesn't pop a red banner over a handled error.
        console.warn(
          "[upgrade/record] stopRecording failed (web):",
          (err as Error)?.name,
          (err as Error)?.message,
        );
        // Free the underlying stream so the browser releases the mic
        // indicator even on the failure path.
        try {
          mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
        } catch {}
        mediaStreamRef.current = null;
        setState("idle");
        setCountdownIndex(0);
        Alert.alert(
          "Couldn't save recording",
          "Something went wrong saving your recording. Please try again.",
        );
      }
      return;
    }

    const rec = recordingRef.current;
    if (!rec) return;
    try {
      await rec.stopAndUnloadAsync();
      const uri = rec.getURI();
      recordingRef.current = null;
      // expo-av HIGH_QUALITY preset writes AAC-in-MP4 on both iOS and
      // Android. Pass that explicitly so the upload labels the multipart
      // file accurately for ElevenLabs (Task #74).
      setRecordingUri(uri ?? null, uri ? defaultMimeForPlatform : null);
      await restorePlaybackAudioMode();
      setState("recorded");
    } catch (err) {
      // Task #439: handled below via the "Couldn't save recording"
      // alert — log as warn so Expo's LogBox doesn't surface it as a
      // red banner.
      console.warn(
        "[upgrade/record] stopRecording failed (native):",
        (err as Error)?.name,
        (err as Error)?.message,
      );
      // Force-clear the ref and try to free the audio session even on
      // the failure path so the next attempt isn't blocked by a
      // stranded recorder / lingering recording-mode session.
      recordingRef.current = null;
      await restorePlaybackAudioMode();
      setState("idle");
      setCountdownIndex(0);
      Alert.alert(
        "Couldn't save recording",
        "Something went wrong saving your recording. Please try again — your last attempt wasn't kept.",
      );
    }
  };

  // ─── Error classification ────────────────────────────────────────────
  // Task #428: replace the generic "Could not start recording." alert
  // with messages that reflect what actually went wrong. The previous
  // single message left users guessing whether it was a permission
  // problem, a hardware problem, or another app holding the mic.

  const handleNativeRecorderError = useCallback(
    (err: unknown) => {
      const e = err as { name?: string; message?: string; code?: string };
      // Task #439: every branch below shows the user a friendly alert,
      // so log as warn instead of error — Expo's dev LogBox surfaces
      // `console.error` as a scary red banner that duplicates the
      // alert and looks like a crash.
      console.warn(
        "[upgrade/record] beginRecordingCapture failed (native):",
        e?.name,
        e?.code,
        e?.message,
      );
      setState("idle");
      setCountdownIndex(0);
      const msg = (e?.message ?? "").toLowerCase();
      const code = (e?.code ?? "").toLowerCase();
      const name = (e?.name ?? "").toLowerCase();

      // Audio session conflict — another app, our own player, an
      // active call, etc. is holding the mic / audio route.
      if (
        msg.includes("session") ||
        msg.includes("in use") ||
        msg.includes("interrupt") ||
        msg.includes("already") ||
        msg.includes("active") ||
        code.includes("session") ||
        name.includes("session")
      ) {
        Alert.alert(
          "Microphone is busy",
          "Something else is using the microphone — please close other audio apps (or end any active call) and try again.",
        );
        return;
      }

      // Hardware / unsupported — no usable mic on this device.
      if (
        msg.includes("hardware") ||
        msg.includes("not supported") ||
        msg.includes("unsupported") ||
        msg.includes("no record") ||
        msg.includes("no microphone") ||
        msg.includes("no audio")
      ) {
        Alert.alert(
          "Microphone unavailable",
          "We couldn't find a working microphone on this device. Please try again on a device with a microphone.",
        );
        return;
      }

      Alert.alert(
        "Couldn't start recording",
        "Something went wrong starting the recorder. Please try again — if it keeps failing, restart the app.",
      );
    },
    [],
  );

  const handleWebRecorderError = useCallback(
    (err: unknown) => {
      const e = err as { name?: string; message?: string };
      // Task #439: every branch below shows the user a friendly alert,
      // so log as warn instead of error — Expo's dev LogBox surfaces
      // `console.error` as a scary red banner that duplicates the
      // alert and looks like a crash.
      console.warn(
        "[upgrade/record] beginRecordingCapture failed (web):",
        e?.name,
        e?.message,
      );
      const name = e?.name ?? "";

      // Permission denied / blocked — surface the existing "open
      // browser settings" alert. The previous catch treated *every*
      // failure as a denial, which was wrong for hardware / in-use
      // failures.
      if (name === "NotAllowedError" || name === "SecurityError") {
        showMicDeniedAlert();
        return;
      }

      setState("idle");
      setCountdownIndex(0);

      if (name === "NotFoundError" || name === "OverconstrainedError") {
        Alert.alert(
          "Microphone unavailable",
          "We couldn't find a microphone on this device. Plug one in (or switch to a device with a built-in mic) and try again.",
        );
        return;
      }
      if (name === "NotReadableError" || name === "AbortError") {
        Alert.alert(
          "Microphone is busy",
          "Something else is using the microphone — please close other browser tabs or apps using the mic and try again.",
        );
        return;
      }

      Alert.alert(
        "Couldn't start recording",
        "Something went wrong starting the recorder. Please try again — if it keeps failing, restart your browser.",
      );
    },
    [showMicDeniedAlert],
  );

  const reset = () => {
    setRecordingUri(null);
    setSeconds(0);
    setCountdownIndex(0);
    setActiveSegment(-1);
    setState("idle");
  };

  const proceed = () => {
    if (!recordingUri) return;
    if (seconds > 0 && seconds < MIN_RECORDING_SECONDS) {
      Alert.alert(
        "Recording too short",
        `Please record at least ${MIN_RECORDING_SECONDS} seconds for the best voice quality.`,
      );
      return;
    }
    // Task #598: the redesigned voice creation flow lands the user
    // on a calm "Your voice is being prepared" success state
    // immediately after they tap Create My Voice. Voice-only mode
    // hands off to /upgrade/save-voice (which kicks off the clone
    // and waits for completion); the free upgrade flow goes to
    // /upgrade/generate (which clones the voice and generates the
    // chosen meditation). Both screens own the success-state UI and
    // the post-success navigation. The previous TTS-preview
    // intermediate screen (/upgrade/review-sample) was retired.
    router.push(
      isVoiceOnly ? "/upgrade/save-voice?mode=voice-only" : "/upgrade/generate",
    );
  };

  // Estimated words-per-second over the recording. Used to surface a
  // friendly "that came out a bit fast" nudge after the user stops.
  // We assume the user reads the full script; if they stopped early
  // this will over-estimate the rate, which is the safe direction —
  // a too-short recording also sounds rushed in the cloned voice.
  const wordsPerSecond = useMemo(() => {
    if (state !== "recorded" || seconds <= 0) return null;
    return TOTAL_SCRIPT_WORDS / seconds;
  }, [state, seconds]);

  const isFast =
    wordsPerSecond !== null && wordsPerSecond > FAST_THRESHOLD_WPS;

  // Voice-only mode (Task #342 / #366) intentionally has no chosen
  // meditation — the user is just saving / replacing their cloned
  // voice from Profile. The redirect-effect above already exempts
  // voice-only mode; this render-time guard must do the same or the
  // screen renders blank with no way for the user to recover.
  if (!chosenMeditationId && !isVoiceOnly) return null;

  const dotScale = pulseAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.85, 1.2],
  });
  const dotOpacity = pulseAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.45, 1],
  });
  const recordPulseOpacity = pulseAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.12, 0.32],
  });
  const recordButtonScale = pulseAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 1.04],
  });

  // Entrance — soft fade + a few pixels of upward drift. Two staggered
  // translateY ranges keep the teleprompter just slightly behind the
  // header so the eye lands on the title first.
  const headerTranslate = mountAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [14, 0],
  });
  const teleprompterTranslate = mountAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [22, 0],
  });
  const recorderTranslate = mountAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [10, 0],
  });

  // Idle ambient ring sized to comfortably overflow the 80px record
  // button without crowding nearby copy. Fully transparent at the peak
  // of the breath so it dissolves softly instead of clipping at a hard
  // edge.
  const idleGlowScale = idleGlowAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 1.45],
  });
  const idleGlowOpacity = idleGlowAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.55, 0],
  });

  // Translate the teleprompter inner stack so the active line stays at
  // the vertical center of the focus window. Index 0 sits already
  // centered (paddingTop accounts for the offset), so each step advances
  // by one row height.
  const teleprompterTranslateY = activeAnim.interpolate({
    inputRange: [0, Math.max(SCRIPT_SEGMENTS.length - 1, 1)],
    outputRange: [0, -(Math.max(SCRIPT_SEGMENTS.length - 1, 1)) * SEGMENT_HEIGHT],
    extrapolate: "clamp",
  });

  const currentCountdown =
    COUNTDOWN_STEPS[Math.min(countdownIndex, COUNTDOWN_STEPS.length - 1)];

  // Suppress the protected body when the prerequisites for this step
  // aren't satisfied. Without this gate a cold deep link to
  // `/upgrade/record` (no chosen meditation, or a free user who has
  // already burned their generation) would briefly render the
  // teleprompter / record button before the redirect effects above
  // bounced them. We render a calm placeholder instead so the
  // redirect is silent.
  const missingChosenMeditation = !isVoiceOnly && !chosenMeditationId;
  const lockedFreeUser = !premium && hasUsedFreeGeneration(user);
  if (missingChosenMeditation || lockedFreeUser) {
    return (
      <SafeAreaView style={styles.safe}>
        <View
          style={{
            flex: 1,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <ActivityIndicator color={colors.gold} />
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.headerRow}>
          <Pressable
            onPress={handleBack}
            hitSlop={12}
            style={styles.backRow}
          >
            <Feather name="chevron-left" size={22} color={colors.creamMuted} />
            <Text
              style={[
                styles.backText,
                { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
              ]}
            >
              Back
            </Text>
          </Pressable>
          {/*
            Task #432: Skip is only offered while the user has not yet
            started a take. Once they're in the breathing countdown,
            actively recording, or have a captured take in `recorded`,
            the affordance is hidden so a stray tap can't throw away
            the recording they just made.
          */}
          {state === "idle" ? (
            <Pressable
              onPress={handleSkip}
              hitSlop={12}
              style={({ pressed }) => [
                styles.skipButton,
                {
                  borderColor: "rgba(212,176,113,0.32)",
                  opacity: pressed ? 0.7 : 1,
                },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Skip recording"
            >
              <Text
                style={[
                  styles.skipText,
                  { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
                ]}
              >
                Skip
              </Text>
            </Pressable>
          ) : null}
        </View>

        {/*
          Consolidated header — eyebrow, title, and a single supporting
          paragraph that folds in the previous "read calmly", "30 second
          minimum" and "quiet room" beats so the area above the
          teleprompter reads as one focused block instead of four
          separate paragraphs.
        */}
        <Animated.View
          style={[
            styles.headerBlock,
            {
              opacity: mountAnim,
              transform: [{ translateY: headerTranslate }],
            },
          ]}
        >
          <Text
            style={[
              styles.title,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Record your voice
          </Text>
          <Text
            style={[
              styles.headerSubtitle,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Read naturally at your own pace.
          </Text>
          <Text
            style={[
              styles.helperLine,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Use the script below or speak from the heart. Your meditations
            will sound just like you do here.
          </Text>
        </Animated.View>

        <Animated.View
          style={{
            opacity: mountAnim,
            transform: [{ translateY: teleprompterTranslate }],
          }}
        >
          <Text
            style={[
              styles.passageEyebrow,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            READING SCRIPT
          </Text>

          <View
            style={[
              styles.teleprompter,
              shadows.cardLifted,
              {
                height: TELEPROMPTER_HEIGHT,
                backgroundColor: "rgba(255,255,255,0.025)",
                borderColor: "rgba(212,176,113,0.22)",
              },
            ]}
          >
            <Animated.View
              style={[
                styles.teleprompterInner,
                {
                  paddingTop: (TELEPROMPTER_HEIGHT - SEGMENT_HEIGHT) / 2,
                  paddingBottom: (TELEPROMPTER_HEIGHT - SEGMENT_HEIGHT) / 2,
                  transform: [{ translateY: teleprompterTranslateY }],
                },
              ]}
            >
              {SCRIPT_SEGMENTS.map((segment, i) => {
                // Each line interpolates off the same shared activeAnim
                // value so opacity and scale ease in lock-step with the
                // scroll motion. The asymmetric input range gives a
                // slightly stronger fade-out for past lines (calmer
                // trail) than for upcoming lines (clear preview of what
                // is coming).
                const opacity = activeAnim.interpolate({
                  inputRange: [
                    i - 3,
                    i - 2,
                    i - 1,
                    i,
                    i + 1,
                    i + 2,
                    i + 3,
                  ],
                  outputRange: [0, 0.12, 0.4, 1, 0.55, 0.22, 0],
                  extrapolate: "clamp",
                });
                const scale = activeAnim.interpolate({
                  inputRange: [i - 1, i, i + 1],
                  outputRange: [0.96, 1.05, 0.96],
                  extrapolate: "clamp",
                });
                return (
                  <View key={i} style={styles.segmentRow}>
                    <Animated.Text
                      style={[
                        styles.passageSegment,
                        {
                          color: colors.cream,
                          opacity,
                          fontFamily: "Inter_500Medium",
                          transform: [{ scale }],
                        },
                      ]}
                    >
                      {segment}
                    </Animated.Text>
                  </View>
                );
              })}
            </Animated.View>

            {/*
              Soft fade masks at the top and bottom of the focus window
              so lines dissolve in/out of the focus zone instead of
              clipping at a hard edge. Colors match the navy
              background tint applied by the upgrade layout's gradient.
            */}
            <LinearGradient
              pointerEvents="none"
              colors={["rgba(10,14,26,0.92)", "rgba(10,14,26,0)"]}
              style={[styles.fadeOverlayTop, { height: TELEPROMPTER_FADE }]}
            />
            <LinearGradient
              pointerEvents="none"
              colors={["rgba(10,14,26,0)", "rgba(10,14,26,0.92)"]}
              style={[styles.fadeOverlayBottom, { height: TELEPROMPTER_FADE }]}
            />
          </View>
        </Animated.View>

        <Animated.View
          style={[
            styles.recorder,
            {
              opacity: mountAnim,
              transform: [{ translateY: recorderTranslate }],
            },
          ]}
        >
          {state === "preparing" ? (
            <>
              <Animated.View
                style={[
                  styles.breathingDot,
                  {
                    backgroundColor: colors.gold,
                    transform: [{ scale: dotScale }],
                    opacity: dotOpacity,
                  },
                ]}
              />
              <Text
                style={[
                  styles.countdownLabel,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {currentCountdown.label}
              </Text>
              <Pressable
                onPress={cancelPreparing}
                hitSlop={8}
                style={({ pressed }) => [
                  styles.cancelButton,
                  {
                    borderColor: "rgba(212,176,113,0.28)",
                    opacity: pressed ? 0.7 : 1,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.cancelText,
                    { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
                  ]}
                >
                  Cancel
                </Text>
              </Pressable>
            </>
          ) : (
            <>
              <Text
                style={[
                  styles.timer,
                  { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {formatSeconds(seconds)}
              </Text>
              {state === "idle" || state === "recording" ? (
                <View style={styles.timingRow}>
                  <View style={styles.timingItem}>
                    <Text
                      style={[
                        styles.timingValue,
                        { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                      ]}
                    >
                      Minimum
                    </Text>
                    <Text
                      style={[
                        styles.timingLabel,
                        {
                          color: colors.creamMuted,
                          fontFamily: "Inter_400Regular",
                        },
                      ]}
                    >
                      30 sec
                    </Text>
                  </View>
                  <View
                    style={[
                      styles.timingDivider,
                      { backgroundColor: "rgba(212,176,113,0.32)" },
                    ]}
                  />
                  <View style={styles.timingItem}>
                    <Text
                      style={[
                        styles.timingValue,
                        { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                      ]}
                    >
                      Ideal
                    </Text>
                    <Text
                      style={[
                        styles.timingLabel,
                        {
                          color: colors.creamMuted,
                          fontFamily: "Inter_400Regular",
                        },
                      ]}
                    >
                      60 sec
                    </Text>
                  </View>
                </View>
              ) : null}
              <View style={styles.recordButtonHost}>
                {state === "idle" ? (
                  <Animated.View
                    pointerEvents="none"
                    style={[
                      styles.idleGlow,
                      {
                        borderColor: colors.gold,
                        opacity: idleGlowOpacity,
                        transform: [{ scale: idleGlowScale }],
                      },
                    ]}
                  />
                ) : null}
                {state === "recording" ? (
                  <Animated.View
                    style={{ transform: [{ scale: recordButtonScale }] }}
                  >
                    <Pressable
                      onPress={stopRecording}
                      style={({ pressed }) => [
                        styles.recordButton,
                        {
                          backgroundColor: colors.destructive,
                          opacity: pressed ? 0.85 : 1,
                        },
                      ]}
                    >
                      <Animated.View
                        style={[
                          styles.recordPulse,
                          {
                            backgroundColor: colors.cream,
                            opacity: recordPulseOpacity,
                          },
                        ]}
                      />
                      <Feather name="square" size={28} color={colors.cream} />
                    </Pressable>
                  </Animated.View>
                ) : (
                  <Pressable
                    onPress={state === "recorded" ? reset : handleMicPress}
                    style={({ pressed }) => [
                      styles.recordButton,
                      {
                        backgroundColor:
                          state === "recorded"
                            ? "rgba(255,255,255,0.06)"
                            : colors.destructive,
                        borderWidth: state === "recorded" ? 1 : 0,
                        borderColor:
                          state === "recorded"
                            ? "rgba(212,176,113,0.40)"
                            : "transparent",
                        opacity: pressed ? 0.85 : 1,
                      },
                    ]}
                  >
                    <Feather
                      name={state === "recorded" ? "refresh-ccw" : "mic"}
                      size={32}
                      color={colors.cream}
                    />
                  </Pressable>
                )}
              </View>
              <Text
                style={[
                  styles.recorderHint,
                  { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
                ]}
              >
                {state === "idle"
                  ? "Tap to start — we'll guide you in with a slow breath"
                  : state === "recording"
                    ? "Recording… follow the highlighted line. Tap to stop."
                    : "Voice captured successfully. Hit Create my voice when you're ready, or re-record."}
              </Text>
            </>
          )}
        </Animated.View>

        {state === "recorded" && isFast ? (
          <View
            style={[
              styles.nudgeBox,
              {
                backgroundColor: "rgba(255,255,255,0.025)",
                borderColor: "rgba(212,176,113,0.40)",
              },
            ]}
          >
            <Feather name="wind" size={18} color={colors.gold} />
            <Text
              style={[
                styles.nudgeText,
                { color: colors.cream, fontFamily: "Inter_400Regular" },
              ]}
            >
              That came out a bit fast — try once more for a calmer voice.
              Your meditations will sound exactly as fast as you read this.
            </Text>
          </View>
        ) : null}

        {state === "recorded" ? (
          <View style={styles.recordedActions}>
            <GoldButton
              label="Create My Voice"
              icon="check"
              onPress={proceed}
            />
            <Pressable
              onPress={reset}
              accessibilityRole="button"
              accessibilityLabel="Re-record"
              style={({ pressed }) => [
                styles.secondaryCta,
                styles.secondaryCtaRow,
                {
                  backgroundColor: "transparent",
                  borderColor: "rgba(212,176,113,0.45)",
                  opacity: pressed ? 0.7 : 1,
                },
              ]}
            >
              <Feather name="refresh-ccw" size={16} color={colors.gold} />
              <Text
                style={[
                  styles.secondaryText,
                  { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Re-record
              </Text>
            </Pressable>
          </View>
        ) : (
          <View
            style={[
              styles.cta,
              {
                backgroundColor: "rgba(255,255,255,0.025)",
                borderWidth: 1,
                borderColor: "rgba(212,176,113,0.28)",
              },
            ]}
          >
            <ActivityIndicator color={colors.creamMuted} />
            <Text
              style={[
                styles.ctaPlaceholder,
                { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
              ]}
            >
              {state === "recording"
                ? "Recording…"
                : state === "preparing"
                  ? "Getting ready…"
                  : "Record at least 30 seconds"}
            </Text>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function formatSeconds(s: number): string {
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m.toString().padStart(2, "0")}:${r.toString().padStart(2, "0")}`;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "transparent" },
  scroll: { padding: 24, paddingBottom: 60 },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 16,
  },
  backRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  backText: { fontSize: 14 },
  skipButton: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  skipText: { fontSize: 13, letterSpacing: 0.2 },
  headerBlock: { marginBottom: 22 },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 2,
    textTransform: "uppercase",
    marginBottom: 12,
  },
  title: { fontSize: 28, lineHeight: 34, letterSpacing: -0.3, marginBottom: 10 },
  headerSubtitle: { fontSize: 15, lineHeight: 22, marginBottom: 8 },
  helperLine: { fontSize: 13, lineHeight: 19 },
  timingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 18,
    marginTop: 4,
    marginBottom: 4,
  },
  timingItem: { alignItems: "center", gap: 2 },
  timingValue: { fontSize: 12, letterSpacing: 0.4, textTransform: "uppercase" },
  timingLabel: { fontSize: 13 },
  timingDivider: { width: 1, height: 22 },
  recordedActions: { gap: 12 },
  passageEyebrow: {
    fontSize: 11,
    letterSpacing: 1.6,
    textTransform: "uppercase",
    marginBottom: 10,
    textAlign: "center",
  },
  teleprompter: {
    borderRadius: 18,
    borderWidth: 1,
    overflow: "hidden",
    marginBottom: 28,
    position: "relative",
  },
  teleprompterInner: {
    width: "100%",
  },
  segmentRow: {
    height: SEGMENT_HEIGHT,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
  },
  passageSegment: { fontSize: 16, lineHeight: 22, textAlign: "center" },
  fadeOverlayTop: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
  },
  fadeOverlayBottom: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
  },
  recorder: { alignItems: "center", gap: 14, marginBottom: 32 },
  timer: { fontSize: 36, letterSpacing: -0.5 },
  recordButtonHost: {
    width: 80,
    height: 80,
    alignItems: "center",
    justifyContent: "center",
  },
  recordButton: {
    width: 80,
    height: 80,
    borderRadius: 40,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  recordPulse: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: 40,
  },
  idleGlow: {
    position: "absolute",
    width: 80,
    height: 80,
    borderRadius: 40,
    borderWidth: 1.5,
  },
  recorderHint: {
    fontSize: 13,
    textAlign: "center",
    paddingHorizontal: 12,
  },
  breathingDot: {
    width: 80,
    height: 80,
    borderRadius: 40,
  },
  countdownLabel: {
    fontSize: 22,
    letterSpacing: 0.5,
  },
  cancelButton: {
    paddingHorizontal: 18,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
  },
  cancelText: { fontSize: 13 },
  nudgeBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 16,
  },
  nudgeText: { flex: 1, fontSize: 14, lineHeight: 20 },
  actionRow: { flexDirection: "row", gap: 12 },
  cta: {
    paddingVertical: 16,
    borderRadius: 14,
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "center",
    gap: 12,
  },
  ctaPlaceholder: { fontSize: 14 },
  secondaryCta: {
    paddingVertical: 16,
    paddingHorizontal: 20,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryCtaRow: {
    flexDirection: "row",
    gap: 10,
  },
  secondaryText: { fontSize: 14 },
});
