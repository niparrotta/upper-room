/**
 * Task #459 — Quiet-place "prepare" warning before voice recording.
 *
 * Sits in front of `/upgrade/record` for every fresh entry into the
 * recording flow (free upgrade and Premium voice-only re-record alike)
 * so the user gets a calm heads-up about needing a quiet space and a
 * gentle reading voice BEFORE they commit to a recording attempt.
 *
 * Flow contract:
 *   • Entry points (`/upgrade/index`, `/upgrade/auth`, `/upgrade/voice`,
 *     Profile's "Record my voice" CTA) navigate here instead of
 *     straight to `/upgrade/record`, forwarding `?mode=voice-only`
 *     when present.
 *   • Primary action → `router.replace("/upgrade/record" + mode param)`
 *     so this screen drops out of the back stack: hitting back from
 *     record returns to where the user came from before prepare,
 *     matching the pre-#459 behavior.
 *   • Secondary "I'll try somewhere else" → dismiss the whole upgrade
 *     modal and land on the right tab: Profile for voice-only (Premium
 *     re-record), Library for the free upgrade flow. Same
 *     `dismissAll + navigate` pattern used by the in-record Skip
 *     button so the user reliably exits the modal stack instead of
 *     bouncing through stale upgrade routes.
 *   • The in-flow "Re-record" buttons in `generate.tsx` /
 *     `save-voice.tsx` deliberately keep going to `/upgrade/record`
 *     directly — the user has already seen this warning and is just
 *     retrying after a failed take, so re-showing it would be noisy.
 */

import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useLocalSearchParams, useRouter } from "expo-router";
import React from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useColors } from "@/hooks/useColors";

