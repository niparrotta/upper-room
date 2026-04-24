import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import React, { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { useMeditation } from "@/context/MeditationContext";
import { useColors } from "@/hooks/useColors";

/**
 * NowPlayingCard
 * ──────────────
 * Read-only view over the global player state from `useMeditation`.
 * Buttons only call existing playback functions — no audio is generated
 * here, no second audio instance is created, and no queue mutations
 * happen beyond the existing prev/next/loop helpers.
 */
export function NowPlayingCard() {
  const colors = useColors();
  const {
    currentTrack,
    nextTrack,
    isPlaying,
    isPaused,
    loopMode,
    pause,
    resume,
    nextTrack_action,
    previousTrack,
    toggleLoopMode,
    playMeditation,
    currentMeditationIndex,
    currentQueue,
    playbackPositionMs,
    playbackDurationMs,
  } = useMeditation();

  const progress = useMemo(() => {
    if (!playbackDurationMs || playbackDurationMs <= 0) return 0;
    const ratio = playbackPositionMs / playbackDurationMs;
    if (!isFinite(ratio)) return 0;
    return Math.max(0, Math.min(1, ratio));
  }, [playbackPositionMs, playbackDurationMs]);

  if (!currentTrack || currentMeditationIndex < 0) return null;

  const queuePos = currentQueue.indexOf(currentMeditationIndex);
  const positionLabel =
    currentQueue.length > 1 && queuePos >= 0
      ? `${currentTrack.category} · Track ${queuePos + 1} of ${currentQueue.length}`
      : currentTrack.category;

  const handlePlayPause = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (isPlaying && !isPaused) {
      pause();
    } else if (isPlaying && isPaused) {
      resume();
    } else if (currentMeditationIndex >= 0) {
      // Re-arm playback for the same track using the existing helper —
      // this never triggers ElevenLabs generation; it only resolves
      // already-cached audio (custom or bundled default).
      playMeditation(currentMeditationIndex);
    }
  };

  const loopActive = loopMode !== "off";
  const loopOne = loopMode === "one";
  const loopQueue = loopMode === "queue";

  const showingPaused = isPlaying && isPaused;

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: colors.highlightStrong,
          borderColor: colors.gold,
        },
      ]}
    >
      <LinearGradient
        colors={["rgba(212,175,55,0.18)", "rgba(212,175,55,0.04)"]}
        style={StyleSheet.absoluteFillObject}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
      />

      {/* Top row: status label + Now Playing pill */}
      <View style={styles.topRow}>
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
              styles.label,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            {showingPaused ? "Paused" : "Now Playing"}
          </Text>
        </View>
        <Text
          style={[
            styles.metaLabel,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          {positionLabel}
        </Text>
      </View>

      {/* Track title */}
      <Text
        numberOfLines={2}
        style={[
          styles.title,
          { color: colors.cream, fontFamily: "Inter_600SemiBold" },
        ]}
      >
        {currentTrack.title}
      </Text>

      {/* Scripture */}
      <Text
        style={[
          styles.scripture,
          { color: colors.gold, fontFamily: "Inter_400Regular" },
        ]}
      >
        {currentTrack.scripture}
      </Text>

      {/* Progress bar (display only) */}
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

      {/* Next-up line */}
      <View style={styles.nextRow}>
        <Feather
          name={nextTrack ? "skip-forward" : "check-circle"}
          size={12}
          color={colors.creamMuted}
        />
        <Text
          numberOfLines={1}
          style={[
            styles.nextText,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          {nextTrack
            ? `Next: ${nextTrack.title}`
            : loopQueue
              ? "Loops back to start"
              : "End of queue"}
        </Text>
      </View>

      {/* Controls */}
      <View style={styles.controls}>
        {/* Loop toggle */}
        <Pressable
          onPress={() => {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            toggleLoopMode();
          }}
          hitSlop={8}
          style={({ pressed }) => [
            styles.iconBtn,
            {
              backgroundColor: loopActive
                ? "rgba(212,175,55,0.20)"
                : "rgba(255,255,255,0.04)",
              borderColor: loopActive ? colors.gold : colors.border,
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
            <View
              style={[styles.loopBadge, { backgroundColor: colors.gold }]}
            >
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

        {/* Previous */}
        <Pressable
          onPress={() => {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            previousTrack();
          }}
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
          <Feather name="skip-back" size={18} color={colors.cream} />
        </Pressable>

        {/* Play / Pause */}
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
            size={22}
            color={colors.deepNavy}
          />
        </Pressable>

        {/* Next */}
        <Pressable
          onPress={() => {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            nextTrack_action();
          }}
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
          <Feather name="skip-forward" size={18} color={colors.cream} />
        </Pressable>

        {/* Spacer to balance the loop button on the left */}
        <View style={styles.iconBtnSpacer} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 18,
    marginBottom: 20,
    overflow: "hidden",
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 10,
  },
  labelGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  label: {
    fontSize: 11,
    letterSpacing: 1.4,
    textTransform: "uppercase",
  },
  metaLabel: {
    fontSize: 11,
    letterSpacing: 0.4,
  },
  title: {
    fontSize: 20,
    lineHeight: 26,
    marginBottom: 4,
  },
  scripture: {
    fontSize: 12,
    letterSpacing: 0.5,
    marginBottom: 14,
  },
  progressWrap: {
    marginBottom: 12,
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
  nextRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginBottom: 16,
  },
  nextText: {
    fontSize: 12,
    flex: 1,
  },
  controls: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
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
  iconBtnSpacer: {
    width: 42,
    height: 42,
  },
  playBtn: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 8,
    elevation: 6,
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
