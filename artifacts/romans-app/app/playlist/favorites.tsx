/**
 * Favorites screen (Task #529)
 * ────────────────────────────
 * Lightweight playlist-style detail screen that lists every meditation
 * the user has favorited (heart toggle in MeditationActionsMenu) and
 * exposes Smart Session entry points sized to the active timed budget.
 *
 * Visually mirrors the user playlist hero so the tap from the Library
 * tile feels consistent. Reuses MeditationRow + MeditationActionsMenu
 * for the row chrome — Add to Queue, Loop one, Play X minutes from
 * here, Remove from Favorites are all available per row through the
 * shared menu (Task #529).
 */

import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import React, { useCallback, useMemo, useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AddToPlaylistSheet } from "@/components/AddToPlaylistSheet";
import { MeditationActionsMenu } from "@/components/MeditationActionsMenu";
import { MeditationRow } from "@/components/MeditationRow";
import { MINI_PLAYER_HEIGHT, MiniPlayer } from "@/components/MiniPlayer";
import { UpgradePromptSheet } from "@/components/UpgradePromptSheet";
import { useFavorites } from "@/context/FavoritesContext";
import {
  MEDITATIONS,
  meditationIndexById,
  useMeditation,
} from "@/context/MeditationContext";
import { useColors } from "@/hooks/useColors";

const HERO_GRADIENT: readonly [string, string] = [
  "rgba(212,176,113,0.28)",
  "rgba(212,176,113,0.04)",
];

