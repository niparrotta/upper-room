/**
 * Onboarding Screen 1 — Welcome.
 *
 * First of a 6-screen first-launch flow:
 *   Welcome → Why → Practice → Mic pre-permission →
 *   Notification pre-permission → Final choice
 *
 * This screen is pure content: a calm welcome with the Romans 12:2
 * verse and a primary CTA that simply advances to the "Why" screen.
 *
 * NOTE: the OS notification prompt is no longer fired here. It now
 * lives on the dedicated Notification pre-permission screen
 * (`/onboarding/notification-permission`) so users see context
 * before the OS popup. The `firstLaunchPermissionsCompleted` flag is
 * flipped on the final-choice screen instead of here.
 */

import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import React, { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import {
  OnboardingCTA,
  ProgressDots,
  onboardingLayout,
} from "@/components/onboarding/OnboardingShared";
import { useColors } from "@/hooks/useColors";

export default function OnboardingWelcomeScreen() {
  const colors = useColors();
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  const onContinue = async () => {
    if (busy) return;
    setBusy(true);
    try {
      try {
        await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      } catch {}
      router.push("/onboarding/why");
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={onboardingLayout.safe}>
      <ScrollView contentContainerStyle={onboardingLayout.scroll}>
        <ProgressDots step={1} />

        <View style={onboardingLayout.contentColumn}>
          <View style={styles.body}>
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
                styles.title,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Welcome to Romans 12:2
            </Text>

            <View style={styles.verseCard}>
              <Text
                style={[
                  styles.verse,
                  { color: colors.cream, fontFamily: "Inter_400Regular" },
                ]}
              >
                &ldquo;Be transformed by the renewing of your mind.&rdquo;
              </Text>
              <View style={styles.verseRule} />
              <Text
                style={[
                  styles.verseAttribution,
                  { color: colors.gold, fontFamily: "Inter_500Medium" },
                ]}
              >
                Romans 12:2
              </Text>
            </View>

            <Text
              style={[
                styles.lead,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              You&rsquo;re not just listening to meditations. You&rsquo;re
              rewiring your thoughts with God&rsquo;s truth.
            </Text>
          </View>

          <OnboardingCTA
            label={"Let\u2019s Begin"}
            busy={busy}
            onPress={onContinue}
          />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  body: {
    flex: 1,
    justifyContent: "center",
    paddingVertical: 24,
  },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 2.4,
    textTransform: "uppercase",
    marginBottom: 18,
    textAlign: "center",
  },
  title: {
    fontSize: 32,
    lineHeight: 40,
    letterSpacing: -0.4,
    textAlign: "center",
    marginBottom: 32,
  },
  verseCard: {
    paddingVertical: 24,
    paddingHorizontal: 22,
    marginBottom: 32,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: "rgba(212,176,113,0.22)",
    backgroundColor: "rgba(212,176,113,0.06)",
    alignItems: "center",
  },
  verse: {
    fontSize: 18,
    lineHeight: 28,
    fontStyle: "italic",
    textAlign: "center",
  },
  verseRule: {
    width: 28,
    height: 1,
    backgroundColor: "rgba(212,176,113,0.45)",
    marginTop: 14,
    marginBottom: 12,
  },
  verseAttribution: {
    fontSize: 12,
    letterSpacing: 1.6,
    textTransform: "uppercase",
    textAlign: "center",
  },
  lead: {
    fontSize: 16,
    lineHeight: 26,
    textAlign: "center",
    paddingHorizontal: 4,
  },
});
