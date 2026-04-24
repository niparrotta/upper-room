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
import { LibraryActionsMenu } from "@/components/LibraryActionsMenu";
import { MeditationActionsMenu } from "@/components/MeditationActionsMenu";
import { MeditationRow } from "@/components/MeditationRow";
import { NowPlayingCard } from "@/components/NowPlayingCard";
import { PlaylistCardMenu } from "@/components/PlaylistCardMenu";
import { useAuth } from "@/context/AuthContext";
import {
  CATEGORY_LABEL,
  CATEGORY_META,
  MEDITATIONS,
  MeditationCategory,
  meditationIndexById,
  meditationIndicesByIds,
  useMeditation,
} from "@/context/MeditationContext";
import { usePlaylists } from "@/context/PlaylistsContext";
import { useColors } from "@/hooks/useColors";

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

function categoryMeditationCount(category: MeditationCategory): number {
  return MEDITATIONS.filter((m) => m.category === category).length;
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
  const { user } = useAuth();
  const {
    isPlaying,
    loopMode,
    currentQueue,
    isPreparing,
    preparingTitle,
    playAll,
    loopAll,
    stopPlayback,
    playMeditationsByIds,
    loopMeditationsByIds,
  } = useMeditation();
  const { playlists } = usePlaylists();

  const hasCustomVoice = Boolean(user?.customVoiceId);

  // Per-track action sheets
  const [actionsForIndex, setActionsForIndex] = React.useState<number | null>(
    null,
  );
  const [globalActionsOpen, setGlobalActionsOpen] = React.useState(false);
  const [addToPlaylistFor, setAddToPlaylistFor] = React.useState<string | null>(
    null,
  );
  // Quick rename/delete sheet for a user playlist row on the Library
  const [editPlaylistId, setEditPlaylistId] = React.useState<string | null>(
    null,
  );

  const topPad = Platform.OS === "web" ? 67 + 16 : insets.top + 16;
  const botPad = Platform.OS === "web" ? 34 + 140 : insets.bottom + 140;

  const allIndices = MEDITATIONS.map((_, i) => i);
  const isPlayAllActive =
    isPlaying && queuesMatch(currentQueue, allIndices) && loopMode !== "queue";
  const isLoopAllActive =
    isPlaying && queuesMatch(currentQueue, allIndices) && loopMode === "queue";

  const handlePlayAll = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (isPlayAllActive) {
      stopPlayback();
      return;
    }
    playAll();
  };

  const handleLoopAll = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (isLoopAllActive) {
      stopPlayback();
      return;
    }
    loopAll();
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

  const handleOpenActions = (index: number) => {
    Haptics.selectionAsync();
    setActionsForIndex(index);
  };

  const handleAddToPlaylist = (meditationId: string) => {
    Haptics.selectionAsync();
    setAddToPlaylistFor(meditationId);
  };

  const handleOpenGlobalActions = () => {
    Haptics.selectionAsync();
    setGlobalActionsOpen(true);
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
            Choose a meditation, mood playlist, or your own playlist.
          </Text>
        </View>

        {/* Conditional Now Playing — only shows when audio is loaded */}
        <NowPlayingCard />

        {/* Start Listening — three primary entry points */}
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
              styles.startEyebrow,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            START LISTENING
          </Text>
          <Text
            style={[
              styles.startTitle,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Begin your meditation
          </Text>
          <View style={styles.startActions}>
            <Pressable
              onPress={handlePlayAll}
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
                {isPlayAllActive ? "Pause All" : "Play All"}
              </Text>
            </Pressable>
            <Pressable
              onPress={handleLoopAll}
              style={({ pressed }) => [
                styles.startBtnSecondary,
                {
                  backgroundColor: isLoopAllActive
                    ? "rgba(212,175,55,0.20)"
                    : "rgba(255,255,255,0.04)",
                  borderColor: isLoopAllActive
                    ? "rgba(212,175,55,0.55)"
                    : "rgba(212,175,55,0.30)",
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              <Feather
                name="repeat"
                size={15}
                color={isLoopAllActive ? colors.gold : colors.creamMuted}
              />
              <Text
                style={[
                  styles.startBtnSecondaryText,
                  {
                    color: isLoopAllActive ? colors.gold : colors.creamMuted,
                    fontFamily: "Inter_600SemiBold",
                  },
                ]}
              >
                {isLoopAllActive ? "Looping" : "Loop All"}
              </Text>
            </Pressable>
          </View>
          <Pressable
            onPress={handleCreatePlaylist}
            style={({ pressed }) => [
              styles.createPlaylistBtn,
              {
                borderColor: colors.border,
                backgroundColor: "rgba(255,255,255,0.025)",
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Feather name="plus" size={14} color={colors.gold} />
            <Text
              style={[
                styles.createPlaylistText,
                { color: colors.cream, fontFamily: "Inter_500Medium" },
              ]}
            >
              Create Playlist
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

        {/* ─── Emotional Playlists section ───────────────────────────── */}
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
            const count = categoryMeditationCount(category);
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
                <View style={styles.moodCardTop}>
                  <Text
                    style={[
                      styles.moodCardLabel,
                      { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                    ]}
                  >
                    {label}
                  </Text>
                  <View
                    style={[
                      styles.moodOpenBadge,
                      { backgroundColor: "rgba(255,255,255,0.18)" },
                    ]}
                  >
                    <Feather
                      name="chevron-right"
                      size={14}
                      color={colors.cream}
                    />
                  </View>
                </View>
                <Text
                  numberOfLines={2}
                  style={[
                    styles.moodCardSubtitle,
                    { color: colors.cream, fontFamily: "Inter_400Regular" },
                  ]}
                >
                  {meta.subtitle}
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
                <Text
                  style={[
                    styles.moodCardMeta,
                    {
                      color: "rgba(255,255,255,0.72)",
                      fontFamily: "Inter_500Medium",
                    },
                  ]}
                >
                  {count} {count === 1 ? "meditation" : "meditations"}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {/* ─── All Meditations section ───────────────────────────────── */}
        <View style={styles.sectionHeader}>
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
              onMore={(mid) => handleOpenActions(meditationIndexById(mid))}
            />
          ))}
        </View>

        {/* ─── My Playlists section ──────────────────────────────────── */}
        <View style={styles.sectionHeaderRow}>
          <View style={styles.sectionHeaderText}>
            <Text
              style={[
                styles.sectionTitle,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              My Playlists
            </Text>
            <Text
              style={[
                styles.sectionSubtitle,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              Your custom meditation sequences
            </Text>
          </View>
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
              No playlists yet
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
              Build your own meditation sequence — perfect for morning, night,
              or any moment that matters.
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

        {/* ─── Hear in your own voice — small footer card ────────────── */}
        {!hasCustomVoice && (
          <Pressable
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              router.push("/upgrade");
            }}
            style={({ pressed }) => [
              styles.voiceFooterCard,
              {
                backgroundColor: colors.highlight,
                borderColor: "rgba(212,175,55,0.40)",
                opacity: pressed ? 0.92 : 1,
              },
            ]}
          >
            <View
              style={[
                styles.voiceFooterIcon,
                {
                  backgroundColor: "rgba(212,175,55,0.18)",
                  borderColor: colors.gold,
                },
              ]}
            >
              <Feather name="mic" size={14} color={colors.gold} />
            </View>
            <View style={styles.voiceFooterText}>
              <Text
                style={[
                  styles.voiceFooterTitle,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Hear in your own voice
              </Text>
              <Text
                style={[
                  styles.voiceFooterSubtitle,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_400Regular",
                  },
                ]}
              >
                Free · one-time · 30-second sample
              </Text>
            </View>
            <Feather name="chevron-right" size={16} color={colors.gold} />
          </Pressable>
        )}

      </ScrollView>

      {/* Per-track actions menu */}
      <MeditationActionsMenu
        visible={actionsForIndex !== null}
        meditationIndex={actionsForIndex}
        onClose={() => setActionsForIndex(null)}
        onAddToPlaylist={handleAddToPlaylist}
      />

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

      {/* Global overflow — currently hosts Loop All as a tertiary access point */}
      <LibraryActionsMenu
        visible={globalActionsOpen}
        eyebrow="LIBRARY"
        title="More options"
        onClose={() => setGlobalActionsOpen(false)}
        actions={[
          {
            icon: "repeat",
            label: "Loop all meditations",
            active: isLoopAllActive,
            onPress: handleLoopAll,
          },
        ]}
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
    marginBottom: 24,
  },
  startEyebrow: {
    fontSize: 10,
    letterSpacing: 1.6,
    textTransform: "uppercase",
  },
  startTitle: {
    fontSize: 18,
    lineHeight: 24,
    letterSpacing: -0.2,
  },
  startActions: {
    flexDirection: "row",
    gap: 10,
  },
  startBtnPrimary: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 13,
    borderRadius: 12,
  },
  startBtnPrimaryText: { fontSize: 14, letterSpacing: 0.2 },
  startBtnSecondary: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 13,
    borderRadius: 12,
    borderWidth: 1,
  },
  startBtnSecondaryText: { fontSize: 13, letterSpacing: 0.2 },
  createPlaylistBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  createPlaylistText: { fontSize: 13, letterSpacing: 0.2 },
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
    marginBottom: 12,
    marginTop: 4,
  },
  sectionHeaderRow: {
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "space-between",
    marginBottom: 12,
    marginTop: 28,
    gap: 12,
  },
  sectionHeaderText: { flex: 1, gap: 4 },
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
    gap: 12,
    marginBottom: 8,
  },
  moodCard: {
    flexBasis: "48%",
    flexGrow: 1,
    minHeight: 168,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 14,
    overflow: "hidden",
    gap: 8,
    justifyContent: "space-between",
  },
  moodCardTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  moodCardLabel: {
    fontSize: 16,
    letterSpacing: -0.2,
  },
  moodOpenBadge: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
  },
  moodCardSubtitle: {
    fontSize: 12,
    lineHeight: 16,
    opacity: 0.92,
  },
  moodCardActions: {
    flexDirection: "row",
    gap: 6,
    marginTop: 4,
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
  moodCardMeta: {
    fontSize: 10,
    letterSpacing: 0.5,
    textTransform: "uppercase",
  },
  list: { gap: 10, marginTop: 16 },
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
  playlistList: { gap: 10 },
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
  voiceFooterCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 14,
    borderWidth: 1,
    marginTop: 28,
  },
  voiceFooterIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  voiceFooterText: { flex: 1, gap: 2 },
  voiceFooterTitle: { fontSize: 13, lineHeight: 18 },
  voiceFooterSubtitle: { fontSize: 11, lineHeight: 14 },
});
