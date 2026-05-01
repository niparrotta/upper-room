import { Feather } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { GlassCard } from "@/components/ui/GlassCard";
import { GoldButton } from "@/components/ui/GoldButton";
import { useAuth } from "@/context/AuthContext";
import { useMeditation } from "@/context/MeditationContext";
import { useColors } from "@/hooks/useColors";
import { isPremiumUser } from "@/services/access";

/**
 * Prominent in-app card surfaced on the Library and Profile tabs
 * right after a user upgrades to Premium. It tells them, in plain
 * language, exactly how many meditations still need to be rendered
 * in their voice and gives a single one-tap CTA wired to the bulk
 * generator. The bulk generator's progress UI lives elsewhere
 * (BulkGenerateBlock on Profile); this card's job is purely to make
 * the action discoverable on the surfaces a fresh Premium user is
 * most likely to land on.
 *
 * Render policy (all must be true):
 *   • signed-in Premium user (server-stamped tier or email allow-list
 *     fallback via `isPremiumUser`)
 *   • a custom voice is on file (`user.customVoiceId`)
 *   • at least one entitled meditation is missing in their voice on
 *     this device (`voiceLibraryStatus.total > available`). Also covers
 *     the 60-missing case (e.g. a user who reached Premium via the
 *     /upgrade flow but the initial bulk render never landed) since
 *     `total = MEDITATIONS.length` for premium users while
 *     `available = 0`.
 *   • the bulk generator is not already running
 *
 * The card is purely additive — when any condition flips false it
 * unmounts and the surface returns to its prior layout. Dismissal is
 * handled by completing (or starting) the bulk generation; we don't
 * persist a "hide" preference because the right resolution is for
 * the missing audio to actually be generated.
 */
export function PostUpgradeVoiceCard({ onPressed }: { onPressed?: () => void }) {
  const colors = useColors();
  const router = useRouter();
  const { user } = useAuth();
  const { voiceLibraryStatus, bulkGenStatus } = useMeditation();

  const isPremium = !!user && isPremiumUser(user);
  const hasVoice = !!user?.customVoiceId;
  const missing = Math.max(
    0,
    voiceLibraryStatus.total - voiceLibraryStatus.available,
  );
  const bulkBusy = bulkGenStatus.state === "running";

  if (!isPremium || !hasVoice || missing <= 0 || bulkBusy) return null;

  const handlePress = () => {
    // Route through Profile's `?action=bulk-generate` deep-link
    // handler instead of kicking off the run from here directly
    // (task-493). That handler is the canonical "start a bulk run"
    // path and:
    //   • busts the server's per-user 60s tier cache and POLLS
    //     until the server confirms Premium (`awaitServerTierPremium`)
    //     BEFORE the first /generate fires — closes the
    //     RC→server entitlement-propagation race that previously
    //     let a freshly-upgraded user hit `monthly_quota_exceeded`
    //     on call #1 with the server still seeing them as free.
    //   • mounts BulkGenerateBlock so progress, completion, and
    //     stop-early recovery (Restore / Sign-in / Retry failed)
    //     all surface inline. Without the navigation the card just
    //     unmounts (`bulkBusy` flips true) and any failure would
    //     happen silently from the user's perspective.
    router.push("/(tabs)/profile?action=bulk-generate");
    onPressed?.();
  };

  return (
    <GlassCard
      emphasis
      lifted
      borderColor="rgba(212,176,113,0.55)"
      style={styles.card}
      accessible
      accessibilityRole="summary"
      accessibilityLabel={`Premium unlocked. ${missing} of ${voiceLibraryStatus.total} meditations still need to be generated in your voice.`}
    >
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
          <Feather name="star" size={16} color={colors.gold} />
        </View>
        <Text
          style={[
            styles.title,
            { color: colors.cream, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          Premium unlocked
        </Text>
      </View>
      <Text
        style={[
          styles.subtitle,
          { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
        ]}
      >
        {`${missing} of ${voiceLibraryStatus.total} meditations still need to be generated in your voice.`}
      </Text>
      <GoldButton
        label={`Generate the remaining ${missing} in your voice`}
        onPress={handlePress}
        icon="zap"
        size="compact"
        accessibilityLabel={`Generate the remaining ${missing} in your voice`}
        accessibilityHint="Starts generating the rest of your voice library in the background"
      />
    </GlassCard>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: 14,
    gap: 10,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  iconBubble: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  title: {
    fontSize: 14,
    lineHeight: 18,
    flex: 1,
  },
  subtitle: {
    fontSize: 12,
    lineHeight: 17,
  },
});
