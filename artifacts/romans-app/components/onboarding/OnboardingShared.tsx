/**
 * Shared visual primitives for the first-launch onboarding flow
 * (Welcome → Why This Works → Your Daily Practice).
 *
 * Centralised so all three screens share one set of tokens (max
 * content width, paddings, dot styling, CTA chrome) and feel like a
 * single cohesive flow. Wording and behaviour live in the screen
 * files; this module only owns appearance.
 */

import React from "react";
import {
  StyleSheet,
  View,
  ViewStyle,
} from "react-native";

import { GoldButton } from "@/components/ui/GoldButton";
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
 * Polished primary CTA used on every onboarding screen. Delegates
 * straight to the shared `GoldButton` primitive so the onboarding
 * flow stays in lockstep with paywall, today, library, profile, and
 * upgrade — same warm-gold gradient, soft gold shadow, inner sheen,
 * busy spinner, and press feedback. Keeping the wrapper preserves the
 * screen-level top margin without each screen having to know about it.
 */
export function OnboardingCTA({
  label,
  busy = false,
  onPress,
  style,
}: OnboardingCTAProps) {
  return (
    <View style={[ctaStyles.outer, style]}>
      <GoldButton label={label} busy={busy} onPress={onPress} />
    </View>
  );
}

const ctaStyles = StyleSheet.create({
  outer: {
    width: "100%",
    marginTop: 28,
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
