/**
 * FormField
 * ─────────
 * Shared label + TextInput pair used by every form-on-a-card surface
 * across the app — auth (sign-up / sign-in), forgot-password,
 * reset-password, and contact-support. Centralises the input chrome
 * (border, focus state, placeholder color, error border, label
 * treatment) so each screen stops re-declaring the same inline
 * styles and a tweak in one place propagates everywhere.
 *
 * Behaviour mirrors a plain `TextInput` so existing handlers
 * (onChangeText, value, secureTextEntry, etc.) continue to work
 * without translation. The `error` prop swaps the border to the
 * destructive color but does not render the error message itself —
 * call sites still own where the helper text appears so they can
 * choose between an inline line, a tooltip, or a grouped error box.
 */

import React from "react";
import {
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
  type ViewStyle,
} from "react-native";

import { radius } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";

interface FormFieldProps extends Omit<TextInputProps, "style"> {
  label: string;
  /**
   * When truthy, paints the input border in the destructive color
   * so the field visually flags itself as the source of an error.
   */
  error?: boolean;
  /**
   * Multi-line message field — applies a taller min-height and
   * top-aligned text. Equivalent to setting `multiline` on the
   * input plus a sensible default height.
   */
  multiline?: boolean;
  containerStyle?: ViewStyle;
}

export function FormField({
  label,
  error = false,
  multiline = false,
  containerStyle,
  ...inputProps
}: FormFieldProps) {
  const colors = useColors();
  return (
    <View style={[styles.group, containerStyle]}>
      <Text
        style={[
          styles.label,
          { color: colors.creamMuted, fontFamily: "Inter_600SemiBold" },
        ]}
      >
        {label}
      </Text>
      <TextInput
        placeholderTextColor={colors.mutedForeground}
        multiline={multiline}
        textAlignVertical={multiline ? "top" : "auto"}
        {...inputProps}
        style={[
          styles.input,
          multiline ? styles.inputMultiline : null,
          {
            color: colors.cream,
            backgroundColor: "rgba(255,255,255,0.04)",
            borderColor: error
              ? colors.destructive
              : "rgba(212,176,113,0.28)",
            fontFamily: "Inter_500Medium",
          },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  group: { marginBottom: 16 },
  label: {
    fontSize: 12,
    letterSpacing: 1.2,
    marginBottom: 8,
    textTransform: "uppercase",
  },
  input: {
    borderRadius: radius.md,
    paddingVertical: 14,
    paddingHorizontal: 16,
    fontSize: 16,
    borderWidth: 1,
  },
  inputMultiline: {
    minHeight: 140,
    paddingTop: 12,
  },
});
