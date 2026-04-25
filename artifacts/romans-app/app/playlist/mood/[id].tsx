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
import { MOOD_GRADIENTS } from "@/constants/moods";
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
import { isMeditationVisibleToUser } from "@/services/meditationAccess";

const VALID_MOODS: MeditationCategory[] = [
  "Peace",
  "Anxiety",
  "Grief",
  "Confidence",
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

  const { currentTrack, loopMode, currentQueue, playCategory, loopCategory } =
    useMeditation();
  const { user } = useAuth();

  const [addingFor, setAddingFor] = useState<string | null>(null);
  const [moreFor, setMoreFor] = useState<string | null>(null);

  // Filter to the meditations this user is entitled to see (mirrors
  // server-side gating). Premium-only meditations are hidden for
  // free / signed-out users so the mood detail view never lists,
  // plays, or loops a locked track. Premium users see the full mood.
  const items = useMemo(
    () =>
      mood
        ? MEDITATIONS.filter(
            (m) =>
              m.category === mood && isMeditationVisibleToUser(m, user),
          )
        : [],
    [mood, user],
  );

  const moodIndices = useMemo(
    () => items.map((m) => meditationIndexById(m.id)),
    [items],
  );

  const queuesMatch = (a: number[], b: number[]) =>
    a.length === b.length && a.every((v, i) => v === b[i]);

  // Loop button still reflects whether THIS playlist is currently looping,
  // so the active-state highlight reads correctly. Play button intentionally
  // never flips its label — it always reads "Play Playlist".
  const loopMoodActive =
    mood !== null &&
    queuesMatch(currentQueue, moodIndices) &&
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

  const handleBack = () => {
    Haptics.selectionAsync();
    if (router.canGoBack()) router.back();
    else router.replace("/(tabs)");
  };

  const handlePlay = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    // Always (re-)start the playlist. The label never flips to "Pause" on
    // this screen — pausing is done from the mini-player at the bottom.
    // `playCategory` already drops meditations the current user isn't
    // entitled to play (see `filterVisibleIndices` in MeditationContext)
    // and preserves the chosen-meditation-first ordering for users with
    // a custom voice.
    playCategory(mood);
  };

  const handleLoop = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    // Toggle loop on/off for this playlist. The label stays "Loop Playlist";
    // only the visual active state changes. `loopCategory` self-filters
    // by entitlement and applies chosen-first ordering.
    loopCategory(mood);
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
          <Text
            style={[
              styles.eyebrow,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            EMOTIONAL PLAYLIST
          </Text>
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
              styles.heroSubtitle,
              { color: colors.cream, fontFamily: "Inter_400Regular" },
            ]}
          >
            {meta.description}
          </Text>
        </View>

        {/* Single-item playlists drop the playlist framing — no Play/Loop
            buttons, the lone meditation is presented as a standalone track. */}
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
  heroCard: {
    borderRadius: 18,
    borderWidth: 1,
    paddingHorizontal: 18,
    paddingVertical: 14,
    overflow: "hidden",
    marginBottom: 12,
    gap: 2,
  },
  eyebrow: {
    fontSize: 10,
    letterSpacing: 1.6,
    textTransform: "uppercase",
    marginBottom: 2,
  },
  heroTitle: {
    fontSize: 22,
    lineHeight: 28,
    letterSpacing: -0.4,
  },
  heroSubtitle: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: 2,
  },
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
