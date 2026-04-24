import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import React from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";

import {
  CATEGORY_LABEL,
  Meditation,
  useMeditation,
} from "@/context/MeditationContext";
import { useColors } from "@/hooks/useColors";

type ReorderProps = {
  isFirst: boolean;
  isLast: boolean;
  onMoveUp: () => void;
  onMoveDown: () => void;
  /**
   * Long-press handler bound to a dedicated drag handle. When provided,
   * the handle becomes the primary reorder affordance — long-press it and
   * drag to a new position. Wired up by the user-playlist screen via
   * react-native-draggable-flatlist's `drag()` callback.
   */
  onDragStart?: () => void;
  /**
   * True while THIS row is the one being dragged. Used to dim the row
   * behind the floating drag overlay so it reads as "being moved".
   */
  isDragging?: boolean;
};

type Props = {
  meditation: Meditation;
  /** Show the mood category badge inline (default: true). */
  showMoodBadge?: boolean;
  /** Open the Add-to-Playlist sheet for this meditation. */
  onAddToPlaylist?: (meditationId: string) => void;
  /** Open the More menu for this meditation. */
  onMore?: (meditationId: string) => void;
  /**
   * When provided, render up/down reorder controls on the right edge of
   * the row. Used inside user-built playlists to let people resequence
   * their meditations.
   */
  reorder?: ReorderProps;
  /**
   * When provided, render a remove (minus) affordance on the right edge
   * of the row. Used inside user-built playlists.
   */
  onRemove?: (meditationId: string) => void;
};

/**
 * MeditationRow
 * ─────────────
 * Compact, audio-first list row used in the All Meditations list, the
 * mood playlist screen, and inside user playlists. Shows Title +
 * Scripture + Emotion tag only — no body preview. The whole row is a
 * single press surface that toggles play/pause for the track; the Add
 * and More buttons stop the propagation so they keep their own action.
 */
