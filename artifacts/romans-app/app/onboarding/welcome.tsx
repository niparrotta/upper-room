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
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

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
      // Notifications prompt — only fire when the OS hasn't already
      // decided. Whether granted or denied we proceed to Screen 2.
      try {
        const existing = await Notifications.getPermissionsAsync();
        if (existing.status !== "granted" && existing.status !== "denied") {
          await Notifications.requestPermissionsAsync();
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
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <ProgressDots step={1} colors={colors} />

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

          <View style={styles.verseBlock}>
            <Text
              style={[
                styles.verse,
                { color: colors.cream, fontFamily: "Inter_400Regular" },
              ]}
            >
              &ldquo;Be transformed by the renewing of your mind.&rdquo;
            </Text>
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
              Let&rsquo;s Begin
            </Text>
          )}
        </Pressable>
      </ScrollView>
    </SafeAreaView>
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
    marginBottom: 28,
  },
  dot: {
    height: 6,
    borderRadius: 3,
  },
  body: { flex: 1, justifyContent: "center", paddingVertical: 24 },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 2,
    textTransform: "uppercase",
    marginBottom: 16,
    textAlign: "center",
  },
  title: {
    fontSize: 32,
    lineHeight: 38,
    letterSpacing: -0.4,
    textAlign: "center",
    marginBottom: 28,
  },
  verseBlock: {
    paddingVertical: 18,
    paddingHorizontal: 16,
    marginBottom: 28,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(212,175,55,0.30)",
  },
  verse: {
    fontSize: 17,
    lineHeight: 26,
    fontStyle: "italic",
    textAlign: "center",
    marginBottom: 8,
  },
  verseAttribution: {
    fontSize: 12,
    letterSpacing: 1.4,
    textTransform: "uppercase",
    textAlign: "center",
  },
  lead: {
    fontSize: 16,
    lineHeight: 24,
    textAlign: "center",
  },
  cta: {
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 24,
  },
  ctaLabel: { fontSize: 16, letterSpacing: 0.2 },
});
