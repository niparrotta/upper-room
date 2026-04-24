import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import React, { useMemo } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";

import { useMeditation } from "@/context/MeditationContext";
import { useColors } from "@/hooks/useColors";
import { getMeditationArtwork } from "@/services/meditationArtwork";

/**
 * NowPlayingCard
 * ──────────────
 * Compact, premium "now playing" surface that lives at the top of the
 * Library tab. Read-only view over `useMeditation` — buttons only call
 * existing playback helpers, no audio is generated here, no second
 * audio instance is created.
 *
 * When no track is loaded, the same slot renders a soft placeholder
 * card with the copy "Choose a meditation to begin" so the layout
 * never collapses.
 */
export function NowPlayingCard() {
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
  } = useMeditation();

  const progress = useMemo(() => {
    if (!playbackDurationMs || playbackDurationMs <= 0) return 0;
    const ratio = playbackPositionMs / playbackDurationMs;
    if (!isFinite(ratio)) return 0;
    return Math.max(0, Math.min(1, ratio));
  }, [playbackPositionMs, playbackDurationMs]);

  // Placeholder: no track selected yet.
  if (!currentTrack || currentMeditationIndex < 0) {
    return (
      <View
        style={[
          styles.placeholderCard,
          {
            backgroundColor: "rgba(255,255,255,0.025)",
            borderColor: "rgba(212,175,55,0.18)",
          },
        ]}
      >
        <View
          style={[
            styles.placeholderIcon,
            {
              backgroundColor: "rgba(255,255,255,0.04)",
              borderColor: "rgba(212,175,55,0.22)",
            },
          ]}
        >
          <LinearGradient
            colors={["rgba(30,42,64,0.55)", "rgba(10,14,26,0.55)"]}
            style={StyleSheet.absoluteFillObject}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
          />
        </View>
        <View style={styles.placeholderText}>
          <Text
            style={[
              styles.placeholderEyebrow,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            NOW PLAYING
          </Text>
          <Text
            numberOfLines={1}
            style={[
              styles.placeholderTitle,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Press play to begin
          </Text>
          <Text
            style={[
              styles.placeholderHint,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Choose a meditation below to start
          </Text>
        </View>
      </View>
    );
  }

  const queuePos = currentQueue.indexOf(currentMeditationIndex);
  const positionLabel =
    currentQueue.length > 1 && queuePos >= 0
      ? `${currentTrack.category} · ${queuePos + 1} of ${currentQueue.length}`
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

  const showingPaused = isPlaying && isPaused;

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: "rgba(212,175,55,0.10)",
          borderColor: "rgba(212,175,55,0.40)",
        },
      ]}
    >
      <LinearGradient
        colors={["rgba(212,175,55,0.14)", "rgba(212,175,55,0.02)"]}
        style={StyleSheet.absoluteFillObject}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
      />

      {/* Top row: status label + category meta */}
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
          numberOfLines={1}
          style={[
            styles.metaLabel,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          {positionLabel}
        </Text>
      </View>

      {/* Artwork + text row.
          The square on the left renders the meditation's bundled
          artwork when its scripture book has one registered; otherwise
          the original soft navy gradient placeholder is used. */}
      <View style={styles.trackRow}>
        <View
          style={[
            styles.artwork,
            {
              backgroundColor: "rgba(255,255,255,0.04)",
              borderColor: "rgba(212,175,55,0.22)",
            },
          ]}
        >
          {(() => {
            const artwork = getMeditationArtwork(currentTrack.scripture);
            if (artwork) {
              return (
                <Image
                  source={artwork}
                  style={StyleSheet.absoluteFillObject}
                  resizeMode="cover"
                />
              );
            }
            return (
              <LinearGradient
                colors={["rgba(30,42,64,0.55)", "rgba(10,14,26,0.55)"]}
                style={StyleSheet.absoluteFillObject}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
              />
            );
          })()}
        </View>

        <View style={styles.trackText}>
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
            numberOfLines={1}
            style={[
              styles.scripture,
              { color: colors.gold, fontFamily: "Inter_400Regular" },
            ]}
          >
            {currentTrack.scripture}
          </Text>
        </View>
      </View>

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

      {/* Controls — loop indicator + play/pause only.
          Prev / Next and the "Next: …" hint were intentionally removed
          for a calmer, more premium look. The underlying helpers
          (previousTrack, nextTrack_action) remain in MeditationContext
          for other surfaces. */}
      <View style={styles.controls}>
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
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 20,
    borderWidth: 1,
    paddingHorizontal: 18,
    paddingTop: 16,
    paddingBottom: 16,
    marginBottom: 24,
    overflow: "hidden",
  },
  placeholderCard: {
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
    borderRadius: 20,
    borderWidth: 1,
    paddingHorizontal: 24,
    paddingVertical: 44,
    marginBottom: 24,
    minHeight: 168,
  },
  placeholderIcon: {
    width: 56,
    height: 56,
    borderRadius: 16,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  placeholderText: {
    alignItems: "center",
    gap: 8,
  },
  placeholderEyebrow: {
    fontSize: 10,
    letterSpacing: 1.6,
    textTransform: "uppercase",
    textAlign: "center",
  },
  placeholderTitle: {
    fontSize: 19,
    lineHeight: 25,
    textAlign: "center",
    letterSpacing: -0.1,
  },
  placeholderHint: {
    fontSize: 12,
    lineHeight: 17,
    letterSpacing: 0.2,
    textAlign: "center",
    marginTop: 2,
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    marginBottom: 10,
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
  label: {
    fontSize: 10,
    letterSpacing: 1.4,
    textTransform: "uppercase",
  },
  metaLabel: {
    fontSize: 11,
    letterSpacing: 0.4,
    flexShrink: 1,
    textAlign: "right",
  },
  trackRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    marginBottom: 14,
  },
  artwork: {
    width: 56,
    height: 56,
    borderRadius: 14,
    borderWidth: 1,
    overflow: "hidden",
  },
  trackText: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    fontSize: 19,
    lineHeight: 25,
    marginBottom: 4,
  },
  scripture: {
    fontSize: 12,
    letterSpacing: 0.5,
  },
  progressWrap: {
    marginBottom: 14,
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
    gap: 12,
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
  playBtn: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.18,
    shadowRadius: 6,
    elevation: 4,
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
