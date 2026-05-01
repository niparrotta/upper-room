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
      {/* task-571 — concentrated hero gold glow.
          A second, tighter gold lens that hugs the top-right of the
          screen so the hero section reads as if lit from above by
          warm sunrise. Sits above the broader divineGlowTop and
          fades quickly so the rest of the screen stays calm. */}
      <LinearGradient
        colors={["rgba(212,176,113,0.22)", "rgba(212,176,113,0)"]}
        start={{ x: 0.95, y: -0.05 }}
        end={{ x: 0.3, y: 0.45 }}
        style={[StyleSheet.absoluteFillObject, { opacity: resolvedGlow }]}
      />
      {/* Subtle bottom-left blue settle */}
      <LinearGradient
        colors={[...gradients.divineGlowBottom]}
        start={{ x: 0.1, y: 1 }}
        end={{ x: 0.6, y: 0.4 }}
        style={[StyleSheet.absoluteFillObject, { opacity: resolvedGlow }]}
      />
      {/* task-571 — lower blue settle accent.
          A tighter, slightly cooler blue lens lower on the page so
          the bottom of every screen has a gentle moonlight pool that
          reads as depth rather than vignette. Stays below the gold
          band visually so the hero keeps the warm focus. */}
      <LinearGradient
        colors={["rgba(82,117,168,0.18)", "rgba(7,11,22,0)"]}
        start={{ x: 0.2, y: 1 }}
        end={{ x: 0.7, y: 0.55 }}
        style={[StyleSheet.absoluteFillObject, { opacity: resolvedGlow }]}
      />
      {/* task-571 — light premium texture.
          A pair of very low-alpha cross-hatched gradients that fake a
          soft "noise" feel without bringing in a bitmap asset. Adds
          richness to large flat areas (the navy field) while staying
          well below visibility on text and imagery. */}
      <LinearGradient
        colors={[
          "rgba(255,255,255,0.018)",
          "rgba(0,0,0,0.025)",
          "rgba(255,255,255,0.015)",
        ]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={StyleSheet.absoluteFillObject}
      />
      <LinearGradient
        colors={[
          "rgba(0,0,0,0.020)",
          "rgba(255,255,255,0.012)",
          "rgba(0,0,0,0.018)",
        ]}
        start={{ x: 1, y: 0 }}
        end={{ x: 0, y: 1 }}
        style={StyleSheet.absoluteFillObject}
      />
    </View>
  );
}
