/**
 * Review Your Voice Sample (Task #538)
 * ────────────────────────────────────
 *
 * Sits between `/upgrade/record` and the downstream save-voice /
 * generate screens. After the user finishes recording we:
 *
 *   1. Upload + clone the sample to ElevenLabs (POST /clone-voice).
 *      This is the SAME call the downstream screens used to make —
 *      we just pull it forward by one screen so the user can hear
 *      themselves before committing. The new voice id is stashed on
 *      the user row server-side AND in upgrade context client-side
 *      so save-voice / generate can detect it and skip their own
 *      clone-voice call (no double billing).
 *
 *   2. Render a short TTS preview in that voice (POST /preview-voice)
 *      and play it back inline with a Replay button. The MP3 is
 *      cached in the local file system so a Replay does not re-bill
 *      ElevenLabs.
 *
 *   3. Surface two CTAs:
 *        • Continue → push to /upgrade/save-voice (voice-only mode)
 *          or /upgrade/generate (free upgrade flow). Both screens
 *          read clonedVoiceId from upgrade context and skip clone.
 *        • Record Again → fire DELETE /voice/:id to clean up the
 *          orphan ElevenLabs voice we just created, clear context,
 *          and `router.replace` back to /upgrade/record (forwarding
 *          the same mode param). Errors on the cleanup call are
 *          logged-and-swallowed: an orphan is a billing concern,
 *          not a user-blocking error.
 *
 * Screen guarantees never to clone twice for the same recording: a
 * `clonedVoiceId` already in context (from a previous mount that the
 * user navigated back to) is reused, and the recording-uri-change
 * hook on UpgradeContext clears it whenever the recording itself is
 * replaced.
 */

import { Feather } from "@expo/vector-icons";
import { Audio as ExpoAudio } from "expo-av";
import * as FS from "expo-file-system/legacy";
import * as Haptics from "expo-haptics";
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useAuth } from "@/context/AuthContext";
import { useUpgrade } from "@/context/UpgradeContext";
import { useColors } from "@/hooks/useColors";
import {
  apiCloneVoice,
  apiDeleteVoiceById,
  apiPreviewClonedVoice,
} from "@/services/api";
import {
  AnalyticsEvents,
  trackEvent,
  type VoiceSampleFlow,
} from "@/services/analytics";

type Stage =
  | "uploading"
  | "cloning"
  | "rendering"
  | "ready"
  | "error";

const PREVIEW_FILENAME = "voice_preview.mp3";

