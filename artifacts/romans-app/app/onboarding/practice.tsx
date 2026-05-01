/**
 * Onboarding Screen 3 — Your Daily Practice.
 *
 * Third screen in the 6-screen first-launch flow. Pure content +
 * advance: it now hands off to the dedicated Microphone pre-permission
 * screen (Step 4) instead of firing the OS mic prompt itself or
 * marking onboarding complete.
 *
 * The "Start Listening" label is intentionally retained — the user is
 * still on the path toward listening; the next three screens (mic
 * pre-permission → notification pre-permission → final choice) are
 * brief context steps before they reach the Library.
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

export default function OnboardingPracticeScreen() {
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
      router.push("/onboarding/voice-permission");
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
