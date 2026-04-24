import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import React, { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { MeditationCategory, useMeditation } from "@/context/MeditationContext";
import { useColors } from "@/hooks/useColors";

const CATEGORY_GRADIENTS: Record<MeditationCategory, [string, string]> = {
  Peace: ["rgba(82, 117, 168, 0.65)", "rgba(28, 42, 78, 0.95)"],
  Anxiety: ["rgba(108, 152, 168, 0.65)", "rgba(34, 56, 76, 0.95)"],
  Grief: ["rgba(122, 102, 168, 0.65)", "rgba(38, 32, 68, 0.95)"],
  Confidence: ["rgba(201, 169, 110, 0.55)", "rgba(98, 76, 42, 0.95)"],
};

type Props = {
  onOpenQueue?: () => void;
};

/**
 * NowPlayingCard (hero variant)
 * ─────────────────────────────
 * Spotify-style hero card that anchors the Library. Reads from
 * `useMeditation` and only calls existing playback helpers — no
 * additional audio is created here.
 *
 * Empty state: a calm placeholder with "Choose a meditation to begin".
 */
export function NowPlayingCard({ onOpenQueue }: Props) {
  const colors = useColors();
  const {
    currentTrack,
    isPlaying,
    isPaused,
    loopMode,
    pause,
    resume,
    toggleLoopMode,
    playMeditation,
    currentMeditationIndex,
    currentQueue,
    playbackPositionMs,
    playbackDurationMs,
    nextTrack_action,
    previousTrack,
  } = useMeditation();

  const progress = useMemo(() => {
    if (!playbackDurationMs || playbackDurationMs <= 0) return 0;
    const ratio = playbackPositionMs / playbackDurationMs;
    if (!isFinite(ratio)) return 0;
    return Math.max(0, Math.min(1, ratio));
  }, [playbackPositionMs, playbackDurationMs]);

  // ─── Empty state ────────────────────────────────────────────────────────
  if (!currentTrack || currentMeditationIndex < 0) {
    return (
      <View
        style={[
          styles.heroCard,
          {
            backgroundColor: "rgba(255,255,255,0.03)",
            borderColor: "rgba(212,175,55,0.20)",
          },
        ]}
      >
        <View
          style={[
            styles.artwork,
            {
              backgroundColor: "rgba(255,255,255,0.04)",
              borderColor: "rgba(212,175,55,0.22)",
            },
          ]}
        >
          <LinearGradient
            colors={["rgba(30,42,64,0.9)", "rgba(10,14,26,0.9)"]}
            style={StyleSheet.absoluteFillObject}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
          />
          <Feather name="headphones" size={36} color={colors.gold} />
        </View>

        <Text
          style={[
            styles.eyebrow,
            { color: colors.gold, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          NOW PLAYING
        </Text>
        <Text
          style={[
            styles.placeholderTitle,
            { color: colors.cream, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          Choose a meditation to begin
        </Text>
        <Text
          style={[
            styles.placeholderHint,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          Pick from a mood below or tap Play All
        </Text>
      </View>
    );
  }

  // ─── Active state ───────────────────────────────────────────────────────
  const queuePos = currentQueue.indexOf(currentMeditationIndex);
  const queueLabel =
    currentQueue.length > 1 && queuePos >= 0
      ? `${queuePos + 1} of ${currentQueue.length}`
      : null;

  const handlePlayPause = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (isPlaying && !isPaused) {
      pause();
    } else if (isPlaying && isPaused) {
      resume();
    } else if (currentMeditationIndex >= 0) {
      playMeditation(currentMeditationIndex);
    }
  };

  const handlePrev = () => {
    Haptics.selectionAsync();
    previousTrack();
  };

  const handleNext = () => {
    Haptics.selectionAsync();
    nextTrack_action();
  };

  const handleLoop = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    toggleLoopMode();
  };

  const handleQueue = () => {
    if (!onOpenQueue) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    onOpenQueue();
  };

  const loopActive = loopMode !== "off";
  const loopOne = loopMode === "one";
  const showingPaused = isPlaying && isPaused;

  const hasPrev = queuePos > 0 || loopMode === "queue";
  const hasNext =
    (queuePos >= 0 && queuePos < currentQueue.length - 1) ||
    loopMode === "queue";

  const gradient = CATEGORY_GRADIENTS[currentTrack.category];

  return (
    <View
      style={[
        styles.heroCard,
        {
          backgroundColor: "rgba(212,175,55,0.10)",
          borderColor: "rgba(212,175,55,0.40)",
        },
      ]}
    >
      <LinearGradient
        colors={["rgba(212,175,55,0.16)", "rgba(212,175,55,0.02)"]}
        style={StyleSheet.absoluteFillObject}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
      />

      {/* Artwork placeholder — gradient block with category initial */}
      <View
        style={[
          styles.artwork,
          {
            borderColor: "rgba(212,175,55,0.32)",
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
            styles.artworkInitial,
            { color: colors.cream, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          {currentTrack.category.slice(0, 1)}
        </Text>
      </View>

      {/* Status row */}
      <View style={styles.statusRow}>
        <View style={styles.labelGroup}>
          <View
            style={[
              styles.statusDot,
              {
                backgroundColor:
                  isPlaying && !isPaused ? colors.gold : colors.creamMuted,
              },
            ]}
          />
          <Text
            style={[
              styles.eyebrow,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            {showingPaused ? "PAUSED" : "NOW PLAYING"}
          </Text>
        </View>
        {queueLabel ? (
          <Text
            style={[
              styles.queueLabel,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            {queueLabel}
          </Text>
        ) : null}
      </View>

      {/* Title + scripture */}
      <Text
        numberOfLines={2}
        style={[
          styles.title,
          { color: colors.cream, fontFamily: "Inter_600SemiBold" },
        ]}
      >
        {currentTrack.title}
      </Text>
      <Text
        numberOfLines={1}
        style={[
          styles.scripture,
          { color: colors.gold, fontFamily: "Inter_400Regular" },
        ]}
      >
        {currentTrack.scripture}
      </Text>

      {/* Category chip */}
      <View style={styles.chipRow}>
        <View
          style={[
            styles.categoryChip,
            { backgroundColor: "rgba(212,175,55,0.16)" },
          ]}
        >
          <Text
            style={[
              styles.categoryChipText,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            {currentTrack.category}
          </Text>
        </View>
      </View>

      {/* Progress */}
      <View style={styles.progressWrap}>
        <View
          style={[
            styles.progressTrack,
            { backgroundColor: "rgba(255,255,255,0.10)" },
          ]}
        >
          <View
            style={[
              styles.progressFill,
              {
                backgroundColor: colors.gold,
                width: `${Math.round(progress * 100)}%`,
              },
            ]}
          />
        </View>
      </View>

      {/* Controls — prev | play/pause | next | loop | queue */}
      <View style={styles.controls}>
        <Pressable
          onPress={handlePrev}
          disabled={!hasPrev}
          hitSlop={8}
          style={({ pressed }) => [
            styles.iconBtnSmall,
            {
              opacity: !hasPrev ? 0.3 : pressed ? 0.7 : 1,
            },
          ]}
        >
          <Feather name="skip-back" size={20} color={colors.cream} />
        </Pressable>

        <Pressable
          onPress={handlePlayPause}
          hitSlop={8}
          style={({ pressed }) => [
            styles.playBtn,
            { backgroundColor: colors.gold, opacity: pressed ? 0.85 : 1 },
          ]}
        >
          <Feather
            name={isPlaying && !isPaused ? "pause" : "play"}
            size={24}
            color={colors.deepNavy}
          />
        </Pressable>

        <Pressable
          onPress={handleNext}
          disabled={!hasNext}
          hitSlop={8}
          style={({ pressed }) => [
            styles.iconBtnSmall,
            {
              opacity: !hasNext ? 0.3 : pressed ? 0.7 : 1,
            },
          ]}
        >
          <Feather name="skip-forward" size={20} color={colors.cream} />
        </Pressable>

        <Pressable
          onPress={handleLoop}
          hitSlop={8}
          style={({ pressed }) => [
            styles.iconBtn,
            {
              backgroundColor: loopActive
                ? "rgba(212,175,55,0.18)"
                : "rgba(255,255,255,0.04)",
              borderColor: loopActive
                ? "rgba(212,175,55,0.55)"
                : colors.border,
              opacity: pressed ? 0.8 : 1,
            },
          ]}
        >
          <Feather
            name="repeat"
            size={16}
            color={loopActive ? colors.gold : colors.creamMuted}
          />
          {loopOne && (
            <View style={[styles.loopBadge, { backgroundColor: colors.gold }]}>
              <Text
                style={[
                  styles.loopBadgeText,
                  { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                1
              </Text>
            </View>
          )}
        </Pressable>

        {onOpenQueue ? (
          <Pressable
            onPress={handleQueue}
            hitSlop={8}
            style={({ pressed }) => [
              styles.iconBtn,
              {
                backgroundColor: "rgba(255,255,255,0.04)",
                borderColor: colors.border,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            <Feather name="list" size={16} color={colors.creamMuted} />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  heroCard: {
    borderRadius: 22,
    borderWidth: 1,
    paddingHorizontal: 18,
    paddingTop: 18,
    paddingBottom: 18,
    marginBottom: 24,
    overflow: "hidden",
    alignItems: "center",
  },
  artwork: {
    width: 132,
    height: 132,
    borderRadius: 18,
    borderWidth: 1,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 18,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.4,
    shadowRadius: 12,
    elevation: 6,
  },
  artworkInitial: {
    fontSize: 56,
    lineHeight: 64,
    letterSpacing: -1,
    opacity: 0.85,
  },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    width: "100%",
    marginBottom: 8,
  },
  labelGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  eyebrow: {
    fontSize: 10,
    letterSpacing: 1.6,
    textTransform: "uppercase",
  },
  queueLabel: {
    fontSize: 11,
    letterSpacing: 0.4,
  },
  title: {
    fontSize: 21,
    lineHeight: 27,
    letterSpacing: -0.2,
    textAlign: "left",
    width: "100%",
    marginBottom: 4,
  },
  scripture: {
    fontSize: 12,
    letterSpacing: 0.4,
    textAlign: "left",
    width: "100%",
  },
  chipRow: {
    width: "100%",
    flexDirection: "row",
    marginTop: 10,
    marginBottom: 14,
  },
  categoryChip: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  categoryChipText: {
    fontSize: 10,
    letterSpacing: 1,
    textTransform: "uppercase",
  },
  placeholderTitle: {
    fontSize: 18,
    lineHeight: 24,
    textAlign: "center",
    letterSpacing: -0.1,
    marginTop: 4,
  },
  placeholderHint: {
    fontSize: 12,
    lineHeight: 17,
    letterSpacing: 0.2,
    textAlign: "center",
    marginTop: 6,
  },
  progressWrap: {
    width: "100%",
    marginBottom: 16,
  },
  progressTrack: {
    height: 3,
    borderRadius: 2,
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    borderRadius: 2,
  },
  controls: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    width: "100%",
    gap: 8,
  },
  iconBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  iconBtnSmall: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: "center",
    justifyContent: "center",
  },
  playBtn: {
    width: 60,
    height: 60,
    borderRadius: 30,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.22,
    shadowRadius: 8,
    elevation: 5,
  },
  loopBadge: {
    position: "absolute",
    bottom: 4,
    right: 4,
    minWidth: 12,
    height: 12,
    borderRadius: 6,
    paddingHorizontal: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  loopBadgeText: {
    fontSize: 8,
    lineHeight: 10,
  },
});
