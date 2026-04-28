/**
 * Shared visual primitives for the first-launch onboarding flow
 * (Welcome → Why This Works → Your Daily Practice).
 *
 * Centralised so all three screens share one set of tokens (max
 * content width, paddings, dot styling, CTA chrome) and feel like a
 * single cohesive flow. Wording and behaviour live in the screen
 * files; this module only owns appearance.
 */

import { LinearGradient } from "expo-linear-gradient";
import React from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  ViewStyle,
} from "react-native";

import { useColors } from "@/hooks/useColors";

export const ONBOARDING_MAX_CONTENT_WIDTH = 420;
export const ONBOARDING_HORIZONTAL_PADDING = 28;

interface ProgressDotsProps {
  step: 1 | 2 | 3;
}

export function ProgressDots({ step }: ProgressDotsProps) {
  const colors = useColors();
  return (
    <View style={dotStyles.row}>
      {[1, 2, 3].map((n) => {
        const active = n === step;
        return (
          <View
            key={n}
            style={[
              dotStyles.dot,
              active
                ? { width: 24, backgroundColor: colors.gold }
                : { width: 6, backgroundColor: "rgba(245,241,232,0.18)" },
            ]}
          />
        );
      })}
    </View>
  );
}

const dotStyles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    marginBottom: 28,
  },
  dot: {
    height: 6,
    borderRadius: 3,
  },
});

interface OnboardingCTAProps {
  label: string;
  busy?: boolean;
  onPress: () => void | Promise<void>;
  style?: ViewStyle;
}

/**
 * Polished primary CTA used on every onboarding screen. A soft gold
 * shadow sits beneath a vertical gold gradient with a faint inner
 * sheen on top — pressable, premium, but still calm. Behaviour
 * (busy state, disabled, onPress) matches the original Pressable
 * the screens used inline so the swap is visual-only.
 */
export function OnboardingCTA({
  label,
  busy = false,
  onPress,
  style,
}: OnboardingCTAProps) {
  const colors = useColors();
  return (
    <View style={[ctaStyles.outer, style]}>
      <View style={ctaStyles.shadow}>
        <Pressable
          onPress={onPress}
          disabled={busy}
          style={({ pressed }) => [
            ctaStyles.pressable,
            {
              opacity: busy ? 0.7 : 1,
              transform: [{ scale: pressed ? 0.985 : 1 }],
            },
          ]}
        >
          <LinearGradient
            colors={[colors.goldLight, colors.gold]}
            start={{ x: 0, y: 0 }}
            end={{ x: 0, y: 1 }}
            style={ctaStyles.gradient}
          >
            <LinearGradient
              colors={["rgba(255,255,255,0.32)", "rgba(255,255,255,0)"]}
              start={{ x: 0, y: 0 }}
              end={{ x: 0, y: 1 }}
              style={ctaStyles.sheen}
              pointerEvents="none"
            />
            {busy ? (
              <ActivityIndicator color="#0A0E1A" />
            ) : (
              <Text
                numberOfLines={1}
                style={[
                  ctaStyles.label,
                  { color: "#0A0E1A", fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {label}
              </Text>
            )}
          </LinearGradient>
        </Pressable>
      </View>
    </View>
  );
}

const ctaStyles = StyleSheet.create({
  outer: {
    width: "100%",
    marginTop: 28,
  },
  shadow: {
    borderRadius: 28,
    ...Platform.select({
      ios: {
        shadowColor: "#C9A96E",
        shadowOpacity: 0.35,
        shadowRadius: 18,
        shadowOffset: { width: 0, height: 8 },
      },
      android: {
        elevation: 6,
      },
      default: {},
    }),
  },
  pressable: {
    borderRadius: 28,
  },
  gradient: {
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 20,
    overflow: "hidden",
  },
  sheen: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: 28,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
  },
  label: {
    fontSize: 16,
    letterSpacing: 0.2,
    textAlign: "center",
  },
});

/**
 * Shared scroll content wrapper styles. Each screen composes these
 * with its own body styles so the outer rhythm (horizontal padding,
 * top/bottom padding, max content width via `contentColumn`) stays
 * consistent across all three screens.
 */
export const onboardingLayout = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "transparent" },
  scroll: {
    flexGrow: 1,
    paddingHorizontal: ONBOARDING_HORIZONTAL_PADDING,
    paddingTop: 16,
    paddingBottom: 40,
  },
  contentColumn: {
    flex: 1,
    width: "100%",
    maxWidth: ONBOARDING_MAX_CONTENT_WIDTH,
    alignSelf: "center",
  },
});
