import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import React from "react";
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
import { MeditationRow } from "@/components/MeditationRow";
import { MINI_PLAYER_HEIGHT } from "@/components/MiniPlayer";
import { PlaylistCardMenu } from "@/components/PlaylistCardMenu";
import { useAuth } from "@/context/AuthContext";
import {
  CATEGORY_LABEL,
  CATEGORY_META,
  MEDITATIONS,
  MeditationCategory,
  meditationIndicesByIds,
  useMeditation,
} from "@/context/MeditationContext";
import { usePlaylists } from "@/context/PlaylistsContext";
import { useColors } from "@/hooks/useColors";
import { isUnlimitedEmail } from "@/services/access";

const CATEGORIES: MeditationCategory[] = ["Peace", "Anxiety", "Grief", "Confidence"];

const MOOD_GRADIENTS: Record<MeditationCategory, [string, string]> = {
  Peace: ["rgba(82, 117, 168, 0.55)", "rgba(28, 42, 78, 0.85)"],
  Anxiety: ["rgba(108, 152, 168, 0.55)", "rgba(34, 56, 76, 0.85)"],
  Grief: ["rgba(122, 102, 168, 0.55)", "rgba(38, 32, 68, 0.85)"],
  Confidence: ["rgba(201, 169, 110, 0.50)", "rgba(98, 76, 42, 0.85)"],
};

function queuesMatch(a: number[], b: number[]) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function categoryMeditationIndices(category: MeditationCategory): number[] {
  return MEDITATIONS.map((m, i) => (m.category === category ? i : -1)).filter(
    (i) => i >= 0,
  );
}

