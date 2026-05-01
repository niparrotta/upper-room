import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useMemo, useState } from "react";
import {
  Image,
  Platform,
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
import { CATEGORY_ICONS, MOOD_GRADIENTS } from "@/constants/moods";
import { useAuth } from "@/context/AuthContext";
import {
  CATEGORY_LABEL,
  CATEGORY_META,
  MEDITATIONS,
  MeditationCategory,
  meditationIndexById,
  useMeditation,
} from "@/context/MeditationContext";
import { useColors } from "@/hooks/useColors";
import { AnalyticsEvents, track, trackEvent } from "@/services/analytics";
import { isMeditationLockedForUser } from "@/services/meditationAccess";

const VALID_MOODS: MeditationCategory[] = [
  "Identity",
  "Peace",
  "Anxiety",
  "Healing",
];

export default function MoodPlaylistScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();

  // Validate the mood param — drop back to Library if it's bogus.
  const mood = useMemo<MeditationCategory | null>(() => {
    return VALID_MOODS.includes(id as MeditationCategory)
      ? (id as MeditationCategory)
      : null;
  }, [id]);

  const {
    currentTrack,
    loopMode,
    currentQueue,
    playCategory,
    loopCategory,
    loopCategoryTimed,
    timedDurationMin,
  } = useMeditation();
  const { user, token } = useAuth();

  const [addingFor, setAddingFor] = useState<string | null>(null);
  const [moreFor, setMoreFor] = useState<string | null>(null);
  const [upgradePromptFor, setUpgradePromptFor] = useState<string | null>(
    null,
  );

  // The mood detail screen now shows every meditation in the mood —
  // including premium ones — so free / signed-out users can browse the
  // full library and see what's locked. Locked rows render in the
  // dimmed/locked style (see MeditationRow) and tap the upgrade prompt.
  // Premium users see the full mood as before.
  const items = useMemo(
    () => (mood ? MEDITATIONS.filter((m) => m.category === mood) : []),
    [mood],
  );

  // The active-state highlight on the Loop button compares the live
  // queue against what `loopCategory` will actually queue. The context
  // helper drops locked meditations, so we mirror that here — otherwise
  // the highlight wouldn't flip on for free users (their queue is
  // shorter than the full mood list).
  const playableMoodIndices = useMemo(
    () =>
      items
        .filter((m) => !isMeditationLockedForUser(m, user))
        .map((m) => meditationIndexById(m.id)),
    [items, user],
  );

  const upgradePromptMeditation = useMemo(() => {
    if (!upgradePromptFor) return null;
    return MEDITATIONS.find((m) => m.id === upgradePromptFor) ?? null;
  }, [upgradePromptFor]);

  const queuesMatch = (a: number[], b: number[]) =>
    a.length === b.length && a.every((v, i) => v === b[i]);

  // Loop button still reflects whether THIS playlist is currently looping,
  // so the active-state highlight reads correctly. Play button intentionally
  // never flips its label — it always reads "Play Playlist". Comparison
  // uses the playable subset because `loopCategory` drops locked items.
  const loopMoodActive =
    mood !== null &&
    playableMoodIndices.length > 0 &&
    queuesMatch(currentQueue, playableMoodIndices) &&
    loopMode === "queue";

  const isSingleItem = items.length === 1;
  // Pin the mini-player above the safe-area inset whenever something is
  // playing. MiniPlayer returns null when nothing is loaded, so we also
  // gate the bottom padding on `currentTrack` to keep the layout tight
  // when there's nothing to show.
  const hasActiveTrack = currentTrack !== null;
  const bottomSafe = Platform.OS === "web" ? 16 : insets.bottom;

  const topPad = Platform.OS === "web" ? 67 + 12 : insets.top + 12;
  const botPad =
    bottomSafe + 24 + (hasActiveTrack ? MINI_PLAYER_HEIGHT + 12 : 0);

  if (!mood) {
    return (
      <View style={[styles.container, { backgroundColor: colors.deepNavy }]}>
        <Text
          style={{ color: colors.creamMuted, padding: 24, textAlign: "center" }}
        >
          Playlist not found.
        </Text>
      </View>
    );
  }

  const meta = CATEGORY_META[mood];
  const label = CATEGORY_LABEL[mood];
  const gradient = MOOD_GRADIENTS[mood];
  const iconName = CATEGORY_ICONS[mood];
  // Single source of truth for the gold meta line below the title —
  // mirrors the Library tile's "{N} meditations" / "Empty playlist"
  // rendering (uppercased via styles.heroMeta) so the detail screen
  // and the tile read in lockstep.
  const countLine =
    items.length === 0
      ? "Empty playlist"
      : `${items.length} ${items.length === 1 ? "meditation" : "meditations"}`;

  const handleBack = () => {
    Haptics.selectionAsync();
    if (router.canGoBack()) router.back();
    else router.replace("/");
  };

  const handlePlay = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    // Always (re-)start the playlist. The label never flips to "Pause" on
    // this screen — pausing is done from the mini-player at the bottom.
    // `playCategory` already drops meditations the current user can't
    // play (locked premium tracks for non-premium users — see
    // `filterPlayableIndices` in MeditationContext) and preserves the
    // chosen-meditation-first ordering for users with a custom voice.
    playCategory(mood);
  };

  const handleLoop = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    // Toggle loop on/off for this playlist. The label stays "Loop Playlist";
    // only the visual active state changes. `loopCategory` self-filters
    // out locked items and applies chosen-first ordering.
    loopCategory(mood);
  };

  // Task #535 — Smart Session entry from a mood playlist. Mirrors the
  // Favorites screen: budget-bound queue using the user's selected
  // `timedDurationMin`. `loopCategoryTimed` already drops locked items
  // and applies the smart-timed builder under the hood.
  const handleSmartSession = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    loopCategoryTimed(mood);
  };

  const handleLockedTap = (meditationId: string) => {
    const med = MEDITATIONS.find((m) => m.id === meditationId);
    const shownProps = {
      meditation_id: meditationId,
      mood: med?.category ?? null,
      source: "mood_playlist" as const,
    };
    track(AnalyticsEvents.UPGRADE_PROMPT_SHOWN, shownProps);
    // Mirror to the server-side analytics table (task #549) so the
    // prompt-to-paid funnel is queryable end-to-end. Fire-and-forget;
    // signed-out visitors no-op inside trackEvent.
    void trackEvent(token, AnalyticsEvents.UPGRADE_PROMPT_SHOWN, shownProps);
    setUpgradePromptFor(meditationId);
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.deepNavy }]}>
      <Image
        source={require("@/assets/images/meditation_bg.png")}
        style={StyleSheet.absoluteFillObject}
        resizeMode="cover"
      />
      <LinearGradient
        colors={[
          "rgba(10,14,26,0.78)",
          "rgba(10,14,26,0.92)",
          "rgba(10,14,26,0.98)",
        ]}
        style={StyleSheet.absoluteFillObject}
      />

      <ScrollView
        contentContainerStyle={[
          styles.scroll,
          { paddingTop: topPad, paddingBottom: botPad },
        ]}
        showsVerticalScrollIndicator={false}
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
          <View style={styles.headerSpacer} />
        </View>

        {/* Hero card — same premium card pattern as the Library tile
            (task-300): mood gradient + soft icon chip top-left + large
            low-opacity watermark of the same icon bottom-right + gold
            uppercase meta line under the title. Carries the redesigned
            Library look into the detail screen so the navigation flow
            feels like one unified surface. */}
        <View
          style={[
            styles.heroCard,
            {
              borderColor: "rgba(212,175,55,0.30)",
            },
          ]}
        >
          <LinearGradient
            colors={gradient}
            style={StyleSheet.absoluteFillObject}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
          />
          {/* Watermark — large low-opacity icon in the bottom-right.
              Pointer events disabled so the hero stays tap-inert and
              never blocks the back button or play row above. */}
          <View
            pointerEvents="none"
            style={styles.heroWatermark}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            <Feather name={iconName} size={120} color={colors.cream} />
          </View>
          {/* Soft icon chip mirroring the Library tile's top-left
              badge. Slightly larger here (40px vs 32px on the tile)
              because the hero footprint is roughly twice as wide. */}
          <View style={styles.heroIconChip}>
            <Feather name={iconName} size={18} color={colors.cream} />
          </View>
          <View style={styles.heroBody}>
            <Text
              style={[
                styles.heroTitle,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              {label} Playlist
            </Text>
            <Text
              style={[
                styles.heroMeta,
                { color: colors.gold, fontFamily: "Inter_500Medium" },
              ]}
            >
              {countLine}
            </Text>
            <Text
              style={[
                styles.heroSubtitle,
                { color: colors.cream, fontFamily: "Inter_400Regular" },
              ]}
            >
              {meta.description}
            </Text>
          </View>
        </View>

        {/* Single-item playlists drop the playlist framing — no Play/Loop
            buttons, the lone meditation is presented as a standalone track. */}
        {!isSingleItem && (
          <Pressable
            onPress={handleSmartSession}
            accessibilityRole="button"
            accessibilityLabel={`Play ${timedDurationMin} minute smart session of ${label} playlist`}
            style={({ pressed }) => [
              styles.smartBtn,
              {
                backgroundColor: colors.gold,
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Feather name="clock" size={15} color={colors.deepNavy} />
            <Text
              style={[
                styles.smartBtnText,
                { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Play {timedDurationMin} min
            </Text>
          </Pressable>
        )}

        {!isSingleItem && (
          <View style={styles.playRow}>
            <Pressable
              onPress={handlePlay}
              accessibilityRole="button"
              accessibilityLabel={`Play ${label} playlist`}
              style={({ pressed }) => [
                styles.playBtn,
                {
                  backgroundColor: colors.gold,
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              <Feather name="play" size={15} color={colors.deepNavy} />
              <Text
                style={[
                  styles.playBtnText,
                  { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Play Playlist
              </Text>
            </Pressable>

            <Pressable
              onPress={handleLoop}
              accessibilityRole="button"
              accessibilityLabel={`${
                loopMoodActive ? "Stop looping" : "Loop"
              } ${label} playlist`}
              style={({ pressed }) => [
                styles.loopBtn,
                {
                  backgroundColor: loopMoodActive
                    ? "rgba(212,175,55,0.20)"
                    : "rgba(255,255,255,0.04)",
                  borderColor: loopMoodActive
                    ? "rgba(212,175,55,0.55)"
                    : "rgba(212,175,55,0.30)",
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              <Feather
                name="repeat"
                size={15}
                color={loopMoodActive ? colors.gold : colors.creamMuted}
              />
              <Text
                style={[
                  styles.loopBtnText,
                  {
                    color: loopMoodActive ? colors.gold : colors.creamMuted,
                    fontFamily: "Inter_600SemiBold",
                  },
                ]}
              >
                Loop Playlist
              </Text>
            </Pressable>
          </View>
        )}

        <View style={styles.list}>
          {items.map((meditation) => (
            <MeditationRow
              key={meditation.id}
              meditation={meditation}
              showMoodBadge={false}
              onAddToPlaylist={(mid) => setAddingFor(mid)}
              onMore={(mid) => setMoreFor(mid)}
              onLocked={handleLockedTap}
            />
          ))}
        </View>
      </ScrollView>

      {/* Sticky mini-player. MiniPlayer renders null while nothing is
          playing, so this is invisible until audio is loaded. The mood
          screen lives outside the (tabs) layout, so we offset from the
          safe-area inset rather than the tab bar height. */}
      <MiniPlayer bottomOffset={bottomSafe + 8} />

      <AddToPlaylistSheet
        visible={addingFor !== null}
        meditationId={addingFor}
        onClose={() => setAddingFor(null)}
      />

      <MeditationActionsMenu
        visible={moreFor !== null}
        meditationIndex={moreFor !== null ? meditationIndexById(moreFor) : null}
        onClose={() => setMoreFor(null)}
        onAddToPlaylist={(mid) => setAddingFor(mid)}
      />

      <UpgradePromptSheet
        visible={upgradePromptFor !== null}
        meditationTitle={upgradePromptMeditation?.title ?? null}
        meditationId={upgradePromptMeditation?.id ?? null}
        meditationCategory={upgradePromptMeditation?.category ?? null}
        source="mood_playlist"
        onClose={() => setUpgradePromptFor(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scroll: { paddingHorizontal: 20 },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 10,
  },
  backBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  headerSpacer: { flex: 1 },
  // Hero card matches the Library tile's premium look (task-300):
  // same radius/border, soft icon chip top-left, large low-opacity
  // watermark bottom-right, gold uppercase meta line under the title.
  // Padding scaled up vs. the tile so the longer description copy
  // breathes; minHeight gives every mood a consistent footprint
  // regardless of description length.
  heroCard: {
    borderRadius: 18,
    borderWidth: 1,
    paddingHorizontal: 18,
    paddingTop: 16,
    paddingBottom: 18,
    overflow: "hidden",
    marginBottom: 12,
    minHeight: 168,
    gap: 14,
  },
  heroBody: {
    gap: 4,
  },
  // Soft icon chip — same recipe as the Library tile's
  // moodCardIconChip, scaled up to 40px so it reads as a hero
  // element rather than a card affordance.
  heroIconChip: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "rgba(255,255,255,0.10)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.18)",
    alignItems: "center",
    justifyContent: "center",
  },
  // Large low-opacity watermark of the mood icon in the bottom-right.
  // Pointer events disabled so the hero stays tap-inert.
  heroWatermark: {
    position: "absolute",
    right: -14,
    bottom: -22,
    opacity: 0.10,
  },
  heroTitle: {
    fontSize: 22,
    lineHeight: 28,
    letterSpacing: -0.4,
  },
  // Gold accent meta line below the title — mirrors the Library
  // tile's moodCardSubtitle (uppercased, gold, slight letter spacing)
  // so the count reads identically across the two surfaces.
  heroMeta: {
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.3,
    textTransform: "uppercase",
  },
  heroSubtitle: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: 4,
  },
  // Task #535 — Smart Session entry button. Full-width gold pill above
  // the Play/Loop row so the budget-bound option reads as the primary
  // CTA, mirroring the Favorites screen's "Play X min" button.
  smartBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
    borderRadius: 12,
    marginBottom: 10,
  },
  smartBtnText: { fontSize: 14, letterSpacing: 0.2 },
  playRow: {
    flexDirection: "row",
    gap: 10,
    marginBottom: 14,
  },
  playBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
    borderRadius: 12,
  },
  playBtnText: { fontSize: 14, letterSpacing: 0.2 },
  loopBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  loopBtnText: { fontSize: 13, letterSpacing: 0.2 },
  list: {
    gap: 10,
  },
});
