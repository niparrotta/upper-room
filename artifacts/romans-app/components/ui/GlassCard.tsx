/**
 * GlassCard
 * ─────────
 * Premium glass-style surface used by every card across the app —
 * scripture cards, playlist cards, profile cards, paywall feature
 * cards, etc. Adds a quiet inner gradient lift so the card has
 * depth without becoming loud, plus a faint gold edge by default.
 *
 * Layout-only — children render normally above the gradient. Pass
 * `padded` for the standard 18px padding rhythm; or omit it if your
 * children already control their own padding (e.g. a row that has
 * an inset image).
 */

import { LinearGradient } from "expo-linear-gradient";
import React from "react";
import { StyleSheet, View, type ViewProps, type ViewStyle } from "react-native";

import { gradients, glassCard, glassCardStrong, radius, shadows } from "@/constants/theme";

interface GlassCardProps extends ViewProps {
  /** When true, applies a stronger border + brighter inner sheen. */
  emphasis?: boolean;
  /** Apply standard 18px horizontal/vertical padding. */
  padded?: boolean;
  /** Lift the card with a softer card shadow. */
  lifted?: boolean;
  /** Override the corner radius (defaults to large radius token). */
  cornerRadius?: number;
  /** Override the border color — useful for active / state surfaces. */
  borderColor?: string;
  /** Optional inline style override applied last. */
  style?: ViewStyle;
}

export function GlassCard({
  emphasis = false,
  padded = false,
  lifted = false,
  cornerRadius,
  borderColor,
  style,
  children,
  ...rest
}: GlassCardProps) {
  const base = emphasis ? glassCardStrong : glassCard;
  const r = cornerRadius ?? radius.lg;
  return (
    <View
      {...rest}
      style={[
        base,
        { borderRadius: r, overflow: "hidden" },
        padded ? styles.padded : null,
        lifted ? shadows.card : null,
        borderColor ? { borderColor } : null,
        style,
      ]}
    >
      <LinearGradient
        colors={[
          ...(emphasis ? gradients.glassSurfaceStrong : gradients.glassSurface),
        ]}
        start={{ x: 0, y: 0 }}
        end={{ x: 0, y: 1 }}
        style={StyleSheet.absoluteFillObject}
        pointerEvents="none"
      />
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  padded: { paddingHorizontal: 18, paddingVertical: 18 },
});
