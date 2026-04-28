/**
 * Onboarding Screen 2 — Why This Works.
 *
 * Middle of the 3-screen first-launch flow. Pure content + advance;
 * no permission prompts on this screen. See `welcome.tsx` for the
 * overall flow rationale and permission strategy.
 */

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

import { useColors } from "@/hooks/useColors";

export default function OnboardingWhyScreen() {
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
      router.push("/onboarding/practice");
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <ProgressDots step={2} colors={colors} />

        <View style={styles.body}>
          <Text
            style={[
              styles.title,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Why This Works
          </Text>

          <Text
            style={[
              styles.paragraph,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            These meditations are powerful affirmations rooted in Scripture.
            When you hear them in your own voice repeatedly, they sink deep
            into your subconscious mind, reshape your thought patterns, and
            replace fear and worry with peace and faith. Consistent daily
            listening creates real transformation.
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
              I&rsquo;m Ready to Renew My Mind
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
  body: { flex: 1, justifyContent: "center", paddingVertical: 16 },
  title: {
    fontSize: 30,
    lineHeight: 36,
    letterSpacing: -0.3,
    marginBottom: 24,
  },
  paragraph: {
    fontSize: 16,
    lineHeight: 26,
  },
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
