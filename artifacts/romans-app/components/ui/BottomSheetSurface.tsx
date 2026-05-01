/**
 * BottomSheetSurface
 * ──────────────────
 * Shared premium surface for every bottom-sheet and pop-over menu in
 * the app — AddToPlaylist, MeditationActions, Reminder prompt, Library
 * overflow, Playlist card menu, Queue, Upgrade prompt, etc. Locks the
 * sheet language to the same look as the rest of the app:
 *
 *   • Opaque deep midnight-navy base (so it sits cleanly above the
 *     translucent backdrop).
 *   • Faint warm-gold border on the visible top + side edges.
 *   • Subtle top-down inner sheen (the same gradient that gives every
 *     glass card across the app its quiet depth).
 *   • Soft lift shadow underneath so the sheet feels elevated rather
 *     than glued to the bottom.
 *
 * Press handling is baked in: the surface stops backdrop-press
 * propagation so callers can wrap a Pressable backdrop without taps
 * inside the sheet accidentally dismissing it.
 *
 * Layout / padding stays a sheet-level concern — pass them via
 * `style` so each sheet can keep the spacing rhythm it already had.
 */

import { LinearGradient } from "expo-linear-gradient";
import React from "react";
import {
  Pressable,
  StyleSheet,
  type ViewStyle,
} from "react-native";

import { gradients, shadows } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";

interface BottomSheetSurfaceProps {
  children: React.ReactNode;
  /** Extra style merged after the surface defaults — paddings, gap, etc. */
  style?: ViewStyle | (ViewStyle | false | null | undefined)[];
}

export function BottomSheetSurface({ style, children }: BottomSheetSurfaceProps) {
  const colors = useColors();
  return (
    <Pressable
      onPress={() => {}}
      style={[
        styles.sheet,
        shadows.cardLifted,
        { backgroundColor: colors.deepNavy },
        style as ViewStyle,
      ]}
    >
      {/* Inner sheen — same gentle top-down lift used by GlassCard so
          every sheet inherits the same quiet depth as the rest of the
          premium surfaces. Pointer-events disabled so taps fall
          through to the children below. */}
      <LinearGradient
        colors={[...gradients.glassSurfaceStrong]}
        start={{ x: 0, y: 0 }}
        end={{ x: 0, y: 1 }}
        style={StyleSheet.absoluteFillObject}
        pointerEvents="none"
      />
      {children}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  sheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: "rgba(212,176,113,0.38)",
    overflow: "hidden",
  },
});
