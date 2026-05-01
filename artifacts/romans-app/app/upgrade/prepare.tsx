/**
 * Screen 2 of the redesigned voice creation flow (Task #598).
 *
 * "Before you record" — sets quality expectations and a single calm
 * trust line before handing off to the recording UI.
 *
 * Flow contract (unchanged from #459, copy refreshed by #598):
 *   • Entered from `/upgrade/intro` (Screen 1) for both flows.
 *   • Primary "I'm Ready" → `router.replace("/upgrade/record" + mode param)`
 *     so this screen drops out of the back stack: hitting back from
 *     record returns to the intro the user came from.
 *   • Secondary "I'll Try Later When It's Quiet" → dismiss the whole
 *     upgrade modal and land on the right tab: Profile for voice-only
 *     (Premium re-record), Library for the free upgrade flow.
 *   • The in-flow "Re-record" buttons in the success state deliberately
 *     keep going to `/upgrade/record` directly — the user has already
 *     seen this screen and is just retrying after a failed take.
 *
 * Task #598 explicitly removed the "Advanced Voice Personalization"
 * and "Your Privacy Matters" cards and replaced the four older tips
 * with the new bullet list + single trust line.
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

import { GoldButton } from "@/components/ui/GoldButton";
import { shadows } from "@/constants/theme";
import { useColors } from "@/hooks/useColors";
import { useSafeBack } from "@/hooks/useSafeBack";

export default function UpgradePrepareScreen() {
  const colors = useColors();
  const router = useRouter();
  const { dismissTo } = useSafeBack();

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
    // from record skips this screen and returns to the intro.
    router.replace(recordHref);
  };

  const handleBackOut = () => {
    // Selection haptic is fired by useSafeBack.dismissTo() (task #610)
    // so the close affordance shares a single, consistent tap feel
    // with every other back/close button in the app.
    // Tear down the whole upgrade modal stack and land on the right
    // tab. Premium voice-only re-record came from Profile; the free
    // upgrade flow came from (or naturally belongs back on) the Library.
    dismissTo(isVoiceOnly ? "/(tabs)/profile" : "/");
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
            shadows.goldGlowSoft,
            {
              backgroundColor: "rgba(212,176,113,0.18)",
              borderColor: "rgba(212,176,113,0.55)",
            },
          ]}
        >
          <Feather name="headphones" size={26} color={colors.gold} />
        </View>

        <Text
          style={[
            styles.title,
            { color: colors.cream, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          Before you record
        </Text>

        <Text
          style={[
            styles.subtitle,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          A quiet, clear sample creates the best result.
        </Text>

        <View style={styles.tips}>
          <Tip
            icon="volume-x"
            text="Quiet room recommended"
            colors={colors}
          />
          <Tip
            icon="feather"
            text="Speak naturally and calmly"
            colors={colors}
          />
          <Tip
            icon="clock"
            text="30 to 60 seconds is ideal"
            colors={colors}
          />
          <Tip
            icon="refresh-cw"
            text="We recommend refreshing your voice every 4 months"
            colors={colors}
          />
        </View>

        <Text
          style={[
            styles.trust,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          Your recording stays tied to your account and is only used to
          create your voice.
        </Text>

        <View style={styles.ctaWrap}>
          <GoldButton
            label={"I\u2019m Ready"}
            icon="mic"
            onPress={handleContinue}
            accessibilityLabel="I'm ready"
          />
        </View>

        <Pressable
          onPress={handleBackOut}
          accessibilityRole="button"
          accessibilityLabel="I'll try later when it's quiet"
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
            {"I\u2019ll Try Later When It\u2019s Quiet"}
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
    marginBottom: 24,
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
  trust: {
    fontSize: 13,
    lineHeight: 19,
    marginBottom: 24,
    paddingHorizontal: 4,
  },
  ctaWrap: { marginTop: 4 },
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
