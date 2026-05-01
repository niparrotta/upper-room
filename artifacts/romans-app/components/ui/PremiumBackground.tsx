/**
 * PremiumBackground
 * ─────────────────
 * Reusable backdrop that paints the deep midnight-navy field, the
 * existing meditation_bg photo, a layered navy veil to anchor text,
 * and a pair of subtle radial-style gold/blue glows so every screen
 * gets the same calm, divine-light depth without re-declaring the
 * same JSX. Static — no animation, no perf cost.
 *
 * Drop in as the first child of a screen's root <View> when you want
 * the full premium backdrop. Existing screens that already paint
 * their own image+gradient stack can swap to this without changing
 * any other layout or behavior.
 */

import { LinearGradient } from "expo-linear-gradient";
import React from "react";
import { Image, StyleSheet, View } from "react-native";

import { gradients } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";

interface PremiumBackgroundProps {
  /**
   * Show the dimmed meditation-photo layer underneath the glow.
   * Most screens leave this on; a few in-product surfaces (e.g. the
   * paywall hero) keep it for cinematic depth too. Disable on
   * screens that need a flat field.
   */
  showPhoto?: boolean;
  /**
   * Strength of the top gold + bottom blue glow. Pass a named
   * preset for screen-level use, or a custom 0–1 number for fine
   * control. Defaults to a calm `regular` (0.9 opacity).
   */
  glowStrength?: number | "calm" | "regular" | "strong";
}

const GLOW_PRESETS: Record<"calm" | "regular" | "strong", number> = {
  calm: 0.65,
  regular: 0.9,
  strong: 1.05,
};

export function PremiumBackground({
  showPhoto = true,
  glowStrength = "regular",
}: PremiumBackgroundProps) {
  const resolvedGlow =
    typeof glowStrength === "number"
      ? glowStrength
      : GLOW_PRESETS[glowStrength];
  const colors = useColors();
  return (
    <View
      pointerEvents="none"
      style={[StyleSheet.absoluteFillObject, { backgroundColor: colors.deepNavy }]}
    >
      {showPhoto ? (
        <Image
          source={require("@/assets/images/meditation_bg.png")}
          style={[StyleSheet.absoluteFillObject, { opacity: 0.55 }]}
          resizeMode="cover"
        />
      ) : null}
      <LinearGradient
        colors={[...gradients.navyVeil]}
        style={StyleSheet.absoluteFillObject}
      />
      {/* Soft top-right divine glow */}
      <LinearGradient
        colors={[...gradients.divineGlowTop]}
        start={{ x: 0.85, y: 0 }}
        end={{ x: 0.15, y: 0.7 }}
        style={[StyleSheet.absoluteFillObject, { opacity: resolvedGlow }]}
      />
      {/* Subtle bottom-left blue settle */}
      <LinearGradient
        colors={[...gradients.divineGlowBottom]}
        start={{ x: 0.1, y: 1 }}
        end={{ x: 0.6, y: 0.4 }}
        style={[StyleSheet.absoluteFillObject, { opacity: resolvedGlow }]}
      />
    </View>
  );
}
