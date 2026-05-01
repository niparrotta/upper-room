/**
 * Post-sign-in narrator picker (Task #274).
 * ─────────────────────────────────────────
 * Mounted as part of the upgrade modal stack so it can sit between the
 * sign-in / sign-up screen and whatever destination the user was
 * heading for. Only `app/upgrade/auth.tsx` should navigate here, and
 * only when the on-device voice preference is missing — see the
 * `hasStoredPreference` check there for the gating rule.
 *
 * `next` query param drives where we go after the user picks:
 *   • `dismiss` — close the whole modal (entry=profile sign-in flow).
 *   • `upgrade` — replace into `/upgrade` (entry=tryVoice flow).
 *   • `record`  — replace into `/upgrade/intro` (default upgrade
 *     flow). The intro screen front-loads the value prop and hands
 *     off through `/upgrade/prepare` to `/upgrade/record`
 *     (Task #459, refreshed by #598).
 *
 * Visual style is the existing dark / gold "voice picker" surface —
 * it used to also be mirrored on a dedicated onboarding voice-picker
 * screen, but that screen was removed when first-launch onboarding
 * was condensed to 3 screens (Task #597). This is now the only voice
 * picker surface in the app.
 */

import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { GlassCard } from "@/components/ui/GlassCard";
import { shadows } from "@/constants/theme";
import { useOnboarding } from "@/context/OnboardingContext";
import { useColors } from "@/hooks/useColors";
import type { DefaultVoice } from "@/services/bundledAudio";

type NextDest = "dismiss" | "upgrade" | "record";

function parseNext(raw: string | string[] | undefined): NextDest {
  const v = Array.isArray(raw) ? raw[0] : raw;
  if (v === "dismiss" || v === "upgrade" || v === "record") return v;
  // Default lands the user back on the Library — the safest catch-all
  // for any malformed `next` value (the modal also auto-dismisses to
  // /(tabs) when there's nothing left in the stack).
  return "dismiss";
}

export default function PostSignInVoicePickerScreen() {
  const colors = useColors();
  const router = useRouter();
  const { setVoicePreference } = useOnboarding();
  const params = useLocalSearchParams<{ next?: string }>();
  const next = parseNext(params.next);
  const [busy, setBusy] = useState<DefaultVoice | null>(null);

  const choose = async (v: DefaultVoice) => {
    if (busy) return;
    setBusy(v);
    try {
      await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    } catch {}
    await setVoicePreference(v);
    if (next === "upgrade") {
      router.replace("/upgrade");
    } else if (next === "record") {
      // Task #598: route through the calm /upgrade/intro value-prop
      // screen first, which then forwards to /upgrade/prepare and
      // /upgrade/record.
      router.replace("/upgrade/intro");
    } else {
      // `dismiss` — close the whole modal stack and stay wherever the
      // user came from (Profile, Library, etc). When neither dismiss
      // nor history is available (e.g. cold launch onto this screen),
      // fall back to the Library tab so the user is never stuck.
      if (router.canDismiss()) {
        router.dismissAll();
      } else if (router.canGoBack()) {
        router.back();
      } else {
        router.replace("/");
      }
    }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.header}>
          <Text
            style={[
              styles.eyebrow,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            CHOOSE YOUR NARRATOR
          </Text>
          <Text
            style={[
              styles.title,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Which voice should read your meditations?
          </Text>
          <Text
            style={[
              styles.subtitle,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Pick the default narrator for every meditation in the library. You
            can change this any time from Profile, and you can record your own
            voice later.
          </Text>
        </View>

        <View style={styles.cards}>
          <VoiceCard
            label="Female voice"
            icon="user"
            description="Warm, gentle delivery"
            disabled={busy !== null}
            loading={busy === "female"}
            onPress={() => choose("female")}
            colors={colors}
          />
          <VoiceCard
            label="Male voice"
            icon="user-check"
            description="Steady, grounded delivery"
            disabled={busy !== null}
            loading={busy === "male"}
            onPress={() => choose("male")}
            colors={colors}
          />
        </View>

        <Text
          style={[
            styles.footnote,
            { color: colors.mutedForeground, fontFamily: "Inter_400Regular" },
          ]}
        >
          You can switch voices any time from your Profile.
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}

interface VoiceCardProps {
  label: string;
  icon: keyof typeof Feather.glyphMap;
  description: string;
  disabled: boolean;
  loading: boolean;
  onPress: () => void;
  colors: ReturnType<typeof useColors>;
}

function VoiceCard({
  label,
  icon,
  description,
  disabled,
  loading,
  onPress,
  colors,
}: VoiceCardProps) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={`Pick ${label}`}
      style={({ pressed }) => [
        {
          opacity: disabled && !loading ? 0.5 : 1,
          transform: [{ scale: pressed ? 0.99 : 1 }],
        },
      ]}
    >
      <GlassCard lifted style={styles.card}>
        <View
          style={[
            styles.cardIcon,
            shadows.goldGlowSoft,
            {
              backgroundColor: colors.highlightStrong,
              borderColor: "rgba(212,176,113,0.40)",
            },
          ]}
        >
          <Feather name={icon} size={28} color={colors.gold} />
        </View>
        <View style={styles.cardBody}>
          <Text
            style={[
              styles.cardLabel,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            {label}
          </Text>
          <Text
            style={[
              styles.cardDesc,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            {description}
          </Text>
        </View>
        <Feather
          name={loading ? "loader" : "chevron-right"}
          size={22}
          color={colors.gold}
        />
      </GlassCard>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "transparent" },
  scroll: { flexGrow: 1, paddingHorizontal: 24, paddingVertical: 32 },
  header: { marginBottom: 36, marginTop: 12 },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 2,
    textTransform: "uppercase",
    marginBottom: 12,
  },
  title: { fontSize: 28, lineHeight: 34, letterSpacing: -0.3, marginBottom: 12 },
  subtitle: { fontSize: 15, lineHeight: 22 },
  cards: { gap: 16, marginBottom: 24 },
  card: {
    flexDirection: "row",
    alignItems: "center",
    padding: 20,
    gap: 16,
  },
  cardIcon: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
  cardBody: { flex: 1 },
  cardLabel: { fontSize: 18, letterSpacing: -0.2, marginBottom: 4 },
  cardDesc: { fontSize: 13, lineHeight: 18 },
  footnote: { fontSize: 13, textAlign: "center", marginTop: 8 },
});