export default function FavoritesScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { favoriteIds } = useFavorites();
  const {
    timedDurationMin,
    loopMeditationsByIds,
    loopMeditationsByIdsTimed,
  } = useMeditation();

  const [moreFor, setMoreFor] = useState<string | null>(null);
  const [addingFor, setAddingFor] = useState<string | null>(null);
  const [upgradePromptFor, setUpgradePromptFor] = useState<string | null>(null);

  // Resolve favorited ids → real Meditation entries, in the order they
  // appear in `favoriteIds`. Unknown ids are dropped silently (the
  // catalogue may have changed since the favorite was saved). The row
  // component owns its own tap → playMeditationFromLibrary path so we
  // only need to resolve the meditation object here.
  const items = useMemo(
    () =>
      favoriteIds
        .map((id) => {
          const idx = meditationIndexById(id);
          if (idx < 0) return null;
          const med = MEDITATIONS[idx];
          return med ?? null;
        })
        .filter((m): m is (typeof MEDITATIONS)[number] => m !== null),
    [favoriteIds],
  );

  const handleBack = useCallback(() => {
    Haptics.selectionAsync().catch(() => {});
    if (router.canGoBack()) router.back();
    else router.replace("/");
  }, [router]);

  const handleSmartSession = useCallback(() => {
    if (favoriteIds.length === 0) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    loopMeditationsByIdsTimed(favoriteIds);
  }, [favoriteIds, loopMeditationsByIdsTimed]);

  const handlePlayAll = useCallback(() => {
    if (favoriteIds.length === 0) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    loopMeditationsByIds(favoriteIds);
  }, [favoriteIds, loopMeditationsByIds]);

  const moreIndex = useMemo(() => {
    if (!moreFor) return -1;
    return meditationIndexById(moreFor);
  }, [moreFor]);

  return (
    <View style={[styles.container, { backgroundColor: colors.deepNavy }]}>
      <ScrollView
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingTop: insets.top + 12,
            paddingBottom: insets.bottom + MINI_PLAYER_HEIGHT + 24,
          },
        ]}
      >
        <View style={styles.headerRow}>
          <Pressable
            onPress={handleBack}
            hitSlop={10}
            style={({ pressed }) => [
              styles.backBtn,
              {
                backgroundColor: "rgba(255,255,255,0.06)",
                borderColor: colors.border,
                opacity: pressed ? 0.7 : 1,
              },
            ]}
          >
            <Feather name="chevron-left" size={20} color={colors.cream} />
          </Pressable>
        </View>

        <View
          style={[
            styles.heroCard,
            { borderColor: "rgba(212,176,113,0.30)" },
          ]}
        >
          <LinearGradient
            colors={HERO_GRADIENT}
            style={StyleSheet.absoluteFillObject}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
          />
          <View
            pointerEvents="none"
            style={styles.heroWatermark}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            <Feather name="heart" size={120} color={colors.gold} />
          </View>
          <View style={styles.heroIconChip}>
            <Feather name="heart" size={18} color={colors.gold} />
          </View>
          <View style={styles.heroBody}>
            <Text
              style={[
                styles.heroTitle,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Favorites
            </Text>
            <Text
              style={[
                styles.heroMeta,
                { color: colors.gold, fontFamily: "Inter_500Medium" },
              ]}
            >
              {items.length === 0
                ? "No favorites yet"
                : `${items.length} ${items.length === 1 ? "meditation" : "meditations"}`}
            </Text>
          </View>
        </View>

        {items.length > 0 ? (
          <View style={styles.actionsRow}>
            <Pressable
              onPress={handleSmartSession}
              style={({ pressed }) => [
                styles.primaryBtn,
                {
                  backgroundColor: colors.gold,
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
              accessibilityRole="button"
              accessibilityLabel={`Play ${timedDurationMin} minute smart session of favorites`}
            >
              <Feather name="clock" size={16} color={colors.deepNavy} />
              <Text
                style={[
                  styles.primaryBtnText,
                  {
                    color: colors.deepNavy,
                    fontFamily: "Inter_600SemiBold",
                  },
                ]}
              >
                Play {timedDurationMin} min
              </Text>
            </Pressable>
            <Pressable
              onPress={handlePlayAll}
              style={({ pressed }) => [
                styles.secondaryBtn,
                {
                  borderColor: colors.gold,
                  backgroundColor: "rgba(212,176,113,0.10)",
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
              accessibilityRole="button"
              accessibilityLabel="Loop all favorites"
            >
              <Feather name="repeat" size={16} color={colors.gold} />
              <Text
                style={[
                  styles.secondaryBtnText,
                  { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Loop All
              </Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.emptyWrap}>
            <Text
              style={[
                styles.emptyTitle,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Tap the heart on any meditation
            </Text>
            <Text
              style={[
                styles.emptyBody,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              Open the more menu (•••) on a row and choose "Add to Favorites" to start your collection.
            </Text>
          </View>
        )}

        {items.map((meditation) => (
          <MeditationRow
            key={meditation.id}
            meditation={meditation}
            onMore={(mid) => setMoreFor(mid)}
            onLocked={(mid) => setUpgradePromptFor(mid)}
            onAddToPlaylist={(mid) => setAddingFor(mid)}
          />
        ))}
      </ScrollView>

      <MiniPlayer />

      <MeditationActionsMenu
        visible={moreFor !== null}
        meditationIndex={moreIndex >= 0 ? moreIndex : null}
        onClose={() => setMoreFor(null)}
        onAddToPlaylist={(meditationId) => {
          setMoreFor(null);
          setAddingFor(meditationId);
        }}
      />
      <AddToPlaylistSheet
        visible={addingFor !== null}
        meditationId={addingFor}
        onClose={() => setAddingFor(null)}
      />
      <UpgradePromptSheet
        visible={upgradePromptFor !== null}
        meditationId={upgradePromptFor}
        onClose={() => setUpgradePromptFor(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scrollContent: { paddingHorizontal: 16 },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 12,
  },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  heroCard: {
    borderRadius: 18,
    borderWidth: 1,
    overflow: "hidden",
    paddingVertical: 24,
    paddingHorizontal: 18,
    marginBottom: 16,
  },
  heroWatermark: {
    position: "absolute",
    right: -12,
    bottom: -16,
    opacity: 0.08,
  },
  heroIconChip: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: "rgba(212,176,113,0.5)",
    backgroundColor: "rgba(212,176,113,0.18)",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 12,
  },
  heroBody: {},
  heroTitle: { fontSize: 24, lineHeight: 30 },
  heroMeta: {
    marginTop: 6,
    fontSize: 11,
    letterSpacing: 1.6,
    textTransform: "uppercase",
  },
  actionsRow: {
    flexDirection: "row",
    gap: 12,
    marginBottom: 16,
  },
  primaryBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 14,
    borderRadius: 14,
  },
  primaryBtnText: { fontSize: 15 },
  secondaryBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 14,
    borderRadius: 14,
    borderWidth: 1,
  },
  secondaryBtnText: { fontSize: 15 },
  emptyWrap: {
    paddingVertical: 32,
    paddingHorizontal: 16,
    alignItems: "center",
  },
  emptyTitle: { fontSize: 16, marginBottom: 8, textAlign: "center" },
  emptyBody: { fontSize: 13, lineHeight: 19, textAlign: "center" },
});
