import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import React, { useEffect, useMemo, useRef } from "react";
import {
  Animated,
  Easing,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  MeditationCategory,
  useMeditation,
} from "@/context/MeditationContext";
import { useColors } from "@/hooks/useColors";

/**
 * Mini player height (excluding the thin progress bar pinned to its top
 * edge). Exported so screens can reserve matching bottom padding when a
 * track is loaded so the last row clears the mini player + tab bar.
 */
export const MINI_PLAYER_HEIGHT = 60;

const CATEGORY_GRADIENTS: Record<MeditationCategory, [string, string]> = {
  Identity: ["rgba(201, 169, 110, 0.55)", "rgba(98, 76, 42, 0.95)"],
  Peace: ["rgba(82, 117, 168, 0.65)", "rgba(28, 42, 78, 0.95)"],
  Anxiety: ["rgba(108, 152, 168, 0.65)", "rgba(34, 56, 76, 0.95)"],
  Healing: ["rgba(122, 102, 168, 0.65)", "rgba(38, 32, 68, 0.95)"],
};

// Polling cadence in MeditationContext for the playback position. We use the
// same value here to predict ~one frame of motion ahead so the progress bar
// glides smoothly between updates instead of stepping every poll tick.
const POLL_INTERVAL_MS = 250;

/**
 * Returns the approximate height of the bottom tab bar (including safe
 * area inset where applicable) so the mini player can be placed just
 * above it.
 */
export function useTabBarHeight() {
  const insets = useSafeAreaInsets();
  if (Platform.OS === "web") return 84;
  if (Platform.OS === "ios") return 49 + insets.bottom;
  return 56;
}

type Props = {
  /**
   * Vertical offset (in pixels) measured from the bottom of the screen
   * where the mini player should sit. Defaults to the standard tab bar
   * height for the current platform.
   */
  bottomOffset?: number;
};

/**
 * MiniPlayer
 * ──────────
 * Sticky strip rendered just above the bottom tab bar that surfaces the
 * currently playing meditation. Tapping the row (anywhere except the
 * play/pause button) opens the full screen player route. Renders nothing
 * when no track is loaded.
 *
 * Spotify-style polish:
 *   • Progress bar glides smoothly between context position polls instead
 *     of stepping each tick.
 *   • A gentle gold pulse halo sits behind the play button only while
 *     audio is actively playing — paused / stopped state is still.
 *   • Track changes cross-fade the artwork and text so swapping
 *     meditations doesn't flicker / blank-and-pop.
 *   • A subtle "Up next" hint surfaces when more than one item is queued.
 */