export default function UpgradeReviewSampleScreen() {
  const colors = useColors();
  const router = useRouter();
  const { token, refresh, user } = useAuth();
  const {
    chosenMeditationId,
    recordingUri,
    recordingMimeType,
    clonedVoiceId,
    setClonedVoiceId,
    setRecordingUri,
  } = useUpgrade();

  const params = useLocalSearchParams<{ mode?: string }>();
  const rawMode = Array.isArray(params.mode) ? params.mode[0] : params.mode;
  const isVoiceOnly = rawMode === "voice-only";
  // `flow` is included as a property on every voice-sample analytics
  // event so the funnel can be sliced by entry path (free upgrade
  // vs. Premium voice-only re-record from Profile).
  const flow: VoiceSampleFlow = isVoiceOnly ? "voice_only" : "free_upgrade";

  const [stage, setStage] = useState<Stage>("uploading");
  const [error, setError] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [previewUri, setPreviewUri] = useState<string | null>(null);

  const startedRef = useRef(false);
  const soundRef = useRef<ExpoAudio.Sound | null>(null);

  // Defensive bounce: if we landed here without a recording AND
  // without a previously-cloned voice id, there's nothing to review.
  // Send the user back to the picker (or Profile in voice-only mode).
  useEffect(() => {
    if (!recordingUri && !clonedVoiceId) {
      router.replace(isVoiceOnly ? "/(tabs)/profile" : "/upgrade");
    }
  }, [recordingUri, clonedVoiceId, isVoiceOnly, router]);

  // Single-shot run: clone (if needed) then render the preview clip.
  // StrictMode-style remounts are guarded by `startedRef`.
  useEffect(() => {
    if (startedRef.current) return;
    if (!token) return;
    if (!recordingUri && !clonedVoiceId) return;
    startedRef.current = true;
    void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Tear down the sound object on unmount so the audio session
  // doesn't keep the speaker hot if the user closes the modal mid-
  // playback. We deliberately do NOT auto-delete the orphan voice
  // here — that's the explicit Record Again path.
  useEffect(() => {
    return () => {
      void unloadSound();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const unloadSound = async () => {
    const s = soundRef.current;
    soundRef.current = null;
    if (!s) return;
    try {
      await s.stopAsync();
    } catch {}
    try {
      await s.unloadAsync();
    } catch {}
  };

  const run = async () => {
    setError(null);
    try {
      let voiceId = clonedVoiceId;
      if (!voiceId) {
        if (!recordingUri) throw new Error("Missing recording");
        setStage("uploading");
        const base64 = await readRecordingAsBase64(recordingUri);
        setStage("cloning");
        // Pass the chosen meditation id when present (free upgrade
        // flow stamps `chosenMeditationId` server-side as part of the
        // clone). For Premium voice-only mode we pass null so no
        // meditation gets attached.
        const cloneResult = await apiCloneVoice(
          token!,
          base64,
          isVoiceOnly ? null : chosenMeditationId,
          deriveVoiceName(user?.email),
          recordingMimeType ??
            (Platform.OS === "web" ? "audio/webm" : "audio/mp4"),
        );
        voiceId = cloneResult.voice_id;
        setClonedVoiceId(voiceId);
        // Refresh AuthContext so the rest of the app picks up the
        // new customVoiceId immediately. The downstream save-voice
        // path also calls refresh() but doing it here means the
        // Profile picker is correct the moment the user backs out
        // even without tapping Continue.
        try {
          await refresh();
        } catch (refreshErr) {
          // Non-fatal: the voice is durably persisted server-side.
          console.warn(
            "[upgrade/review-sample] refresh() failed (non-fatal):",
            refreshErr,
          );
        }
      }

      setStage("rendering");
      const previewBytes = await apiPreviewClonedVoice(token!, voiceId);
      const fileUri = await persistPreviewMp3(previewBytes);
      setPreviewUri(fileUri);

      await ExpoAudio.setAudioModeAsync({
        allowsRecordingIOS: false,
        playsInSilentModeIOS: true,
        staysActiveInBackground: false,
        shouldDuckAndroid: true,
      });

      const { sound } = await ExpoAudio.Sound.createAsync(
        { uri: fileUri },
        { shouldPlay: true, volume: 1 },
      );
      soundRef.current = sound;
      sound.setOnPlaybackStatusUpdate((status) => {
        if (!status.isLoaded) return;
        setIsPlaying(status.isPlaying);
        if (status.didJustFinish) {
          setIsPlaying(false);
        }
      });
      setIsPlaying(true);
      setStage("ready");
      // Funnel-top event: the screen successfully rendered the
      // preview clip. Paired with VOICE_SAMPLE_ACCEPTED /
      // VOICE_SAMPLE_RERECORDED downstream. `startedRef` already
      // ensures `run()` only fires once per mount, so this won't
      // double-count. Sent server-side (analytics_events table) so
      // the funnel is queryable from a dashboard.
      void trackEvent(token, AnalyticsEvents.VOICE_SAMPLE_REVIEWED, { flow });
    } catch (err) {
      console.error("[upgrade/review-sample] failed:", err);
      setError(sanitizeErrorMessage(err));
      setStage("error");
    }
  };

  const handleReplay = useCallback(async () => {
    const sound = soundRef.current;
    if (!sound) return;
    try {
      void Haptics.selectionAsync();
    } catch {}
    try {
      await sound.setPositionAsync(0);
      await sound.playAsync();
      setIsPlaying(true);
    } catch (err) {
      console.warn("[upgrade/review-sample] replay failed:", err);
    }
  }, []);

  const handleContinue = useCallback(() => {
    try {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    } catch {}
    // Conversion event for the review funnel. Fired before nav so
    // it isn't lost if the screen unmounts before the request goes
    // out. trackEvent is fire-and-forget — never await.
    void trackEvent(token, AnalyticsEvents.VOICE_SAMPLE_ACCEPTED, { flow });
    void unloadSound();
    // The downstream screen reads clonedVoiceId from upgrade context
    // and skips its own clone-voice call. Use replace so a back
    // gesture from the destination skips this preview screen.
    router.replace(isVoiceOnly ? "/upgrade/save-voice" : "/upgrade/generate");
  }, [flow, isVoiceOnly, router, token]);

  const handleRecordAgain = useCallback(async () => {
    try {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    } catch {}
    // Reject event for the review funnel. Fired up-front (before the
    // best-effort orphan cleanup) so the metric still lands even if
    // the cleanup network call hangs. Fire-and-forget — never await.
    void trackEvent(token, AnalyticsEvents.VOICE_SAMPLE_RERECORDED, { flow });
    await unloadSound();
    // Best-effort orphan cleanup. Failures (network, ElevenLabs
    // hiccup, voice already gone) are logged and swallowed so the
    // user always reaches the recording screen.
    if (token && clonedVoiceId) {
      try {
        await apiDeleteVoiceById(token, clonedVoiceId);
      } catch (err) {
        console.warn(
          "[upgrade/review-sample] orphan voice cleanup failed (non-fatal):",
          err,
        );
      }
      try {
        // Refresh AuthContext so Profile / picker stop showing the
        // just-deleted voice as the user's saved one.
        await refresh();
      } catch {}
    }
    // Clear both the recording AND the cloned voice id so the next
    // recording attempt starts from a fully clean slate. (The
    // setRecordingUri callback also clears clonedVoiceId, but
    // calling setClonedVoiceId(null) here keeps the intent
    // explicit.)
    setClonedVoiceId(null);
    setRecordingUri(null);
    router.replace(
      isVoiceOnly ? "/upgrade/record?mode=voice-only" : "/upgrade/record",
    );
  }, [
    token,
    clonedVoiceId,
    refresh,
    setClonedVoiceId,
    setRecordingUri,
    isVoiceOnly,
    router,
    flow,
  ]);

  const handleClose = () => {
    try {
      void Haptics.selectionAsync();
    } catch {}
    void unloadSound();
    if (router.canDismiss()) router.dismissAll();
    router.navigate(isVoiceOnly ? "/(tabs)/profile" : "/");
  };

  const isWorking =
    stage === "uploading" || stage === "cloning" || stage === "rendering";

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
      >
        <Pressable
          onPress={handleClose}
          hitSlop={12}
          style={styles.backRow}
          accessibilityRole="button"
          accessibilityLabel="Close"
        >
          <Feather name="x" size={22} color={colors.creamMuted} />
          <Text
            style={[
              styles.backText,
              { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
            ]}
          >
            Close
          </Text>
        </Pressable>

        <View
          style={[
            styles.badge,
            {
              backgroundColor: "rgba(212,176,113,0.18)",
              borderColor: "rgba(212,176,113,0.55)",
            },
          ]}
        >
          <Feather name="headphones" size={26} color={colors.gold} />
        </View>

        <Text
          style={[
            styles.title,
            { color: colors.cream, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          Review Your Voice Sample
        </Text>

        <Text
          style={[
            styles.subtitle,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          Take a moment to listen. If it sounds clear and natural, continue.
          Otherwise, record again.
        </Text>

        <View
          style={[
            styles.playerCard,
            {
              backgroundColor: "rgba(255,255,255,0.03)",
              borderColor: "rgba(212,176,113,0.32)",
            },
          ]}
        >
          {isWorking ? (
            <View style={styles.workingRow}>
              <ActivityIndicator color={colors.gold} />
              <Text
                style={[
                  styles.workingText,
                  { color: colors.cream, fontFamily: "Inter_500Medium" },
                ]}
              >
                {stage === "uploading"
                  ? "Uploading your sample…"
                  : stage === "cloning"
                  ? "Creating your voice…"
                  : "Preparing preview…"}
              </Text>
            </View>
          ) : stage === "ready" ? (
            <Pressable
              onPress={handleReplay}
              accessibilityRole="button"
              accessibilityLabel={
                isPlaying ? "Playing your voice sample" : "Replay your voice sample"
              }
              style={({ pressed }) => [
                styles.playButton,
                {
                  backgroundColor: colors.gold,
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
              disabled={!previewUri}
            >
              <Feather
                name={isPlaying ? "volume-2" : "play"}
                size={26}
                color={colors.deepNavy}
              />
              <Text
                style={[
                  styles.playButtonText,
                  { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {isPlaying ? "Playing…" : "Replay Sample"}
              </Text>
            </Pressable>
          ) : (
            <View style={styles.workingRow}>
              <Feather name="alert-triangle" size={18} color={colors.destructive} />
              <Text
                style={[
                  styles.workingText,
                  { color: colors.cream, fontFamily: "Inter_500Medium" },
                ]}
              >
                Couldn&rsquo;t prepare your preview.
              </Text>
            </View>
          )}
        </View>

        {stage === "error" ? (
          <View
            style={[
              styles.errorBox,
              {
                backgroundColor: "rgba(255,255,255,0.025)",
                borderColor: colors.destructive,
              },
            ]}
          >
            <Text
              style={[
                styles.errorText,
                { color: colors.cream, fontFamily: "Inter_400Regular" },
              ]}
            >
              {error ?? "Something went wrong."}
            </Text>
          </View>
        ) : null}

        <Pressable
          onPress={handleContinue}
          disabled={stage !== "ready"}
          accessibilityRole="button"
          accessibilityLabel="Continue with this voice"
          style={({ pressed }) => [
            styles.cta,
            {
              backgroundColor: colors.gold,
              opacity: stage !== "ready" ? 0.45 : pressed ? 0.85 : 1,
            },
          ]}
        >
          <Feather name="check" size={18} color={colors.deepNavy} />
          <Text
            style={[
              styles.ctaText,
              { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Continue
          </Text>
        </Pressable>

        <Pressable
          onPress={handleRecordAgain}
          disabled={isWorking}
          accessibilityRole="button"
          accessibilityLabel="Record again"
          style={({ pressed }) => [
            styles.ctaSecondary,
            {
              borderColor: "rgba(212,176,113,0.45)",
              opacity: isWorking ? 0.45 : pressed ? 0.7 : 1,
            },
          ]}
        >
          <Feather name="refresh-ccw" size={16} color={colors.gold} />
          <Text
            style={[
              styles.ctaSecondaryText,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Record Again
          </Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

// ─── helpers ────────────────────────────────────────────────────────

const FRIENDLY_NETWORK_FALLBACK =
  "We couldn't reach the server. Please check your connection and try again.";
const MAX_ERROR_LENGTH = 200;

function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : "";
  if (!raw) return "Something went wrong";
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  const looksLikeHtml =
    lower.includes("<!doctype") ||
    lower.includes("<html") ||
    /^<\s*[a-z!]/i.test(trimmed);
  const isMetroBundle = /failed to load split bundle/i.test(trimmed);
  if (looksLikeHtml || isMetroBundle) return FRIENDLY_NETWORK_FALLBACK;
  if (trimmed.length > MAX_ERROR_LENGTH) {
    return `${trimmed.slice(0, MAX_ERROR_LENGTH).trimEnd()}…`;
  }
  return trimmed;
}

function deriveVoiceName(email?: string): string {
  if (!email) return "Romans 12:2 voice";
  const handle = email.split("@")[0] ?? "user";
  return `${handle} voice`;
}

async function readRecordingAsBase64(uri: string): Promise<string> {
  if (Platform.OS === "web") {
    const resp = await fetch(uri);
    const blob = await resp.blob();
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () =>
        resolve((reader.result as string).split(",")[1] ?? "");
      reader.onerror = () => reject(new Error("Could not read recording"));
      reader.readAsDataURL(blob);
    });
  }
  return FS.readAsStringAsync(uri, { encoding: "base64" });
}

/**
 * Persist the preview MP3 returned by /preview-voice to a stable
 * cache file so expo-av can play it back from a `file://` uri (its
 * web build can play from a blob: url; native cannot reliably stream
 * from raw bytes). Each call overwrites the previous file — only
 * one preview is in flight at a time.
 */
async function persistPreviewMp3(bytes: ArrayBuffer): Promise<string> {
  if (Platform.OS === "web") {
    const blob = new Blob([bytes], { type: "audio/mpeg" });
    return URL.createObjectURL(blob);
  }
  const dir = FS.cacheDirectory ?? FS.documentDirectory;
  if (!dir) throw new Error("No writable cache directory");
  const fileUri = `${dir}${PREVIEW_FILENAME}`;
  const base64 = arrayBufferToBase64(bytes);
  await FS.writeAsStringAsync(fileUri, base64, { encoding: "base64" });
  return fileUri;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  // Chunked conversion to avoid `Maximum call stack size exceeded` on
  // large buffers. 0x8000 mirrors the canonical recipe used elsewhere
  // in the codebase (see services/api.ts ArrayBuffer→base64 path).
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    let binary = "";
    for (let j = 0; j < chunk.length; j++) {
      binary += String.fromCharCode(chunk[j]!);
    }
    chunks.push(binary);
  }
  if (typeof globalThis.btoa === "function") {
    return globalThis.btoa(chunks.join(""));
  }
  // Node / RN Hermes fallback
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Buffer } = require("buffer");
  return Buffer.from(chunks.join(""), "binary").toString("base64");
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "transparent" },
  scroll: { paddingHorizontal: 24, paddingTop: 8, paddingBottom: 48 },
  backRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginBottom: 24,
  },
  backText: { fontSize: 14 },
  badge: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 20,
    borderWidth: 1,
  },
  title: {
    fontSize: 28,
    lineHeight: 34,
    letterSpacing: -0.3,
    marginBottom: 12,
  },
  subtitle: {
    fontSize: 15,
    lineHeight: 22,
    marginBottom: 28,
  },
  playerCard: {
    padding: 24,
    borderRadius: 18,
    borderWidth: 1,
    marginBottom: 20,
    minHeight: 120,
    justifyContent: "center",
  },
  workingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    justifyContent: "center",
  },
  workingText: { fontSize: 15 },
  playButton: {
    paddingVertical: 16,
    paddingHorizontal: 20,
    borderRadius: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
  },
  playButtonText: { fontSize: 16, letterSpacing: 0.2 },
  errorBox: {
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 16,
  },
  errorText: { fontSize: 14, lineHeight: 20 },
  cta: {
    paddingVertical: 16,
    borderRadius: 14,
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "center",
    gap: 10,
    marginTop: 8,
  },
  ctaText: { fontSize: 16, letterSpacing: 0.2 },
  ctaSecondary: {
    paddingVertical: 14,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: 10,
    borderWidth: 1,
    marginTop: 12,
  },
  ctaSecondaryText: { fontSize: 15, letterSpacing: 0.2 },
});
