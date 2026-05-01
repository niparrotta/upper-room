/**
 * GoldButton
 * ──────────
 * Premium primary CTA used across the app — paywall, today, library
 * ("Create in My Voice"), about ("Try your voice"), upgrade flow,
 * onboarding, etc. Vertical warm-gold gradient with a faint top
 * sheen, soft gold shadow underneath, and an optional left icon.
 *
 * Behaviour mirrors a plain Pressable so existing call sites can
 * swap in the GoldButton without touching their handler logic.
 */

import { Feather } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import React from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type AccessibilityRole,
  type ViewStyle,
} from "react-native";

import { gradients, radius, shadows } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";

interface GoldButtonProps {
  label: string;
  onPress: () => void | Promise<void>;
  busy?: boolean;
  disabled?: boolean;
  /** Optional Feather icon rendered to the left of the label. */
  icon?: React.ComponentProps<typeof Feather>["name"];
  /** Visual size — `regular` is 56h, `compact` 48h. */
  size?: "regular" | "compact";
  /** Optional outer wrapper override. */
  style?: ViewStyle;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  accessibilityRole?: AccessibilityRole;
  /**
   * Render the button as full-width or as content-width. Defaults
   * to full so most screens get the obvious primary affordance.
   */
  block?: boolean;
}

export function GoldButton({
  label,
  onPress,
  busy = false,
  disabled = false,
  icon,
  size = "regular",
  style,
  accessibilityLabel,
  accessibilityHint,
  accessibilityRole = "button",
  block = true,
}: GoldButtonProps) {
  const colors = useColors();
  const height = size === "compact" ? 48 : 56;
  const r = size === "compact" ? radius.lg : radius.xxl;
  const isDisabled = disabled || busy;
  return (
    <View
      style={[
        block ? styles.outerBlock : styles.outerInline,
        shadows.goldGlow,
        { borderRadius: r },
        style,
      ]}
    >
      <Pressable
        onPress={onPress}
        disabled={isDisabled}
        accessibilityRole={accessibilityRole}
        accessibilityLabel={accessibilityLabel ?? label}
        accessibilityHint={accessibilityHint}
        accessibilityState={{ disabled: isDisabled, busy }}
        style={({ pressed }) => [
          styles.pressable,
          {
            borderRadius: r,
            opacity: isDisabled ? 0.6 : 1,
            transform: [{ scale: pressed && !isDisabled ? 0.985 : 1 }],
          },
        ]}
      >
        <LinearGradient
          colors={[...gradients.goldButton]}
          locations={[...gradients.goldButtonStops]}
          start={{ x: 0, y: 0 }}
          end={{ x: 0, y: 1 }}
          style={[styles.gradient, { height, borderRadius: r }]}
        >
          {/* Inner sheen for depth */}
          <LinearGradient
            colors={[...gradients.goldSheen]}
            start={{ x: 0, y: 0 }}
            end={{ x: 0, y: 1 }}
            style={[
              styles.sheen,
              {
                height: height * 0.5,
                borderTopLeftRadius: r,
                borderTopRightRadius: r,
              },
            ]}
            pointerEvents="none"
          />
          {busy ? (
            <ActivityIndicator color={colors.deepNavy} />
          ) : (
            <View style={styles.content}>
              {icon ? (
                <Feather name={icon} size={16} color={colors.deepNavy} />
              ) : null}
              <Text
                numberOfLines={1}
                style={[
                  styles.label,
                  { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {label}
              </Text>
            </View>
          )}
        </LinearGradient>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  outerBlock: { alignSelf: "stretch" },
  outerInline: { alignSelf: "flex-start" },
  pressable: { overflow: "hidden" },
  gradient: {
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 22,
    overflow: "hidden",
  },
  sheen: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
  },
  content: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  label: {
    fontSize: 16,
    letterSpacing: 0.2,
    textAlign: "center",
  },
});
