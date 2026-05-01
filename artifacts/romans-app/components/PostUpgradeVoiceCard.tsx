import { Feather } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { GlassCard } from "@/components/ui/GlassCard";
import { GoldButton } from "@/components/ui/GoldButton";
import { useAuth } from "@/context/AuthContext";
import { useMeditation } from "@/context/MeditationContext";
import { useColors } from "@/hooks/useColors";
import { useVoiceLibraryStatus } from "@/hooks/useVoiceLibraryStatus";
import { isPremiumUser } from "@/services/access";

/**
 * "Your Premium Voice Library" card — the headline ownership surface
 * for fresh Premium users on the Library and Profile tabs (task-571).
 *
 * Tells the user, in plain language, exactly how many meditations are
 * still missing in their voice and gives a single one-tap CTA wired
 * to the bulk generator. The bulk generator's progress UI lives
 * elsewhere (BulkGenerateBlock on Profile); this card's job is purely
 * to make the action discoverable on the surfaces a fresh Premium
 * user is most likely to land on.
 *
 * Render policy (all must be true):
 *   • signed-in Premium user (server-stamped tier or email allow-list
 *     fallback via `isPremiumUser`)
 *   • a custom voice is on file (`user.customVoiceId`)
 *   • at least one entitled meditation is missing in their voice on
 *     this device (`useVoiceLibraryStatus().remainingCount > 0`).
 *   • the bulk generator is not already running
 *
 * The card is purely additive — when any condition flips false it
 * unmounts and the surface returns to its prior layout. Dismissal is
 * handled by completing (or starting) the bulk generation; we don't
 * persist a "hide" preference because the right resolution is for the
 * missing audio to actually be generated.
 */
export function PostUpgradeVoiceCard({ onPressed }: { onPressed?: () => void }) {
  const colors = useColors();
  const router = useRouter();
  const { user } = useAuth();
  const { bulkGenStatus } = useMeditation();
  const {
    totalCount: total,
    generatedCount: available,
    remainingCount: missing,
    percentComplete,
  } = useVoiceLibraryStatus();

  const isPremium = !!user && isPremiumUser(user);
  const hasVoice = !!user?.customVoiceId;
  const bulkBusy = bulkGenStatus.state === "running";

  if (!isPremium || !hasVoice || missing <= 0 || bulkBusy) return null;

  const handlePress = () => {
    // Route through Profile's `?action=bulk-generate` deep-link
    // handler — that is the canonical "start a bulk run" path and
    // busts the server's per-user 60s tier cache + polls until the
    // server confirms Premium before the first /generate fires
    // (task-493). Without this navigation the card just unmounts
    // (`bulkBusy` flips true) and any failure would happen silently
    // from the user's perspective.
    router.push("/(tabs)/profile?action=bulk-generate");
    onPressed?.();
  };

  // Progress bar fills from generated/total, clamped to a ~3% min
  // when there is at least one generated track so the gold sliver
  // is visible even on day-zero (1/60 ≈ 1.6% would otherwise look
  // empty). 100% case is impossible here (missing > 0 gates render).
  // The fraction itself comes from the shared helper so this card and
  // every other surface stay perfectly in sync (task-592).
  const progressPct = Math.max(available > 0 ? 0.035 : 0, percentComplete);

  return (
    <GlassCard
      emphasis
      lifted
      borderColor="rgba(212,176,113,0.55)"
      style={styles.card}
      accessible
      accessibilityRole="summary"
      accessibilityLabel={`Your Premium Voice Library. ${available} of ${total} meditations personalized in your voice. ${missing} remaining to generate.`}
    >
      {/* Soft gold halo behind the header — pure decoration. */}
      <LinearGradient
        pointerEvents="none"
        colors={["rgba(212,176,113,0.18)", "rgba(212,176,113,0)"]}
        start={{ x: 0.85, y: 0 }}
        end={{ x: 0.1, y: 1 }}
        style={StyleSheet.absoluteFillObject}
      />

      <View style={styles.headerRow}>
        <View
          style={[
            styles.iconBubble,
            {
              backgroundColor: "rgba(212,176,113,0.22)",
              borderColor: "rgba(212,176,113,0.55)",
            },
          ]}
        >
          <Feather name="mic" size={16} color={colors.gold} />
        </View>
        <View style={styles.headerText}>
          <Text
            style={[
              styles.eyebrow,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            PREMIUM
          </Text>
          <Text
            style={[
              styles.title,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Your Premium Voice Library
          </Text>
        </View>
      </View>

      <Text
        style={[
          styles.subtitle,
          { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
        ]}
      >
        {`${available} of ${total} meditations personalized in your voice`}
      </Text>

      {/* Visible progress bar — shows generated / total. The numeric
          breakdown sits to the right so users have an unambiguous
          read on where they are in the process. */}
      <View style={styles.progressRow}>
        <View
          style={[
            styles.progressTrack,
            { backgroundColor: "rgba(255,255,255,0.08)" },
          ]}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <LinearGradient
            colors={["#ECD3A0", "#D4B071", "#B8924E"]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 0 }}
            style={[styles.progressFill, { width: `${progressPct * 100}%` }]}
          />
        </View>
        <Text
          style={[
            styles.progressLabel,
            { color: colors.gold, fontFamily: "Inter_600SemiBold" },
          ]}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {`${available} / ${total}`}
        </Text>
      </View>

      <GoldButton
        label="Complete My Voice Library"
        onPress={handlePress}
        icon="zap"
        accessibilityLabel="Complete My Voice Library"
        accessibilityHint={`Generates the remaining ${missing} meditations in your voice in the background`}
      />

      <Text
        style={[
          styles.footer,
          { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
        ]}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        Built for daily renewal
      </Text>
    </GlassCard>
  );
}

const styles = StyleSheet.create({
  card: {
    paddingVertical: 18,
    paddingHorizontal: 18,
    gap: 12,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  headerText: {
    flex: 1,
    gap: 2,
  },
  iconBubble: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  eyebrow: {
    fontSize: 10,
    letterSpacing: 1.6,
    textTransform: "uppercase",
    lineHeight: 13,
  },
  title: {
    fontSize: 18,
    lineHeight: 23,
    letterSpacing: -0.3,
  },
  subtitle: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: -2,
  },
  progressRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginTop: 2,
    marginBottom: 4,
  },
  progressTrack: {
    flex: 1,
    height: 8,
    borderRadius: 999,
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    borderRadius: 999,
  },
  progressLabel: {
    fontSize: 12,
    letterSpacing: 0.3,
    minWidth: 48,
    textAlign: "right",
  },
  footer: {
    fontSize: 11,
    letterSpacing: 0.6,
    textTransform: "uppercase",
    textAlign: "center",
    marginTop: 4,
    opacity: 0.85,
  },
});
