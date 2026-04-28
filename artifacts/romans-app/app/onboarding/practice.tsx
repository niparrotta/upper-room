/**
 * Onboarding Screen 3 — Your Daily Practice.
 *
 * Final screen of the 3-screen first-launch flow. On "Start Listening":
 *   1. fires the OS microphone prompt (only when undecided) so the
 *      first prompt happens *before* the recording screen, not during
 *      it (the recording state machine breaks otherwise — see the
 *      comment that lived on the legacy permissions screen). We still
 *      pre-prompt here even though the user is no longer routed
 *      straight into voice setup, so that *if* they later opt into it
 *      from Profile or the Library upsell the recorder still works
 *      without an inline prompt mid-flow;
 *   2. persists `firstLaunchPermissionsCompleted` so this onboarding
 *      flow never appears again on this install;
 *   3. routes to `/` (Library tab) so brand-new users land directly
 *      in the main app and can explore before opting into voice setup.
 *      Voice setup is still reachable on demand from Profile and the
 *      Library upsell card.
 */

import { Audio as ExpoAudio } from "expo-av";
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
import { useOnboarding } from "@/context/OnboardingContext";
import { useColors } from "@/hooks/useColors";

export default function OnboardingPracticeScreen() {
  const colors = useColors();
  const router = useRouter();
  const { markFirstLaunchPermissionsCompleted } = useOnboarding();
  const [busy, setBusy] = useState(false);

  const onContinue = async () => {
    if (busy) return;
    setBusy(true);
    try {
      try {
        await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      } catch {}
      // Pre-prompt the microphone here so the recording screen never
      // has to fire it mid-flow. Whether granted or denied we proceed.
      try {
        const existing = await ExpoAudio.getPermissionsAsync();
        if (existing.status !== "granted" && existing.status !== "denied") {
          await ExpoAudio.requestPermissionsAsync();
        }
      } catch (err) {
        console.warn("[OnboardingPractice] microphone request failed:", err);
      }
      // Persist BEFORE navigating: the routing effect in
      // `app/_layout.tsx` will otherwise force us back into onboarding
      // because `firstLaunchPermissionsCompleted` is still false.
      await markFirstLaunchPermissionsCompleted();
      // Land brand-new users directly in the Library tab. Voice setup
      // is still fully reachable from Profile and the Library upsell
      // card — we just no longer force it as part of first launch.
      router.replace("/");
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={onboardingLayout.safe}>
      <ScrollView contentContainerStyle={onboardingLayout.scroll}>
        <ProgressDots step={3} />

        <View style={onboardingLayout.contentColumn}>
          <View style={styles.body}>
            {/* Task #389 — surface the new timed-default value prop right
                up top so first-launch users immediately understand the
                "10 minutes a day" framing the Library primary now leads
                with. The existing "Your Daily Practice" title stays as
                the section header just below. */}
            <Text
              style={[
                styles.headline,
                { color: colors.gold, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Just 10 minutes a day
            </Text>
            <Text
              style={[
                styles.title,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Your Daily Practice
            </Text>

            <Text
              style={[
                styles.intro,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              Listen every day for the best results.
            </Text>

            <Text
              style={[
                styles.youCan,
                { color: colors.cream, fontFamily: "Inter_500Medium" },
              ]}
            >
              You can:
            </Text>
            <View style={styles.bullets}>
              <BulletRow text="Play individual meditations" colors={colors} />
              <BulletRow text="Loop all meditations" colors={colors} />
              <BulletRow
                text="Create and play custom playlists"
                colors={colors}
              />
            </View>

            <Text
              style={[
                styles.paragraph,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              Many people like to listen for about 10 minutes at a time,
              especially in the morning or before bed. Keep them playing in
              the background while working or falling asleep.
            </Text>

            <Text
              style={[
                styles.paragraphLast,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              The more you hear God&rsquo;s truth spoken in your own voice,
              the more it becomes your natural way of thinking.
            </Text>
          </View>

          <OnboardingCTA
            label="Start Listening"
            busy={busy}
            onPress={onContinue}
          />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

interface BulletRowProps {
  text: string;
  colors: ReturnType<typeof useColors>;
}

function BulletRow({ text, colors }: BulletRowProps) {
  return (
    <View style={styles.bulletRow}>
      <View style={styles.bulletDotWrap}>
        <View style={[styles.bulletDot, { backgroundColor: colors.gold }]} />
      </View>
      <Text
        style={[
          styles.bulletText,
          { color: colors.cream, fontFamily: "Inter_400Regular" },
        ]}
      >
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { flex: 1, paddingVertical: 12 },
  // Headline above the section title — small uppercase eyebrow that
  // reads as a value-prop banner ("Just 10 minutes a day") without
  // competing with the page title for hierarchy.
  headline: {
    fontSize: 12,
    lineHeight: 18,
    letterSpacing: 1.6,
    textTransform: "uppercase",
    marginBottom: 10,
  },
  title: {
    fontSize: 30,
    lineHeight: 38,
    letterSpacing: -0.3,
    marginBottom: 18,
  },
  intro: {
    fontSize: 16,
    lineHeight: 26,
    marginBottom: 22,
  },
  youCan: {
    fontSize: 13,
    lineHeight: 18,
    letterSpacing: 1.2,
    textTransform: "uppercase",
    marginBottom: 12,
    opacity: 0.85,
  },
  bullets: {
    gap: 12,
    marginBottom: 24,
    paddingLeft: 2,
  },
  bulletRow: {
    flexDirection: "row",
    alignItems: "flex-start",
  },
  bulletDotWrap: {
    width: 18,
    alignItems: "center",
    justifyContent: "flex-start",
    paddingTop: 9,
  },
  bulletDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  bulletText: {
    flex: 1,
    fontSize: 15,
    lineHeight: 24,
  },
  paragraph: {
    fontSize: 15,
    lineHeight: 26,
    marginBottom: 18,
  },
  paragraphLast: {
    fontSize: 15,
    lineHeight: 26,
  },
});
