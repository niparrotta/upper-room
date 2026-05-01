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
 * Entry motion: every mount runs a gentle spring slide-up (translateY
 * from a small offset to 0 with a touch of overshoot) so sheets land
 * with the warm, hand-crafted feel of the rest of the app instead of
 * the flat default `Modal animationType="slide"` curve. Pair this
 * surface with `animationType="fade"` on the host `Modal` so the quick
 * fade handles backdrop in/out while the spring owns the sheet itself.
 *
 * Layout / padding stays a sheet-level concern — pass them via
 * `style` so each sheet can keep the spacing rhythm it already had.
 */

import { LinearGradient } from "expo-linear-gradient";
import React, { useEffect, useRef } from "react";
import {
  Animated,
  Platform,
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

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

export function BottomSheetSurface({ style, children }: BottomSheetSurfaceProps) {
  const colors = useColors();
  // Start a touch below rest position so the spring lifts the sheet
  // into place. 48px is enough to feel like real motion without
  // dragging out the entrance — the spring's mild overshoot supplies
  // the actual "bounce".
  const translateY = useRef(new Animated.Value(48)).current;

  useEffect(() => {
    const animation = Animated.spring(translateY, {
      toValue: 0,
      // Tuned for a warm, gentle overshoot rather than a stiff snap:
      // the sheet glides up, drifts a few px past rest, and settles.
      damping: 14,
      stiffness: 180,
      mass: 0.9,
      overshootClamping: false,
      restDisplacementThreshold: 0.5,
      restSpeedThreshold: 0.5,
      // Native driver works on iOS/Android; RN-Web falls back to JS.
      useNativeDriver: Platform.OS !== "web",
    });
    animation.start();
    return () => {
      animation.stop();
    };
  }, [translateY]);

  return (
    <AnimatedPressable
      onPress={() => {}}
      style={[
        styles.sheet,
        shadows.cardLifted,
        { backgroundColor: colors.deepNavy },
        style as ViewStyle,
        { transform: [{ translateY }] },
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
    </AnimatedPressable>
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
