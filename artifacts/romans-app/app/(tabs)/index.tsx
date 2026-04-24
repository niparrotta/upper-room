import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import React from "react";
import {
  ActivityIndicator,
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { LibraryActionsMenu } from "@/components/LibraryActionsMenu";
import { MeditationActionsMenu } from "@/components/MeditationActionsMenu";
import { NowPlayingCard } from "@/components/NowPlayingCard";
import { QueuePanel } from "@/components/QueuePanel";
import { useAuth } from "@/context/AuthContext";
import {
  CATEGORY_META,
  MEDITATIONS,
  MeditationCategory,
  useMeditation,
} from "@/context/MeditationContext";
import { useColors } from "@/hooks/useColors";
import { isUnlimitedEmail } from "@/services/access";
import {
  generateAndSaveCustomAudio,
  getCustomVoiceUri,
} from "@/services/audioGenerationService";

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

function categoryIndices(category: MeditationCategory): number[] {
  return MEDITATIONS.map((m, i) => (m.category === category ? i : -1)).filter(
    (i) => i !== -1
  );
}

type OwnerGenStatus = {
  current: number;
  total: number;
  title: string;
};

type OwnerGenResult = {
  generated: string[];
  skipped: string[];
  failed: { title: string; message: string }[];
};

export default function LibraryScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user, token } = useAuth();
  const {
    currentMeditationIndex,
    isPlaying,
    loopMode,
    currentQueue,
    isPreparing,
    preparingTitle,
    playAll,
    loopAll,
    playMeditation,
    stopPlayback,
    voiceForMeditation,
    playCategory,
    loopCategory,
  } = useMeditation();

  const hasCustomVoice = Boolean(user?.customVoiceId);
  // Owner-only affordance gate: must be the unlimited-email account AND
  // already have a custom voice on file. The server will also reject
  // generation if either condition fails — this is purely UI-gating.
  const isOwner = isUnlimitedEmail(user?.email);
  const showOwnerGenerateAll = isOwner && hasCustomVoice;

  const [ownerGenStatus, setOwnerGenStatus] =
    React.useState<OwnerGenStatus | null>(null);
  const [ownerGenResult, setOwnerGenResult] =
    React.useState<OwnerGenResult | null>(null);
  const ownerGenRunningRef = React.useRef(false);

  // ─── UI state for queue + actions sheets ────────────────────────────────
  const [queueOpen, setQueueOpen] = React.useState(false);
  const [actionsForIndex, setActionsForIndex] = React.useState<number | null>(
    null,
  );
  // Global overflow ("..." next to Play All / Queue) — hosts Loop All.
  const [globalActionsOpen, setGlobalActionsOpen] = React.useState(false);
  // Per-mood overflow ("..." on each mood header) — hosts Loop Mood.
  const [moodActionsFor, setMoodActionsFor] =
    React.useState<MeditationCategory | null>(null);

  const handleOwnerGenerateAll = React.useCallback(async () => {
    if (ownerGenRunningRef.current) return;
    if (!token || !user?.customVoiceId) return;
    ownerGenRunningRef.current = true;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);

    const customVoiceId = user.customVoiceId;
    const total = MEDITATIONS.length;
    const generated: string[] = [];
    const skipped: string[] = [];
    const failed: { title: string; message: string }[] = [];

    setOwnerGenResult(null);

    for (let i = 0; i < MEDITATIONS.length; i++) {
      const meditation = MEDITATIONS[i];
      setOwnerGenStatus({
        current: i + 1,
        total,
        title: meditation.title,
      });

      // Skip-if-cached: don't burn ElevenLabs credits on meditations the
      // owner has already generated for the current voice.
      try {
        const existing = await getCustomVoiceUri(
          meditation.id,
          customVoiceId,
          meditation.textVersion,
        );
        if (existing) {
          skipped.push(meditation.title);
          continue;
        }
      } catch {
        // Treat as not-cached and try to generate.
      }

      try {
        await generateAndSaveCustomAudio(
          meditation.id,
          customVoiceId,
          meditation.textVersion,
          token,
        );
        generated.push(meditation.title);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Unknown error";
        console.warn(
          `[OwnerGenerateAll] "${meditation.title}" failed:`,
          message,
        );
        failed.push({ title: meditation.title, message });
        // Continue with the rest — one failure must not abort the loop.
      }
    }

    setOwnerGenStatus(null);
    setOwnerGenResult({ generated, skipped, failed });
    ownerGenRunningRef.current = false;
  }, [token, user?.customVoiceId]);

  const topPad = Platform.OS === "web" ? 67 + 16 : insets.top + 16;
  // Tab bar is ~84pt; leave generous breathing room so the last
  // meditation card never hides behind it on any device.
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

  const handleOpenQueue = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setQueueOpen(true);
  };

  const handleOpenGlobalActions = () => {
    Haptics.selectionAsync();
    setGlobalActionsOpen(true);
  };

  const handleOpenMoodActions = (category: MeditationCategory) => {
    Haptics.selectionAsync();
    setMoodActionsFor(category);
  };

  const handleMeditationPress = (index: number) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (currentMeditationIndex === index && isPlaying) {
      stopPlayback();
    } else {
      playMeditation(index);
    }
  };

  const handleOpenActions = (index: number) => {
    Haptics.selectionAsync();
    setActionsForIndex(index);
  };

  const isCategoryPlaying = (category: MeditationCategory) => {
    const indices = categoryIndices(category);
    return isPlaying && queuesMatch(currentQueue, indices);
  };

  const handlePlayCategory = (category: MeditationCategory) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const active = isCategoryPlaying(category) && loopMode !== "queue";
    if (active) {
      stopPlayback();
    } else {
      playCategory(category);
    }
  };

  const handleLoopCategory = (category: MeditationCategory) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const active = isCategoryPlaying(category) && loopMode === "queue";
    if (active) {
      stopPlayback();
    } else {
      loopCategory(category);
    }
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
        </View>

        {/* Hero Now Playing card — always visible, with empty-state copy
            when nothing is loaded. Owns global playback controls (prev,
            play/pause, next, loop, queue access). */}
        <NowPlayingCard onOpenQueue={handleOpenQueue} />

        {/* Quick Actions row — Play All is the clear primary action;
            Queue is a quieter secondary; the small overflow icon hosts
            Loop All so the row stays readable. The overflow button
            also surfaces Loop All's active state with a gold tint. */}
        <View style={styles.quickActions}>
          <Pressable
            onPress={handlePlayAll}
            style={({ pressed }) => [
              styles.quickBtnPrimary,
              {
                backgroundColor: colors.gold,
                borderColor: colors.gold,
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
                styles.quickBtnPrimaryText,
                { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              {isPlayAllActive ? "Pause All" : "Play All"}
            </Text>
          </Pressable>

          <Pressable
            onPress={handleOpenQueue}
            style={({ pressed }) => [
              styles.quickBtnSecondary,
              {
                backgroundColor: "rgba(255,255,255,0.04)",
                borderColor: "rgba(212,175,55,0.30)",
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Feather name="list" size={15} color={colors.gold} />
            <Text
              style={[
                styles.quickBtnSecondaryText,
                { color: colors.gold, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Queue
            </Text>
            {currentQueue.length > 0 ? (
              <View
                style={[styles.queueCount, { backgroundColor: colors.gold }]}
              >
                <Text
                  style={[
                    styles.queueCountText,
                    {
                      color: colors.deepNavy,
                      fontFamily: "Inter_600SemiBold",
                    },
                  ]}
                >
                  {currentQueue.length}
                </Text>
              </View>
            ) : null}
          </Pressable>

          <Pressable
            onPress={handleOpenGlobalActions}
            hitSlop={6}
            style={({ pressed }) => [
              styles.quickBtnOverflow,
              {
                backgroundColor: isLoopAllActive
                  ? "rgba(212,175,55,0.18)"
                  : "rgba(255,255,255,0.04)",
                borderColor: isLoopAllActive
                  ? "rgba(212,175,55,0.55)"
                  : "rgba(212,175,55,0.30)",
                opacity: pressed ? 0.7 : 1,
              },
            ]}
          >
            <Feather
              name="more-horizontal"
              size={18}
              color={isLoopAllActive ? colors.gold : colors.creamMuted}
            />
          </Pressable>
        </View>

        {/* Owner-only "Generate all in my voice" affordance.
            Hidden for every other account. Marked clearly as an owner/dev
            tool so it's obvious it isn't a normal user feature. */}
        {showOwnerGenerateAll && (
          <View
            style={[
              styles.ownerCard,
              {
                backgroundColor: "rgba(255,255,255,0.025)",
                borderColor: "rgba(212,175,55,0.28)",
              },
            ]}
          >
            <View style={styles.ownerHeaderRow}>
              <View
                style={[
                  styles.ownerBadge,
                  { backgroundColor: colors.gold },
                ]}
              >
                <Text
                  style={[
                    styles.ownerBadgeText,
                    { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  OWNER
                </Text>
              </View>
              <Text
                style={[
                  styles.ownerCardTitle,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Generate all in my voice
              </Text>
            </View>

            <Text
              style={[
                styles.ownerCardSubtitle,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              Generates every meditation in your custom voice. Already-generated
              tracks are skipped automatically.
            </Text>

            <Pressable
              onPress={handleOwnerGenerateAll}
              disabled={ownerGenStatus !== null}
              style={({ pressed }) => [
                styles.ownerBtn,
                {
                  backgroundColor:
                    ownerGenStatus !== null
                      ? "rgba(255,255,255,0.04)"
                      : "rgba(212,175,55,0.16)",
                  borderColor: "rgba(212,175,55,0.40)",
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              {ownerGenStatus !== null ? (
                <>
                  <ActivityIndicator color={colors.gold} size="small" />
                  <Text
                    style={[
                      styles.ownerBtnText,
                      { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                    ]}
                  >
                    Generating {ownerGenStatus.current} of {ownerGenStatus.total}
                    …
                  </Text>
                </>
              ) : (
                <>
                  <Feather name="zap" size={14} color={colors.gold} />
                  <Text
                    style={[
                      styles.ownerBtnText,
                      {
                        color: colors.gold,
                        fontFamily: "Inter_600SemiBold",
                      },
                    ]}
                  >
                    {ownerGenResult && ownerGenResult.failed.length > 0
                      ? "Retry generation"
                      : "Generate all 4 in my voice"}
                  </Text>
                </>
              )}
            </Pressable>

            {ownerGenStatus !== null && (
              <Text
                style={[
                  styles.ownerProgressDetail,
                  { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
                ]}
              >
                Working on “{ownerGenStatus.title}”…
              </Text>
            )}

            {ownerGenStatus === null && ownerGenResult && (
              <View style={styles.ownerSummary}>
                <Text
                  style={[
                    styles.ownerSummaryLine,
                    { color: colors.cream, fontFamily: "Inter_500Medium" },
                  ]}
                >
                  Done — {ownerGenResult.generated.length} generated,{" "}
                  {ownerGenResult.skipped.length} already cached,{" "}
                  {ownerGenResult.failed.length} failed
                </Text>
                {ownerGenResult.failed.map((f) => (
                  <Text
                    key={f.title}
                    style={[
                      styles.ownerSummaryFailure,
                      {
                        color: colors.destructive,
                        fontFamily: "Inter_400Regular",
                      },
                    ]}
                  >
                    • {f.title}: {f.message}
                  </Text>
                ))}
              </View>
            )}
          </View>
        )}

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

        {/* Upgrade CTA — only when user hasn't recorded their voice yet */}
        {!hasCustomVoice && (
          <Pressable
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
              router.push("/upgrade");
            }}
            style={({ pressed }) => [
              styles.upgradeCard,
              {
                backgroundColor: colors.highlight,
                borderColor: "rgba(212,175,55,0.45)",
                opacity: pressed ? 0.92 : 1,
              },
            ]}
          >
            <View
              style={[
                styles.upgradeIcon,
                { backgroundColor: "rgba(212,175,55,0.18)", borderColor: colors.gold },
              ]}
            >
              <Feather name="mic" size={16} color={colors.gold} />
            </View>
            <View style={styles.upgradeText}>
              <Text
                style={[
                  styles.upgradeEyebrow,
                  { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                FREE · ONE-TIME
              </Text>
              <Text
                style={[
                  styles.upgradeTitle,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Hear one in your own voice
              </Text>
              <Text
                style={[
                  styles.upgradeSubtitle,
                  { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
                ]}
              >
                Record once, pick a meditation, hear yourself meditate.
              </Text>
            </View>
            <Feather name="chevron-right" size={18} color={colors.gold} />
          </Pressable>
        )}

        {/* Mood rows — Spotify-style category sections. Each row owns its
            own per-mood Play/Loop actions; cards inside own per-track
            actions via the "more" affordance. */}
        {CATEGORIES.map((category) => {
          const meta = CATEGORY_META[category];
          const indices = categoryIndices(category);
          const categoryActive = isCategoryPlaying(category);
          const playMoodActive = categoryActive && loopMode !== "queue";
          const loopMoodActive = categoryActive && loopMode === "queue";
          const gradient = MOOD_GRADIENTS[category];

          return (
            <View key={category} style={styles.moodRow}>
              {/* Mood header — swatch + title + a single subdued Play
                  Mood control on the right and a small "..." overflow
                  for Loop Mood. The overflow's gold tint reflects the
                  Loop Mood active state. */}
              <View style={styles.moodHeader}>
                <View
                  style={[
                    styles.moodSwatch,
                    { borderColor: "rgba(212,175,55,0.30)" },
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
                      styles.moodSwatchInitial,
                      {
                        color: colors.cream,
                        fontFamily: "Inter_600SemiBold",
                      },
                    ]}
                  >
                    {category.slice(0, 1)}
                  </Text>
                </View>
                <View style={styles.moodHeaderText}>
                  <Text
                    style={[
                      styles.moodTitle,
                      {
                        color: colors.cream,
                        fontFamily: "Inter_600SemiBold",
                      },
                    ]}
                  >
                    {category}
                  </Text>
                  <Text
                    style={[
                      styles.moodSubtitle,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_400Regular",
                      },
                    ]}
                  >
                    {meta.subtitle}
                  </Text>
                </View>

                <Pressable
                  onPress={() => handlePlayCategory(category)}
                  hitSlop={6}
                  style={({ pressed }) => [
                    styles.moodPlayBtn,
                    {
                      backgroundColor: playMoodActive
                        ? "rgba(212,175,55,0.20)"
                        : "rgba(255,255,255,0.04)",
                      borderColor: playMoodActive
                        ? "rgba(212,175,55,0.55)"
                        : "rgba(212,175,55,0.22)",
                      opacity: pressed ? 0.7 : 1,
                    },
                  ]}
                >
                  <Feather
                    name={playMoodActive ? "pause" : "play"}
                    size={13}
                    color={playMoodActive ? colors.gold : colors.creamMuted}
                  />
                  <Text
                    style={[
                      styles.moodPlayBtnText,
                      {
                        color: playMoodActive
                          ? colors.gold
                          : colors.creamMuted,
                        fontFamily: "Inter_500Medium",
                      },
                    ]}
                  >
                    Play
                  </Text>
                </Pressable>

                <Pressable
                  onPress={() => handleOpenMoodActions(category)}
                  hitSlop={8}
                  style={({ pressed }) => [
                    styles.moodOverflowBtn,
                    {
                      backgroundColor: loopMoodActive
                        ? "rgba(212,175,55,0.18)"
                        : "transparent",
                      borderColor: loopMoodActive
                        ? "rgba(212,175,55,0.55)"
                        : "transparent",
                      opacity: pressed ? 0.6 : 1,
                    },
                  ]}
                >
                  <Feather
                    name="more-horizontal"
                    size={18}
                    color={loopMoodActive ? colors.gold : colors.creamMuted}
                  />
                </Pressable>
              </View>

              {/* Meditation cards */}
              <View style={styles.cards}>
                {indices.map((index) => {
                  const meditation = MEDITATIONS[index];
                  const isActive =
                    currentMeditationIndex === index && isPlaying;
                  const voice = voiceForMeditation(meditation.id);

                  return (
                    <Pressable
                      key={meditation.id}
                      onPress={() => handleMeditationPress(index)}
                      style={({ pressed }) => [
                        styles.card,
                        {
                          backgroundColor: isActive
                            ? "rgba(212,175,55,0.10)"
                            : colors.card,
                          borderColor: isActive
                            ? "rgba(212,175,55,0.45)"
                            : "rgba(255,255,255,0.12)",
                          opacity: pressed ? 0.88 : 1,
                        },
                      ]}
                    >
                      <View style={styles.cardRow}>
                        {/* Title / scripture / preview */}
                        <View style={styles.cardInfo}>
                          <Text
                            numberOfLines={1}
                            style={[
                              styles.cardTitle,
                              {
                                color: colors.cream,
                                fontFamily: "Inter_600SemiBold",
                              },
                            ]}
                          >
                            {meditation.title}
                          </Text>
                          <Text
                            numberOfLines={1}
                            style={[
                              styles.cardScripture,
                              {
                                color: colors.gold,
                                fontFamily: "Inter_400Regular",
                              },
                            ]}
                          >
                            {meditation.scripture}
                          </Text>
                          <View style={styles.cardMetaRow}>
                            <Text
                              numberOfLines={1}
                              style={[
                                styles.cardPreview,
                                {
                                  color: colors.creamMuted,
                                  fontFamily: "Inter_400Regular",
                                },
                              ]}
                            >
                              {meditation.text}
                            </Text>
                            {voice === "custom" && (
                              <View style={styles.voiceTag}>
                                <Feather
                                  name="mic"
                                  size={9}
                                  color={colors.gold}
                                />
                                <Text
                                  style={[
                                    styles.voiceTagText,
                                    {
                                      color: colors.gold,
                                      fontFamily: "Inter_500Medium",
                                    },
                                  ]}
                                >
                                  Your voice
                                </Text>
                              </View>
                            )}
                          </View>
                        </View>

                        {/* Active indicator (no duplicated play control —
                            hero owns the global play action). */}
                        {isActive ? (
                          <View
                            style={[
                              styles.activeIndicator,
                              {
                                backgroundColor: colors.gold,
                              },
                            ]}
                          >
                            <Feather
                              name="volume-2"
                              size={14}
                              color={colors.deepNavy}
                            />
                          </View>
                        ) : null}

                        {/* "More" affordance — opens the per-track menu */}
                        <Pressable
                          onPress={(e) => {
                            // Stop propagation so tapping the more button
                            // doesn't also fire the card's play action.
                            e.stopPropagation();
                            handleOpenActions(index);
                          }}
                          hitSlop={10}
                          style={({ pressed }) => [
                            styles.moreBtn,
                            { opacity: pressed ? 0.5 : 1 },
                          ]}
                        >
                          <Feather
                            name="more-horizontal"
                            size={20}
                            color={colors.creamMuted}
                          />
                        </Pressable>
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          );
        })}

        {/* My Playlists — placeholder section reserving the space. */}
        <View
          style={[
            styles.playlistsCard,
            {
              backgroundColor: "rgba(255,255,255,0.025)",
              borderColor: "rgba(212,175,55,0.20)",
            },
          ]}
        >
          <View style={styles.playlistsHeader}>
            <View
              style={[
                styles.playlistsIcon,
                {
                  backgroundColor: "rgba(212,175,55,0.12)",
                  borderColor: "rgba(212,175,55,0.30)",
                },
              ]}
            >
              <Feather name="bookmark" size={16} color={colors.gold} />
            </View>
            <View style={styles.playlistsText}>
              <Text
                style={[
                  styles.playlistsTitle,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                My Playlists
              </Text>
              <Text
                style={[
                  styles.playlistsSubtitle,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_400Regular",
                  },
                ]}
              >
                Create your own meditation sequence
              </Text>
            </View>
          </View>
          <View
            style={[
              styles.playlistsBtn,
              {
                backgroundColor: "rgba(255,255,255,0.04)",
                borderColor: colors.border,
              },
            ]}
          >
            <Feather name="clock" size={13} color={colors.creamMuted} />
            <Text
              style={[
                styles.playlistsBtnText,
                {
                  color: colors.creamMuted,
                  fontFamily: "Inter_600SemiBold",
                },
              ]}
            >
              Coming soon
            </Text>
          </View>
        </View>
      </ScrollView>

      {/* Bottom-sheet style queue panel */}
      <QueuePanel visible={queueOpen} onClose={() => setQueueOpen(false)} />

      {/* Per-track actions menu */}
      <MeditationActionsMenu
        visible={actionsForIndex !== null}
        meditationIndex={actionsForIndex}
        onClose={() => setActionsForIndex(null)}
      />

      {/* Global overflow — Loop All */}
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

      {/* Mood overflow — Loop this mood */}
      <LibraryActionsMenu
        visible={moodActionsFor !== null}
        eyebrow={moodActionsFor ? moodActionsFor.toUpperCase() : undefined}
        title={moodActionsFor ?? undefined}
        onClose={() => setMoodActionsFor(null)}
        actions={
          moodActionsFor
            ? [
                {
                  icon: "repeat",
                  label: `Loop ${moodActionsFor} meditations`,
                  active:
                    isCategoryPlaying(moodActionsFor) && loopMode === "queue",
                  onPress: () => handleLoopCategory(moodActionsFor),
                },
              ]
            : []
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  scroll: {
    paddingHorizontal: 20,
  },
  header: {
    marginBottom: 24,
    gap: 6,
  },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 2,
    textTransform: "uppercase",
  },
  title: {
    fontSize: 24,
    lineHeight: 31,
    letterSpacing: -0.2,
  },
  statusBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    marginBottom: 16,
  },
  statusText: {
    fontSize: 13,
    flex: 1,
  },
  upgradeCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingVertical: 14,
    paddingHorizontal: 14,
    borderRadius: 16,
    borderWidth: 1,
    marginBottom: 24,
  },
  upgradeIcon: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  upgradeText: { flex: 1, gap: 2 },
  upgradeEyebrow: {
    fontSize: 10,
    letterSpacing: 1.4,
    textTransform: "uppercase",
    marginBottom: 2,
  },
  upgradeTitle: { fontSize: 15, lineHeight: 20 },
  upgradeSubtitle: { fontSize: 12, lineHeight: 17 },
  ownerCard: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 14,
    borderWidth: 1,
    borderStyle: "dashed",
    marginBottom: 18,
    gap: 6,
    opacity: 0.7,
  },
  ownerHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  ownerBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  ownerBadgeText: {
    fontSize: 9,
    letterSpacing: 0.8,
  },
  ownerCardTitle: {
    fontSize: 13,
    flex: 1,
  },
  ownerCardSubtitle: {
    fontSize: 11,
    lineHeight: 16,
  },
  ownerBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
  },
  ownerBtnText: {
    fontSize: 14,
  },
  ownerProgressDetail: {
    fontSize: 12,
    lineHeight: 17,
    fontStyle: "italic",
  },
  ownerSummary: {
    gap: 4,
  },
  ownerSummaryLine: {
    fontSize: 12,
    lineHeight: 17,
  },
  ownerSummaryFailure: {
    fontSize: 11,
    lineHeight: 16,
  },
  quickActions: {
    flexDirection: "row",
    gap: 10,
    marginBottom: 28,
  },
  quickBtnPrimary: {
    flex: 1.2,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 13,
    borderRadius: 14,
    borderWidth: 1,
  },
  quickBtnPrimaryText: {
    fontSize: 13,
    letterSpacing: 0.2,
  },
  quickBtnSecondary: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 13,
    paddingHorizontal: 8,
    borderRadius: 14,
    borderWidth: 1,
  },
  quickBtnSecondaryText: {
    fontSize: 13,
    letterSpacing: 0.2,
  },
  quickBtnOverflow: {
    width: 44,
    paddingVertical: 13,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  queueCount: {
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 5,
    alignItems: "center",
    justifyContent: "center",
    marginLeft: 2,
  },
  queueCountText: {
    fontSize: 10,
    lineHeight: 12,
  },
  moodRow: {
    marginBottom: 36,
  },
  moodHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginBottom: 14,
  },
  moodSwatch: {
    width: 40,
    height: 40,
    borderRadius: 10,
    borderWidth: 1,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  moodSwatchInitial: {
    fontSize: 20,
    lineHeight: 24,
    opacity: 0.9,
  },
  moodHeaderText: {
    flex: 1,
    gap: 2,
  },
  moodTitle: {
    fontSize: 17,
    lineHeight: 21,
  },
  moodSubtitle: {
    fontSize: 12,
    letterSpacing: 0.2,
    lineHeight: 16,
  },
  moodPlayBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
  },
  moodPlayBtnText: {
    fontSize: 12,
    letterSpacing: 0.3,
  },
  moodOverflowBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    marginLeft: 4,
  },
  cards: {
    gap: 10,
  },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 12,
    overflow: "hidden",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.36,
    shadowRadius: 16,
    elevation: 6,
  },
  cardRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
  },
  cardInfo: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  cardTitle: {
    fontSize: 15,
    lineHeight: 19,
  },
  cardScripture: {
    fontSize: 11,
    letterSpacing: 0.4,
    lineHeight: 15,
  },
  cardMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 2,
  },
  cardPreview: {
    flex: 1,
    fontSize: 12,
    lineHeight: 16,
  },
  voiceTag: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: "rgba(212,175,55,0.12)",
  },
  voiceTagText: {
    fontSize: 9,
    letterSpacing: 0.4,
    textTransform: "uppercase",
  },
  activeIndicator: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  moreBtn: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  playlistsCard: {
    borderRadius: 18,
    borderWidth: 1,
    borderStyle: "dashed",
    paddingHorizontal: 16,
    paddingVertical: 16,
    gap: 14,
    marginTop: 8,
    marginBottom: 8,
  },
  playlistsHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  playlistsIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  playlistsText: {
    flex: 1,
    gap: 3,
  },
  playlistsTitle: {
    fontSize: 16,
    lineHeight: 21,
  },
  playlistsSubtitle: {
    fontSize: 12,
    lineHeight: 16,
  },
  playlistsBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  playlistsBtnText: {
    fontSize: 12,
    letterSpacing: 1.2,
    textTransform: "uppercase",
  },
});