export default function LibraryScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const {
    isPlaying,
    loopMode,
    currentQueue,
    currentTrack,
    isPreparing,
    preparingTitle,
    playAll,
    stopPlayback,
    playMeditationsByIds,
    loopMeditationsByIds,
  } = useMeditation();
  const { playlists } = usePlaylists();
  const { user } = useAuth();

  // Paid-only: Emotional Playlists are hidden for free / signed-out users —
  // see services/access.ts. A null/undefined user resolves to false so signed
  // out always hides the section. Drives the single conditional below.
  const canSeeEmotionalPlaylists = isUnlimitedEmail(user?.email);

  // Add-to-playlist sheet (per meditation)
  const [addToPlaylistFor, setAddToPlaylistFor] = React.useState<string | null>(
    null,
  );
  // Quick rename/delete sheet for a user playlist row on the Library
  const [editPlaylistId, setEditPlaylistId] = React.useState<string | null>(
    null,
  );

  // Scroll target for the "Browse Library" affordance — jumps to the
  // All Meditations section.
  const scrollRef = React.useRef<ScrollView>(null);
  const [allMeditationsY, setAllMeditationsY] = React.useState(0);

  const topPad = Platform.OS === "web" ? 67 + 16 : insets.top + 16;
  // Base padding clears the bottom tab bar with breathing room. When a
  // track is loaded the sticky mini player sits just above the tab bar,
  // so reserve additional space so the last row never hides behind it.
  const baseBotPad = Platform.OS === "web" ? 34 + 220 : insets.bottom + 220;
  const botPad = baseBotPad + (currentTrack ? MINI_PLAYER_HEIGHT + 16 : 0);

  const allIndices = MEDITATIONS.map((_, i) => i);
  const isPlayAllActive =
    isPlaying && queuesMatch(currentQueue, allIndices) && loopMode !== "queue";

  const handlePlayAll = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (isPlayAllActive) {
      stopPlayback();
      return;
    }
    playAll();
  };

  const handleBrowseLibrary = () => {
    Haptics.selectionAsync();
    scrollRef.current?.scrollTo({
      y: Math.max(0, allMeditationsY - 8),
      animated: true,
    });
  };

  const handleCreatePlaylist = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    router.push("/playlist/new");
  };

  const handleOpenMood = (category: MeditationCategory) => {
    Haptics.selectionAsync();
    router.push(`/playlist/mood/${category}`);
  };

  const handleOpenUserPlaylist = (id: string) => {
    Haptics.selectionAsync();
    router.push(`/playlist/user/${id}`);
  };

  const isMoodPlayActive = (category: MeditationCategory) =>
    isPlaying &&
    queuesMatch(currentQueue, categoryMeditationIndices(category)) &&
    loopMode !== "queue";

  const isMoodLoopActive = (category: MeditationCategory) =>
    isPlaying &&
    queuesMatch(currentQueue, categoryMeditationIndices(category)) &&
    loopMode === "queue";

  const handlePlayMood = (category: MeditationCategory) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (isMoodPlayActive(category)) {
      stopPlayback();
      return;
    }
    const ids = MEDITATIONS.filter((m) => m.category === category).map(
      (m) => m.id,
    );
    playMeditationsByIds(ids);
  };

  const handleLoopMood = (category: MeditationCategory) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (isMoodLoopActive(category)) {
      stopPlayback();
      return;
    }
    const ids = MEDITATIONS.filter((m) => m.category === category).map(
      (m) => m.id,
    );
    loopMeditationsByIds(ids);
  };

  const isPlaylistPlayActive = (ids: string[]) => {
    if (ids.length === 0) return false;
    const indices = meditationIndicesByIds(ids);
    return (
      isPlaying &&
      queuesMatch(currentQueue, indices) &&
      loopMode !== "queue"
    );
  };

  const isPlaylistLoopActive = (ids: string[]) => {
    if (ids.length === 0) return false;
    const indices = meditationIndicesByIds(ids);
    return (
      isPlaying &&
      queuesMatch(currentQueue, indices) &&
      loopMode === "queue"
    );
  };

  const handlePlayPlaylist = (ids: string[]) => {
    if (ids.length === 0) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (isPlaylistPlayActive(ids)) {
      stopPlayback();
      return;
    }
    playMeditationsByIds(ids);
  };

  const handleLoopPlaylist = (ids: string[]) => {
    if (ids.length === 0) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (isPlaylistLoopActive(ids)) {
      stopPlayback();
      return;
    }
    loopMeditationsByIds(ids);
  };

  const handleEditPlaylist = (id: string) => {
    Haptics.selectionAsync();
    setEditPlaylistId(id);
  };

  const handleAddToPlaylist = (meditationId: string) => {
    Haptics.selectionAsync();
    setAddToPlaylistFor(meditationId);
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
          "rgba(10,14,26,0.7)",
          "rgba(10,14,26,0.85)",
          "rgba(10,14,26,0.97)",
        ]}
        style={StyleSheet.absoluteFillObject}
      />

      <ScrollView
        ref={scrollRef}
        contentContainerStyle={[
          styles.scroll,
          { paddingTop: topPad, paddingBottom: botPad },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* Header */}
        <View style={styles.header}>
          <Text
            style={[
              styles.eyebrow,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            LIBRARY
          </Text>
          <Text
            style={[
              styles.title,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            What do you need right now?
          </Text>
          <Text
            style={[
              styles.headerSubtitle,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Press play or choose a meditation
          </Text>
        </View>

        {/* Start Listening — primary entry point */}
        <View
          style={[
            styles.startCard,
            {
              backgroundColor: "rgba(255,255,255,0.025)",
              borderColor: "rgba(212,175,55,0.28)",
            },
          ]}
        >
          <Text
            style={[
              styles.startTitle,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Start Listening
          </Text>
          <Text
            style={[
              styles.startSubtitle,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Press play to begin
          </Text>
          <Pressable
            onPress={handlePlayAll}
            accessibilityRole="button"
            accessibilityLabel="Play Today"
            accessibilityState={{ selected: isPlayAllActive }}
            style={({ pressed }) => [
              styles.startBtnPrimary,
              {
                backgroundColor: colors.gold,
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Feather
              name={isPlayAllActive ? "pause" : "play"}
              size={15}
              color={colors.deepNavy}
            />
            <Text
              style={[
                styles.startBtnPrimaryText,
                { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Play Today
            </Text>
          </Pressable>
          <Pressable
            onPress={handleBrowseLibrary}
            accessibilityRole="button"
            accessibilityLabel="Browse library"
            hitSlop={8}
            style={({ pressed }) => [
              styles.browseBtn,
              { opacity: pressed ? 0.6 : 1 },
            ]}
          >
            <Text
              style={[
                styles.browseBtnText,
                {
                  color: colors.creamMuted,
                  fontFamily: "Inter_600SemiBold",
                },
              ]}
            >
              Browse Library
            </Text>
          </Pressable>
        </View>

        {/* Preparing status */}
        {isPreparing && (
          <View
            style={[
              styles.statusBar,
              {
                backgroundColor: colors.highlight,
                borderColor: colors.border,
              },
            ]}
          >
            <Feather name="loader" size={14} color={colors.gold} />
            <Text
              style={[
                styles.statusText,
                { color: colors.gold, fontFamily: "Inter_400Regular" },
              ]}
            >
              {preparingTitle ? `Preparing "${preparingTitle}"…` : "Preparing audio…"}
            </Text>
          </View>
        )}

        {/* ─── All Meditations section ───────────────────────────────── */}
        <View
          style={styles.sectionHeader}
          onLayout={(e) => setAllMeditationsY(e.nativeEvent.layout.y)}
        >
          <Text
            style={[
              styles.sectionTitle,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            All Meditations
          </Text>
          <Text
            style={[
              styles.sectionSubtitle,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Tap to play any single meditation
          </Text>
        </View>

        <View style={styles.list}>
          {MEDITATIONS.map((meditation) => (
            <MeditationRow
              key={meditation.id}
              meditation={meditation}
              showMoodBadge
              onAddToPlaylist={handleAddToPlaylist}
            />
          ))}
        </View>

        {/* ─── Emotional Playlists section ───────────────────────────── */}
        {/*
          Paid-only: Emotional Playlists are hidden for free / signed-out
          users — see services/access.ts. The header AND the mood grid are
          gated together so no spacer/divider is left behind when hidden,
          and the layout flows from All Meditations directly into My
          Playlists. Do not split this conditional — see task-139.
        */}
        {canSeeEmotionalPlaylists && (
          <>
        <View style={styles.sectionHeader}>
          <Text
            style={[
              styles.sectionTitle,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Emotional Playlists
          </Text>
          <Text
            style={[
              styles.sectionSubtitle,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Curated meditations for what you're feeling
          </Text>
        </View>

        <View style={styles.moodGrid}>
          {CATEGORIES.map((category) => {
            const meta = CATEGORY_META[category];
            const label = CATEGORY_LABEL[category];
            const gradient = MOOD_GRADIENTS[category];
            const playActive = isMoodPlayActive(category);
            const loopActive = isMoodLoopActive(category);

            return (
              <Pressable
                key={category}
                onPress={() => handleOpenMood(category)}
                accessibilityRole="button"
                accessibilityLabel={`Open ${label} playlist`}
                style={({ pressed }) => [
                  styles.moodCard,
                  {
                    borderColor: "rgba(212,175,55,0.30)",
                    opacity: pressed ? 0.92 : 1,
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
                    styles.moodCardEyebrow,
                    {
                      color: "rgba(255,255,255,0.78)",
                      fontFamily: "Inter_600SemiBold",
                    },
                  ]}
                >
                  PLAYLIST
                </Text>
                <Text
                  style={[
                    styles.moodCardLabel,
                    { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  {label}
                </Text>
                <Text
                  numberOfLines={3}
                  style={[
                    styles.moodCardSubtitle,
                    { color: colors.cream, fontFamily: "Inter_400Regular" },
                  ]}
                >
                  {meta.description}
                </Text>
                <View style={styles.moodCardActions}>
                  <Pressable
                    onPress={(e) => {
                      e.stopPropagation();
                      handlePlayMood(category);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={`${
                      playActive ? "Stop" : "Play"
                    } ${label} playlist`}
                    style={({ pressed }) => [
                      styles.moodActionBtn,
                      {
                        backgroundColor: playActive
                          ? colors.gold
                          : "rgba(255,255,255,0.16)",
                        borderColor: playActive
                          ? colors.gold
                          : "rgba(255,255,255,0.22)",
                        opacity: pressed ? 0.85 : 1,
                      },
                    ]}
                  >
                    <Feather
                      name={playActive ? "pause" : "play"}
                      size={12}
                      color={playActive ? colors.deepNavy : colors.cream}
                    />
                    <Text
                      style={[
                        styles.moodActionText,
                        {
                          color: playActive ? colors.deepNavy : colors.cream,
                          fontFamily: "Inter_600SemiBold",
                        },
                      ]}
                    >
                      Play
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={(e) => {
                      e.stopPropagation();
                      handleLoopMood(category);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={`${
                      loopActive ? "Stop looping" : "Loop"
                    } ${label} playlist`}
                    style={({ pressed }) => [
                      styles.moodActionBtn,
                      {
                        backgroundColor: loopActive
                          ? colors.gold
                          : "rgba(255,255,255,0.10)",
                        borderColor: loopActive
                          ? colors.gold
                          : "rgba(255,255,255,0.22)",
                        opacity: pressed ? 0.85 : 1,
                      },
                    ]}
                  >
                    <Feather
                      name="repeat"
                      size={12}
                      color={loopActive ? colors.deepNavy : colors.cream}
                    />
                    <Text
                      style={[
                        styles.moodActionText,
                        {
                          color: loopActive ? colors.deepNavy : colors.cream,
                          fontFamily: "Inter_600SemiBold",
                        },
                      ]}
                    >
                      Loop
                    </Text>
                  </Pressable>
                </View>
              </Pressable>
            );
          })}
        </View>
          </>
        )}

        {/* ─── My Playlists section ──────────────────────────────────── */}
        <View style={styles.sectionHeaderWithAction}>
          <View style={styles.sectionHeaderTitleRow}>
            <Text
              style={[
                styles.sectionTitle,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              My Playlists
            </Text>
            <Pressable
              onPress={handleCreatePlaylist}
              hitSlop={8}
              style={({ pressed }) => [
                styles.sectionAddBtn,
                {
                  backgroundColor: "rgba(212,175,55,0.14)",
                  borderColor: "rgba(212,175,55,0.40)",
                  opacity: pressed ? 0.7 : 1,
                },
              ]}
            >
              <Feather name="plus" size={14} color={colors.gold} />
            </Pressable>
          </View>
          <Text
            style={[
              styles.sectionSubtitle,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Your custom meditation sequences
          </Text>
        </View>

        {playlists.length === 0 ? (
          <Pressable
            onPress={handleCreatePlaylist}
            style={({ pressed }) => [
              styles.emptyPlaylistsCard,
              {
                backgroundColor: "rgba(255,255,255,0.025)",
                borderColor: "rgba(212,175,55,0.28)",
                opacity: pressed ? 0.9 : 1,
              },
            ]}
          >
            <View
              style={[
                styles.emptyPlaylistsIcon,
                {
                  backgroundColor: "rgba(212,175,55,0.14)",
                  borderColor: "rgba(212,175,55,0.30)",
                },
              ]}
            >
              <Feather name="bookmark" size={20} color={colors.gold} />
            </View>
            <Text
              style={[
                styles.emptyPlaylistsTitle,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Create your first playlist
            </Text>
            <Text
              style={[
                styles.emptyPlaylistsHint,
                {
                  color: colors.creamMuted,
                  fontFamily: "Inter_400Regular",
                },
              ]}
            >
              Build your own sequence for morning, night, or focus.
            </Text>
            <View
              style={[
                styles.emptyPlaylistsBtn,
                { backgroundColor: colors.gold },
              ]}
            >
              <Feather name="plus" size={13} color={colors.deepNavy} />
              <Text
                style={[
                  styles.emptyPlaylistsBtnText,
                  {
                    color: colors.deepNavy,
                    fontFamily: "Inter_600SemiBold",
                  },
                ]}
              >
                Create your first playlist
              </Text>
            </View>
          </Pressable>
        ) : (
          <View style={styles.playlistList}>
            {playlists.map((playlist) => {
              const ids = playlist.meditationIds;
              const playActive = isPlaylistPlayActive(ids);
              const loopActive = isPlaylistLoopActive(ids);
              const isEmpty = ids.length === 0;

              return (
                <Pressable
                  key={playlist.id}
                  onPress={() => handleOpenUserPlaylist(playlist.id)}
                  accessibilityRole="button"
                  accessibilityLabel={`Open ${playlist.name} playlist`}
                  style={({ pressed }) => [
                    styles.playlistCard,
                    {
                      backgroundColor: colors.card,
                      borderColor: "rgba(255,255,255,0.10)",
                      opacity: pressed ? 0.92 : 1,
                    },
                  ]}
                >
                  <View style={styles.playlistCardHeader}>
                    <View
                      style={[
                        styles.playlistThumb,
                        {
                          backgroundColor: "rgba(212,175,55,0.16)",
                          borderColor: "rgba(212,175,55,0.40)",
                        },
                      ]}
                    >
                      <Feather name="music" size={18} color={colors.gold} />
                    </View>
                    <View style={styles.playlistInfo}>
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.playlistName,
                          {
                            color: colors.cream,
                            fontFamily: "Inter_600SemiBold",
                          },
                        ]}
                      >
                        {playlist.name}
                      </Text>
                      <Text
                        style={[
                          styles.playlistMeta,
                          {
                            color: colors.creamMuted,
                            fontFamily: "Inter_400Regular",
                          },
                        ]}
                      >
                        {ids.length}{" "}
                        {ids.length === 1 ? "meditation" : "meditations"}
                      </Text>
                    </View>
                    <Feather
                      name="chevron-right"
                      size={18}
                      color={colors.creamMuted}
                    />
                  </View>

                  <View style={styles.playlistCardActions}>
                    <Pressable
                      onPress={(e) => {
                        e.stopPropagation();
                        handlePlayPlaylist(ids);
                      }}
                      disabled={isEmpty}
                      accessibilityRole="button"
                      accessibilityLabel={`${
                        playActive ? "Stop" : "Play"
                      } ${playlist.name}`}
                      style={({ pressed }) => [
                        styles.playlistActionBtn,
                        {
                          backgroundColor: isEmpty
                            ? "rgba(255,255,255,0.04)"
                            : playActive
                            ? colors.gold
                            : "rgba(212,175,55,0.14)",
                          borderColor: isEmpty
                            ? "rgba(255,255,255,0.10)"
                            : playActive
                            ? colors.gold
                            : "rgba(212,175,55,0.34)",
                          opacity: isEmpty ? 0.5 : pressed ? 0.85 : 1,
                        },
                      ]}
                    >
                      <Feather
                        name={playActive ? "pause" : "play"}
                        size={12}
                        color={playActive ? colors.deepNavy : colors.gold}
                      />
                      <Text
                        style={[
                          styles.playlistActionText,
                          {
                            color: playActive ? colors.deepNavy : colors.gold,
                            fontFamily: "Inter_600SemiBold",
                          },
                        ]}
                      >
                        Play
                      </Text>
                    </Pressable>

                    <Pressable
                      onPress={(e) => {
                        e.stopPropagation();
                        handleLoopPlaylist(ids);
                      }}
                      disabled={isEmpty}
                      accessibilityRole="button"
                      accessibilityLabel={`${
                        loopActive ? "Stop looping" : "Loop"
                      } ${playlist.name}`}
                      style={({ pressed }) => [
                        styles.playlistActionBtn,
                        {
                          backgroundColor: isEmpty
                            ? "rgba(255,255,255,0.04)"
                            : loopActive
                            ? colors.gold
                            : "rgba(255,255,255,0.05)",
                          borderColor: isEmpty
                            ? "rgba(255,255,255,0.10)"
                            : loopActive
                            ? colors.gold
                            : "rgba(255,255,255,0.18)",
                          opacity: isEmpty ? 0.5 : pressed ? 0.85 : 1,
                        },
                      ]}
                    >
                      <Feather
                        name="repeat"
                        size={12}
                        color={loopActive ? colors.deepNavy : colors.cream}
                      />
                      <Text
                        style={[
                          styles.playlistActionText,
                          {
                            color: loopActive ? colors.deepNavy : colors.cream,
                            fontFamily: "Inter_600SemiBold",
                          },
                        ]}
                      >
                        Loop
                      </Text>
                    </Pressable>

                    <Pressable
                      onPress={(e) => {
                        e.stopPropagation();
                        handleEditPlaylist(playlist.id);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={`Edit ${playlist.name}`}
                      style={({ pressed }) => [
                        styles.playlistActionBtn,
                        {
                          backgroundColor: "rgba(255,255,255,0.05)",
                          borderColor: "rgba(255,255,255,0.18)",
                          opacity: pressed ? 0.85 : 1,
                        },
                      ]}
                    >
                      <Feather name="edit-2" size={12} color={colors.cream} />
                      <Text
                        style={[
                          styles.playlistActionText,
                          {
                            color: colors.cream,
                            fontFamily: "Inter_600SemiBold",
                          },
                        ]}
                      >
                        Edit
                      </Text>
                    </Pressable>
                  </View>
                </Pressable>
              );
            })}
          </View>
        )}

      </ScrollView>

      {/* Add-to-playlist sheet */}
      <AddToPlaylistSheet
        visible={addToPlaylistFor !== null}
        meditationId={addToPlaylistFor}
        onClose={() => setAddToPlaylistFor(null)}
      />

      {/* Quick rename / delete from a My Playlists card */}
      <PlaylistCardMenu
        visible={editPlaylistId !== null}
        playlistId={editPlaylistId}
        onClose={() => setEditPlaylistId(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scroll: { paddingHorizontal: 20 },
  header: {
    marginBottom: 20,
    gap: 6,
  },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 1.6,
    textTransform: "uppercase",
  },
  title: {
    fontSize: 26,
    lineHeight: 32,
    letterSpacing: -0.4,
  },
  headerSubtitle: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: 2,
  },
  startCard: {
    borderRadius: 20,
    borderWidth: 1,
    paddingHorizontal: 18,
    paddingVertical: 18,
    gap: 12,
    marginTop: 14,
  },
  startTitle: {
    fontSize: 18,
    lineHeight: 24,
    letterSpacing: -0.2,
  },
  startSubtitle: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: -6,
  },
  startBtnPrimary: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 13,
    borderRadius: 12,
    marginTop: 4,
  },
  startBtnPrimaryText: { fontSize: 14, letterSpacing: 0.2 },
  browseBtn: {
    alignSelf: "center",
    paddingVertical: 6,
    paddingHorizontal: 12,
    marginTop: 2,
  },
  browseBtnText: {
    fontSize: 12,
    letterSpacing: 0.4,
  },
  statusBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 18,
  },
  statusText: { fontSize: 12, lineHeight: 16 },
  sectionHeader: {
    gap: 4,
    marginTop: 32,
    marginBottom: 16,
  },
  sectionHeaderWithAction: {
    gap: 4,
    marginTop: 32,
    marginBottom: 16,
    paddingRight: 4,
  },
  sectionHeaderTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  sectionAddBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  sectionTitle: {
    fontSize: 18,
    lineHeight: 24,
    letterSpacing: -0.2,
  },
  sectionSubtitle: { fontSize: 12, lineHeight: 16 },
  moodGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 14,
  },
  moodCard: {
    flexBasis: "48%",
    flexGrow: 1,
    height: 200,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 12,
    overflow: "hidden",
    gap: 6,
    justifyContent: "space-between",
  },
  moodCardEyebrow: {
    fontSize: 9,
    letterSpacing: 1.4,
  },
  moodCardLabel: {
    fontSize: 16,
    letterSpacing: -0.2,
  },
  moodCardSubtitle: {
    fontSize: 12,
    lineHeight: 16,
    opacity: 0.92,
    flexGrow: 1,
  },
  moodCardActions: {
    flexDirection: "row",
    gap: 6,
    marginTop: 6,
  },
  moodActionBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    flex: 1,
    paddingVertical: 7,
    paddingHorizontal: 8,
    borderRadius: 8,
    borderWidth: 1,
  },
  moodActionText: {
    fontSize: 11,
    letterSpacing: 0.2,
  },
  list: { gap: 16 },
  emptyPlaylistsCard: {
    borderRadius: 18,
    borderWidth: 1,
    paddingVertical: 24,
    paddingHorizontal: 20,
    alignItems: "center",
    gap: 10,
  },
  emptyPlaylistsIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyPlaylistsTitle: { fontSize: 15, lineHeight: 20 },
  emptyPlaylistsHint: {
    fontSize: 12,
    lineHeight: 17,
    textAlign: "center",
    paddingHorizontal: 12,
  },
  emptyPlaylistsBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 10,
    marginTop: 6,
  },
  emptyPlaylistsBtnText: { fontSize: 12, letterSpacing: 0.2 },
  playlistList: { gap: 14 },
  playlistCard: {
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderRadius: 14,
    borderWidth: 1,
    gap: 10,
  },
  playlistCardHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  playlistCardActions: {
    flexDirection: "row",
    gap: 6,
  },
  playlistActionBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    flex: 1,
    paddingVertical: 7,
    paddingHorizontal: 8,
    borderRadius: 8,
    borderWidth: 1,
  },
  playlistActionText: {
    fontSize: 11,
    letterSpacing: 0.2,
  },
  playlistThumb: {
    width: 44,
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  playlistInfo: { flex: 1, gap: 3 },
  playlistName: { fontSize: 14, lineHeight: 18 },
  playlistMeta: { fontSize: 11, lineHeight: 14 },
});
