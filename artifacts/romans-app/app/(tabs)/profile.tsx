import { Feather } from "@expo/vector-icons";
import { Audio as ExpoAudio, AVPlaybackStatus } from "expo-av";
import * as DocumentPicker from "expo-document-picker";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import React, { ComponentProps, useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Animated,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useMeditation } from "@/context/MeditationContext";
import { useColors } from "@/hooks/useColors";
import {
  getHasRecordedVoice,
  setHasRecordedVoice,
} from "@/services/freeVersionStorage";

const RECORDING_SCRIPT = `The morning light came in slowly through the window, casting long shadows across the floor. She sat at the kitchen table with a warm cup of coffee, watching the steam rise and disappear into the air. Outside, the neighborhood was quiet — just birdsong and the distant sound of a car driving past. She took a deep breath and reminded herself that today was a fresh start, full of possibility.`;

const BASE_URL = `https://${process.env.EXPO_PUBLIC_DOMAIN}`;

type RecordingState = "idle" | "recording" | "recorded" | "cloning" | "done";
type FeatherIconName = ComponentProps<typeof Feather>["name"];
type VoiceOption = {
  key: "female" | "male" | "custom";
  label: string;
  icon: FeatherIconName;
  desc: string;
};

const VOICE_OPTIONS: VoiceOption[] = [
  { key: "female", label: "Grace", icon: "user", desc: "Warm female voice" },
  { key: "male", label: "David", icon: "user", desc: "Calm male voice" },
  { key: "custom", label: "Your Voice", icon: "mic", desc: "Personalized to you" },
];

