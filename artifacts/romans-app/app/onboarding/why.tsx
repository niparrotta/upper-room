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
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import {
  OnboardingCTA,
  ProgressDots,
  onboardingLayout,
} from "@/components/onboarding/OnboardingShared";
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
    <SafeAreaView style={onboardingLayout.safe}>
      <ScrollView contentContainerStyle={onboardingLayout.scroll}>
        <ProgressDots step={2} />

        <View style={onboardingLayout.contentColumn}>
          <View style={styles.body}>
            <View style={styles.eyebrowRule} />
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

          <OnboardingCTA
            label={"I\u2019m Ready to Renew My Mind"}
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
    paddingVertical: 16,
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
