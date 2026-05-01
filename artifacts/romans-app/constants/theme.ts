/**
 * Premium visual tokens for Romans 12:2 — companion to `colors.ts`.
 *
 * Design language summary
 * ───────────────────────
 * Deep midnight-navy backdrop with subtle gold-light glows, glass
 * surfaces with quiet borders and gentle inner sheen, refined warm-
 * gold gradients on primary CTAs. Typography sits between calm and
 * reverent — generous line-heights, slightly tighter title tracking.
 *
 * Everything here is purely presentational. The shared primitives in
 * `components/ui/` consume these tokens so the full app stays in
 * lockstep without each screen redeclaring its own constants.
 */

import { Platform, type ViewStyle } from "react-native";

/**
 * Spacing scale — keep multiples of 4 so vertical rhythm stays
 * predictable across cards, headers, and sheet padding.
 */
export const spacing = {
  xxs: 4,
  xs: 6,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
  huge: 40,
} as const;

/**
 * Radius scale — leans toward pill / softly-rounded glass cards.
 */
export const radius = {
  sm: 10,
  md: 14,
  lg: 18,
  xl: 22,
  xxl: 28,
  pill: 999,
} as const;

/**
 * Typography scale — used by headings/eyebrows/body copy where the
 * existing inline styles can pull a single source of truth instead
 * of redeclaring sizes/letter-spacing per screen.
 */
export const typography = {
  eyebrow: {
    fontSize: 11,
    lineHeight: 14,
    letterSpacing: 1.8,
    textTransform: "uppercase" as const,
  },
  display: {
    fontSize: 32,
    lineHeight: 38,
    letterSpacing: -0.6,
  },
  title: {
    fontSize: 26,
    lineHeight: 32,
    letterSpacing: -0.4,
  },
  sectionTitle: {
    fontSize: 20,
    lineHeight: 26,
    letterSpacing: -0.2,
  },
  cardTitle: {
    fontSize: 16,
    lineHeight: 22,
    letterSpacing: -0.1,
  },
  bodyLarge: {
    fontSize: 15,
    lineHeight: 22,
  },
  body: {
    fontSize: 14,
    lineHeight: 21,
  },
  caption: {
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.2,
  },
} as const;

/**
 * Reusable gradient stops. `goldButton` is the warm-gold-on-gold
 * sweep for primary CTAs; `goldSheen` is the top inner highlight.
 * `glassSurface` is a near-invisible top-to-bottom lift used to
 * lend depth to glass cards without adding a visible band.
 */
export const gradients = {
  goldButton: ["#ECD3A0", "#D4B071", "#B8924E"] as const,
  goldButtonStops: [0, 0.55, 1] as const,
  goldSheen: ["rgba(255,255,255,0.36)", "rgba(255,255,255,0)"] as const,
  glassSurface: [
    "rgba(255,255,255,0.045)",
    "rgba(255,255,255,0.012)",
  ] as const,
  glassSurfaceStrong: [
    "rgba(255,255,255,0.07)",
    "rgba(255,255,255,0.015)",
  ] as const,
  navyVeil: [
    "rgba(7,11,22,0.72)",
    "rgba(7,11,22,0.92)",
    "rgba(7,11,22,0.985)",
  ] as const,
  divineGlowTop: [
    "rgba(212,176,113,0.12)",
    "rgba(212,176,113,0)",
  ] as const,
  divineGlowBottom: [
    "rgba(82,117,168,0.08)",
    "rgba(7,11,22,0)",
  ] as const,
} as const;

/**
 * Cross-platform shadow presets. iOS uses native shadow props,
 * Android falls back to elevation, web silently no-ops on the
 * iOS-only shadow keys.
 */
function makeShadow(opts: {
  color: string;
  opacity: number;
  radius: number;
  offsetY: number;
  elevation: number;
}): ViewStyle {
  return Platform.select<ViewStyle>({
    ios: {
      shadowColor: opts.color,
      shadowOpacity: opts.opacity,
      shadowRadius: opts.radius,
      shadowOffset: { width: 0, height: opts.offsetY },
    },
    android: { elevation: opts.elevation },
    default: {},
  }) as ViewStyle;
}

export const shadows = {
  card: makeShadow({
    color: "#000",
    opacity: 0.28,
    radius: 14,
    offsetY: 6,
    elevation: 6,
  }),
  cardLifted: makeShadow({
    color: "#000",
    opacity: 0.34,
    radius: 22,
    offsetY: 10,
    elevation: 10,
  }),
  goldGlow: makeShadow({
    color: "#D4B071",
    opacity: 0.4,
    radius: 18,
    offsetY: 8,
    elevation: 6,
  }),
  goldGlowSoft: makeShadow({
    color: "#D4B071",
    opacity: 0.22,
    radius: 12,
    offsetY: 6,
    elevation: 4,
  }),
} as const;

/**
 * Glass-card preset — call site spreads this alongside its own
 * spacing/layout. Keeps borders, fills, and shadows in lockstep
 * across cards in every screen.
 */
export const glassCard = {
  backgroundColor: "rgba(255,255,255,0.030)",
  borderColor: "rgba(212,176,113,0.22)",
  borderWidth: 1,
  borderRadius: radius.lg,
} as const;

export const glassCardStrong = {
  backgroundColor: "rgba(255,255,255,0.045)",
  borderColor: "rgba(212,176,113,0.38)",
  borderWidth: 1,
  borderRadius: radius.lg,
} as const;