export function MiniPlayer({ bottomOffset }: Props) {
  const colors = useColors();
  const router = useRouter();
  const tabBarHeight = useTabBarHeight();
  const offset = bottomOffset ?? tabBarHeight;

  const {
    currentTrack,
    currentMeditationIndex,
    currentQueue,
    nextTrack,
    isPlaying,
    isPaused,
    pause,
    resume,
    playMeditation,
    stopPlayback,
    playbackPositionMs,
    playbackDurationMs,
  } = useMeditation();

  const trackId = currentTrack?.id ?? null;
  const isActivelyPlaying = isPlaying && !isPaused;

  // ── Smooth progress interpolation ──────────────────────────────────────
  // The context polls position every POLL_INTERVAL_MS. Instead of jumping
  // to the new value each tick, animate from the current displayed value
  // to a value slightly ahead of the latest poll so the bar drifts forward
  // by the time the next sample arrives. Snap immediately on pause /
  // track change so we never lie about position to the user.
  const progressAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!playbackDurationMs || playbackDurationMs <= 0) {
      progressAnim.stopAnimation();
      progressAnim.setValue(0);
      return;
    }
    const target = Math.max(
      0,
      Math.min(1, playbackPositionMs / playbackDurationMs),
    );
    if (isActivelyPlaying) {
      const predicted = Math.max(
        0,
        Math.min(1, (playbackPositionMs + POLL_INTERVAL_MS) / playbackDurationMs),
      );
      Animated.timing(progressAnim, {
        toValue: predicted,
        duration: POLL_INTERVAL_MS,
        easing: Easing.linear,
        useNativeDriver: false,
      }).start();
    } else {
      progressAnim.stopAnimation();
      progressAnim.setValue(target);
    }
  }, [
    playbackPositionMs,
    playbackDurationMs,
    isActivelyPlaying,
    progressAnim,
  ]);

  // Reset the bar instantly when the user moves to a different track so it
  // doesn't appear to "rewind" from the previous fill.
  useEffect(() => {
    progressAnim.stopAnimation();
    progressAnim.setValue(0);
  }, [trackId, progressAnim]);

  const progressWidth = progressAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ["0%", "100%"],
    extrapolate: "clamp",
  });

  // ── Alive pulse halo around the play button ────────────────────────────
  // Drives the opacity of a soft gold glow only while audio is actively
  // playing. Paused / stopped state is completely still.
  const pulseAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!isActivelyPlaying) {
      pulseAnim.stopAnimation();
      pulseAnim.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: 1,
          duration: 1400,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(pulseAnim, {
          toValue: 0,
          duration: 1400,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => {
      loop.stop();
    };
  }, [isActivelyPlaying, pulseAnim]);

  const haloOpacity = pulseAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.18, 0.55],
  });
  const haloScale = pulseAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 1.18],
  });

  // ── Track-change cross-fade ────────────────────────────────────────────
  // When the current track id changes we briefly dim the artwork + text
  // and bring them back up. This removes the visible "blank-then-pop"
  // when the queue advances or the user taps a new card.
  const fadeAnim = useRef(new Animated.Value(1)).current;
  const lastTrackIdRef = useRef<string | null>(trackId);

  useEffect(() => {
    if (trackId === lastTrackIdRef.current) return;
    lastTrackIdRef.current = trackId;
    if (!trackId) return;
    fadeAnim.setValue(0.25);
    Animated.timing(fadeAnim, {
      toValue: 1,
      duration: 260,
      easing: Easing.out(Easing.quad),
      useNativeDriver: true,
    }).start();
  }, [trackId, fadeAnim]);

  const showUpNextHint = useMemo(() => {
    return currentQueue.length > 1 && !!nextTrack;
  }, [currentQueue.length, nextTrack]);

  if (!currentTrack || currentMeditationIndex < 0) return null;

  const showingPaused = isPlaying && isPaused;

  const handleOpen = () => {
    Haptics.selectionAsync().catch(() => {});
    router.push("/player");
  };

  const handleClose = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    stopPlayback();
  };

  const handlePlayPause = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    if (isPlaying && !isPaused) {
      pause();
    } else if (isPlaying && isPaused) {
      resume();
    } else if (currentMeditationIndex >= 0) {
      playMeditation(currentMeditationIndex);
    }
  };

  const gradient = CATEGORY_GRADIENTS[currentTrack.category];

  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.wrapper,
        { bottom: offset + 6 },
      ]}
    >
      <Pressable
        onPress={handleOpen}
        accessibilityRole="button"
        accessibilityLabel={`Open player for ${currentTrack.title}`}
        accessibilityHint="Opens the full meditation player"
        style={({ pressed }) => [
          styles.card,
          {
            backgroundColor: "rgba(17, 23, 39, 0.97)",
            borderColor: isActivelyPlaying
              ? "rgba(212,176,113,0.55)"
              : "rgba(212,176,113,0.32)",
            shadowColor: isActivelyPlaying ? colors.gold : "#000",
            shadowOpacity: isActivelyPlaying ? 0.28 : 0.35,
            opacity: pressed ? 0.94 : 1,
            transform: [{ scale: pressed ? 0.995 : 1 }],
          },
        ]}
      >
        {/* Thin progress bar pinned to the top edge */}
        <View
          style={[
            styles.progressTrack,
            { backgroundColor: "rgba(255,255,255,0.10)" },
          ]}
        >
          <Animated.View
            style={[
              styles.progressFill,
              {
                backgroundColor: colors.gold,
                width: progressWidth,
              },
            ]}
          />
        </View>

        <View style={styles.row}>
          {/* Category-tinted cover (cross-fades on track change) */}
          <Animated.View
            style={[
              styles.cover,
              {
                borderColor: "rgba(212,176,113,0.35)",
                opacity: fadeAnim,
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
                styles.coverInitial,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              {currentTrack.category.slice(0, 1)}
            </Text>
          </Animated.View>

          {/* Title + scripture (cross-fades on track change) */}
          <Animated.View style={[styles.text, { opacity: fadeAnim }]}>
            <Text
              numberOfLines={1}
              style={[
                styles.title,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              {currentTrack.title}
            </Text>
            <View style={styles.subtitleRow}>
              <Text
                numberOfLines={1}
                style={[
                  styles.subtitle,
                  { color: colors.gold, fontFamily: "Inter_400Regular" },
                ]}
              >
                {currentTrack.scripture}
              </Text>
              {showUpNextHint ? (
                <View
                  style={styles.upNextChip}
                  accessibilityElementsHidden
                  importantForAccessibility="no"
                >
                  <Feather
                    name="skip-forward"
                    size={9}
                    color={colors.creamMuted}
                  />
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.upNextText,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_500Medium",
                      },
                    ]}
                  >
                    Up next
                  </Text>
                </View>
              ) : null}
            </View>
          </Animated.View>

          {/* Play/Pause with subtle "alive" pulse halo */}
          <View style={styles.playWrap}>
            <Animated.View
              pointerEvents="none"
              style={[
                styles.playHalo,
                {
                  backgroundColor: colors.gold,
                  opacity: haloOpacity,
                  transform: [{ scale: haloScale }],
                },
              ]}
            />
            <Pressable
              onPress={handlePlayPause}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={
                isPlaying && !isPaused ? "Pause" : "Play"
              }
              style={({ pressed }) => [
                styles.playBtn,
                {
                  backgroundColor: colors.gold,
                  opacity: pressed ? 0.85 : 1,
                  transform: [{ scale: pressed ? 0.95 : 1 }],
                },
              ]}
            >
              <Feather
                name={showingPaused || !isPlaying ? "play" : "pause"}
                size={18}
                color={colors.deepNavy}
              />
            </Pressable>
          </View>

          {/* Dismiss / close — stops playback and hides the mini-player */}
          <Pressable
            onPress={handleClose}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Close mini player"
            accessibilityHint="Stops playback and hides the mini player"
            style={({ pressed }) => [
              styles.closeBtn,
              {
                borderColor: "rgba(255,255,255,0.14)",
                opacity: pressed ? 0.6 : 1,
                transform: [{ scale: pressed ? 0.92 : 1 }],
              },
            ]}
          >
            <Feather name="x" size={14} color={colors.creamMuted} />
          </Pressable>
        </View>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    position: "absolute",
    left: 10,
    right: 10,
  },
  card: {
    height: MINI_PLAYER_HEIGHT,
    borderRadius: 16,
    borderWidth: 1,
    overflow: "hidden",
    shadowOffset: { width: 0, height: 6 },
    shadowRadius: 14,
    elevation: 10,
  },
  progressTrack: {
    height: 2,
    width: "100%",
  },
  progressFill: {
    height: "100%",
  },
  row: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 8,
    paddingRight: 10,
    gap: 10,
  },
  cover: {
    width: 42,
    height: 42,
    borderRadius: 10,
    borderWidth: 1,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  coverInitial: {
    fontSize: 18,
    lineHeight: 22,
    letterSpacing: -0.4,
    opacity: 0.9,
  },
  text: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    fontSize: 13,
    lineHeight: 17,
    letterSpacing: -0.1,
  },
  subtitleRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 1,
    gap: 8,
  },
  subtitle: {
    flexShrink: 1,
    fontSize: 11,
    lineHeight: 14,
    letterSpacing: 0.2,
  },
  upNextChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.06)",
  },
  upNextText: {
    fontSize: 9,
    lineHeight: 12,
    letterSpacing: 0.4,
  },
  playWrap: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  playHalo: {
    position: "absolute",
    width: 44,
    height: 44,
    borderRadius: 22,
  },
  playBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 6,
    elevation: 4,
  },
  closeBtn: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    marginLeft: 2,
  },
});
