/**
 * Onboarding Screen 2 — Voice Promise.
 *
 * Middle of the 3-screen first-launch flow. Pure content + advance;
 * no permission prompts on this screen (the OS mic prompt continues
 * to be requested in-context inside the recording flow).
 *
 * CTAs:
 *   • Continue                    → push to /onboarding/get-started
 *   • Use default voices anytime  → push to /onboarding/get-started
 *
 * The headline / subhead reframes voice setup as a value-prop ("hear
 * truth in your own voice") rather than a permission request.
 */

import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import React, { useEffect, useRef, useState } from "react";
import {
  Animated,
  Easing,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import {
  OnboardingCTA,
  OnboardingSecondaryCTA,
  ProgressDots,
  onboardingLayout,
} from "@/components/onboarding/OnboardingShared";
import { shadows } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";

const NEXT_ROUTE = "/onboarding/get-started";

export default function OnboardingVoicePromiseScreen() {
  const colors = useColors();
  const router = useRouter();
  const [busy, setBusy] = useState<null | "continue" | "default">(null);

  const goNext = () => router.push(NEXT_ROUTE);

  const onContinue = async () => {
    if (busy) return;
    setBusy("continue");
    try {
      try {
        await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      } catch {}
      goNext();
    } finally {
      setBusy(null);
    }
  };

  const onUseDefaults = async () => {
    if (busy) return;
    setBusy("default");
    try {
      try {
        await Haptics.selectionAsync();
      } catch {}
      goNext();
    } finally {
      setBusy(null);
    }
  };

  return (
    <SafeAreaView style={onboardingLayout.safe}>
      <ScrollView contentContainerStyle={onboardingLayout.scroll}>
        <ProgressDots step={2} />

        <View style={onboardingLayout.contentColumn}>
          <View style={styles.body}>
            <MicWaveformVisual colors={colors} />

            <Text
              style={[
                styles.title,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Hear truth in your own voice
            </Text>

            <Text
              style={[
                styles.subhead,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              Record once and unlock personalized meditations created from
              your voice.
            </Text>
          </View>

          <OnboardingCTA
            label="Continue"
            busy={busy === "continue"}
            onPress={onContinue}
          />
          <OnboardingSecondaryCTA
            label="Use default voices anytime"
            onPress={onUseDefaults}
            disabled={busy !== null}
            accessibilityHint="Continue and stick with the built-in voices"
          />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

/**
 * Elegant microphone + waveform mark. The mic sits in a soft circular
 * gold disc (matching the app's gold-glow chrome), flanked by an
 * animated 5-bar equaliser whose bars subtly pulse at staggered
 * cadences. Pure RN `Animated` so we don't pull in any extra deps.
 */
function MicWaveformVisual({
  colors,
}: {
  colors: ReturnType<typeof useColors>;
}) {
  const bars = useRef([0, 1, 2, 3, 4].map(() => new Animated.Value(0))).current;

  useEffect(() => {
    const loops = bars.map((v, i) => {
      const duration = 900 + i * 110;
      return Animated.loop(
        Animated.sequence([
          Animated.timing(v, {
            toValue: 1,
            duration,
            delay: i * 80,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: false,
          }),
          Animated.timing(v, {
            toValue: 0,
            duration,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: false,
          }),
        ]),
      );
    });
    loops.forEach((l) => l.start());
    return () => loops.forEach((l) => l.stop());
  }, [bars]);

  // Min/max heights chosen so even at rest the bars have presence
  // without competing with the mic disc for attention.
  const heightsForBar = (i: number, v: Animated.Value) => {
    const min = 8;
    const max = i === 2 ? 30 : i === 1 || i === 3 ? 24 : 16;
    return v.interpolate({
      inputRange: [0, 1],
      outputRange: [min, max],
    });
  };

  return (
    <View style={visualStyles.wrap}>
      <View style={visualStyles.row}>
        {bars.slice(0, 2).map((v, i) => (
          <Animated.View
            key={`l-${i}`}
            style={[
              visualStyles.bar,
              shadows.goldGlowSoft,
              {
                backgroundColor: colors.gold,
                height: heightsForBar(i, v),
                opacity: 0.55 + i * 0.1,
              },
            ]}
          />
        ))}

        <View
          style={[
            visualStyles.disc,
            shadows.goldGlow,
            {
              backgroundColor: colors.highlightStrong,
              borderColor: "rgba(212,176,113,0.45)",
            },
          ]}
        >
          <Feather name="mic" size={36} color={colors.gold} />
        </View>

        {bars.slice(3, 5).map((v, i) => (
          <Animated.View
            key={`r-${i}`}
            style={[
              visualStyles.bar,
              shadows.goldGlowSoft,
              {
                backgroundColor: colors.gold,
                height: heightsForBar(3 + i, v),
                opacity: 0.65 - i * 0.1,
              },
            ]}
          />
        ))}
      </View>
    </View>
  );
}

const visualStyles = StyleSheet.create({
  wrap: {
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 36,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  disc: {
    width: 96,
    height: 96,
    borderRadius: 48,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    marginHorizontal: 6,
  },
  bar: {
    width: 5,
    borderRadius: 3,
  },
});

const styles = StyleSheet.create({
  body: {
    flex: 1,
    justifyContent: "center",
    paddingVertical: 16,
  },
  title: {
    fontSize: 30,
    lineHeight: 38,
    letterSpacing: -0.3,
    textAlign: "center",
    marginBottom: 18,
  },
  subhead: {
    fontSize: 16,
    lineHeight: 26,
    textAlign: "center",
    paddingHorizontal: 8,
  },
});
