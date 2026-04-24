import { Feather } from "@expo/vector-icons";
import { Audio as ExpoAudio } from "expo-av";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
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
import { hasUsedFreeGeneration } from "@/services/api";

const MIN_RECORDING_SECONDS = 30;

// The cloned voice inherits the cadence of this sample, so the slower and
// calmer the user reads it, the more meditative every generated meditation
// will feel. Keep the script gentle and reflective for that reason.
const VOICE_SAMPLE_SCRIPT =
  "Hello. Take a slow breath, and read this gently — as if you were comforting yourself at the end of a long day. Picture a quiet morning, soft light through the window, a warm cup in your hand, and nothing at all you need to rush toward. Let each word land softly. Pause between sentences. Speak the way you would speak to someone you love who simply needs to feel safe. There is no hurry here. Your meditations will sound the way you sound right now, so let your voice be calm, steady, and unhurried.";

export default function UpgradeRecordScreen() {
  const colors = useColors();
  const router = useRouter();
  const { user } = useAuth();
  const { chosenMeditationId, setRecordingUri, recordingUri } = useUpgrade();

  // Default upload mime by platform — matches the on-disk format produced
  // by each recording branch below. Sent up to /clone-voice (Task #74) so
  // ElevenLabs labels the multipart upload accurately instead of
  // re-decoding it from a generic webm guess.
  //   web      → audio/webm   (MediaRecorder default container)
  //   ios      → audio/mp4    (expo-av HIGH_QUALITY = AAC-in-MP4)
  //   android  → audio/mp4    (expo-av HIGH_QUALITY = AAC-in-MP4)
  const defaultMimeForPlatform =
    Platform.OS === "web" ? "audio/webm" : "audio/mp4";

  const [state, setState] = useState<"idle" | "recording" | "recorded">(
    recordingUri ? "recorded" : "idle",
  );
  const [seconds, setSeconds] = useState(0);

  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recordingRef = useRef<ExpoAudio.Recording | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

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

  useEffect(() => {
    if (!chosenMeditationId) {
      router.replace("/upgrade");
    }
  }, [chosenMeditationId, router]);

  // Locked users can never reach the recording step — the picker should
  // already short-circuit, but if a user lands here via deep link or back
  // stack, redirect them to the locked "ready" view.
  useEffect(() => {
    if (hasUsedFreeGeneration(user)) {
      router.replace("/upgrade");
    }
  }, [user, router]);

  const startRecording = async () => {
    try {
      await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
    } catch {}
    if (Platform.OS === "web") {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        audioChunksRef.current = [];
        // Task #74: pin a sensible 128 kbps constant Opus bitrate so cross-
        // browser uploads land at consistent quality. Default MediaRecorder
        // bitrates vary wildly (Chrome ~40-64 kbps mono, Firefox ~24 kbps),
        // and the ElevenLabs clone quality drops noticeably below ~96 kbps.
        // `audioBitrateMode` is recent (Chromium-only at time of writing) —
        // browsers that don't recognise the option just ignore it, so this
        // is a safe additive change.
        const mr = new MediaRecorder(stream, {
          mimeType: "audio/webm",
          audioBitsPerSecond: 128_000,
          audioBitrateMode: "constant",
        } as MediaRecorderOptions & { audioBitrateMode?: "constant" | "variable" });
        mediaRecorderRef.current = mr;
        mr.ondataavailable = (e) => {
          if (e.data.size > 0) audioChunksRef.current.push(e.data);
        };
        mr.onstop = () => {
          const blob = new Blob(audioChunksRef.current, { type: "audio/webm" });
          const url = URL.createObjectURL(blob);
          setRecordingUri(url, "audio/webm");
          stream.getTracks().forEach((t) => t.stop());
        };
        mr.start(1000);
        setState("recording");
        startTimer();
      } catch {
        Alert.alert(
          "Microphone access",
          "Please allow microphone access to record your voice.",
        );
      }
      return;
    }

    try {
      const { granted } = await ExpoAudio.requestPermissionsAsync();
      if (!granted) {
        Alert.alert(
          "Microphone access",
          "Please allow microphone access to record your voice.",
        );
        return;
      }
      await ExpoAudio.setAudioModeAsync({
        allowsRecordingIOS: true,
        playsInSilentModeIOS: true,
      });
      const { recording } = await ExpoAudio.Recording.createAsync(
        ExpoAudio.RecordingOptionsPresets.HIGH_QUALITY,
      );
      recordingRef.current = recording;
      setState("recording");
      startTimer();
    } catch {
      Alert.alert("Error", "Could not start recording.");
    }
  };

  const stopRecording = async () => {
    try {
      await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    } catch {}
    stopTimer();

    if (Platform.OS === "web") {
      mediaRecorderRef.current?.stop();
      mediaRecorderRef.current = null;
      setState("recorded");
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
      await ExpoAudio.setAudioModeAsync({ allowsRecordingIOS: false });
      setState("recorded");
    } catch {
      Alert.alert("Error", "Could not stop recording.");
    }
  };

  const reset = () => {
    setRecordingUri(null);
    setSeconds(0);
    setState("idle");
  };

  const proceed = () => {
    if (!recordingUri) return;
    if (seconds > 0 && seconds < MIN_RECORDING_SECONDS) {
      Alert.alert(
        "Recording too short",
        `Please record at least ${MIN_RECORDING_SECONDS} seconds for the best voice clone quality.`,
      );
      return;
    }
    router.push("/upgrade/generate");
  };

  if (!chosenMeditationId) return null;

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <Pressable
          onPress={() => router.back()}
          hitSlop={12}
          style={styles.backRow}
        >
          <Feather name="chevron-left" size={22} color={colors.creamMuted} />
          <Text style={[styles.backText, { color: colors.creamMuted }]}>
            Back
          </Text>
        </Pressable>

        <Text style={[styles.eyebrow, { color: colors.gold }]}>STEP 3 OF 4</Text>
        <Text style={[styles.title, { color: colors.cream }]}>
          Record your voice
        </Text>
        <Text style={[styles.subtitle, { color: colors.creamMuted }]}>
          Read the short script below slowly and calmly, as if you were
          comforting yourself. Your meditations will inherit this exact pace,
          so unhurried is best. Aim for at least 30 seconds.
        </Text>

        {/*
          Task #74: a short, gentle nudge toward a clean recording space.
          Background hum from a fan or AC is the single biggest source of
          "swirly" artifacts in the cloned voice — the server-side
          background-noise removal helps, but starting clean helps far
          more. Visual treatment intentionally matches the subtitle
          colour/sizing so it reads as the same family of guidance.
        */}
        <Text style={[styles.hint, { color: colors.creamMuted }]}>
          A quiet room with no fan or AC noise gives the cleanest result.
        </Text>

        <View
          style={[
            styles.passageCard,
            { backgroundColor: colors.midNavy, borderColor: colors.lightNavy },
          ]}
        >
          <Text style={[styles.passageEyebrow, { color: colors.gold }]}>
            READING SCRIPT
          </Text>
          <Text style={[styles.passageText, { color: colors.creamMuted }]}>
            {VOICE_SAMPLE_SCRIPT}
          </Text>
        </View>

        <View style={styles.recorder}>
          <Text style={[styles.timer, { color: colors.gold }]}>
            {formatSeconds(seconds)}
          </Text>
          {state === "idle" || state === "recorded" ? (
            <Pressable
              onPress={state === "recorded" ? reset : startRecording}
              style={({ pressed }) => [
                styles.recordButton,
                {
                  backgroundColor: state === "recorded"
                    ? colors.lightNavy
                    : colors.destructive,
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
          ) : (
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
              <Feather name="square" size={28} color={colors.cream} />
            </Pressable>
          )}
          <Text style={[styles.recorderHint, { color: colors.creamMuted }]}>
            {state === "idle"
              ? "Tap to start recording"
              : state === "recording"
                ? "Recording… tap to stop"
                : "Tap to re-record"}
          </Text>
        </View>

        {state === "recorded" ? (
          <Pressable
            onPress={proceed}
            style={({ pressed }) => [
              styles.cta,
              {
                backgroundColor: colors.gold,
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Text style={[styles.ctaText, { color: colors.deepNavy }]}>
              Use this recording
            </Text>
          </Pressable>
        ) : (
          <View style={[styles.cta, { backgroundColor: colors.midNavy }]}>
            <ActivityIndicator color={colors.creamMuted} />
            <Text style={[styles.ctaPlaceholder, { color: colors.creamMuted }]}>
              {state === "recording"
                ? "Recording…"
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
  safe: { flex: 1 },
  scroll: { padding: 24, paddingBottom: 60 },
  backRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginBottom: 16,
  },
  backText: { fontSize: 14 },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 2.5,
    fontWeight: "600",
    marginBottom: 12,
  },
  title: { fontSize: 28, fontWeight: "700", lineHeight: 34, marginBottom: 12 },
  subtitle: { fontSize: 15, lineHeight: 22, marginBottom: 12 },
  hint: { fontSize: 14, lineHeight: 20, marginBottom: 24, fontStyle: "italic" },
  passageCard: {
    padding: 20,
    borderRadius: 16,
    borderWidth: 1,
    marginBottom: 24,
    gap: 8,
  },
  passageEyebrow: { fontSize: 11, letterSpacing: 2, fontWeight: "600" },
  passageText: { fontSize: 15, lineHeight: 22 },
  recorder: { alignItems: "center", gap: 16, marginBottom: 32 },
  timer: { fontSize: 36, fontWeight: "700" },
  recordButton: {
    width: 80,
    height: 80,
    borderRadius: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  recorderHint: { fontSize: 13 },
  cta: {
    paddingVertical: 16,
    borderRadius: 14,
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "center",
    gap: 12,
  },
  ctaText: { fontSize: 16, fontWeight: "700" },
  ctaPlaceholder: { fontSize: 14 },
});
