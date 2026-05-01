/**
 * Onboarding Screen 1 — Welcome.
 *
 * First of a 3-screen first-launch flow:
 *   Welcome → Voice promise → Choose path
 *
 * CTAs:
 *   • Start Free                      → push to /onboarding/voice-promise
 *   • Already have an account? Sign in → mark first-launch complete and
 *                                       open the sign-in screen
 *   • Skip (top-right)                → mark first-launch complete and
 *                                       drop into Library with default voices
 *
 * No OS permission prompts on this screen. The mic/notification
 * popups continue to live in their existing in-context flows
 * (recording screen for mic, smart reminder scheduler for notifications).
 */

import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import React, { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import {
  OnboardingCTA,
  OnboardingSecondaryCTA,
  ProgressDots,
  onboardingLayout,
} from "@/components/onboarding/OnboardingShared";
import { useOnboarding } from "@/context/OnboardingContext";
import { useColors } from "@/hooks/useColors";

export default function OnboardingWelcomeScreen() {
  const colors = useColors();
  const router = useRouter();
  const { markFirstLaunchPermissionsCompleted } = useOnboarding();
  const [busy, setBusy] = useState<null | "start" | "signin" | "skip">(null);

  const onStartFree = async () => {
    if (busy) return;
    setBusy("start");
    try {
      try {
        await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      } catch {}
      router.push("/onboarding/voice-promise");
    } finally {
      setBusy(null);
    }
  };

  const onSignIn = async () => {
    if (busy) return;
    setBusy("signin");
    try {
      try {
        await Haptics.selectionAsync();
      } catch {}
      // Mark first-launch onboarding complete BEFORE pushing into the
      // sign-in screen so the gated nav doesn't bounce the user back
      // into onboarding after auth completes.
      await markFirstLaunchPermissionsCompleted();
      router.replace("/upgrade/auth?entry=profile&mode=signin");
    } finally {
      setBusy(null);
    }
  };

  const onSkip = async () => {
    if (busy) return;
    setBusy("skip");
    try {
      try {
        await Haptics.selectionAsync();
      } catch {}
      await markFirstLaunchPermissionsCompleted();
      router.replace("/");
    } finally {
      setBusy(null);
    }
  };

  return (
    <SafeAreaView style={onboardingLayout.safe}>
      <View style={styles.skipRow}>
        <Pressable
          onPress={onSkip}
          disabled={busy !== null}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel="Skip onboarding"
          accessibilityHint="Skip onboarding and start listening with default voices"
          style={({ pressed }) => [
            styles.skipPressable,
            { opacity: busy ? 0.4 : pressed ? 0.6 : 0.85 },
          ]}
        >
          <Text
            style={[
              styles.skipText,
              { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
            ]}
          >
            Skip
          </Text>
        </Pressable>
      </View>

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
              Renew your mind in 10 minutes a day
            </Text>

            <Text
              style={[
                styles.subhead,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              Scripture based meditations that restore peace, identity, and
              focus.
            </Text>
          </View>

          <OnboardingCTA
            label="Start Free"
            busy={busy === "start"}
            onPress={onStartFree}
          />
          <OnboardingSecondaryCTA
            label="Already have an account? Sign in"
            onPress={onSignIn}
            disabled={busy !== null}
            accessibilityHint="Open the sign-in screen"
          />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  skipRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    paddingHorizontal: 20,
    paddingTop: 8,
  },
  skipPressable: {
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  skipText: {
    fontSize: 13,
    letterSpacing: 1.4,
    textTransform: "uppercase",
  },
  body: {
    flex: 1,
    justifyContent: "center",
    paddingVertical: 24,
  },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 2.4,
    textTransform: "uppercase",
    marginBottom: 22,
    textAlign: "center",
  },
  title: {
    fontSize: 34,
    lineHeight: 42,
    letterSpacing: -0.5,
    textAlign: "center",
    marginBottom: 20,
  },
  subhead: {
    fontSize: 17,
    lineHeight: 26,
    textAlign: "center",
    paddingHorizontal: 8,
  },
});
