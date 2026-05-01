/**
 * Onboarding Screen 1 — Welcome.
 *
 * First of a 3-screen first-launch flow: Welcome → Why This Works →
 * Your Daily Practice → /upgrade (voice setup). Gated by the same
 * `firstLaunchPermissionsCompleted` flag the old single permissions
 * screen used; the flag is set on Screen 3 once the user reaches
 * "Continue to Voice Setup".
 *
 * Permission strategy:
 *   The old single-screen flow fired both the notifications and
 *   microphone OS prompts up front. The new spiritual flow weaves
 *   those prompts in contextually:
 *     • notifications fires here, on "Let's Begin" (lower stakes,
 *       lets the user opt in early without interrupting later screens);
 *     • microphone fires on Screen 3, right before navigating into
 *       the recording flow (the comment in the legacy permissions.tsx
 *       warned that firing mic *during* the record screen breaks the
 *       recording state machine — same risk applies, same mitigation).
 *   Both are wrapped so a failure (or user denial) never blocks the
 *   navigation; the OS retains its decision and we proceed.
 */

import * as Haptics from "expo-haptics";
import * as Notifications from "expo-notifications";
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
// `scheduleNextSmartReminder` is a scheduler primitive (queues an OS
// notification) and stays in `notifications.ts`; the preference read
// flows through `userPreferences` so onboarding doesn't drift from
// the rest of the app — see Task #516.
import { scheduleNextSmartReminder } from "@/services/notifications";
import { getPushRemindersPreference } from "@/services/userPreferences";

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
      // Notifications prompt — only fire when the OS hasn't already
      // decided. Whether granted or denied we proceed to Screen 2.
      //
      // Task #485: when the user grants the permission here (and
      // hasn't explicitly opted out previously) kick off the smart
      // reminder scheduler immediately so the next reminder is
      // queued for the new install — without waiting for the next
      // foreground transition or sign-in. The user is typically not
      // signed in yet at this point, so `hasOwnVoice: false` is the
      // correct personalization pool for the first reminder; the
      // schedule will be re-evaluated on sign-in (`_layout.tsx`)
      // once the auth context knows the real `customVoiceId`.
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
        console.warn("[OnboardingWelcome] notifications request failed:", err);
      }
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
