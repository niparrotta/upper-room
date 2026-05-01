import { Feather } from "@expo/vector-icons";
import { Stack } from "expo-router";
import React from "react";
import {
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { GlassCard } from "@/components/ui/GlassCard";
import { GoldButton } from "@/components/ui/GoldButton";
import { PremiumBackground } from "@/components/ui/PremiumBackground";
import { useColors } from "@/hooks/useColors";

const APP_STORE_URL_HERE = "APP_STORE_URL_HERE";

const BENEFITS: {
  icon: React.ComponentProps<typeof Feather>["name"];
  title: string;
}[] = [
  { icon: "mic", title: "Hear Scripture in your own voice" },
  { icon: "wind", title: "Listen when anxious, restless, or distracted" },
  { icon: "unlock", title: "Unlock the full meditation library" },
];

function openAppStore() {
  Linking.openURL(APP_STORE_URL_HERE).catch((err) => {
    if (__DEV__) {
      console.warn(
        "[/try] Failed to open APP_STORE_URL_HERE — replace the placeholder with the live App Store URL.",
        err,
      );
    }
  });
}

export default function TryScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const isWide = width >= 720;

  const topPad = (Platform.OS === "web" ? 24 : insets.top + 16) + 24;
  const botPad =
    (Platform.OS === "web" ? 24 : insets.bottom + 16) + 32;

  return (
    <View style={[styles.container, { backgroundColor: colors.deepNavy }]}>
      <Stack.Screen options={{ title: "Romans 12:2 — Scripture meditations in your own voice" }} />
      <PremiumBackground glowStrength="strong" />

      <ScrollView
        contentContainerStyle={[
          styles.scroll,
          {
            paddingTop: topPad,
            paddingBottom: botPad,
            maxWidth: 720,
            alignSelf: "center",
            width: "100%",
          },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* Hero */}
        <View style={styles.hero}>
          <Text
            style={[
              styles.eyebrow,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            ROMANS 12:2
          </Text>
          <Text
            style={[
              styles.headline,
              { color: colors.cream, fontFamily: "Inter_700Bold" },
            ]}
          >
            Scripture based meditations in your own voice
          </Text>
          <Text
            style={[
              styles.subheadline,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Record a short voice sample and hear a meditation built from
            Scripture spoken in your own voice.
          </Text>

          <GoldButton
            label="Download on iPhone"
            icon="download"
            onPress={openAppStore}
            accessibilityRole="link"
            style={{ marginTop: 18 }}
          />
        </View>

        {/* Built on Romans 12:2 */}
        <GlassCard emphasis padded lifted style={styles.scriptureCard}>
          <View
            style={[
              styles.scriptureBadge,
              {
                backgroundColor: "rgba(212,176,113,0.16)",
                borderColor: "rgba(212,176,113,0.45)",
              },
            ]}
          >
            <Feather name="book-open" size={16} color={colors.gold} />
          </View>
          <Text
            style={[
              styles.sectionTitle,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Built on Romans 12:2
          </Text>
          <Text
            style={[
              styles.body,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Meditations crafted from Scripture to help renew your mind through
            repetition, stillness, and truth.
          </Text>
        </GlassCard>

        {/* Benefit cards */}
        <View
          style={[
            styles.benefitGrid,
            isWide && styles.benefitGridWide,
          ]}
        >
          {BENEFITS.map((b) => (
            <GlassCard
              key={b.title}
              padded
              lifted
              style={isWide ? styles.benefitCardWide : styles.benefitCard}
            >
              <View
                style={[
                  styles.benefitIcon,
                  {
                    backgroundColor: "rgba(212,176,113,0.16)",
                    borderColor: "rgba(212,176,113,0.40)",
                  },
                ]}
              >
                <Feather name={b.icon} size={18} color={colors.gold} />
              </View>
              <Text
                style={[
                  styles.benefitTitle,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {b.title}
              </Text>
            </GlassCard>
          ))}
        </View>

        {/* Final CTA */}
        <GoldButton
          label="Try it free"
          onPress={openAppStore}
          accessibilityRole="link"
          style={{ marginTop: 4 }}
        />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scroll: {
    paddingHorizontal: 20,
  },

  hero: {
    gap: 14,
    marginBottom: 32,
  },
  eyebrow: {
    fontSize: 12,
    letterSpacing: 1.8,
    textTransform: "uppercase",
  },
  headline: {
    fontSize: 32,
    lineHeight: 38,
    letterSpacing: -0.6,
  },
  subheadline: {
    fontSize: 16,
    lineHeight: 24,
    marginTop: 2,
  },

  scriptureCard: {
    gap: 12,
    marginBottom: 28,
  },
  scriptureBadge: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  sectionTitle: {
    fontSize: 20,
    lineHeight: 26,
    letterSpacing: -0.3,
  },
  body: {
    fontSize: 14,
    lineHeight: 22,
  },

  benefitGrid: {
    gap: 12,
    marginBottom: 28,
  },
  benefitGridWide: {
    flexDirection: "row",
    flexWrap: "wrap",
  },
  benefitCard: {
    gap: 12,
  },
  benefitCardWide: {
    flex: 1,
    minWidth: 200,
    gap: 12,
  },
  benefitIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  benefitTitle: {
    fontSize: 15,
    lineHeight: 22,
  },
});