function formatTime(seconds: number) {
  const m = Math.floor(seconds / 60)
    .toString()
    .padStart(2, "0");
  const s = (seconds % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

export default function ProfileScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const {
    selectedVoiceType,
    setSelectedVoiceType,
    customVoice,
    setCustomVoice,
    generateMissingAudiosForUser,
    isBatchGenerating,
    batchProgress,
  } = useMeditation();

  const [recordingExpanded, setRecordingExpanded] = useState(false);
  const [recordingState, setRecordingState] = useState<RecordingState>("idle");
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [recordingUri, setRecordingUri] = useState<string | null>(null);
  const [voiceName, setVoiceName] = useState(customVoice?.name ?? "My Voice");
  const [isPlayingPreview, setIsPlayingPreview] = useState(false);
  const [uploading, setUploading] = useState(false);

  const recordingRef = useRef<ExpoAudio.Recording | null>(null);
  const nativeSoundRef = useRef<ExpoAudio.Sound | null>(null);
  const webAudioRef = useRef<HTMLAudioElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

  const pulseAnim = useRef(new Animated.Value(1)).current;
  const pulseLoop = useRef<Animated.CompositeAnimation | null>(null);

  const [recordingMounted, setRecordingMounted] = useState(recordingExpanded);
  const expandAnim = useRef(
    new Animated.Value(recordingExpanded ? 1 : 0)
  ).current;

  const topPad = Platform.OS === "web" ? 67 + 20 : insets.top + 20;
  const botPad = Platform.OS === "web" ? 34 + 100 : insets.bottom + 100;

  useEffect(() => {
    if (recordingExpanded) {
      setRecordingMounted(true);
      Animated.timing(expandAnim, {
        toValue: 1,
        duration: 320,
        useNativeDriver: false,
      }).start();
    } else {
      Animated.timing(expandAnim, {
        toValue: 0,
        duration: 280,
        useNativeDriver: false,
      }).start(({ finished }) => {
        if (finished) setRecordingMounted(false);
      });
    }
  }, [recordingExpanded]);

  useEffect(() => {
    if (recordingState === "recording") {
      pulseLoop.current = Animated.loop(
        Animated.sequence([
          Animated.timing(pulseAnim, {
            toValue: 1.12,
            duration: 700,
            useNativeDriver: true,
          }),
          Animated.timing(pulseAnim, {
            toValue: 1,
            duration: 700,
            useNativeDriver: true,
          }),
        ])
      );
      pulseLoop.current.start();
    } else {
      pulseLoop.current?.stop();
      pulseAnim.setValue(1);
    }
  }, [recordingState]);

  const startTimer = useCallback(() => {
    setRecordingSeconds(0);
    timerRef.current = setInterval(() => {
      setRecordingSeconds((s) => s + 1);
    }, 1000);
  }, []);

  const stopTimer = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => () => stopTimer(), [stopTimer]);

  const startRecording = async () => {
    // Free-version rule: a user is only allowed to record their voice once.
    if (await getHasRecordedVoice()) {
      console.log("Recording blocked");
      Alert.alert("Already Recorded", "You have already recorded your voice");
      return;
    }

    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);

    if (Platform.OS === "web") {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        audioChunksRef.current = [];
        const mr = new MediaRecorder(stream, { mimeType: "audio/webm" });
        mediaRecorderRef.current = mr;
        mr.ondataavailable = (e) => {
          if (e.data.size > 0) audioChunksRef.current.push(e.data);
        };
        mr.onstop = () => {
          const blob = new Blob(audioChunksRef.current, { type: "audio/webm" });
          const url = URL.createObjectURL(blob);
          setRecordingUri(url);
          stream.getTracks().forEach((t) => t.stop());
        };
        mr.start(1000);
        setRecordingState("recording");
        startTimer();
      } catch {
        Alert.alert(
          "Microphone Access",
          "Please allow microphone access to record your voice."
        );
      }
      return;
    }

    try {
      const { granted } = await ExpoAudio.requestPermissionsAsync();
      if (!granted) {
        Alert.alert(
          "Microphone Access",
          "Please allow microphone access to record your voice."
        );
        return;
      }
      await ExpoAudio.setAudioModeAsync({
        allowsRecordingIOS: true,
        playsInSilentModeIOS: true,
      });
      const { recording } = await ExpoAudio.Recording.createAsync(
        ExpoAudio.RecordingOptionsPresets.HIGH_QUALITY
      );
      recordingRef.current = recording;
      setRecordingState("recording");
      startTimer();
    } catch {
      Alert.alert("Error", "Could not start recording.");
    }
  };

  const stopRecording = async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    stopTimer();

    if (Platform.OS === "web") {
      mediaRecorderRef.current?.stop();
      setRecordingState("recorded");
      // Mark that the user has recorded a voice — re-recording is now blocked.
      await setHasRecordedVoice(true);
      console.log("[Profile] hasRecordedVoice set to true (web recording)");
      return;
    }

    const rec = recordingRef.current;
    if (!rec) return;
    try {
      await rec.stopAndUnloadAsync();
      const uri = rec.getURI();
      recordingRef.current = null;
      setRecordingUri(uri ?? null);
      setRecordingState("recorded");
      await ExpoAudio.setAudioModeAsync({ allowsRecordingIOS: false });
      // Mark that the user has recorded a voice — re-recording is now blocked.
      await setHasRecordedVoice(true);
      console.log("[Profile] hasRecordedVoice set to true (native recording)");
    } catch {
      Alert.alert("Error", "Could not stop recording.");
    }
  };

  const togglePreview = async () => {
    if (!recordingUri) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);

    if (isPlayingPreview) {
      if (Platform.OS === "web") {
        webAudioRef.current?.pause();
        if (webAudioRef.current) webAudioRef.current.currentTime = 0;
        webAudioRef.current = null;
      } else {
        await nativeSoundRef.current?.stopAsync();
      }
      setIsPlayingPreview(false);
      return;
    }

    if (Platform.OS === "web") {
      const audio = new Audio(recordingUri);
      audio.onended = () => setIsPlayingPreview(false);
      audio.play();
      webAudioRef.current = audio;
      setIsPlayingPreview(true);
      return;
    }

    try {
      const { sound } = await ExpoAudio.Sound.createAsync({ uri: recordingUri });
      nativeSoundRef.current = sound;
      sound.setOnPlaybackStatusUpdate((s: AVPlaybackStatus) => {
        if (s.isLoaded && s.didJustFinish) {
          setIsPlayingPreview(false);
          sound.unloadAsync();
        }
      });
      await sound.playAsync();
      setIsPlayingPreview(true);
    } catch {
      Alert.alert("Error", "Could not play recording.");
    }
  };

  const resetRecording = () => {
    setRecordingUri(null);
    setRecordingSeconds(0);
    setRecordingState("idle");
    setIsPlayingPreview(false);
  };

  /**
   * After a successful voice clone, save the voice and trigger batch generation.
   */
  const _afterVoiceCloned = useCallback(
    async (voiceId: string, name: string) => {
      setCustomVoice({ voiceId, name });
      setSelectedVoiceType("custom");
      setRecordingState("done");
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);

      // Trigger background batch generation for all free meditations
      generateMissingAudiosForUser(voiceId, "custom").catch((err) => {
        console.warn("[Profile] Batch generation error:", err);
      });
    },
    [setCustomVoice, setSelectedVoiceType, generateMissingAudiosForUser]
  );

  const cloneVoice = async () => {
    if (!recordingUri) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setRecordingState("cloning");

    try {
      let base64Data: string;

      if (Platform.OS === "web") {
        const resp = await fetch(recordingUri);
        const blob = await resp.blob();
        base64Data = await new Promise<string>((res, rej) => {
          const reader = new FileReader();
          reader.onload = () => res((reader.result as string).split(",")[1]);
          reader.onerror = rej;
          reader.readAsDataURL(blob);
        });
      } else {
        const FS = await import("expo-file-system/legacy");
        base64Data = await FS.readAsStringAsync(recordingUri, {
          encoding: "base64",
        });
      }

      const name = voiceName.trim() || "My Voice";
      const response = await fetch(`${BASE_URL}/api/meditations/clone-voice`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          description: "Custom voice for Romans 12:2 meditation app",
          audioBase64: base64Data,
        }),
      });

      const data = await response.json();

      if (data.error === "upgrade_required") {
        Alert.alert(
          "Upgrade Required",
          data.message ||
            "Voice cloning requires an ElevenLabs paid plan.",
          [{ text: "OK" }]
        );
        setRecordingState("recorded");
        return;
      }

      if (data.error === "voice_limit_reached") {
        Alert.alert(
          "Voice Limit Reached",
          data.message ||
            "You've reached your ElevenLabs voice limit. Please delete some voices and try again.",
          [{ text: "OK" }]
        );
        setRecordingState("recorded");
        return;
      }

      if (!response.ok) throw new Error(data.error || "Voice cloning failed");

      await _afterVoiceCloned(data.voice_id, name);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Voice cloning failed.";
      Alert.alert("Error", message);
      setRecordingState("recorded");
    }
  };

  const handleUploadFile = async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ["audio/*"],
        copyToCacheDirectory: true,
      });
      if (result.canceled) return;
      const file = result.assets[0];
      if (!file?.uri) return;

      setUploading(true);
      let base64Data: string;

      if (Platform.OS === "web") {
        const resp = await fetch(file.uri);
        const blob = await resp.blob();
        base64Data = await new Promise<string>((res, rej) => {
          const reader = new FileReader();
          reader.onload = () => res((reader.result as string).split(",")[1]);
          reader.onerror = rej;
          reader.readAsDataURL(blob);
        });
      } else {
        const FS = await import("expo-file-system/legacy");
        base64Data = await FS.readAsStringAsync(file.uri, {
          encoding: "base64",
        });
      }

      const name = voiceName.trim() || "My Voice";
      const response = await fetch(`${BASE_URL}/api/meditations/clone-voice`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          description: "Custom voice for Romans 12:2",
          audioBase64: base64Data,
        }),
      });
      const data = await response.json();

      if (response.status === 402 || data.error === "upgrade_required") {
        Alert.alert(
          "ElevenLabs Upgrade Required",
          "Voice cloning requires an ElevenLabs paid plan (Starter is $5/mo and includes 3 custom voices).\n\nVisit elevenlabs.io to upgrade, then come back and try again.",
          [{ text: "OK" }]
        );
        return;
      }

      if (!response.ok) throw new Error(data.error || "Upload failed");

      await _afterVoiceCloned(data.voice_id, name);
      Alert.alert(
        "Voice Cloned!",
        `"${name}" is ready. Your meditations will now play in your voice.`
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : "Upload failed.";
      Alert.alert("Error", message);
    } finally {
      setUploading(false);
    }
  };

  const handleSelectVoice = (key: "female" | "male" | "custom") => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (key === "custom" && !customVoice) return;
    if (key === selectedVoiceType) return;

    // Warn that switching voice will trigger regeneration, then do it
    Alert.alert(
      "Switch Voice?",
      `Switching voices means your meditations will regenerate in the new voice. Continue?`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Switch",
          onPress: () => {
            setSelectedVoiceType(key);
            // For custom voices, proactively generate meditations in the new voice.
            // Default (female/male) voices are served from the server-cached GET endpoint
            // on demand — no batch generation needed.
            if (key === "custom" && customVoice) {
              generateMissingAudiosForUser(customVoice.voiceId, "custom");
            }
          },
        },
      ]
    );
  };

  const handleRemoveCustomVoice = () => {
    Alert.alert(
      "Remove Voice",
      "This will delete your cloned voice from ElevenLabs and reset to the default voice. Your generated meditations will need to be regenerated.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Remove",
          style: "destructive",
          onPress: async () => {
            const voiceId = customVoice?.voiceId;
            setCustomVoice(null);
            if (selectedVoiceType === "custom") setSelectedVoiceType("female");
            resetRecording();
            if (voiceId) {
              try {
                await fetch(
                  `${BASE_URL}/api/meditations/voice/${voiceId}`,
                  { method: "DELETE" }
                );
              } catch {}
            }
          },
        },
      ]
    );
  };

  const handleDeleteVoice = () => {
    Alert.alert(
      "Delete My Voice",
      "This will remove your saved voice data from this app. Your meditations will revert to the default voice.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => {
            setCustomVoice(null);
            if (selectedVoiceType === "custom") setSelectedVoiceType("female");
            resetRecording();
            setRecordingExpanded(false);
          },
        },
      ]
    );
  };

  const handleToggleRecording = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setRecordingExpanded((prev) => !prev);
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.deepNavy }]}>
      <LinearGradient
        colors={[colors.deepNavy, colors.midNavy]}
        style={StyleSheet.absoluteFillObject}
      />

      <ScrollView
        contentContainerStyle={[
          styles.scroll,
          { paddingTop: topPad, paddingBottom: botPad },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <Text
          style={[
            styles.pageTitle,
            { color: colors.cream, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          Profile
        </Text>

        {/* ── Your Voice ─────────────────────────────────────────────────────── */}
        <Text
          style={[
            styles.sectionLabel,
            { color: colors.gold, fontFamily: "Inter_500Medium" },
          ]}
        >
          Your Voice
        </Text>

        {/* Batch generation progress */}
        {isBatchGenerating && (
          <View
            style={[
              styles.batchBar,
              {
                backgroundColor: colors.highlight,
                borderColor: colors.border,
              },
            ]}
          >
            <ActivityIndicator size="small" color={colors.gold} />
            <Text
              style={[
                styles.batchBarText,
                { color: colors.gold, fontFamily: "Inter_400Regular" },
              ]}
            >
              {batchProgress || "Generating your meditations…"}
            </Text>
          </View>
        )}

        {/* Voice selector cards */}
        <View style={styles.voiceOptions}>
          {/* Default voice cards (always shown so user can switch back from custom) */}
          {VOICE_OPTIONS.filter((o) => o.key !== "custom").map((opt) => {
            const isSelected = selectedVoiceType === opt.key;
            return (
              <Pressable
                key={opt.key}
                onPress={() => handleSelectVoice(opt.key)}
                style={({ pressed }) => [
                  styles.optionCard,
                  {
                    backgroundColor: isSelected
                      ? colors.highlightStrong
                      : colors.card,
                    borderColor: isSelected ? colors.gold : colors.border,
                    opacity: pressed ? 0.85 : 1,
                  },
                ]}
              >
                {isSelected && (
                  <LinearGradient
                    colors={[colors.highlightStrong, "transparent"]}
                    style={StyleSheet.absoluteFillObject}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 1 }}
                  />
                )}
                <View style={styles.optionLeft}>
                  <View
                    style={[
                      styles.optionIcon,
                      {
                        backgroundColor: isSelected
                          ? colors.gold
                          : colors.highlight,
                        borderColor: isSelected ? colors.gold : colors.border,
                      },
                    ]}
                  >
                    <Feather
                      name={opt.icon}
                      size={20}
                      color={isSelected ? colors.deepNavy : colors.gold}
                    />
                  </View>
                  <View>
                    <Text
                      style={[
                        styles.optionLabel,
                        {
                          color: colors.cream,
                          fontFamily: "Inter_600SemiBold",
                        },
                      ]}
                    >
                      {opt.label}
                    </Text>
                    <Text
                      style={[
                        styles.optionDesc,
                        {
                          color: colors.creamMuted,
                          fontFamily: "Inter_400Regular",
                        },
                      ]}
                    >
                      {opt.desc}
                      {isSelected ? " · Active" : ""}
                    </Text>
                  </View>
                </View>
                {isSelected && (
                  <View
                    style={[
                      styles.checkCircle,
                      { backgroundColor: colors.gold },
                    ]}
                  >
                    <Feather name="check" size={14} color={colors.deepNavy} />
                  </View>
                )}
              </Pressable>
            );
          })}

          {/* Custom voice card — tappable when voice exists, placeholder otherwise */}
          {customVoice ? (
            <Pressable
              onPress={() => handleSelectVoice("custom")}
              style={({ pressed }) => [
                styles.optionCard,
                {
                  backgroundColor:
                    selectedVoiceType === "custom"
                      ? colors.highlightStrong
                      : colors.card,
                  borderColor:
                    selectedVoiceType === "custom"
                      ? colors.gold
                      : colors.border,
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              {selectedVoiceType === "custom" && (
                <LinearGradient
                  colors={[colors.highlightStrong, "transparent"]}
                  style={StyleSheet.absoluteFillObject}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 1 }}
                />
              )}
              <View style={styles.optionLeft}>
                <View
                  style={[
                    styles.optionIcon,
                    {
                      backgroundColor:
                        selectedVoiceType === "custom"
                          ? colors.gold
                          : colors.highlight,
                      borderColor:
                        selectedVoiceType === "custom"
                          ? colors.gold
                          : colors.border,
                    },
                  ]}
                >
                  <Feather
                    name="mic"
                    size={20}
                    color={
                      selectedVoiceType === "custom"
                        ? colors.deepNavy
                        : colors.gold
                    }
                  />
                </View>
                <View>
                  <Text
                    style={[
                      styles.optionLabel,
                      {
                        color: colors.cream,
                        fontFamily: "Inter_600SemiBold",
                      },
                    ]}
                  >
                    {customVoice.name}
                  </Text>
                  <Text
                    style={[
                      styles.optionDesc,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_400Regular",
                      },
                    ]}
                  >
                    Your cloned voice
                    {isBatchGenerating
                      ? " · Generating…"
                      : selectedVoiceType === "custom"
                      ? " · Active"
                      : ""}
                  </Text>
                  <Text
                    style={[
                      styles.voiceIdHint,
                      {
                        color: colors.mutedForeground,
                        fontFamily: "Inter_400Regular",
                      },
                    ]}
                  >
                    ID: {customVoice.voiceId.slice(0, 16)}…
                  </Text>
                </View>
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Pressable
                  onPress={(e) => {
                    e.stopPropagation?.();
                    handleRemoveCustomVoice();
                  }}
                  hitSlop={12}
                  style={[
                    styles.trashBtn,
                    {
                      backgroundColor: colors.destructive + "22",
                      borderColor: colors.destructive + "55",
                    },
                  ]}
                >
                  <Feather name="trash-2" size={15} color={colors.destructive} />
                </Pressable>
                {selectedVoiceType === "custom" && (
                  <View
                    style={[
                      styles.checkCircle,
                      { backgroundColor: colors.gold },
                    ]}
                  >
                    <Feather name="check" size={14} color={colors.deepNavy} />
                  </View>
                )}
              </View>
            </Pressable>
          ) : (
            <View
              style={[
                styles.optionCard,
                {
                  backgroundColor: colors.card,
                  borderColor: colors.border,
                  opacity: 0.45,
                },
              ]}
            >
              <View style={styles.optionLeft}>
                <View
                  style={[
                    styles.optionIcon,
                    {
                      backgroundColor: colors.highlight,
                      borderColor: colors.border,
                    },
                  ]}
                >
                  <Feather name="mic" size={20} color={colors.gold} />
                </View>
                <View>
                  <Text
                    style={[
                      styles.optionLabel,
                      { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                    ]}
                  >
                    My Voice
                  </Text>
                  <Text
                    style={[
                      styles.optionDesc,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_400Regular",
                      },
                    ]}
                  >
                    Upload a voice sample below to unlock
                  </Text>
                </View>
              </View>
            </View>
          )}
        </View>

        {/* Record / Re-record toggle button */}
        <Pressable
          onPress={handleToggleRecording}
          style={({ pressed }) => [
            styles.toggleRecordBtn,
            {
              backgroundColor: recordingExpanded
                ? pressed
                  ? colors.highlight
                  : colors.muted
                : pressed
                ? colors.goldDark
                : colors.gold,
              borderColor: recordingExpanded ? colors.border : colors.gold,
              marginBottom: recordingExpanded ? 12 : 24,
            },
          ]}
        >
          <Feather
            name={recordingExpanded ? "chevron-up" : "mic"}
            size={16}
            color={recordingExpanded ? colors.creamMuted : colors.deepNavy}
          />
          <Text
            style={[
              styles.toggleRecordBtnText,
              {
                color: recordingExpanded ? colors.creamMuted : colors.deepNavy,
                fontFamily: "Inter_600SemiBold",
              },
            ]}
          >
            {customVoice
              ? recordingExpanded
                ? "Hide Recording"
                : "Re-record Voice"
              : recordingExpanded
              ? "Hide Recording"
              : "Record Voice"}
          </Text>
        </Pressable>

        {/* Inline recording section */}
        {recordingMounted && (
          <Animated.View
            style={{
              overflow: "hidden",
              maxHeight: expandAnim.interpolate({
                inputRange: [0, 1],
                outputRange: [0, 2400],
              }),
              opacity: expandAnim,
              marginBottom: expandAnim.interpolate({
                inputRange: [0, 1],
                outputRange: [0, 24],
              }),
            }}
          >
            <View style={{ gap: 14 }}>
              {/* Record Your Voice */}
              <View
                style={[
                  styles.section,
                  { backgroundColor: colors.card, borderColor: colors.border },
                ]}
              >
                <View style={styles.sectionHeader}>
                  <View
                    style={[
                      styles.sectionIconBg,
                      {
                        backgroundColor: colors.highlight,
                        borderColor: colors.border,
                      },
                    ]}
                  >
                    <Feather name="mic" size={18} color={colors.gold} />
                  </View>
                  <Text
                    style={[
                      styles.sectionTitle,
                      { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                    ]}
                  >
                    Record Your Voice
                  </Text>
                </View>

                <View
                  style={[
                    styles.scriptBox,
                    { backgroundColor: colors.muted, borderColor: colors.border },
                  ]}
                >
                  <Text
                    style={[
                      styles.scriptLabel,
                      { color: colors.gold, fontFamily: "Inter_500Medium" },
                    ]}
                  >
                    Read this aloud — clearly and calmly
                  </Text>
                  <Text
                    style={[
                      styles.scriptText,
                      { color: colors.cream, fontFamily: "Inter_400Regular" },
                    ]}
                  >
                    {RECORDING_SCRIPT}
                  </Text>
                  <Text
                    style={[
                      styles.scriptHint,
                      {
                        color: colors.mutedForeground,
                        fontFamily: "Inter_400Regular",
                      },
                    ]}
                  >
                    ~30 seconds · Speak naturally · Find a quiet space
                  </Text>
                </View>

                <Text
                  style={[
                    styles.fieldLabel,
                    { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
                  ]}
                >
                  Name this voice
                </Text>
                <TextInput
                  value={voiceName}
                  onChangeText={setVoiceName}
                  placeholder="My Voice"
                  placeholderTextColor={colors.mutedForeground}
                  style={[
                    styles.input,
                    {
                      color: colors.cream,
                      backgroundColor: colors.muted,
                      borderColor: colors.border,
                      fontFamily: "Inter_400Regular",
                    },
                  ]}
                />

                {recordingState === "idle" && (
                  <Pressable
                    onPress={startRecording}
                    style={({ pressed }) => [
                      styles.recordBtn,
                      {
                        backgroundColor: pressed ? colors.goldDark : colors.gold,
                      },
                    ]}
                  >
                    <Feather name="mic" size={22} color={colors.deepNavy} />
                    <Text
                      style={[
                        styles.recordBtnText,
                        {
                          color: colors.deepNavy,
                          fontFamily: "Inter_600SemiBold",
                        },
                      ]}
                    >
                      Start Recording
                    </Text>
                  </Pressable>
                )}

                {recordingState === "recording" && (
                  <View style={styles.recordingActive}>
                    <View style={styles.recordingTop}>
                      <View
                        style={[styles.recDot, { backgroundColor: "#E53E3E" }]}
                      />
                      <Text
                        style={[
                          styles.recTimer,
                          {
                            color: colors.cream,
                            fontFamily: "Inter_600SemiBold",
                          },
                        ]}
                      >
                        {formatTime(recordingSeconds)}
                      </Text>
                      <Text
                        style={[
                          styles.recHint,
                          {
                            color: colors.mutedForeground,
                            fontFamily: "Inter_400Regular",
                          },
                        ]}
                      >
                        Recording…
                      </Text>
                    </View>
                    <Animated.View
                      style={{ transform: [{ scale: pulseAnim }] }}
                    >
                      <Pressable
                        onPress={stopRecording}
                        style={[
                          styles.stopBtn,
                          { backgroundColor: "#E53E3E" },
                        ]}
                      >
                        <Feather name="square" size={22} color="#fff" />
                      </Pressable>
                    </Animated.View>
                    <Text
                      style={[
                        styles.stopHint,
                        {
                          color: colors.mutedForeground,
                          fontFamily: "Inter_400Regular",
                        },
                      ]}
                    >
                      Tap to stop
                    </Text>
                  </View>
                )}

                {recordingState === "recorded" && (
                  <View style={styles.recordedActions}>
                    <Text
                      style={[
                        styles.recordedInfo,
                        {
                          color: colors.creamMuted,
                          fontFamily: "Inter_400Regular",
                        },
                      ]}
                    >
                      Recorded: {formatTime(recordingSeconds)}
                    </Text>
                    <View style={styles.recordedBtns}>
                      <Pressable
                        onPress={togglePreview}
                        style={[
                          styles.previewBtn,
                          {
                            backgroundColor: colors.muted,
                            borderColor: colors.border,
                          },
                        ]}
                      >
                        <Feather
                          name={isPlayingPreview ? "pause" : "play"}
                          size={18}
                          color={colors.gold}
                        />
                        <Text
                          style={[
                            styles.previewBtnText,
                            {
                              color: colors.cream,
                              fontFamily: "Inter_500Medium",
                            },
                          ]}
                        >
                          {isPlayingPreview ? "Pause" : "Preview"}
                        </Text>
                      </Pressable>
                      <Pressable
                        onPress={resetRecording}
                        style={[
                          styles.previewBtn,
                          {
                            backgroundColor: colors.muted,
                            borderColor: colors.border,
                          },
                        ]}
                      >
                        <Feather
                          name="refresh-ccw"
                          size={18}
                          color={colors.mutedForeground}
                        />
                        <Text
                          style={[
                            styles.previewBtnText,
                            {
                              color: colors.creamMuted,
                              fontFamily: "Inter_500Medium",
                            },
                          ]}
                        >
                          Re-record
                        </Text>
                      </Pressable>
                    </View>
                    <Pressable
                      onPress={cloneVoice}
                      style={({ pressed }) => [
                        styles.cloneBtn,
                        {
                          backgroundColor: pressed
                            ? colors.goldDark
                            : colors.gold,
                        },
                      ]}
                    >
                      <Feather name="zap" size={20} color={colors.deepNavy} />
                      <Text
                        style={[
                          styles.cloneBtnText,
                          {
                            color: colors.deepNavy,
                            fontFamily: "Inter_600SemiBold",
                          },
                        ]}
                      >
                        Clone My Voice
                      </Text>
                    </Pressable>
                  </View>
                )}

                {recordingState === "cloning" && (
                  <View style={styles.cloningState}>
                    <ActivityIndicator color={colors.gold} size="large" />
                    <Text
                      style={[
                        styles.cloningText,
                        {
                          color: colors.creamMuted,
                          fontFamily: "Inter_400Regular",
                        },
                      ]}
                    >
                      Cloning your voice…
                    </Text>
                    <Text
                      style={[
                        styles.cloningHint,
                        {
                          color: colors.mutedForeground,
                          fontFamily: "Inter_400Regular",
                        },
                      ]}
                    >
                      This takes 15–30 seconds
                    </Text>
                  </View>
                )}

                {recordingState === "done" && (
                  <View style={styles.doneState}>
                    <View
                      style={[
                        styles.doneIcon,
                        {
                          backgroundColor: colors.highlight,
                          borderColor: colors.gold,
                        },
                      ]}
                    >
                      <Feather name="check" size={28} color={colors.gold} />
                    </View>
                    <Text
                      style={[
                        styles.doneTitle,
                        {
                          color: colors.cream,
                          fontFamily: "Inter_600SemiBold",
                        },
                      ]}
                    >
                      Voice Cloned!
                    </Text>
                    <Text
                      style={[
                        styles.doneDesc,
                        {
                          color: colors.creamMuted,
                          fontFamily: "Inter_400Regular",
                        },
                      ]}
                    >
                      {isBatchGenerating
                        ? "Generating your meditations in the background…"
                        : "Your meditations will now play in your voice. Go to Library and press play."}
                    </Text>
                    <Pressable onPress={resetRecording} style={styles.reRecordLink}>
                      <Feather
                        name="refresh-ccw"
                        size={14}
                        color={colors.mutedForeground}
                      />
                      <Text
                        style={[
                          styles.reRecordText,
                          {
                            color: colors.mutedForeground,
                            fontFamily: "Inter_400Regular",
                          },
                        ]}
                      >
                        Record again
                      </Text>
                    </Pressable>
                  </View>
                )}
              </View>

              {/* Upload a file */}
              <View
                style={[
                  styles.section,
                  { backgroundColor: colors.card, borderColor: colors.border },
                ]}
              >
                <View style={styles.sectionHeader}>
                  <View
                    style={[
                      styles.sectionIconBg,
                      {
                        backgroundColor: colors.highlight,
                        borderColor: colors.border,
                      },
                    ]}
                  >
                    <Feather name="upload" size={18} color={colors.gold} />
                  </View>
                  <Text
                    style={[
                      styles.sectionTitle,
                      { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                    ]}
                  >
                    Upload a File Instead
                  </Text>
                </View>
                <Text
                  style={[
                    styles.uploadDesc,
                    { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
                  ]}
                >
                  Already have a recording? Upload an MP3, M4A, or WAV file
                  (1–2 minutes).
                </Text>
                <Pressable
                  onPress={handleUploadFile}
                  disabled={uploading}
                  style={({ pressed }) => [
                    styles.uploadBtn,
                    {
                      borderColor: colors.border,
                      backgroundColor: pressed
                        ? colors.highlight
                        : colors.muted,
                      opacity: uploading ? 0.7 : 1,
                    },
                  ]}
                >
                  {uploading ? (
                    <ActivityIndicator color={colors.gold} size="small" />
                  ) : (
                    <Feather name="folder" size={18} color={colors.gold} />
                  )}
                  <Text
                    style={[
                      styles.uploadBtnText,
                      { color: colors.cream, fontFamily: "Inter_500Medium" },
                    ]}
                  >
                    {uploading ? "Uploading…" : "Choose Audio File"}
                  </Text>
                </Pressable>
              </View>
            </View>
          </Animated.View>
        )}

        {/* ── Plan ───────────────────────────────────────────────────────────── */}
        <Text
          style={[
            styles.sectionLabel,
            { color: colors.gold, fontFamily: "Inter_500Medium" },
          ]}
        >
          Plan
        </Text>
        <View
          style={[
            styles.card,
            { backgroundColor: colors.card, borderColor: colors.border },
          ]}
        >
          <View style={styles.row}>
            <View
              style={[
                styles.iconBg,
                { backgroundColor: colors.highlight, borderColor: colors.border },
              ]}
            >
              <Feather name="star" size={18} color={colors.gold} />
            </View>
            <View style={styles.rowText}>
              <Text
                style={[
                  styles.rowTitle,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Free Plan
              </Text>
              <Text
                style={[
                  styles.rowDesc,
                  { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
                ]}
              >
                All meditations included at no cost
              </Text>
            </View>
          </View>
          <Pressable
            style={[
              styles.actionBtn,
              {
                backgroundColor: colors.highlight,
                borderColor: colors.border,
                borderWidth: 1,
                marginTop: 14,
              },
            ]}
          >
            <Feather name="zap" size={16} color={colors.gold} />
            <Text
              style={[
                styles.actionBtnText,
                { color: colors.gold, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Upgrade to Premium
            </Text>
          </Pressable>
        </View>

        {/* ── Privacy ────────────────────────────────────────────────────────── */}
        <Text
          style={[
            styles.sectionLabel,
            { color: colors.gold, fontFamily: "Inter_500Medium" },
          ]}
        >
          Privacy
        </Text>
        <View
          style={[
            styles.card,
            { backgroundColor: colors.card, borderColor: colors.border },
          ]}
        >
          <Pressable
            onPress={handleDeleteVoice}
            disabled={!customVoice}
            style={({ pressed }) => [
              styles.destructiveBtn,
              {
                backgroundColor: customVoice
                  ? pressed
                    ? colors.destructive + "33"
                    : colors.destructive + "18"
                  : colors.muted,
                borderColor: customVoice
                  ? colors.destructive + "55"
                  : colors.border,
                opacity: customVoice ? 1 : 0.5,
              },
            ]}
          >
            <Feather
              name="trash-2"
              size={16}
              color={customVoice ? colors.destructive : colors.mutedForeground}
            />
            <Text
              style={[
                styles.actionBtnText,
                {
                  color: customVoice
                    ? colors.destructive
                    : colors.mutedForeground,
                  fontFamily: "Inter_600SemiBold",
                },
              ]}
            >
              Delete My Voice
            </Text>
          </Pressable>
          <Text
            style={[
              styles.hint,
              {
                color: colors.mutedForeground,
                fontFamily: "Inter_400Regular",
              },
            ]}
          >
            Removes your saved voice data from this device. Does not affect your
            meditations.
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scroll: { paddingHorizontal: 20 },
  pageTitle: { fontSize: 28, marginBottom: 28 },
  sectionLabel: {
    fontSize: 12,
    letterSpacing: 2,
    textTransform: "uppercase",
    marginBottom: 10,
  },
  batchBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginBottom: 14,
  },
  batchBarText: { fontSize: 13, flex: 1 },

  voiceOptions: { gap: 10, marginBottom: 14 },
  optionCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    overflow: "hidden",
  },
  optionLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    flex: 1,
  },
  optionIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  optionLabel: { fontSize: 16, marginBottom: 2 },
  optionDesc: { fontSize: 12 },
  voiceIdHint: { fontSize: 10, marginTop: 2 },
  checkCircle: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  trashBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },

  toggleRecordBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  toggleRecordBtnText: { fontSize: 15 },

  section: { borderRadius: 20, borderWidth: 1, padding: 20, gap: 14 },
  sectionHeader: { flexDirection: "row", alignItems: "center", gap: 10 },
  sectionIconBg: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  sectionTitle: { fontSize: 17 },

  scriptBox: { borderRadius: 14, borderWidth: 1, padding: 16, gap: 10 },
  scriptLabel: {
    fontSize: 11,
    letterSpacing: 1,
    textTransform: "uppercase",
  },
  scriptText: { fontSize: 14, lineHeight: 24 },
  scriptHint: { fontSize: 11, marginTop: 4 },

  fieldLabel: {
    fontSize: 11,
    letterSpacing: 0.5,
    textTransform: "uppercase",
  },
  input: {
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
  },

  recordBtn: {
    borderRadius: 14,
    paddingVertical: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  recordBtnText: { fontSize: 16 },

  recordingActive: { alignItems: "center", gap: 14, paddingVertical: 8 },
  recordingTop: { flexDirection: "row", alignItems: "center", gap: 10 },
  recDot: { width: 10, height: 10, borderRadius: 5 },
  recTimer: { fontSize: 28, letterSpacing: 2 },
  recHint: { fontSize: 13 },
  stopBtn: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  stopHint: { fontSize: 12 },

  recordedActions: { gap: 12 },
  recordedInfo: { fontSize: 13, textAlign: "center" },
  recordedBtns: { flexDirection: "row", gap: 10 },
  previewBtn: {
    flex: 1,
    borderRadius: 12,
    borderWidth: 1,
    paddingVertical: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  previewBtnText: { fontSize: 14 },
  cloneBtn: {
    borderRadius: 14,
    paddingVertical: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  cloneBtnText: { fontSize: 16 },

  cloningState: { alignItems: "center", gap: 12, paddingVertical: 16 },
  cloningText: { fontSize: 16 },
  cloningHint: { fontSize: 13 },

  doneState: { alignItems: "center", gap: 10, paddingVertical: 8 },
  doneIcon: {
    width: 64,
    height: 64,
    borderRadius: 32,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  doneTitle: { fontSize: 20 },
  doneDesc: {
    fontSize: 13,
    lineHeight: 20,
    textAlign: "center",
    paddingHorizontal: 20,
  },
  reRecordLink: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 4,
  },
  reRecordText: { fontSize: 13 },

  uploadDesc: { fontSize: 13, lineHeight: 20 },
  uploadBtn: {
    borderRadius: 12,
    borderWidth: 1,
    paddingVertical: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  uploadBtnText: { fontSize: 15 },

  card: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
    marginBottom: 24,
  },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  iconBg: {
    width: 42,
    height: 42,
    borderRadius: 21,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  rowText: { flex: 1 },
  rowTitle: { fontSize: 15, marginBottom: 2 },
  rowDesc: { fontSize: 13, lineHeight: 18 },
  actionBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  destructiveBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  actionBtnText: { fontSize: 15 },
  hint: {
    fontSize: 12,
    lineHeight: 18,
    marginTop: 10,
    textAlign: "center",
  },
});
