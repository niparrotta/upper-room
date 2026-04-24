import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import React, { useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useOnboarding } from "@/context/OnboardingContext";
import { useColors } from "@/hooks/useColors";
import type { DefaultVoice } from "@/services/bundledAudio";

export default function VoicePickerScreen() {
  const colors = useColors();
  const router = useRouter();
  const { setDefaultVoice } = useOnboarding();
  const [busy, setBusy] = useState<DefaultVoice | null>(null);

  const choose = async (v: DefaultVoice) => {
    if (busy) return;
    setBusy(v);
    try {
      await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    } catch {}
    await setDefaultVoice(v);
    router.replace("/(tabs)");
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.header}>
          <Text style={[styles.eyebrow, { color: colors.gold }]}>
            ROMANS 12:2
          </Text>
          <Text style={[styles.title, { color: colors.cream }]}>
            Choose your meditation voice
          </Text>
          <Text style={[styles.subtitle, { color: colors.creamMuted }]}>
            Pick a default narrator. Every meditation in the library will play
            in this voice. You can record your own voice later.
          </Text>
        </View>

        <View style={styles.cards}>
          <VoiceCard
            label="Female voice"
            icon="user"
            description="Warm, gentle delivery"
            disabled={busy !== null}
            loading={busy === "female"}
            onPress={() => choose("female")}
            colors={colors}
          />
          <VoiceCard
            label="Male voice"
            icon="user-check"
            description="Steady, grounded delivery"
            disabled={busy !== null}
            loading={busy === "male"}
            onPress={() => choose("male")}
            colors={colors}
          />
        </View>

        <Text style={[styles.footnote, { color: colors.mutedForeground }]}>
          You can switch voices any time from your Profile.
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}

interface VoiceCardProps {
  label: string;
  icon: keyof typeof Feather.glyphMap;
  description: string;
  disabled: boolean;
  loading: boolean;
  onPress: () => void;
  colors: ReturnType<typeof useColors>;
}

function VoiceCard({
  label,
  icon,
  description,
  disabled,
  loading,
  onPress,
  colors,
}: VoiceCardProps) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.card,
        {
          backgroundColor: colors.midNavy,
          borderColor: pressed ? colors.gold : colors.lightNavy,
          opacity: disabled && !loading ? 0.5 : 1,
        },
      ]}
    >
      <View
        style={[
          styles.cardIcon,
          { backgroundColor: colors.highlightStrong, borderColor: colors.gold },
        ]}
      >
        <Feather name={icon} size={28} color={colors.gold} />
      </View>
      <View style={styles.cardBody}>
        <Text style={[styles.cardLabel, { color: colors.cream }]}>{label}</Text>
        <Text style={[styles.cardDesc, { color: colors.creamMuted }]}>
          {description}
        </Text>
      </View>
      <Feather
        name={loading ? "loader" : "chevron-right"}
        size={22}
        color={colors.gold}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  scroll: { flexGrow: 1, paddingHorizontal: 24, paddingVertical: 32 },
  header: { marginBottom: 36, marginTop: 12 },
  eyebrow: {
    fontSize: 12,
    letterSpacing: 3,
    fontWeight: "600",
    marginBottom: 12,
  },
  title: { fontSize: 32, fontWeight: "700", lineHeight: 38, marginBottom: 12 },
  subtitle: { fontSize: 16, lineHeight: 24 },
  cards: { gap: 16, marginBottom: 24 },
  card: {
    flexDirection: "row",
    alignItems: "center",
    padding: 20,
    borderRadius: 18,
    borderWidth: 1,
    gap: 16,
  },
  cardIcon: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
  cardBody: { flex: 1 },
  cardLabel: { fontSize: 18, fontWeight: "600", marginBottom: 4 },
  cardDesc: { fontSize: 13, lineHeight: 18 },
  footnote: { fontSize: 13, textAlign: "center", marginTop: 8 },
});
