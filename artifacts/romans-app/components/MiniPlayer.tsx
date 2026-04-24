import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import React, { useMemo } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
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
  Peace: ["rgba(82, 117, 168, 0.65)", "rgba(28, 42, 78, 0.95)"],
  Anxiety: ["rgba(108, 152, 168, 0.65)", "rgba(34, 56, 76, 0.95)"],
  Grief: ["rgba(122, 102, 168, 0.65)", "rgba(38, 32, 68, 0.95)"],
  Confidence: ["rgba(201, 169, 110, 0.55)", "rgba(98, 76, 42, 0.95)"],
};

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
 */
export function MiniPlayer({ bottomOffset }: Props) {
  const colors = useColors();
  const router = useRouter();
  const tabBarHeight = useTabBarHeight();
  const offset = bottomOffset ?? tabBarHeight;

  const {
    currentTrack,
    currentMeditationIndex,
    isPlaying,
    isPaused,
    pause,
    resume,
    playMeditation,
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

  const showingPaused = isPlaying && isPaused;

  const handleOpen = () => {
    Haptics.selectionAsync().catch(() => {});
    router.push("/player");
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
        style={({ pressed }) => [
          styles.card,
          {
            backgroundColor: "rgba(19, 25, 41, 0.96)",
            borderColor: "rgba(212,175,55,0.40)",
            opacity: pressed ? 0.92 : 1,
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

        <View style={styles.row}>
          {/* Category-tinted cover */}
          <View
            style={[
              styles.cover,
              { borderColor: "rgba(212,175,55,0.35)" },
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
          </View>

          {/* Title + scripture */}
          <View style={styles.text}>
            <Text
              numberOfLines={1}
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
                styles.subtitle,
                { color: colors.gold, fontFamily: "Inter_400Regular" },
              ]}
            >
              {currentTrack.scripture}
            </Text>
          </View>

          {/* Play/Pause */}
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
    borderRadius: 14,
    borderWidth: 1,
    overflow: "hidden",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.35,
    shadowRadius: 10,
    elevation: 8,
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
    paddingHorizontal: 8,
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
  subtitle: {
    fontSize: 11,
    lineHeight: 14,
    letterSpacing: 0.2,
    marginTop: 1,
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
});
