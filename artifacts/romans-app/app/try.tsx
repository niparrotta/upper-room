import { Feather } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { Stack } from "expo-router";
import React from "react";
import {
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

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
      <LinearGradient
        colors={[
          "rgba(201,169,110,0.10)",
          "rgba(10,14,26,0.0)",
          "rgba(10,14,26,0.0)",
        ]}
        style={StyleSheet.absoluteFillObject}
      />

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

          <Pressable
            onPress={openAppStore}
            accessibilityRole="link"
            accessibilityLabel="Download on iPhone"
            style={({ pressed }) => [
              styles.primaryButton,
              {
                backgroundColor: colors.gold,
                opacity: pressed ? 0.85 : 1,
                transform: [{ scale: pressed ? 0.98 : 1 }],
              },
            ]}
          >
            <Feather name="download" size={16} color={colors.deepNavy} />
            <Text
              style={[
                styles.primaryButtonText,
                { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Download on iPhone
            </Text>
          </Pressable>
        </View>

        {/* Built on Romans 12:2 */}
        <View
          style={[
            styles.scriptureCard,
            {
              backgroundColor: colors.midNavy,
              borderColor: "rgba(212,176,113,0.45)",
            },
          ]}
        >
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
        </View>

        {/* Benefit cards */}
        <View
          style={[
            styles.benefitGrid,
            isWide && styles.benefitGridWide,
          ]}
        >
          {BENEFITS.map((b) => (
            <View
              key={b.title}
              style={[
                styles.benefitCard,
                isWide && styles.benefitCardWide,
                {
                  backgroundColor: colors.midNavy,
                  borderColor: "rgba(212,176,113,0.28)",
                },
              ]}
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
            </View>
          ))}
        </View>

        {/* Final CTA */}
        <Pressable
          onPress={openAppStore}
          accessibilityRole="link"
          accessibilityLabel="Try it free"
          style={({ pressed }) => [
            styles.primaryButton,
            styles.finalCta,
            {
              backgroundColor: colors.gold,
              opacity: pressed ? 0.85 : 1,
              transform: [{ scale: pressed ? 0.98 : 1 }],
            },
          ]}
        >
          <Text
            style={[
              styles.primaryButtonText,
              { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Try it free
          </Text>
        </Pressable>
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

  primaryButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingVertical: 16,
    paddingHorizontal: 24,
    borderRadius: 14,
    marginTop: 12,
    alignSelf: "stretch",
  },
  primaryButtonText: {
    fontSize: 16,
    letterSpacing: 0.2,
  },

  scriptureCard: {
    borderRadius: 20,
    borderWidth: 1,
    paddingVertical: 22,
    paddingHorizontal: 22,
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
    borderRadius: 16,
    borderWidth: 1,
    paddingVertical: 20,
    paddingHorizontal: 18,
    gap: 12,
  },
  benefitCardWide: {
    flex: 1,
    minWidth: 200,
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

  finalCta: {
    marginTop: 4,
  },
});
