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
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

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
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <ProgressDots step={3} colors={colors} />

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
              styles.paragraph,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Listen every day for the best results.
          </Text>

          <Text
            style={[
              styles.paragraphTight,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            You can:
          </Text>
          <View style={styles.bullets}>
            <BulletRow text="Play individual meditations" colors={colors} />
            <BulletRow text="Loop all meditations" colors={colors} />
            <BulletRow text="Create and play custom playlists" colors={colors} />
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

        <Pressable
          onPress={onContinue}
          disabled={busy}
          style={({ pressed }) => [
            styles.cta,
            {
              backgroundColor: pressed ? "rgba(212,175,55,0.92)" : colors.gold,
              opacity: busy ? 0.7 : 1,
            },
          ]}
        >
          {busy ? (
            <ActivityIndicator color="#0A0E1A" />
          ) : (
            <Text
              style={[
                styles.ctaLabel,
                { color: "#0A0E1A", fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Start Listening
            </Text>
          )}
        </Pressable>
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
      <View style={[styles.bulletDot, { backgroundColor: colors.gold }]} />
      <Text
        style={[
          styles.bulletText,
          { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
        ]}
      >
        {text}
      </Text>
    </View>
  );
}

interface ProgressDotsProps {
  step: 1 | 2 | 3;
  colors: ReturnType<typeof useColors>;
}

function ProgressDots({ step, colors }: ProgressDotsProps) {
  return (
    <View style={styles.dots}>
      {[1, 2, 3].map((n) => (
        <View
          key={n}
          style={[
            styles.dot,
            n === step
              ? { width: 22, backgroundColor: colors.gold }
              : { width: 6, backgroundColor: "rgba(245,241,232,0.18)" },
          ]}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "transparent" },
  scroll: {
    flexGrow: 1,
    paddingHorizontal: 28,
    paddingTop: 16,
    paddingBottom: 40,
  },
  dots: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginBottom: 24,
  },
  dot: {
    height: 6,
    borderRadius: 3,
  },
  body: { flex: 1, paddingVertical: 8 },
  // Headline above the section title — small uppercase eyebrow that
  // reads as a value-prop banner ("Just 10 minutes a day") without
  // competing with the page title for hierarchy.
  headline: {
    fontSize: 13,
    lineHeight: 18,
    letterSpacing: 1.4,
    textTransform: "uppercase",
    marginBottom: 8,
  },
  title: {
    fontSize: 30,
    lineHeight: 36,
    letterSpacing: -0.3,
    marginBottom: 20,
  },
  paragraph: {
    fontSize: 15,
    lineHeight: 24,
    marginBottom: 18,
  },
  paragraphTight: {
    fontSize: 15,
    lineHeight: 24,
    marginBottom: 8,
  },
  paragraphLast: {
    fontSize: 15,
    lineHeight: 24,
  },
  bullets: { gap: 8, marginBottom: 18 },
  bulletRow: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  bulletDot: {
    width: 5,
    height: 5,
    borderRadius: 3,
    marginTop: 9,
  },
  bulletText: { flex: 1, fontSize: 15, lineHeight: 22 },
  cta: {
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
    marginTop: 24,
  },
  ctaLabel: { fontSize: 16, letterSpacing: 0.2, textAlign: "center" },
});
