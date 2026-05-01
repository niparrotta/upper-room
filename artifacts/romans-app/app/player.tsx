import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Image,
  LayoutChangeEvent,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  CATEGORY_LABEL,
  TIMED_DURATION_OPTIONS_MIN,
  useMeditation,
} from "@/context/MeditationContext";
import { useColors } from "@/hooks/useColors";

/**
 * Full screen player route
 * ────────────────────────
 * Opens when the mini player row is tapped. Shows the active meditation
 * with full transport controls (previous, play/pause, next, loop).
 *
 * Reuses the same handler patterns as the (now removed) NowPlayingCard
 * hero variant so playback / queue / loop semantics stay identical.
 */
export default function PlayerScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();

  const {
    currentTrack,
    currentMeditationIndex,
    currentQueue,
    isPlaying,
    isPaused,
    loopMode,
    pause,
    resume,
    playMeditation,
    toggleLoopMode,
    nextTrack_action,
    previousTrack,
    playbackPositionMs,
    playbackDurationMs,
    timedDurationMin,
    setTimedDurationMin,
    timedRemainingMs,
  } = useMeditation();

  // Long-press on the loop pill opens the duration picker for "timed"
  // mode. Kept local to the player route so the rest of the app's loop
  // controls stay simple.
  const [showDurationPicker, setShowDurationPicker] = useState(false);

  const progress = useMemo(() => {
    if (!playbackDurationMs || playbackDurationMs <= 0) return 0;
    const ratio = playbackPositionMs / playbackDurationMs;
    if (!isFinite(ratio)) return 0;
    return Math.max(0, Math.min(1, ratio));
  }, [playbackPositionMs, playbackDurationMs]);

  // Read-along (Task #529) — split the meditation text into sentences
  // weighted by character length so a long sentence "occupies" more of
  // the audio timeline than a short one. The current line is whichever
  // sentence the playback ratio falls into; we auto-scroll to keep it
  // centered. Sentence boundaries are computed once per track so it's
  // safe to call on every position update.
  const readAlongLines = useMemo(() => {
    const raw = currentTrack?.text?.trim() ?? "";
    if (!raw) return [] as { text: string; start: number; end: number }[];
    // Split on sentence-final punctuation (. ! ?) followed by whitespace
    // OR a hard newline. Keep the trailing punctuation by using a
    // capturing lookbehind via a regex split.
    const parts = raw
      .split(/(?<=[.!?])\s+|\n+/g)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    const totalChars = parts.reduce((acc, s) => acc + s.length, 0);
    if (totalChars === 0) return [];
    let cursor = 0;
    return parts.map((text) => {
      const start = cursor / totalChars;
      cursor += text.length;
      const end = cursor / totalChars;
      return { text, start, end };
    });
  }, [currentTrack?.text]);

  const currentLineIndex = useMemo(() => {
    if (readAlongLines.length === 0) return -1;
    if (progress <= 0) return 0;
    if (progress >= 1) return readAlongLines.length - 1;
    const idx = readAlongLines.findIndex(
      (l) => progress >= l.start && progress < l.end,
    );
    return idx >= 0 ? idx : readAlongLines.length - 1;
  }, [progress, readAlongLines]);

  const readAlongScrollRef = useRef<ScrollView | null>(null);
  const lineOffsetsRef = useRef<number[]>([]);
  const readAlongHeightRef = useRef<number>(0);

  const handleLineLayout = (idx: number) => (e: LayoutChangeEvent) => {
    lineOffsetsRef.current[idx] = e.nativeEvent.layout.y;
  };

  const handleReadAlongLayout = (e: LayoutChangeEvent) => {
    readAlongHeightRef.current = e.nativeEvent.layout.height;
  };

  // Center the active sentence in the read-along scroll viewport. We
  // skip the animation when the user hasn't moved (currentLineIndex
  // unchanged) by tying the effect to that index. New tracks reset
  // both the offsets cache and the scroll position.
  useEffect(() => {
    lineOffsetsRef.current = [];
    readAlongScrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [currentTrack?.id]);

  useEffect(() => {
    if (currentLineIndex < 0) return;
    const offset = lineOffsetsRef.current[currentLineIndex];
    if (typeof offset !== "number") return;
    const viewport = readAlongHeightRef.current || 0;
    const target = Math.max(0, offset - viewport / 2 + 16);
    readAlongScrollRef.current?.scrollTo({ y: target, animated: true });
  }, [currentLineIndex]);

  const topPad = Platform.OS === "web" ? 24 : insets.top + 8;
  const botPad = Platform.OS === "web" ? 32 : insets.bottom + 24;

  const handleClose = () => {
    Haptics.selectionAsync().catch(() => {});
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/");
    }
  };

  // Empty state — no track loaded.
  if (!currentTrack || currentMeditationIndex < 0) {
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
        <View
          style={[
            styles.emptyWrap,
            { paddingTop: topPad, paddingBottom: botPad },
          ]}
        >
          <View style={styles.topRow}>
            <Pressable
              onPress={handleClose}
              hitSlop={12}
              style={({ pressed }) => [
                styles.iconBtn,
                {
                  backgroundColor: "rgba(255,255,255,0.05)",
                  borderColor: colors.border,
                  opacity: pressed ? 0.7 : 1,
                },
              ]}
            >
              <Feather name="chevron-down" size={22} color={colors.cream} />
            </Pressable>
          </View>
          <View style={styles.emptyBody}>
            <Feather name="headphones" size={36} color={colors.creamMuted} />
            <Text
              style={[
                styles.emptyTitle,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Nothing is playing
            </Text>
            <Text
              style={[
                styles.emptyHint,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              Pick a meditation from the Library to begin.
            </Text>
            <Pressable
              onPress={handleClose}
              style={({ pressed }) => [
                styles.emptyBtn,
                {
                  backgroundColor: colors.gold,
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              <Text
                style={[
                  styles.emptyBtnText,
                  { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Back to Library
              </Text>
            </Pressable>
          </View>
        </View>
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
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    if (isPlaying && !isPaused) {
      pause();
    } else if (isPlaying && isPaused) {
      resume();
    } else if (currentMeditationIndex >= 0) {
      playMeditation(currentMeditationIndex);
    }
  };

  const handlePrev = () => {
    Haptics.selectionAsync().catch(() => {});
    previousTrack();
  };

  const handleNext = () => {
    Haptics.selectionAsync().catch(() => {});
    nextTrack_action();
  };

  const handleLoop = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    toggleLoopMode();
  };

  const handleLoopLongPress = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    setShowDurationPicker(true);
  };

  const loopActive = loopMode !== "off";
  const loopOne = loopMode === "one";
  const loopTimed = loopMode === "timed";
  const showingPaused = isPlaying && isPaused;

  // Label / sub-label for the loop pill across all four modes. The
  // sub-label slot is only used in timed mode to surface the live
  // remaining countdown.
  const loopLabel =
    loopMode === "off"
      ? "Loop off"
      : loopMode === "one"
        ? "Loop one"
        : loopMode === "queue"
          ? "Loop queue"
          : `${timedDurationMin} min`;
  const loopSubLabel = loopTimed ? `${formatTime(timedRemainingMs)} left` : null;

  // "queue" and "timed" both wrap the queue, so prev/next at the
  // edges are still actionable (the engine handles the wrap).
  const wrapsQueue = loopMode === "queue" || loopMode === "timed";
  const hasPrev = queuePos > 0 || wrapsQueue;
  const hasNext =
    (queuePos >= 0 && queuePos < currentQueue.length - 1) || wrapsQueue;

  return (
    <View style={[styles.container, { backgroundColor: colors.deepNavy }]}>
      <Image
        source={require("@/assets/images/meditation_bg.png")}
        style={StyleSheet.absoluteFillObject}
        resizeMode="cover"
      />
      <LinearGradient
        colors={[
          "rgba(10,14,26,0.72)",
          "rgba(10,14,26,0.88)",
          "rgba(10,14,26,0.98)",
        ]}
        style={StyleSheet.absoluteFillObject}
      />

      <View
        style={[
          styles.body,
          { paddingTop: topPad, paddingBottom: botPad },
        ]}
      >
        {/* Top bar — close + status */}
        <View style={styles.topRow}>
          <Pressable
            onPress={handleClose}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel="Close player"
            style={({ pressed }) => [
              styles.iconBtn,
              {
                backgroundColor: "rgba(255,255,255,0.05)",
                borderColor: colors.border,
                opacity: pressed ? 0.7 : 1,
              },
            ]}
          >
            <Feather name="chevron-down" size={22} color={colors.cream} />
          </Pressable>
          <View style={styles.eyebrowGroup}>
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
          {/* Spacer to balance the close button visually */}
          <View style={styles.iconBtnPlaceholder} />
        </View>

        {/* Title block */}
        <View style={styles.titleBlock}>
          <Text
            numberOfLines={3}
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
                {CATEGORY_LABEL[currentTrack.category]}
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
        </View>

        {/* Read-along text panel (Task #529). Renders the meditation's
            scripted text as scrollable sentences and highlights whichever
            sentence the playback ratio falls into; auto-scrolls to keep
            the active sentence centered. Pointer events are enabled so
            the user can scroll back to re-read earlier passages — we
            never seek the audio from the text. */}
        {readAlongLines.length > 0 ? (
          <View style={styles.readAlongWrap} onLayout={handleReadAlongLayout}>
            <LinearGradient
              colors={[
                "rgba(10,14,26,0.95)",
                "rgba(10,14,26,0)",
              ]}
              style={[styles.readAlongFade, styles.readAlongFadeTop]}
              pointerEvents="none"
            />
            <ScrollView
              ref={readAlongScrollRef}
              style={styles.readAlongScroll}
              contentContainerStyle={styles.readAlongContent}
              showsVerticalScrollIndicator={false}
            >
              {readAlongLines.map((line, idx) => {
                const isActive = idx === currentLineIndex;
                const isPast = idx < currentLineIndex;
                return (
                  <Text
                    key={`${currentTrack.id}:${idx}`}
                    onLayout={handleLineLayout(idx)}
                    style={[
                      styles.readAlongLine,
                      {
                        color: isActive
                          ? colors.cream
                          : isPast
                            ? colors.creamMuted
                            : "rgba(244,239,225,0.45)",
                        fontFamily: isActive
                          ? "Inter_600SemiBold"
                          : "Inter_400Regular",
                      },
                    ]}
                  >
                    {line.text}
                  </Text>
                );
              })}
            </ScrollView>
            <LinearGradient
              colors={[
                "rgba(10,14,26,0)",
                "rgba(10,14,26,0.95)",
              ]}
              style={[styles.readAlongFade, styles.readAlongFadeBottom]}
              pointerEvents="none"
            />
          </View>
        ) : null}

        {/* Controls cluster */}
        <View style={styles.controlsBlock}>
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
            <View style={styles.timeRow}>
              <Text
                style={[
                  styles.timeText,
                  { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
                ]}
              >
                {formatTime(playbackPositionMs)}
              </Text>
              <Text
                style={[
                  styles.timeText,
                  { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
                ]}
              >
                {formatTime(playbackDurationMs)}
              </Text>
            </View>
          </View>

          <View style={styles.controls}>
            <Pressable
              onPress={handlePrev}
              disabled={!hasPrev}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="Previous track"
              style={({ pressed }) => [
                styles.iconBtnSmall,
                { opacity: !hasPrev ? 0.3 : pressed ? 0.7 : 1 },
              ]}
            >
              <Feather name="skip-back" size={24} color={colors.cream} />
            </Pressable>

            <Pressable
              onPress={handlePlayPause}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={
                isPlaying && !isPaused ? "Pause" : "Play"
              }
              style={({ pressed }) => [
                styles.playBtn,
                { backgroundColor: colors.gold, opacity: pressed ? 0.85 : 1 },
              ]}
            >
              <Feather
                name={isPlaying && !isPaused ? "pause" : "play"}
                size={32}
                color={colors.deepNavy}
              />
            </Pressable>

            <Pressable
              onPress={handleNext}
              disabled={!hasNext}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="Next track"
              style={({ pressed }) => [
                styles.iconBtnSmall,
                { opacity: !hasNext ? 0.3 : pressed ? 0.7 : 1 },
              ]}
            >
              <Feather name="skip-forward" size={24} color={colors.cream} />
            </Pressable>
          </View>

          <View style={styles.secondaryControls}>
            <Pressable
              onPress={handleLoop}
              onLongPress={handleLoopLongPress}
              delayLongPress={350}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={`Loop ${loopMode}. Long press to set duration.`}
              style={({ pressed }) => [
                styles.loopBtn,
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
                name={loopTimed ? "clock" : "repeat"}
                size={16}
                color={loopActive ? colors.gold : colors.creamMuted}
              />
              <Text
                style={[
                  styles.loopText,
                  {
                    color: loopActive ? colors.gold : colors.creamMuted,
                    fontFamily: "Inter_600SemiBold",
                  },
                ]}
              >
                {loopLabel}
              </Text>
              {loopOne && (
                <View style={[styles.loopBadge, { backgroundColor: colors.gold }]}>
                  <Text
                    style={[
                      styles.loopBadgeText,
                      {
                        color: colors.deepNavy,
                        fontFamily: "Inter_600SemiBold",
                      },
                    ]}
                  >
                    1
                  </Text>
                </View>
              )}
              {loopSubLabel && (
                <Text
                  style={[
                    styles.loopText,
                    {
                      color: colors.gold,
                      fontFamily: "Inter_400Regular",
                      opacity: 0.85,
                    },
                  ]}
                >
                  · {loopSubLabel}
                </Text>
              )}
            </Pressable>
          </View>
        </View>
      </View>

      <DurationPickerModal
        visible={showDurationPicker}
        currentMin={timedDurationMin}
        onSelect={(n) => {
          Haptics.selectionAsync().catch(() => {});
          setTimedDurationMin(n);
          setShowDurationPicker(false);
        }}
        onClose={() => setShowDurationPicker(false)}
      />
    </View>
  );
}

interface DurationPickerModalProps {
  visible: boolean;
  currentMin: number;
  onSelect: (n: number) => void;
  onClose: () => void;
}

/**
 * Bottom-sheet style picker for the timed-mode window length.
 * Reachable via long-press on the loop pill. Picking a value persists
 * it AND, if the user is mid-session, resets the countdown to the new
 * full window so the change is immediately visible.
 */
function DurationPickerModal({
  visible,
  currentMin,
  onSelect,
  onClose,
}: DurationPickerModalProps) {
  const colors = useColors();
  return (
    <Modal
      visible={visible}
      animationType="fade"
      transparent
      onRequestClose={onClose}
    >
      <Pressable style={styles.modalBackdrop} onPress={onClose}>
        <Pressable
          style={[
            styles.modalSheet,
            {
              backgroundColor: colors.deepNavy,
              borderColor: colors.border,
            },
          ]}
          onPress={(e) => e.stopPropagation()}
        >
          <Text
            style={[
              styles.modalTitle,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Just how many minutes?
          </Text>
          <Text
            style={[
              styles.modalHint,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Meditations will shuffle and stop after the time is up.
          </Text>
          <View style={styles.modalOptions}>
            {TIMED_DURATION_OPTIONS_MIN.map((n) => {
              const selected = n === currentMin;
              return (
                <Pressable
                  key={n}
                  onPress={() => onSelect(n)}
                  style={({ pressed }) => [
                    styles.modalOption,
                    {
                      backgroundColor: selected
                        ? "rgba(212,175,55,0.18)"
                        : "rgba(255,255,255,0.04)",
                      borderColor: selected
                        ? "rgba(212,175,55,0.55)"
                        : colors.border,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.modalOptionText,
                      {
                        color: selected ? colors.gold : colors.cream,
                        fontFamily: "Inter_600SemiBold",
                      },
                    ]}
                  >
                    {n} min
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function formatTime(ms: number) {
  if (!ms || ms <= 0 || !isFinite(ms)) return "0:00";
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  body: {
    flex: 1,
    paddingHorizontal: 24,
    justifyContent: "space-between",
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  iconBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  iconBtnPlaceholder: {
    width: 38,
    height: 38,
  },
  eyebrowGroup: {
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
  titleBlock: {
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 8,
  },
  title: {
    fontSize: 30,
    lineHeight: 38,
    letterSpacing: -0.5,
    textAlign: "center",
  },
  scripture: {
    fontSize: 14,
    lineHeight: 18,
    letterSpacing: 0.4,
    textAlign: "center",
  },
  chipRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginTop: 4,
  },
  categoryChip: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
  },
  categoryChipText: {
    fontSize: 10,
    letterSpacing: 1,
    textTransform: "uppercase",
  },
  queueLabel: {
    fontSize: 11,
    letterSpacing: 0.4,
  },
  readAlongWrap: {
    flex: 1,
    minHeight: 80,
    marginTop: 16,
    marginBottom: 8,
    position: "relative",
  },
  readAlongScroll: {
    flex: 1,
  },
  readAlongContent: {
    paddingVertical: 24,
    gap: 14,
  },
  readAlongLine: {
    fontSize: 17,
    lineHeight: 26,
    textAlign: "center",
  },
  readAlongFade: {
    position: "absolute",
    left: 0,
    right: 0,
    height: 24,
    zIndex: 1,
  },
  readAlongFadeTop: {
    top: 0,
  },
  readAlongFadeBottom: {
    bottom: 0,
  },
  controlsBlock: {
    gap: 24,
  },
  progressWrap: {
    width: "100%",
    gap: 8,
  },
  progressTrack: {
    height: 4,
    borderRadius: 2,
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    borderRadius: 2,
  },
  timeRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  timeText: {
    fontSize: 11,
    letterSpacing: 0.4,
  },
  controls: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 32,
  },
  iconBtnSmall: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
  },
  playBtn: {
    width: 76,
    height: 76,
    borderRadius: 38,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 12,
    elevation: 6,
  },
  secondaryControls: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
  loopBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 999,
    borderWidth: 1,
  },
  loopText: {
    fontSize: 12,
    letterSpacing: 0.4,
  },
  loopBadge: {
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
    marginLeft: 2,
  },
  loopBadgeText: {
    fontSize: 9,
    lineHeight: 12,
    letterSpacing: 0.2,
  },
  emptyWrap: {
    flex: 1,
    paddingHorizontal: 24,
  },
  emptyBody: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
  },
  emptyTitle: {
    fontSize: 20,
    lineHeight: 26,
    letterSpacing: -0.2,
    marginTop: 4,
  },
  emptyHint: {
    fontSize: 13,
    lineHeight: 18,
    textAlign: "center",
    paddingHorizontal: 24,
  },
  emptyBtn: {
    marginTop: 18,
    paddingHorizontal: 22,
    paddingVertical: 12,
    borderRadius: 12,
  },
  emptyBtnText: {
    fontSize: 14,
    letterSpacing: 0.2,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.55)",
    justifyContent: "flex-end",
  },
  modalSheet: {
    paddingHorizontal: 24,
    paddingTop: 24,
    paddingBottom: 36,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    gap: 8,
  },
  modalTitle: {
    fontSize: 18,
    lineHeight: 24,
    letterSpacing: -0.2,
  },
  modalHint: {
    fontSize: 13,
    lineHeight: 18,
    marginBottom: 8,
  },
  modalOptions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    marginTop: 8,
  },
  modalOption: {
    flexBasis: "47%",
    flexGrow: 1,
    paddingVertical: 14,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  modalOptionText: {
    fontSize: 15,
    letterSpacing: 0.2,
  },
});