export default function UpgradePrepareScreen() {
  const colors = useColors();
  const router = useRouter();

  // Forward `mode=voice-only` through to record. Anything else is
  // dropped so a tampered URL can't sneak unexpected params into the
  // recording route.
  const params = useLocalSearchParams<{ mode?: string }>();
  const rawMode = Array.isArray(params.mode) ? params.mode[0] : params.mode;
  const isVoiceOnly = rawMode === "voice-only";
  const recordHref = isVoiceOnly
    ? "/upgrade/record?mode=voice-only"
    : "/upgrade/record";

  const handleContinue = () => {
    try {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    } catch {}
    // Replace (not push) so the back stack stays clean: hitting back
    // from record skips this screen and returns to where the user
    // came from before prepare.
    router.replace(recordHref);
  };

  const handleBackOut = () => {
    try {
      void Haptics.selectionAsync();
    } catch {}
    // Mirror the in-record Skip behavior: tear down the whole upgrade
    // modal stack and land on the right tab. Premium voice-only
    // re-record came from Profile; the free upgrade flow came from
    // (or naturally belongs back on) the Library.
    if (router.canDismiss()) {
      router.dismissAll();
    }
    router.navigate(isVoiceOnly ? "/(tabs)/profile" : "/(tabs)");
  };

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
      >
        <Pressable
          onPress={handleBackOut}
          hitSlop={12}
          style={styles.backRow}
          accessibilityRole="button"
          accessibilityLabel="Close and try somewhere else"
        >
          <Feather name="x" size={22} color={colors.creamMuted} />
          <Text
            style={[
              styles.backText,
              { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
            ]}
          >
            Close
          </Text>
        </Pressable>

        <View
          style={[
            styles.badge,
            {
              backgroundColor: "rgba(212,175,55,0.18)",
              borderColor: "rgba(212,175,55,0.55)",
            },
          ]}
        >
          <Feather name="moon" size={26} color={colors.gold} />
        </View>

        <Text
          style={[
            styles.eyebrow,
            { color: colors.gold, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          BEFORE YOU RECORD
        </Text>

        <Text
          style={[
            styles.title,
            { color: colors.cream, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          Find a quiet, calm place
        </Text>

        <Text
          style={[
            styles.subtitle,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          The recording you make shapes every meditation we generate in your
          voice. A few moments of stillness now will make all of them feel
          calmer.
        </Text>

        <View style={styles.tips}>
          <Tip
            icon="volume-x"
            title="Somewhere quiet"
            body="Step into a room without background noise — no fans, no music, no traffic if you can help it."
            colors={colors}
          />
          <Tip
            icon="feather"
            title="Speak softly and slowly"
            body="Read the way you would to someone you love. Your tone is what your meditations will sound like."
            colors={colors}
          />
          <Tip
            icon="zap"
            title="State-of-the-art voice cloning"
            body="This technology learns from a single, clean sample. A calm reading now means calm meditations every time."
            colors={colors}
          />
        </View>

        <View
          style={[
            styles.privacyCard,
            {
              backgroundColor: "rgba(255,255,255,0.025)",
              borderColor: "rgba(212,175,55,0.28)",
            },
          ]}
        >
          <View style={styles.privacyHeader}>
            <Feather name="lock" size={16} color={colors.gold} />
            <Text
              style={[
                styles.privacyTitle,
                { color: colors.gold, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              YOUR RECORDING IS PRIVATE
            </Text>
          </View>
          <Text
            style={[
              styles.privacyBody,
              { color: colors.cream, fontFamily: "Inter_400Regular" },
            ]}
          >
            We don&rsquo;t keep your recording, we don&rsquo;t listen to it,
            and no one on our team has access to it. It&rsquo;s only used to
            generate your personalized meditations.
          </Text>
        </View>

        <Pressable
          onPress={handleContinue}
          accessibilityRole="button"
          accessibilityLabel="I'm ready to record"
          style={({ pressed }) => [
            styles.cta,
            { backgroundColor: colors.gold, opacity: pressed ? 0.85 : 1 },
          ]}
        >
          <Feather name="mic" size={18} color={colors.deepNavy} />
          <Text
            style={[
              styles.ctaText,
              { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            I&rsquo;m ready
          </Text>
        </Pressable>

        <Pressable
          onPress={handleBackOut}
          accessibilityRole="button"
          accessibilityLabel="I'll try somewhere else"
          style={({ pressed }) => [
            styles.ctaSecondary,
            {
              borderColor: "rgba(212,175,55,0.45)",
              opacity: pressed ? 0.7 : 1,
            },
          ]}
        >
          <Text
            style={[
              styles.ctaSecondaryText,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            I&rsquo;ll try somewhere else
          </Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

interface TipProps {
  icon: keyof typeof Feather.glyphMap;
  title: string;
  body: string;
  colors: ReturnType<typeof useColors>;
}

function Tip({ icon, title, body, colors }: TipProps) {
  return (
    <View style={styles.tip}>
      <View
        style={[
          styles.tipIcon,
          {
            backgroundColor: "rgba(212,175,55,0.12)",
            borderColor: "rgba(212,175,55,0.35)",
          },
        ]}
      >
        <Feather name={icon} size={16} color={colors.gold} />
      </View>
      <View style={styles.tipBody}>
        <Text
          style={[
            styles.tipTitle,
            { color: colors.cream, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          {title}
        </Text>
        <Text
          style={[
            styles.tipText,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          {body}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "transparent" },
  scroll: {
    paddingHorizontal: 24,
    paddingTop: 8,
    paddingBottom: 48,
  },
  backRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginBottom: 24,
  },
  backText: { fontSize: 14 },
  badge: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 20,
    borderWidth: 1,
  },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 2,
    textTransform: "uppercase",
    marginBottom: 12,
  },
  title: {
    fontSize: 28,
    lineHeight: 34,
    letterSpacing: -0.3,
    marginBottom: 12,
  },
  subtitle: {
    fontSize: 15,
    lineHeight: 22,
    marginBottom: 28,
  },
  tips: {
    gap: 18,
    marginBottom: 28,
  },
  tip: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 14,
  },
  tipIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    marginTop: 2,
  },
  tipBody: { flex: 1 },
  tipTitle: {
    fontSize: 15,
    letterSpacing: -0.1,
    marginBottom: 4,
  },
  tipText: {
    fontSize: 14,
    lineHeight: 20,
  },
  privacyCard: {
    padding: 18,
    borderRadius: 16,
    borderWidth: 1,
    marginBottom: 28,
    gap: 10,
  },
  privacyHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  privacyTitle: {
    fontSize: 11,
    letterSpacing: 1.6,
  },
  privacyBody: {
    fontSize: 14,
    lineHeight: 20,
  },
  cta: {
    paddingVertical: 16,
    borderRadius: 14,
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "center",
    gap: 10,
  },
  ctaText: { fontSize: 16, letterSpacing: 0.2 },
  ctaSecondary: {
    paddingVertical: 14,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    marginTop: 12,
  },
  ctaSecondaryText: { fontSize: 15, letterSpacing: 0.2 },
});
