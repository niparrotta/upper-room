/**
 * Onboarding Screen 4 — Microphone pre-permission ("soft ask").
 *
 * Industry-standard pre-permission pattern: explain the value first,
 * then only fire the OS popup when the user opts in. This lifts
 * grant rates and avoids the cold OS popup on the recording screen
 * (which breaks the recorder state machine).
 *
 *   • Continue → fires the OS mic prompt only when undecided, then
 *     forwards to the notification pre-permission screen.
 *   • Not Now → skips the OS popup and forwards anyway.
 *
 * Permission denial NEVER blocks progress. Users can finish
 * onboarding and use the app even with the mic denied; voice setup
 * (which actually needs the mic) re-prompts later in its own flow.
 */

import { Audio as ExpoAudio } from "expo-av";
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
import { useColors } from "@/hooks/useColors";

const NEXT_ROUTE = "/onboarding/notification-permission";

export default function OnboardingVoicePermissionScreen() {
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
      // Only fire the OS prompt when undecided. If the user has
      // already granted or denied previously we skip the popup but
      // still proceed — denial must never block onboarding.
      try {
        const existing = await ExpoAudio.getPermissionsAsync();
        if (existing.status !== "granted" && existing.status !== "denied") {
          await ExpoAudio.requestPermissionsAsync();
        }
      } catch (err) {
        console.warn(
          "[OnboardingVoicePermission] microphone request failed:",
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
        <ProgressDots step={4} />

        <View style={onboardingLayout.contentColumn}>
          <View style={styles.body}>
            <View style={styles.eyebrowRule} />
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
                styles.paragraph,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              Record once and hear personalized meditations created from
              your voice.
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
            accessibilityHint="Skip the microphone prompt and continue"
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
