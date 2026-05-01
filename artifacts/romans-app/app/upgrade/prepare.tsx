/**
 * Pre-record "Prepare Your Voice Sample" screen.
 *
 * Task #538 — premium voice setup messaging upgrade. Replaces the
 * previous "quiet place" warning with calm, elite framing. Sits in
 * front of `/upgrade/record` for every fresh entry into the recording
 * flow (free upgrade and Premium voice-only re-record alike).
 *
 * Flow contract (unchanged from #459):
 *   • Entry points (`/upgrade/index`, `/upgrade/auth`, `/upgrade/voice`,
 *     Profile's "Record my voice" CTA) navigate here instead of
 *     straight to `/upgrade/record`, forwarding `?mode=voice-only`
 *     when present.
 *   • Primary "I'm Ready" → `router.replace("/upgrade/record" + mode param)`
 *     so this screen drops out of the back stack: hitting back from
 *     record returns to where the user came from before prepare.
 *   • Secondary "Do This Later" → dismiss the whole upgrade modal
 *     and land on the right tab: Profile for voice-only (Premium
 *     re-record), Library for the free upgrade flow.
 *   • The in-flow "Re-record" buttons in `generate.tsx` /
 *     `save-voice.tsx` deliberately keep going to `/upgrade/record`
 *     directly — the user has already seen this screen and is just
 *     retrying after a failed take.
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
    // Tear down the whole upgrade modal stack and land on the right
    // tab. Premium voice-only re-record came from Profile; the free
    // upgrade flow came from (or naturally belongs back on) the Library.
    if (router.canDismiss()) {
      router.dismissAll();
    }
    router.navigate(isVoiceOnly ? "/(tabs)/profile" : "/");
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
          accessibilityLabel="Close"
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
              backgroundColor: "rgba(212,176,113,0.18)",
              borderColor: "rgba(212,176,113,0.55)",
            },
          ]}
        >
          <Feather name="mic" size={26} color={colors.gold} />
        </View>

        <Text
          style={[
            styles.title,
            { color: colors.cream, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          Prepare Your Voice Sample
        </Text>

        <Text
          style={[
            styles.subtitle,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          A clear sample helps create natural, accurate personalized
          meditations.
        </Text>

        <View style={styles.tips}>
          <Tip
            icon="volume-x"
            text="Choose a quiet environment"
            colors={colors}
          />
          <Tip
            icon="feather"
            text="Speak naturally and steadily"
            colors={colors}
          />
          <Tip icon="shield" text="Avoid interruptions" colors={colors} />
          <Tip
            icon="moon"
            text="A calm tone improves results"
            colors={colors}
          />
        </View>

        <View
          style={[
            styles.infoCard,
            {
              backgroundColor: "rgba(255,255,255,0.025)",
              borderColor: "rgba(212,176,113,0.28)",
            },
          ]}
        >
          <View style={styles.infoHeader}>
            <Feather name="zap" size={16} color={colors.gold} />
            <Text
              style={[
                styles.infoTitle,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Advanced Voice Personalization
            </Text>
          </View>
          <Text
            style={[
              styles.infoBody,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Your sample is securely processed to create your personalized
            meditation voice.
          </Text>
        </View>

        <View
          style={[
            styles.infoCard,
            {
              backgroundColor: "rgba(255,255,255,0.025)",
              borderColor: "rgba(212,176,113,0.28)",
            },
          ]}
        >
          <View style={styles.infoHeader}>
            <Feather name="lock" size={16} color={colors.gold} />
            <Text
              style={[
                styles.infoTitle,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Your Privacy Matters
            </Text>
          </View>
          <Text
            style={[
              styles.infoBody,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Your sample is used only for voice creation and related account
            functionality.
          </Text>
        </View>

        <Pressable
          onPress={handleContinue}
          accessibilityRole="button"
          accessibilityLabel="I'm ready"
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
            I&rsquo;m Ready
          </Text>
        </Pressable>

        <Pressable
          onPress={handleBackOut}
          accessibilityRole="button"
          accessibilityLabel="Do this later"
          style={({ pressed }) => [
            styles.ctaSecondary,
            {
              borderColor: "rgba(212,176,113,0.45)",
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
            Do This Later
          </Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

interface TipProps {
  icon: keyof typeof Feather.glyphMap;
  text: string;
  colors: ReturnType<typeof useColors>;
}

function Tip({ icon, text, colors }: TipProps) {
  return (
    <View style={styles.tip}>
      <View
        style={[
          styles.tipIcon,
          {
            backgroundColor: "rgba(212,176,113,0.12)",
            borderColor: "rgba(212,176,113,0.35)",
          },
        ]}
      >
        <Feather name={icon} size={14} color={colors.gold} />
      </View>
      <Text
        style={[
          styles.tipText,
          { color: colors.cream, fontFamily: "Inter_500Medium" },
        ]}
      >
        {text}
      </Text>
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
    gap: 14,
    marginBottom: 28,
  },
  tip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  tipIcon: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
  tipText: {
    fontSize: 15,
    flex: 1,
    letterSpacing: -0.1,
  },
  infoCard: {
    padding: 18,
    borderRadius: 16,
    borderWidth: 1,
    marginBottom: 16,
    gap: 10,
  },
  infoHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  infoTitle: {
    fontSize: 15,
    letterSpacing: -0.1,
  },
  infoBody: {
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
    marginTop: 12,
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
