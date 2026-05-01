/**
 * Onboarding Screen 5 — Notification pre-permission ("soft ask").
 *
 * Same pattern as the mic pre-permission screen: explain the value
 * first, then only fire the OS popup when the user opts in.
 *
 *   • Continue → fires the OS notification prompt only when undecided.
 *     If the resulting status is `granted` and the user's stored
 *     reminder preference isn't explicitly OFF, kick off the smart
 *     reminder scheduler immediately so the very first reminder is
 *     queued without waiting for the next foreground/sign-in. This
 *     mirrors what the Welcome screen used to do before the soft-ask
 *     refactor (Task #485 default-on logic). Then forwards to the
 *     final-choice screen.
 *   • Not Now → skips the OS popup and forwards anyway.
 *
 * `hasOwnVoice: false` is correct here — the user is not signed in
 * yet at first launch and has no custom voice on file. The schedule
 * is re-evaluated on sign-in (`app/_layout.tsx`) once auth state
 * knows the real `customVoiceId`.
 */

import * as Haptics from "expo-haptics";
import * as Notifications from "expo-notifications";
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
import { useColors } from "@/hooks/useColors";
import { scheduleNextSmartReminder } from "@/services/notifications";
import { getPushRemindersPreference } from "@/services/userPreferences";

const NEXT_ROUTE = "/onboarding/get-started";

export default function OnboardingNotificationPermissionScreen() {
  const colors = useColors();
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  const goNext = () => {
    router.push(NEXT_ROUTE);
  };

  const onContinue = async () => {
    if (busy) return;
    setBusy(true);
    try {
      try {
        await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      } catch {}
      try {
        const existing = await Notifications.getPermissionsAsync();
        let status = existing.status;
        if (status !== "granted" && status !== "denied") {
          const result = await Notifications.requestPermissionsAsync();
          status = result.status;
        }
        if (status === "granted") {
          const pref = await getPushRemindersPreference();
          if (pref !== "off") {
            void scheduleNextSmartReminder({ hasOwnVoice: false });
          }
        }
      } catch (err) {
        console.warn(
          "[OnboardingNotificationPermission] notifications request failed:",
          err,
        );
      }
      goNext();
    } finally {
      setBusy(false);
    }
  };

  const onSkip = async () => {
    if (busy) return;
    try {
      await Haptics.selectionAsync();
    } catch {}
    goNext();
  };

  return (
    <SafeAreaView style={onboardingLayout.safe}>
      <ScrollView contentContainerStyle={onboardingLayout.scroll}>
        <ProgressDots step={5} />

        <View style={onboardingLayout.contentColumn}>
          <View style={styles.body}>
            <View style={styles.eyebrowRule} />
            <Text
              style={[
                styles.title,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Stay consistent daily
            </Text>

            <Text
              style={[
                styles.paragraph,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              Get gentle reminders, streak support, and alerts when new
              meditations are available.
            </Text>
          </View>

          <OnboardingCTA
            label="Continue"
            busy={busy}
            onPress={onContinue}
          />
          <OnboardingSecondaryCTA
            label="Not Now"
            onPress={onSkip}
            disabled={busy}
            accessibilityHint="Skip the notifications prompt and continue"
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
  eyebrowRule: {
    width: 36,
    height: 2,
    borderRadius: 1,
    backgroundColor: "rgba(212,176,113,0.55)",
    marginBottom: 20,
    alignSelf: "center",
  },
  title: {
    fontSize: 30,
    lineHeight: 38,
    letterSpacing: -0.3,
    marginBottom: 24,
    textAlign: "center",
  },
  paragraph: {
    fontSize: 16,
    lineHeight: 28,
    textAlign: "center",
    paddingHorizontal: 4,
  },
});
