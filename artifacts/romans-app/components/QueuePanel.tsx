import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import React from "react";
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MEDITATIONS, useMeditation } from "@/context/MeditationContext";
import { useColors } from "@/hooks/useColors";

type Props = {
  visible: boolean;
  onClose: () => void;
};

/**
 * QueuePanel
 * ──────────
 * Bottom-sheet style modal that surfaces the existing playback queue
 * state from `useMeditation`. Pure read + thin actions over the
 * existing helpers — no new state, no new audio instances.
 */
export function QueuePanel({ visible, onClose }: Props) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const {
    currentMeditationIndex,
    currentQueue,
    nextTrack,
    loopMode,
    clearQueue,
    removeFromQueue,
  } = useMeditation();

  const currentTrack =
    currentMeditationIndex >= 0 ? MEDITATIONS[currentMeditationIndex] : null;
  const queuePos = currentQueue.indexOf(currentMeditationIndex);

  // Items after the currently playing one (just the tail). When looping
  // the entire queue, fall back to wrapping items so users can still see
  // what plays next once the queue cycles around.
  const upcoming = React.useMemo(() => {
    if (currentQueue.length === 0) return [];
    if (queuePos < 0) {
      return currentQueue.map((idx) => ({
        meditationIndex: idx,
        queuePos: currentQueue.indexOf(idx),
      }));
    }
    const tail = currentQueue
      .slice(queuePos + 1)
      .map((idx, i) => ({ meditationIndex: idx, queuePos: queuePos + 1 + i }));
    if (loopMode === "queue" && currentQueue.length > 1) {
      const head = currentQueue
        .slice(0, queuePos)
        .map((idx, i) => ({ meditationIndex: idx, queuePos: i }));
      return [...tail, ...head];
    }
    return tail;
  }, [currentQueue, queuePos, loopMode]);

  const upNext = nextTrack;

  const handleClear = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    clearQueue();
    onClose();
  };

  const handleRemove = (meditationIndex: number) => {
    Haptics.selectionAsync();
    removeFromQueue(meditationIndex);
  };

  const isEmpty = currentQueue.length === 0 && !currentTrack;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable
          // Stop propagation so taps inside the sheet don't dismiss it.
          onPress={() => {}}
          style={[
            styles.sheet,
            {
              backgroundColor: colors.midNavy,
              borderColor: "rgba(212,175,55,0.28)",
              paddingBottom: Platform.OS === "web" ? 24 : insets.bottom + 16,
            },
          ]}
        >
          <View style={styles.handleWrap}>
            <View
              style={[styles.handle, { backgroundColor: colors.creamMuted }]}
            />
          </View>

          <View style={styles.headerRow}>
            <View style={styles.headerText}>
              <Text
                style={[
                  styles.eyebrow,
                  { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                QUEUE
              </Text>
              <Text
                style={[
                  styles.title,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {isEmpty ? "Nothing queued" : "Up next"}
              </Text>
            </View>
            <Pressable
              onPress={onClose}
              hitSlop={10}
              style={({ pressed }) => [
                styles.closeBtn,
                {
                  backgroundColor: "rgba(255,255,255,0.05)",
                  borderColor: colors.border,
                  opacity: pressed ? 0.7 : 1,
                },
              ]}
            >
              <Feather name="x" size={16} color={colors.cream} />
            </Pressable>
          </View>

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator={false}
          >
            {/* Now Playing */}
            {currentTrack ? (
              <View style={styles.section}>
                <Text
                  style={[
                    styles.sectionLabel,
                    { color: colors.creamMuted, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  NOW PLAYING
                </Text>
                <View
                  style={[
                    styles.row,
                    {
                      backgroundColor: "rgba(212,175,55,0.10)",
                      borderColor: "rgba(212,175,55,0.40)",
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.rowIndicator,
                      { backgroundColor: colors.gold },
                    ]}
                  >
                    <Feather
                      name="volume-2"
                      size={12}
                      color={colors.deepNavy}
                    />
                  </View>
                  <View style={styles.rowText}>
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.rowTitle,
                        {
                          color: colors.cream,
                          fontFamily: "Inter_600SemiBold",
                        },
                      ]}
                    >
                      {currentTrack.title}
                    </Text>
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.rowMeta,
                        {
                          color: colors.gold,
                          fontFamily: "Inter_400Regular",
                        },
                      ]}
                    >
                      {currentTrack.category} · {currentTrack.scripture}
                    </Text>
                  </View>
                </View>
              </View>
            ) : null}

            {/* Up Next (single-track preview) */}
            {upNext ? (
              <View style={styles.section}>
                <Text
                  style={[
                    styles.sectionLabel,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_600SemiBold",
                    },
                  ]}
                >
                  UP NEXT
                </Text>
                <View
                  style={[
                    styles.row,
                    {
                      backgroundColor: "rgba(255,255,255,0.04)",
                      borderColor: colors.border,
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.rowIndicator,
                      {
                        backgroundColor: "rgba(212,175,55,0.18)",
                        borderColor: "rgba(212,175,55,0.40)",
                        borderWidth: 1,
                      },
                    ]}
                  >
                    <Feather
                      name="chevron-right"
                      size={12}
                      color={colors.gold}
                    />
                  </View>
                  <View style={styles.rowText}>
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.rowTitle,
                        {
                          color: colors.cream,
                          fontFamily: "Inter_600SemiBold",
                        },
                      ]}
                    >
                      {upNext.title}
                    </Text>
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.rowMeta,
                        {
                          color: colors.creamMuted,
                          fontFamily: "Inter_400Regular",
                        },
                      ]}
                    >
                      {upNext.category} · {upNext.scripture}
                    </Text>
                  </View>
                </View>
              </View>
            ) : null}

            {/* Remaining queue */}
            {upcoming.length > 1 ? (
              <View style={styles.section}>
                <Text
                  style={[
                    styles.sectionLabel,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_600SemiBold",
                    },
                  ]}
                >
                  THEN
                </Text>
                {upcoming.slice(1).map((item, i) => {
                  const meditation = MEDITATIONS[item.meditationIndex];
                  if (!meditation) return null;
                  return (
                    <View
                      key={`${meditation.id}-${i}`}
                      style={[
                        styles.row,
                        {
                          backgroundColor: "rgba(255,255,255,0.025)",
                          borderColor: colors.border,
                        },
                      ]}
                    >
                      <View
                        style={[
                          styles.rowIndicator,
                          {
                            backgroundColor: "rgba(255,255,255,0.04)",
                            borderColor: colors.border,
                            borderWidth: 1,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.rowNumber,
                            {
                              color: colors.creamMuted,
                              fontFamily: "Inter_500Medium",
                            },
                          ]}
                        >
                          {i + 2}
                        </Text>
                      </View>
                      <View style={styles.rowText}>
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.rowTitle,
                            {
                              color: colors.cream,
                              fontFamily: "Inter_500Medium",
                            },
                          ]}
                        >
                          {meditation.title}
                        </Text>
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.rowMeta,
                            {
                              color: colors.creamMuted,
                              fontFamily: "Inter_400Regular",
                            },
                          ]}
                        >
                          {meditation.category}
                        </Text>
                      </View>
                      <Pressable
                        onPress={() => handleRemove(item.meditationIndex)}
                        hitSlop={10}
                        style={({ pressed }) => [
                          styles.rowAction,
                          { opacity: pressed ? 0.5 : 1 },
                        ]}
                      >
                        <Feather
                          name="minus-circle"
                          size={16}
                          color={colors.creamMuted}
                        />
                      </Pressable>
                    </View>
                  );
                })}
              </View>
            ) : null}

            {isEmpty ? (
              <View style={styles.emptyState}>
                <Feather name="list" size={28} color={colors.creamMuted} />
                <Text
                  style={[
                    styles.emptyTitle,
                    { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  Your queue is empty
                </Text>
                <Text
                  style={[
                    styles.emptyHint,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_400Regular",
                    },
                  ]}
                >
                  Tap Play All, choose a mood, or add meditations from the
                  library.
                </Text>
              </View>
            ) : null}
          </ScrollView>

          {!isEmpty ? (
            <Pressable
              onPress={handleClear}
              style={({ pressed }) => [
                styles.clearBtn,
                {
                  backgroundColor: "rgba(192, 57, 43, 0.10)",
                  borderColor: "rgba(192, 57, 43, 0.45)",
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              <Feather name="trash-2" size={14} color={colors.destructive} />
              <Text
                style={[
                  styles.clearBtnText,
                  {
                    color: colors.destructive,
                    fontFamily: "Inter_600SemiBold",
                  },
                ]}
              >
                Clear queue
              </Text>
            </Pressable>
          ) : null}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.55)",
    justifyContent: "flex-end",
  },
  sheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    paddingHorizontal: 18,
    paddingTop: 8,
    maxHeight: "85%",
  },
  handleWrap: {
    alignItems: "center",
    paddingVertical: 8,
  },
  handle: {
    width: 38,
    height: 4,
    borderRadius: 2,
    opacity: 0.4,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 16,
    marginTop: 4,
  },
  headerText: {
    flex: 1,
    gap: 4,
  },
  eyebrow: {
    fontSize: 10,
    letterSpacing: 1.6,
    textTransform: "uppercase",
  },
  title: {
    fontSize: 20,
    lineHeight: 26,
    letterSpacing: -0.2,
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  scroll: {
    flexShrink: 1,
  },
  scrollContent: {
    paddingBottom: 8,
  },
  section: {
    marginBottom: 18,
    gap: 8,
  },
  sectionLabel: {
    fontSize: 10,
    letterSpacing: 1.4,
    textTransform: "uppercase",
    marginBottom: 2,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 6,
  },
  rowIndicator: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  rowNumber: {
    fontSize: 12,
  },
  rowText: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  rowTitle: {
    fontSize: 14,
    lineHeight: 19,
  },
  rowMeta: {
    fontSize: 11,
    letterSpacing: 0.3,
    lineHeight: 15,
  },
  rowAction: {
    padding: 4,
  },
  emptyState: {
    alignItems: "center",
    paddingVertical: 36,
    gap: 10,
  },
  emptyTitle: {
    fontSize: 16,
    marginTop: 4,
  },
  emptyHint: {
    fontSize: 13,
    lineHeight: 18,
    textAlign: "center",
    paddingHorizontal: 24,
  },
  clearBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1,
    marginTop: 8,
  },
  clearBtnText: {
    fontSize: 13,
    letterSpacing: 0.3,
  },
});
