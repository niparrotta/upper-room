/**
 * SectionHeader
 * ─────────────
 * Consistent eyebrow + title + subtitle group used by the Today,
 * Library, About, and Profile screens. Centralised so the typographic
 * rhythm (eyebrow uppercase tracking, title size + tightened
 * tracking, subtitle softness) stays in lockstep across the app.
 *
 * Visual-only — the screens still own their own data and layout
 * decisions, this just paints the consistent header band.
 */

import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { typography } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";

interface SectionHeaderProps {
  /** Optional small uppercase eyebrow above the title. */
  eyebrow?: string;
  title: string;
  subtitle?: string;
  /** Tight variant — used inside cards / mid-page section breaks. */
  compact?: boolean;
  /** Quiet variant — softer color and slightly smaller title. */
  quiet?: boolean;
}

export function SectionHeader({
  eyebrow,
  title,
  subtitle,
  compact = false,
  quiet = false,
}: SectionHeaderProps) {
  const colors = useColors();
  const titleColor = quiet ? colors.creamMuted : colors.cream;
  const titleSize = quiet
    ? { fontSize: 18, lineHeight: 22, letterSpacing: -0.2 }
    : compact
      ? typography.sectionTitle
      : typography.title;

  return (
    <View
      style={[
        styles.wrap,
        compact ? styles.wrapCompact : null,
      ]}
    >
      {eyebrow ? (
        <Text
          style={[
            typography.eyebrow,
            { color: colors.gold, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          {eyebrow}
        </Text>
      ) : null}
      <Text
        style={[
          titleSize,
          { color: titleColor, fontFamily: "Inter_600SemiBold" },
        ]}
      >
        {title}
      </Text>
      {subtitle ? (
        <Text
          style={[
            styles.subtitle,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          {subtitle}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    marginBottom: 16,
    gap: 6,
  },
  wrapCompact: {
    marginTop: 24,
    marginBottom: 10,
    gap: 4,
  },
  subtitle: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: 2,
  },
});
