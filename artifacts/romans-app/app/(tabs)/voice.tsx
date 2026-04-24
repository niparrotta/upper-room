import { Feather } from "@expo/vector-icons";
import * as DocumentPicker from "expo-document-picker";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import React, { useState } from "react";
import {
  ActivityIndicator,
  Alert,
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

type VoiceOption = { key: "female" | "male" | "custom"; label: string; icon: string; desc: string };

const VOICE_OPTIONS: VoiceOption[] = [
  { key: "female", label: "Grace", icon: "user", desc: "Warm female voice" },
  { key: "male", label: "David", icon: "user", desc: "Calm male voice" },
  { key: "custom", label: "Your Voice", icon: "mic", desc: "Personalized to you" },
];

const BASE_URL = `https://${process.env.EXPO_PUBLIC_DOMAIN}`;

export default function VoiceScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { selectedVoiceType, setSelectedVoiceType, customVoice, setCustomVoice } = useMeditation();

  const [uploading, setUploading] = useState(false);
  const [voiceName, setVoiceName] = useState(customVoice?.name ?? "My Voice");

  const topPad = Platform.OS === "web" ? 67 + 20 : insets.top + 20;
  const botPad = Platform.OS === "web" ? 34 + 100 : insets.bottom + 100;

  const handleSelectVoice = (key: "female" | "male" | "custom") => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (key === "custom" && !customVoice) {
      Alert.alert("Upload Your Voice", "Record a 1–2 minute clear voice sample, then upload it to clone your voice.");
      return;
    }
    setSelectedVoiceType(key);
  };

  const handleUploadVoice = async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);

    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ["audio/*"],
        copyToCacheDirectory: true,
      });

      if (result.canceled) return;

      const file = result.assets[0];
      if (!file || !file.uri) return;

      setUploading(true);

      // Read file as base64
      let base64Data: string;
      if (Platform.OS === "web") {
        const response = await fetch(file.uri);
        const blob = await response.blob();
        base64Data = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => {
            const dataUrl = reader.result as string;
            resolve(dataUrl.split(",")[1]);
          };
          reader.onerror = reject;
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
        body: JSON.stringify({
          name,
          description: "Custom voice for Romans 12:2 meditation app",
          audioBase64: base64Data,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Voice cloning failed");
      }

      setCustomVoice({ voiceId: data.voice_id, name });
      setSelectedVoiceType("custom");
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      Alert.alert("Voice Cloned!", `"${name}" is ready. Your meditations will now play in your voice.`);
    } catch (err: any) {
      Alert.alert("Error", err.message || "Something went wrong uploading your voice.");
    } finally {
      setUploading(false);
    }
  };

  const handleRemoveCustomVoice = () => {
    Alert.alert("Remove Voice", "This will delete your cloned voice.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Remove",
        style: "destructive",
        onPress: () => {
          setCustomVoice(null);
          if (selectedVoiceType === "custom") setSelectedVoiceType("female");
        },
      },
    ]);
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.deepNavy }]}>
      <LinearGradient
        colors={[colors.deepNavy, colors.midNavy]}
        style={StyleSheet.absoluteFillObject}
      />

      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingTop: topPad, paddingBottom: botPad }]}
        showsVerticalScrollIndicator={false}
      >
        <Text style={[styles.title, { color: colors.cream, fontFamily: "Inter_600SemiBold" }]}>
          Choose Your Voice
        </Text>
        <Text style={[styles.subtitle, { color: colors.creamMuted, fontFamily: "Inter_400Regular" }]}>
          Hear the Word spoken in the voice you trust
        </Text>

        {/* Voice Options */}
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
                    opacity: pressed ? 0.85 : isAvailable ? 1 : 0.7,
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
                        backgroundColor: isSelected ? colors.gold : colors.highlight,
                        borderColor: isSelected ? colors.gold : colors.border,
                      },
                    ]}
                  >
                    <Feather
                      name={opt.icon as any}
                      size={20}
                      color={isSelected ? colors.deepNavy : colors.gold}
                    />
                  </View>
                  <View>
                    <Text style={[styles.optionLabel, { color: colors.cream, fontFamily: "Inter_600SemiBold" }]}>
                      {opt.key === "custom" && customVoice ? customVoice.name : opt.label}
                    </Text>
                    <Text style={[styles.optionDesc, { color: colors.creamMuted, fontFamily: "Inter_400Regular" }]}>
                      {opt.key === "custom" && customVoice ? "Your cloned voice" : opt.desc}
                    </Text>
                  </View>
                </View>

                {isSelected && (
                  <View style={[styles.checkCircle, { backgroundColor: colors.gold }]}>
                    <Feather name="check" size={14} color={colors.deepNavy} />
                  </View>
                )}
                {opt.key === "custom" && !customVoice && (
                  <Feather name="upload" size={18} color={colors.mutedForeground} />
                )}
              </Pressable>
            );
          })}
        </View>

        {/* Upload Your Voice Section */}
        <View style={[styles.uploadSection, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={styles.uploadHeader}>
            <Feather name="mic" size={20} color={colors.gold} />
            <Text style={[styles.uploadTitle, { color: colors.cream, fontFamily: "Inter_600SemiBold" }]}>
              Clone Your Voice
            </Text>
          </View>

          <Text style={[styles.uploadDesc, { color: colors.creamMuted, fontFamily: "Inter_400Regular" }]}>
            Record 1–2 minutes of yourself speaking clearly, in a quiet room. Read anything — a passage, a letter, or simply speak naturally.
          </Text>

          <View style={styles.steps}>
            {[
              "Record your voice clearly for 1–2 minutes",
              "Save as MP3, M4A, or WAV",
              "Upload below to clone your voice",
            ].map((step, i) => (
              <View key={i} style={styles.step}>
                <View style={[styles.stepNum, { backgroundColor: colors.highlight, borderColor: colors.border }]}>
                  <Text style={[styles.stepNumText, { color: colors.gold, fontFamily: "Inter_600SemiBold" }]}>
                    {i + 1}
                  </Text>
                </View>
                <Text style={[styles.stepText, { color: colors.creamMuted, fontFamily: "Inter_400Regular" }]}>
                  {step}
                </Text>
              </View>
            ))}
          </View>

          {/* Voice name input */}
          <Text style={[styles.fieldLabel, { color: colors.creamMuted, fontFamily: "Inter_500Medium" }]}>
            Voice Name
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

          <Pressable
            onPress={handleUploadVoice}
            disabled={uploading}
            style={({ pressed }) => [
              styles.uploadBtn,
              {
                backgroundColor: pressed ? colors.goldDark : colors.gold,
                opacity: uploading ? 0.7 : 1,
              },
            ]}
          >
            {uploading ? (
              <ActivityIndicator color={colors.deepNavy} size="small" />
            ) : (
              <Feather name="upload" size={18} color={colors.deepNavy} />
            )}
            <Text style={[styles.uploadBtnText, { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" }]}>
              {uploading ? "Uploading..." : "Upload Voice Sample"}
            </Text>
          </Pressable>

          {customVoice && (
            <Pressable onPress={handleRemoveCustomVoice} style={styles.removeBtn}>
              <Feather name="trash-2" size={14} color={colors.destructive} />
              <Text style={[styles.removeBtnText, { color: colors.destructive, fontFamily: "Inter_400Regular" }]}>
                Remove cloned voice
              </Text>
            </Pressable>
          )}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scroll: { paddingHorizontal: 20 },
  title: {
    fontSize: 28,
    marginBottom: 8,
  },
  subtitle: {
    fontSize: 14,
    marginBottom: 28,
    lineHeight: 22,
  },
  options: {
    gap: 12,
    marginBottom: 28,
  },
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
    width: 48,
    height: 48,
    borderRadius: 24,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  optionLabel: {
    fontSize: 16,
    marginBottom: 2,
  },
  optionDesc: {
    fontSize: 13,
  },
  checkCircle: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
  },
  uploadSection: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 20,
    gap: 14,
  },
  uploadHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  uploadTitle: {
    fontSize: 18,
  },
  uploadDesc: {
    fontSize: 13,
    lineHeight: 21,
  },
  steps: {
    gap: 10,
  },
  step: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  stepNum: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  stepNumText: {
    fontSize: 13,
  },
  stepText: {
    fontSize: 13,
    flex: 1,
    lineHeight: 20,
  },
  fieldLabel: {
    fontSize: 12,
    letterSpacing: 0.5,
    textTransform: "uppercase",
    marginBottom: -6,
  },
  input: {
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
  },
  uploadBtn: {
    borderRadius: 12,
    paddingVertical: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
  },
  uploadBtnText: {
    fontSize: 16,
  },
  removeBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 4,
  },
  removeBtnText: {
    fontSize: 13,
  },
});
