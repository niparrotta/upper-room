import { Feather } from "@expo/vector-icons";
import { Audio as ExpoAudio } from "expo-av";
import * as DocumentPicker from "expo-document-picker";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import React, { useCallback, useEffect, useRef, useState } from "react";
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

// ─── Recording script (~90 seconds of reading) ─────────────────────────────
const RECORDING_SCRIPT = `The morning light came in slowly through the window, casting long shadows across the floor. She sat at the kitchen table with a warm cup of coffee, watching the steam rise and disappear into the air. Outside, the neighborhood was quiet — just birdsong and the distant sound of a car driving past. She took a deep breath and reminded herself that today was a fresh start, full of possibility.`;

const BASE_URL = `https://${process.env.EXPO_PUBLIC_DOMAIN}`;

type RecordingState = "idle" | "recording" | "recorded" | "cloning" | "done";
type VoiceOption = { key: "female" | "male" | "custom"; label: string; icon: string; desc: string };

const VOICE_OPTIONS: VoiceOption[] = [
  { key: "female", label: "Grace", icon: "user", desc: "Warm female voice" },
  { key: "male", label: "David", icon: "user", desc: "Calm male voice" },
  { key: "custom", label: "Your Voice", icon: "mic", desc: "Personalized to you" },
];

function formatTime(seconds: number) {
  const m = Math.floor(seconds / 60).toString().padStart(2, "0");
  const s = (seconds % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

export default function VoiceScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { selectedVoiceType, setSelectedVoiceType, customVoice, setCustomVoice } = useMeditation();

  const [recordingState, setRecordingState] = useState<RecordingState>("idle");
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [recordingUri, setRecordingUri] = useState<string | null>(null);
  const [voiceName, setVoiceName] = useState(customVoice?.name ?? "My Voice");
  const [isPlayingPreview, setIsPlayingPreview] = useState(false);
  const [uploading, setUploading] = useState(false);

  const recordingRef = useRef<ExpoAudio.Recording | null>(null);
  const previewSoundRef = useRef<ExpoAudio.Sound | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // Web MediaRecorder refs
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

  const pulseAnim = useRef(new Animated.Value(1)).current;
  const pulseLoop = useRef<Animated.CompositeAnimation | null>(null);

  const topPad = Platform.OS === "web" ? 67 + 20 : insets.top + 20;
  const botPad = Platform.OS === "web" ? 34 + 100 : insets.bottom + 100;

  // Pulse animation while recording
  useEffect(() => {
    if (recordingState === "recording") {
      pulseLoop.current = Animated.loop(
        Animated.sequence([
          Animated.timing(pulseAnim, { toValue: 1.12, duration: 700, useNativeDriver: true }),
          Animated.timing(pulseAnim, { toValue: 1, duration: 700, useNativeDriver: true }),
        ])
      );
      pulseLoop.current.start();
    } else {
      pulseLoop.current?.stop();
      pulseAnim.setValue(1);
    }
  }, [recordingState]);

  // Timer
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

  // ── Start recording ─────────────────────────────────────────────────────
  const startRecording = async () => {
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
        Alert.alert("Microphone Access", "Please allow microphone access to record your voice.");
      }
      return;
    }

    // Native
    try {
      const { granted } = await ExpoAudio.requestPermissionsAsync();
      if (!granted) {
        Alert.alert("Microphone Access", "Please allow microphone access to record your voice.");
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
    } catch (err) {
      Alert.alert("Error", "Could not start recording.");
    }
  };

  // ── Stop recording ───────────────────────────────────────────────────────
  const stopRecording = async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    stopTimer();

    if (Platform.OS === "web") {
      mediaRecorderRef.current?.stop();
      setRecordingState("recorded");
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
    } catch (err) {
      Alert.alert("Error", "Could not stop recording.");
    }
  };

  // ── Preview playback ─────────────────────────────────────────────────────
  const togglePreview = async () => {
    if (!recordingUri) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);

    if (isPlayingPreview) {
      await previewSoundRef.current?.stopAsync();
      setIsPlayingPreview(false);
      return;
    }

    if (Platform.OS === "web") {
      const audio = new Audio(recordingUri);
      audio.onended = () => setIsPlayingPreview(false);
      audio.play();
      previewSoundRef.current = audio as any;
      setIsPlayingPreview(true);
      return;
    }

    try {
      const { sound } = await ExpoAudio.Sound.createAsync({ uri: recordingUri });
      previewSoundRef.current = sound;
      sound.setOnPlaybackStatusUpdate((s: any) => {
        if (s.didJustFinish) {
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

  // ── Clone voice ──────────────────────────────────────────────────────────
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
        const FileSystem = await import("expo-file-system");
        base64Data = await FileSystem.readAsStringAsync(recordingUri, {
          encoding: FileSystem.EncodingType.Base64,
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
        Alert.alert("Upgrade Required", data.message || "Voice cloning requires an ElevenLabs paid plan.", [{ text: "OK" }]);
        setRecordingState("recorded");
        return;
      }

      if (data.error === "voice_limit_reached") {
        Alert.alert("Voice Limit Reached", data.message || "You've reached your ElevenLabs voice limit. Please delete some voices and try again.", [{ text: "OK" }]);
        setRecordingState("recorded");
        return;
      }

      if (!response.ok) throw new Error(data.error || "Voice cloning failed");

      setCustomVoice({ voiceId: data.voice_id, name });
      setSelectedVoiceType("custom");
      setRecordingState("done");
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (err: any) {
      Alert.alert("Error", err.message || "Voice cloning failed.");
      setRecordingState("recorded");
    }
  };

  // ── Upload from file ─────────────────────────────────────────────────────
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
        const FileSystem = await import("expo-file-system");
        base64Data = await FileSystem.default.readAsStringAsync(file.uri, {
          encoding: FileSystem.EncodingType.Base64,
        });
      }

      const name = voiceName.trim() || "My Voice";
      const response = await fetch(`${BASE_URL}/api/meditations/clone-voice`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, description: "Custom voice for Romans 12:2", audioBase64: base64Data }),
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

      setCustomVoice({ voiceId: data.voice_id, name });
      setSelectedVoiceType("custom");
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      Alert.alert("Voice Cloned!", `"${name}" is ready. Your meditations will now play in your voice.`);
    } catch (err: any) {
      Alert.alert("Error", err.message || "Upload failed.");
    } finally {
      setUploading(false);
    }
  };

  const handleSelectVoice = (key: "female" | "male" | "custom") => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (key === "custom" && !customVoice) return;
    setSelectedVoiceType(key);
  };

  const handleRemoveCustomVoice = () => {
    Alert.alert("Remove Voice", "This will delete your cloned voice from ElevenLabs and reset to the default voice.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Remove",
        style: "destructive",
        onPress: async () => {
          const voiceId = customVoice?.voiceId;
          setCustomVoice(null);
          if (selectedVoiceType === "custom") setSelectedVoiceType("female");
          resetRecording();
          // Also delete from ElevenLabs
          if (voiceId) {
            try {
              await fetch(`${BASE_URL}/api/meditations/voice/${voiceId}`, { method: "DELETE" });
            } catch {}
          }
        },
      },
    ]);
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.deepNavy }]}>
      <LinearGradient colors={[colors.deepNavy, colors.midNavy]} style={StyleSheet.absoluteFillObject} />

      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingTop: topPad, paddingBottom: botPad }]}
        showsVerticalScrollIndicator={false}
      >
        {/* Header */}
        <Text style={[styles.title, { color: colors.cream, fontFamily: "Inter_600SemiBold" }]}>
          Your Voice
        </Text>
        <Text style={[styles.subtitle, { color: colors.creamMuted, fontFamily: "Inter_400Regular" }]}>
          Hear God's Word spoken in the voice you trust most — yours
        </Text>

        {/* Voice Selector */}
        <View style={styles.options}>
          {VOICE_OPTIONS.map((opt) => {
            const isSelected = selectedVoiceType === opt.key;
            const isAvailable = opt.key !== "custom" || !!customVoice;
            return (
              <Pressable
                key={opt.key}
                onPress={() => handleSelectVoice(opt.key)}
                style={({ pressed }) => [
                  styles.optionCard,
                  {
                    backgroundColor: isSelected ? colors.highlightStrong : colors.card,
                    borderColor: isSelected ? colors.gold : colors.border,
                    opacity: pressed ? 0.85 : isAvailable ? 1 : 0.55,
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
                  <View style={[styles.optionIcon, { backgroundColor: isSelected ? colors.gold : colors.highlight, borderColor: isSelected ? colors.gold : colors.border }]}>
                    <Feather name={opt.icon as any} size={20} color={isSelected ? colors.deepNavy : colors.gold} />
                  </View>
                  <View>
                    <Text style={[styles.optionLabel, { color: colors.cream, fontFamily: "Inter_600SemiBold" }]}>
                      {opt.key === "custom" && customVoice ? customVoice.name : opt.label}
                    </Text>
                    <Text style={[styles.optionDesc, { color: colors.creamMuted, fontFamily: "Inter_400Regular" }]}>
                      {opt.key === "custom" && customVoice ? "Your cloned voice — active" : opt.desc}
                    </Text>
                  </View>
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  {opt.key === "custom" && customVoice && (
                    <Pressable
                      onPress={(e) => { e.stopPropagation?.(); handleRemoveCustomVoice(); }}
                      hitSlop={12}
                      style={[styles.trashBtn, { backgroundColor: colors.destructive + "22", borderColor: colors.destructive + "55" }]}
                    >
                      <Feather name="trash-2" size={15} color={colors.destructive} />
                    </Pressable>
                  )}
                  {isSelected ? (
                    <View style={[styles.checkCircle, { backgroundColor: colors.gold }]}>
                      <Feather name="check" size={14} color={colors.deepNavy} />
                    </View>
                  ) : opt.key === "custom" && !customVoice ? (
                    <Feather name="chevron-down" size={16} color={colors.mutedForeground} />
                  ) : null}
                </View>
              </Pressable>
            );
          })}
        </View>

        {/* ── Record Your Voice ── */}
        <View style={[styles.section, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={styles.sectionHeader}>
            <View style={[styles.sectionIconBg, { backgroundColor: colors.highlight, borderColor: colors.border }]}>
              <Feather name="mic" size={18} color={colors.gold} />
            </View>
            <Text style={[styles.sectionTitle, { color: colors.cream, fontFamily: "Inter_600SemiBold" }]}>
              Record Your Voice
            </Text>
          </View>

          {/* Script to read */}
          <View style={[styles.scriptBox, { backgroundColor: colors.muted, borderColor: colors.border }]}>
            <Text style={[styles.scriptLabel, { color: colors.gold, fontFamily: "Inter_500Medium" }]}>
              Read this aloud — clearly and calmly
            </Text>
            <Text style={[styles.scriptText, { color: colors.cream, fontFamily: "Inter_400Regular" }]}>
              {RECORDING_SCRIPT}
            </Text>
            <Text style={[styles.scriptHint, { color: colors.mutedForeground, fontFamily: "Inter_400Regular" }]}>
              ~30 seconds · Speak naturally · Find a quiet space
            </Text>
          </View>

          {/* Voice name input */}
          <Text style={[styles.fieldLabel, { color: colors.creamMuted, fontFamily: "Inter_500Medium" }]}>
            Name this voice
          </Text>
          <TextInput
            value={voiceName}
            onChangeText={setVoiceName}
            placeholder="My Voice"
            placeholderTextColor={colors.mutedForeground}
            style={[styles.input, { color: colors.cream, backgroundColor: colors.muted, borderColor: colors.border, fontFamily: "Inter_400Regular" }]}
          />

          {/* Recording UI */}
          {recordingState === "idle" && (
            <Pressable
              onPress={startRecording}
              style={({ pressed }) => [styles.recordBtn, { backgroundColor: pressed ? colors.goldDark : colors.gold }]}
            >
              <Feather name="mic" size={22} color={colors.deepNavy} />
              <Text style={[styles.recordBtnText, { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" }]}>
                Start Recording
              </Text>
            </Pressable>
          )}

          {recordingState === "recording" && (
            <View style={styles.recordingActive}>
              <View style={styles.recordingTop}>
                <View style={[styles.recDot, { backgroundColor: "#E53E3E" }]} />
                <Text style={[styles.recTimer, { color: colors.cream, fontFamily: "Inter_600SemiBold" }]}>
                  {formatTime(recordingSeconds)}
                </Text>
                <Text style={[styles.recHint, { color: colors.mutedForeground, fontFamily: "Inter_400Regular" }]}>
                  Recording…
                </Text>
              </View>
              <Animated.View style={{ transform: [{ scale: pulseAnim }] }}>
                <Pressable
                  onPress={stopRecording}
                  style={[styles.stopBtn, { backgroundColor: "#E53E3E" }]}
                >
                  <Feather name="square" size={22} color="#fff" />
                </Pressable>
              </Animated.View>
              <Text style={[styles.stopHint, { color: colors.mutedForeground, fontFamily: "Inter_400Regular" }]}>
                Tap to stop
              </Text>
            </View>
          )}

          {recordingState === "recorded" && (
            <View style={styles.recordedActions}>
              <Text style={[styles.recordedInfo, { color: colors.creamMuted, fontFamily: "Inter_400Regular" }]}>
                Recorded: {formatTime(recordingSeconds)}
              </Text>
              <View style={styles.recordedBtns}>
                <Pressable
                  onPress={togglePreview}
                  style={[styles.previewBtn, { backgroundColor: colors.muted, borderColor: colors.border }]}
                >
                  <Feather name={isPlayingPreview ? "pause" : "play"} size={18} color={colors.gold} />
                  <Text style={[styles.previewBtnText, { color: colors.cream, fontFamily: "Inter_500Medium" }]}>
                    {isPlayingPreview ? "Pause" : "Preview"}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={resetRecording}
                  style={[styles.previewBtn, { backgroundColor: colors.muted, borderColor: colors.border }]}
                >
                  <Feather name="refresh-ccw" size={18} color={colors.mutedForeground} />
                  <Text style={[styles.previewBtnText, { color: colors.creamMuted, fontFamily: "Inter_500Medium" }]}>
                    Re-record
                  </Text>
                </Pressable>
              </View>
              <Pressable
                onPress={cloneVoice}
                style={({ pressed }) => [styles.cloneBtn, { backgroundColor: pressed ? colors.goldDark : colors.gold }]}
              >
                <Feather name="zap" size={20} color={colors.deepNavy} />
                <Text style={[styles.cloneBtnText, { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" }]}>
                  Clone My Voice
                </Text>
              </Pressable>
            </View>
          )}

          {recordingState === "cloning" && (
            <View style={styles.cloningState}>
              <ActivityIndicator color={colors.gold} size="large" />
              <Text style={[styles.cloningText, { color: colors.creamMuted, fontFamily: "Inter_400Regular" }]}>
                Cloning your voice…
              </Text>
              <Text style={[styles.cloningHint, { color: colors.mutedForeground, fontFamily: "Inter_400Regular" }]}>
                This takes 15–30 seconds
              </Text>
            </View>
          )}

          {recordingState === "done" && (
            <View style={styles.doneState}>
              <View style={[styles.doneIcon, { backgroundColor: colors.highlight, borderColor: colors.gold }]}>
                <Feather name="check" size={28} color={colors.gold} />
              </View>
              <Text style={[styles.doneTitle, { color: colors.cream, fontFamily: "Inter_600SemiBold" }]}>
                Voice Cloned!
              </Text>
              <Text style={[styles.doneDesc, { color: colors.creamMuted, fontFamily: "Inter_400Regular" }]}>
                Your meditations will now play in your voice. Go to Listen and press play.
              </Text>
              <Pressable onPress={resetRecording} style={styles.reRecordLink}>
                <Feather name="refresh-ccw" size={14} color={colors.mutedForeground} />
                <Text style={[styles.reRecordText, { color: colors.mutedForeground, fontFamily: "Inter_400Regular" }]}>
                  Record again
                </Text>
              </Pressable>
            </View>
          )}
        </View>

        {/* ── Or upload a file ── */}
        <View style={[styles.section, { backgroundColor: colors.card, borderColor: colors.border, marginTop: 14 }]}>
          <View style={styles.sectionHeader}>
            <View style={[styles.sectionIconBg, { backgroundColor: colors.highlight, borderColor: colors.border }]}>
              <Feather name="upload" size={18} color={colors.gold} />
            </View>
            <Text style={[styles.sectionTitle, { color: colors.cream, fontFamily: "Inter_600SemiBold" }]}>
              Upload a File Instead
            </Text>
          </View>
          <Text style={[styles.uploadDesc, { color: colors.creamMuted, fontFamily: "Inter_400Regular" }]}>
            Already have a recording? Upload an MP3, M4A, or WAV file (1–2 minutes).
          </Text>
          <Pressable
            onPress={handleUploadFile}
            disabled={uploading}
            style={({ pressed }) => [styles.uploadBtn, { borderColor: colors.border, backgroundColor: pressed ? colors.highlight : colors.muted, opacity: uploading ? 0.7 : 1 }]}
          >
            {uploading ? (
              <ActivityIndicator color={colors.gold} size="small" />
            ) : (
              <Feather name="folder" size={18} color={colors.gold} />
            )}
            <Text style={[styles.uploadBtnText, { color: colors.cream, fontFamily: "Inter_500Medium" }]}>
              {uploading ? "Uploading…" : "Choose Audio File"}
            </Text>
          </Pressable>
        </View>

        {/* Remove cloned voice */}
        {customVoice && (
          <Pressable onPress={handleRemoveCustomVoice} style={styles.removeBtn}>
            <Feather name="trash-2" size={14} color={colors.destructive} />
            <Text style={[styles.removeBtnText, { color: colors.destructive, fontFamily: "Inter_400Regular" }]}>
              Remove cloned voice
            </Text>
          </Pressable>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scroll: { paddingHorizontal: 20 },
  title: { fontSize: 28, marginBottom: 8 },
  subtitle: { fontSize: 14, marginBottom: 28, lineHeight: 22 },

  options: { gap: 10, marginBottom: 24 },
  optionCard: { borderRadius: 16, borderWidth: 1, padding: 16, flexDirection: "row", alignItems: "center", justifyContent: "space-between", overflow: "hidden" },
  optionLeft: { flexDirection: "row", alignItems: "center", gap: 14, flex: 1 },
  optionIcon: { width: 44, height: 44, borderRadius: 22, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  optionLabel: { fontSize: 16, marginBottom: 2 },
  optionDesc: { fontSize: 12 },
  checkCircle: { width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center" },

  section: { borderRadius: 20, borderWidth: 1, padding: 20, gap: 14 },
  sectionHeader: { flexDirection: "row", alignItems: "center", gap: 10 },
  sectionIconBg: { width: 36, height: 36, borderRadius: 18, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  sectionTitle: { fontSize: 17 },

  scriptBox: { borderRadius: 14, borderWidth: 1, padding: 16, gap: 10 },
  scriptLabel: { fontSize: 11, letterSpacing: 1, textTransform: "uppercase" },
  scriptText: { fontSize: 14, lineHeight: 24 },
  scriptHint: { fontSize: 11, marginTop: 4 },

  fieldLabel: { fontSize: 11, letterSpacing: 0.5, textTransform: "uppercase" },
  input: { borderRadius: 12, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 12, fontSize: 15 },

  recordBtn: { borderRadius: 14, paddingVertical: 16, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10 },
  recordBtnText: { fontSize: 16 },

  recordingActive: { alignItems: "center", gap: 14, paddingVertical: 8 },
  recordingTop: { flexDirection: "row", alignItems: "center", gap: 10 },
  recDot: { width: 10, height: 10, borderRadius: 5 },
  recTimer: { fontSize: 28, letterSpacing: 2 },
  recHint: { fontSize: 13 },
  stopBtn: { width: 72, height: 72, borderRadius: 36, alignItems: "center", justifyContent: "center" },
  stopHint: { fontSize: 12 },

  recordedActions: { gap: 12 },
  recordedInfo: { fontSize: 13, textAlign: "center" },
  recordedBtns: { flexDirection: "row", gap: 10 },
  previewBtn: { flex: 1, borderRadius: 12, borderWidth: 1, paddingVertical: 12, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  previewBtnText: { fontSize: 14 },
  cloneBtn: { borderRadius: 14, paddingVertical: 16, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10 },
  cloneBtnText: { fontSize: 16 },

  cloningState: { alignItems: "center", gap: 12, paddingVertical: 16 },
  cloningText: { fontSize: 16 },
  cloningHint: { fontSize: 13 },

  doneState: { alignItems: "center", gap: 10, paddingVertical: 8 },
  doneIcon: { width: 64, height: 64, borderRadius: 32, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  doneTitle: { fontSize: 20 },
  doneDesc: { fontSize: 13, lineHeight: 20, textAlign: "center", paddingHorizontal: 20 },
  reRecordLink: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 4 },
  reRecordText: { fontSize: 13 },

  uploadDesc: { fontSize: 13, lineHeight: 20 },
  uploadBtn: { borderRadius: 12, borderWidth: 1, paddingVertical: 14, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10 },
  uploadBtnText: { fontSize: 15 },

  trashBtn: { width: 32, height: 32, borderRadius: 8, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  removeBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, marginTop: 16, paddingVertical: 8 },
  removeBtnText: { fontSize: 13 },
});
