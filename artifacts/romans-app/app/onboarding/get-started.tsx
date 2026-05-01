/**
 * Onboarding Screen 6 — Final choice ("You're all set").
 *
 * Terminal screen of the 6-screen first-launch flow. Presents two
 * clear paths and marks `firstLaunchPermissionsCompleted` regardless
 * of which one the user picks, so onboarding never replays.
 *
 *   • Start Listening Now  → marks complete, replaces to `/`
 *     (Library tab). The default voice path — most users land here
 *     and explore the app first.
 *   • Create My Voice Now  → marks complete, replaces to `/upgrade`
 *     (the existing voice setup entry point, which already branches
 *     to `/upgrade/auth` or `/upgrade/prepare` based on sign-in
 *     state — we deliberately do NOT bypass that).
 *
 * Both CTAs use `router.replace` (not `push`) so the user can't
 * back-swipe into the onboarding stack after they're "done."
 */

import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import React, { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import {
  OnboardingCTA,
  OnboardingSecondaryCTA,
  ProgressDots,
  onboardingLayout,
} from "@/components/onboarding/OnboardingShared";
import { useOnboarding } from "@/context/OnboardingContext";
import { useColors } from "@/hooks/useColors";

export default function OnboardingGetStartedScreen() {
  const colors = useColors();
  const router = useRouter();
  const { markFirstLaunchPermissionsCompleted } = useOnboarding();
  const [busy, setBusy] = useState<null | "listen" | "voice">(null);

  const onStartListening = async () => {
    if (busy) return;
    setBusy("listen");
    try {
      try {
        await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      } catch {}
      await markFirstLaunchPermissionsCompleted();
      router.replace("/");
    } finally {
      setBusy(null);
    }
  };

  const onCreateVoice = async () => {
    if (busy) return;
    setBusy("voice");
    try {
      try {
        await Haptics.selectionAsync();
      } catch {}
      await markFirstLaunchPermissionsCompleted();
      router.replace("/upgrade");
    } finally {
      setBusy(null);
    }
  };

  return (
    <SafeAreaView style={onboardingLayout.safe}>
      <ScrollView contentContainerStyle={onboardingLayout.scroll}>
        <ProgressDots step={6} />

        <View style={onboardingLayout.contentColumn}>
          <View style={styles.body}>
            <Text
              style={[
                styles.eyebrow,
                { color: colors.gold, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              YOU&rsquo;RE ALL SET
            </Text>
            <Text
              style={[
                styles.title,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Choose how to begin
            </Text>

            <Text
              style={[
                styles.paragraph,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              Start listening to meditations right away, or create them in
              your own voice for the deepest impact.
            </Text>
          </View>

          <OnboardingCTA
            label="Start Listening Now"
            busy={busy === "listen"}
            onPress={onStartListening}
          />
          <OnboardingSecondaryCTA
            label="Create My Voice Now"
            onPress={onCreateVoice}
            disabled={busy !== null}
            accessibilityHint="Jump straight into voice setup"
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
    fontSize: 30,
    lineHeight: 38,
    letterSpacing: -0.3,
    marginBottom: 22,
    textAlign: "center",
  },
  paragraph: {
    fontSize: 16,
    lineHeight: 26,
    textAlign: "center",
    paddingHorizontal: 4,
  },
});