export function MeditationRow({
  meditation,
  showMoodBadge = true,
  onAddToPlaylist,
  onMore,
  reorder,
  onRemove,
}: Props) {
  const colors = useColors();
  const {
    currentMeditationIndex,
    isPlaying,
    isPaused,
    playMeditation,
    pause,
    resume,
    voiceForMeditation,
    meditations,
  } = useMeditation();

  const myIndex = meditations.findIndex((m) => m.id === meditation.id);
  const isActive =
    myIndex >= 0 && currentMeditationIndex === myIndex && isPlaying;
  const showingPaused = isActive && isPaused;
  const voice = voiceForMeditation(meditation.id);

  const handlePlay = () => {
    if (myIndex < 0) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (isActive && !isPaused) {
      pause();
    } else if (isActive && isPaused) {
      resume();
    } else {
      playMeditation(myIndex);
    }
  };

  const handleAdd = () => {
    if (!onAddToPlaylist) return;
    Haptics.selectionAsync();
    onAddToPlaylist(meditation.id);
  };

  const handleMore = () => {
    if (!onMore) return;
    Haptics.selectionAsync();
    onMore(meditation.id);
  };

  const handleRemove = () => {
    if (!onRemove) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    onRemove(meditation.id);
  };

  const handleMoveUp = () => {
    if (!reorder || reorder.isFirst) return;
    Haptics.selectionAsync();
    reorder.onMoveUp();
  };

  const handleMoveDown = () => {
    if (!reorder || reorder.isLast) return;
    Haptics.selectionAsync();
    reorder.onMoveDown();
  };

  const handleDragStart = () => {
    if (!reorder?.onDragStart) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    reorder.onDragStart();
  };

  const isBeingDragged = reorder?.isDragging === true;

  const playIconName = isActive && !showingPaused ? "pause" : "play";
  const accessibilityHint =
    isActive && !showingPaused
      ? `Pause ${meditation.title}`
      : `Play ${meditation.title}`;

  // Screen-reader-friendly reorder. Drag gestures are unusable for assistive
  // tech, so when reorder is enabled we expose "Move up" / "Move down" as
  // accessibility actions on the row itself. The chevron buttons are hidden
  // visually now that the drag handle is the primary affordance.
  const accessibilityActions = reorder
    ? [
        ...(reorder.isFirst
          ? []
          : [{ name: "moveUp" as const, label: "Move up" }]),
        ...(reorder.isLast
          ? []
          : [{ name: "moveDown" as const, label: "Move down" }]),
      ]
    : undefined;

  return (
    <Pressable
      onPress={handlePlay}
      accessibilityLabel={accessibilityHint}
      accessibilityHint="Tap to play or pause this meditation"
      accessibilityActions={accessibilityActions}
      onAccessibilityAction={
        reorder
          ? (event) => {
              if (event.nativeEvent.actionName === "moveUp") {
                reorder.onMoveUp();
              } else if (event.nativeEvent.actionName === "moveDown") {
                reorder.onMoveDown();
              }
            }
          : undefined
      }
      style={({ pressed }) => [
        styles.row,
        {
          backgroundColor: isActive
            ? "rgba(212,175,55,0.10)"
            : colors.card,
          borderColor: isActive
            ? "rgba(212,175,55,0.55)"
            : "rgba(255,255,255,0.14)",
          opacity: isBeingDragged ? 0.4 : pressed ? 0.92 : 1,
        },
      ]}
    >
      {/* Left: circular play / pause indicator. The whole row is the
          press target, so this is a visual badge only — no nested
          button needed. */}
      <View
        style={[
          styles.playBtn,
          {
            backgroundColor: isActive
              ? colors.gold
              : "rgba(212,175,55,0.14)",
            borderColor: isActive
              ? "rgba(212,175,55,0.85)"
              : "rgba(212,175,55,0.45)",
          },
          isActive && styles.playBtnActiveGlow,
        ]}
      >
        <Feather
          name={playIconName}
          size={16}
          color={isActive ? colors.deepNavy : colors.gold}
        />
      </View>

      {/* Middle: title + scripture + emotion pill, vertically centered.
          pointerEvents:"none" so taps fall through to the row press. */}
      <View style={[styles.info, styles.infoNoPointer]}>
        <Text
          numberOfLines={1}
          style={[
            styles.title,
            { color: colors.cream, fontFamily: "Inter_700Bold" },
          ]}
        >
          {meditation.title}
        </Text>
        <Text
          numberOfLines={1}
          style={[
            styles.scripture,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          {meditation.scripture}
        </Text>
        <View style={styles.metaRow}>
          {showMoodBadge && (
            <View
              style={[
                styles.moodBadge,
                { backgroundColor: "rgba(212,175,55,0.10)" },
              ]}
            >
              <Text
                style={[
                  styles.moodBadgeText,
                  { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {CATEGORY_LABEL[meditation.category]}
              </Text>
            </View>
          )}
          {voice === "custom" && (
            <View style={styles.voiceTag}>
              <Feather name="mic" size={9} color={colors.gold} />
              <Text
                style={[
                  styles.voiceTagText,
                  { color: colors.gold, fontFamily: "Inter_500Medium" },
                ]}
              >
                Your voice
              </Text>
            </View>
          )}
        </View>
      </View>

      {/* Right: actions. Aligned to the title line so the Add button
          reads as a title-level action rather than centered between
          scripture and tag. */}
      <View style={styles.actions}>
        {onAddToPlaylist && (
          <Pressable
            onPress={handleAdd}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={`Add ${meditation.title} to a playlist`}
            style={({ pressed }) => [
              styles.addBtn,
              {
                backgroundColor: "rgba(212,175,55,0.12)",
                borderColor: "rgba(212,175,55,0.40)",
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Feather name="plus" size={11} color={colors.gold} />
            <Text
              style={[
                styles.addBtnText,
                { color: colors.gold, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Add
            </Text>
          </Pressable>
        )}
        {reorder?.onDragStart && (
          <Pressable
            onLongPress={handleDragStart}
            // Tapping (without holding) the handle nudges the row down by
            // one slot — a no-gesture fallback for web/mouse users where
            // long-press-and-drag is finicky. Tapping the top item nudges
            // it up instead so both ends of the list stay reachable.
            onPress={() => {
              if (reorder.isLast) {
                handleMoveUp();
              } else {
                handleMoveDown();
              }
            }}
            delayLongPress={180}
            hitSlop={6}
            accessibilityRole="adjustable"
            accessibilityLabel={`Reorder ${meditation.title}`}
            accessibilityHint="Long-press and drag to a new position, or tap to nudge."
            style={({ pressed }) => [
              styles.dragHandle,
              {
                opacity: pressed || isBeingDragged ? 0.55 : 1,
                backgroundColor: isBeingDragged
                  ? "rgba(212,175,55,0.18)"
                  : "transparent",
              },
            ]}
          >
            <Feather name="menu" size={18} color={colors.creamMuted} />
          </Pressable>
        )}
        {reorder && !reorder.onDragStart && (
          <View style={styles.reorderCol}>
            <Pressable
              onPress={handleMoveUp}
              disabled={reorder.isFirst}
              hitSlop={4}
              accessibilityRole="button"
              accessibilityLabel={`Move ${meditation.title} up`}
              style={({ pressed }) => [
                styles.reorderBtn,
                {
                  opacity: reorder.isFirst ? 0.25 : pressed ? 0.5 : 1,
                },
              ]}
            >
              <Feather
                name="chevron-up"
                size={16}
                color={colors.creamMuted}
              />
            </Pressable>
            <Pressable
              onPress={handleMoveDown}
              disabled={reorder.isLast}
              hitSlop={4}
              accessibilityRole="button"
              accessibilityLabel={`Move ${meditation.title} down`}
              style={({ pressed }) => [
                styles.reorderBtn,
                {
                  opacity: reorder.isLast ? 0.25 : pressed ? 0.5 : 1,
                },
              ]}
            >
              <Feather
                name="chevron-down"
                size={16}
                color={colors.creamMuted}
              />
            </Pressable>
          </View>
        )}
        {onRemove && (
          <Pressable
            onPress={handleRemove}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={`Remove ${meditation.title} from playlist`}
            style={({ pressed }) => [
              styles.iconBtn,
              { opacity: pressed ? 0.5 : 1 },
            ]}
          >
            <Feather
              name="minus-circle"
              size={20}
              color={colors.creamMuted}
            />
          </Pressable>
        )}
        {onMore && (
          <Pressable
            onPress={handleMore}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={`More options for ${meditation.title}`}
            style={({ pressed }) => [
              styles.iconBtn,
              { opacity: pressed ? 0.5 : 1 },
            ]}
          >
            <Feather
              name="more-horizontal"
              size={20}
              color={colors.creamMuted}
            />
          </Pressable>
        )}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    paddingVertical: 9,
    paddingHorizontal: 12,
    borderRadius: 14,
    borderWidth: 1,
    minHeight: 68,
  },
  playBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "center",
  },
  playBtnActiveGlow: Platform.select({
    ios: {
      shadowColor: "#D4AF37",
      shadowOpacity: 0.55,
      shadowRadius: 8,
      shadowOffset: { width: 0, height: 0 },
    },
    android: {
      elevation: 4,
    },
    default: {},
  }) as object,
  info: {
    flex: 1,
    gap: 3,
    alignSelf: "center",
  },
  infoNoPointer: {
    pointerEvents: "none",
  },
  title: {
    fontSize: 15,
    lineHeight: 19,
    letterSpacing: -0.1,
  },
  scripture: {
    fontSize: 11,
    lineHeight: 14,
    letterSpacing: 0.2,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 3,
    flexWrap: "wrap",
  },
  moodBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
  },
  moodBadgeText: {
    fontSize: 9,
    letterSpacing: 1,
    textTransform: "uppercase",
  },
  voiceTag: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: "rgba(212,175,55,0.10)",
  },
  voiceTagText: {
    fontSize: 9,
    letterSpacing: 0.5,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: 1,
  },
  iconBtn: {
    width: 26,
    height: 26,
    alignItems: "center",
    justifyContent: "center",
  },
  reorderCol: {
    alignItems: "center",
    justifyContent: "center",
  },
  reorderBtn: {
    width: 24,
    height: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  dragHandle: {
    width: 32,
    height: 36,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  addBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
    paddingVertical: 5,
    paddingHorizontal: 8,
    borderRadius: 8,
    borderWidth: 1,
  },
  addBtnText: {
    fontSize: 10,
    letterSpacing: 0.2,
  },
});
