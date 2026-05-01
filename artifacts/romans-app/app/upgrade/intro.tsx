/**
 * Screen 1 of the redesigned voice creation flow (Task #598).
 *
 * Sells the value of recording the user's own voice before any
 * preparation or recording mechanics surface. Mounted between the
 * meditation picker (free upgrade flow) or the entry tap (Premium
 * voice-only re-record from Profile) and `/upgrade/prepare`.
 *
 * Flow contract:
 *   • Free upgrade flow: `/upgrade/index.tsx`'s `choose()` pushes here
 *     after the user picks a meditation. Continue → `/upgrade/prepare`.
 *   • Voice-only flow: Profile's "Record my voice" / "Re-record"
 *     CTAs push here with `?mode=voice-only`. Continue →
 *     `/upgrade/prepare?mode=voice-only`.
 *   • Maybe Later dismisses the upgrade modal stack and lands on the
 *     correct origin tab (Profile for voice-only, Library for the
 *     free upgrade flow), matching today's "Do This Later" behaviour.
 */

import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useLocalSearchParams, useRouter } from "expo-router";
import React from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { GoldButton } from "@/components/ui/GoldButton";
import { shadows } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";

export default function UpgradeIntroScreen() {
  const colors = useColors();
  const router = useRouter();

  const params = useLocalSearchParams<{ mode?: string }>();
  const rawMode = Array.isArray(params.mode) ? params.mode[0] : params.mode;
  const isVoiceOnly = rawMode === "voice-only";
  const prepareHref = isVoiceOnly
    ? "/upgrade/prepare?mode=voice-only"
    : "/upgrade/prepare";

  const handleContinue = () => {
    try {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    } catch {}
    router.push(prepareHref);
  };

  const handleMaybeLater = () => {
    try {
      void Haptics.selectionAsync();
    } catch {}
    if (router.canDismiss()) {
      router.dismissAll();
    }
    router.navigate(isVoiceOnly ? "/(tabs)/profile" : "/");
  };

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
      >
        <Pressable
          onPress={handleMaybeLater}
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
            shadows.goldGlowSoft,
            {
              backgroundColor: "rgba(212,176,113,0.18)",
              borderColor: "rgba(212,176,113,0.55)",
            },
          ]}
        >
          <Feather name="mic" size={26} color={colors.gold} />
        </View>

        <Text
          style={[
            styles.title,
            { color: colors.cream, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          Create meditations in your own voice
        </Text>

        <Text
          style={[
            styles.subtitle,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          Record one short sample now. We use it to create personalized
          meditations that sound like you.
        </Text>

        <View style={styles.bullets}>
          <Bullet
            icon="clock"
            text="Takes about 1 minute"
            colors={colors}
          />
          <Bullet
            icon="heart"
            text="Hearing truth in your own voice feels powerful"
            colors={colors}
          />
          <Bullet
            icon="refresh-cw"
            text="You can refresh your voice again later"
            colors={colors}
          />
        </View>

        <View style={styles.ctaWrap}>
          <GoldButton
            label="Continue"
            icon="arrow-right"
            onPress={handleContinue}
            accessibilityLabel="Continue"
          />
        </View>

        <Pressable
          onPress={handleMaybeLater}
          accessibilityRole="button"
          accessibilityLabel="Maybe later"
          style={({ pressed }) => [
            styles.ctaSecondary,
            {
              borderColor: "rgba(212,176,113,0.45)",
              opacity: pressed ? 0.7 : 1,
            },
          ]}
        >
          <Text
            style={[
              styles.ctaSecondaryText,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Maybe Later
          </Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

interface BulletProps {
  icon: keyof typeof Feather.glyphMap;
  text: string;
  colors: ReturnType<typeof useColors>;
}

function Bullet({ icon, text, colors }: BulletProps) {
  return (
    <View style={styles.bullet}>
      <View
        style={[
          styles.bulletIcon,
          {
            backgroundColor: "rgba(212,176,113,0.12)",
            borderColor: "rgba(212,176,113,0.35)",
          },
        ]}
      >
        <Feather name={icon} size={14} color={colors.gold} />
      </View>
      <Text
        style={[
          styles.bulletText,
          { color: colors.cream, fontFamily: "Inter_500Medium" },
        ]}
      >
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "transparent" },
  scroll: {
    paddingHorizontal: 24,
    paddingTop: 8,
    paddingBottom: 48,
  },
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
  bullets: {
    gap: 16,
    marginBottom: 32,
  },
  bullet: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  bulletIcon: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
  bulletText: {
    fontSize: 15,
    flex: 1,
    lineHeight: 21,
    letterSpacing: -0.1,
  },
  ctaWrap: { marginTop: 4 },
  ctaSecondary: {
    paddingVertical: 14,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    marginTop: 12,
  },
  ctaSecondaryText: { fontSize: 15, letterSpacing: 0.2 },
});
