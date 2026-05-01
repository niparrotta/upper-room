/**
 * Onboarding Screen 3 — Choose path.
 *
 * Terminal screen of the 3-screen first-launch flow. Presents two
 * clear paths and marks `firstLaunchPermissionsCompleted` regardless
 * of which one the user picks, so onboarding never replays.
 *
 *   • Start Listening Now   → marks complete, replaces to `/`
 *     (Library tab). The default voice path — most users land here
 *     and explore the app first.
 *   • Create My Voice Now   → marks complete, replaces to `/upgrade`
 *     (the existing voice setup entry point, which already branches
 *     to `/upgrade/auth` or `/upgrade/prepare` based on sign-in
 *     state — we deliberately do NOT bypass that).
 *
 * A small tertiary line below reminds the user the choice isn't
 * permanent ("You can switch anytime in Profile").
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
        <ProgressDots step={3} />

        <View style={onboardingLayout.contentColumn}>
          <View style={styles.body}>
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
                styles.subhead,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              Start listening now or create your voice for the deepest
              experience.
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

          <Text
            style={[
              styles.tertiary,
              { color: colors.mutedForeground, fontFamily: "Inter_400Regular" },
            ]}
          >
            You can switch anytime in Profile
          </Text>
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
  title: {
    fontSize: 32,
    lineHeight: 40,
    letterSpacing: -0.4,
    marginBottom: 20,
    textAlign: "center",
  },
  subhead: {
    fontSize: 17,
    lineHeight: 26,
    textAlign: "center",
    paddingHorizontal: 8,
  },
  tertiary: {
    fontSize: 12,
    lineHeight: 18,
    textAlign: "center",
    marginTop: 18,
    opacity: 0.85,
  },
});
