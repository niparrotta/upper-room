import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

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
 * Compact list row used in the mood playlist screen, the All Meditations
 * section, and inside user playlists. Title + scripture + short preview,
 * with Play (toggles play/pause for this single track), Add-to-Playlist,
 * and a More menu.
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

  return (
    <View
      style={[
        styles.row,
        {
          backgroundColor: isActive
            ? "rgba(212,175,55,0.10)"
            : colors.card,
          borderColor: isActive
            ? "rgba(212,175,55,0.45)"
            : "rgba(255,255,255,0.10)",
        },
      ]}
    >
      <Pressable
        onPress={handlePlay}
        hitSlop={6}
        style={({ pressed }) => [
          styles.playBtn,
          {
            backgroundColor: isActive
              ? colors.gold
              : "rgba(212,175,55,0.14)",
            borderColor: "rgba(212,175,55,0.45)",
            opacity: pressed ? 0.85 : 1,
          },
        ]}
      >
        <Feather
          name={isActive && !showingPaused ? "pause" : "play"}
          size={16}
          color={isActive ? colors.deepNavy : colors.gold}
        />
      </Pressable>

      <Pressable
        onPress={handlePlay}
        accessibilityRole="button"
        accessibilityLabel={`Play ${meditation.title}`}
        style={({ pressed }) => [
          styles.info,
          { opacity: pressed ? 0.7 : 1 },
        ]}
      >
        <Text
          numberOfLines={1}
          style={[
            styles.title,
            { color: colors.cream, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          {meditation.title}
        </Text>
        <Text
          numberOfLines={1}
          style={[
            styles.scripture,
            { color: colors.gold, fontFamily: "Inter_400Regular" },
          ]}
        >
          {meditation.scripture}
        </Text>
        <Text
          numberOfLines={1}
          style={[
            styles.preview,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          {meditation.text}
        </Text>
        <View style={styles.metaRow}>
          {showMoodBadge && (
            <View
              style={[
                styles.moodBadge,
                { backgroundColor: "rgba(212,175,55,0.14)" },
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
      </Pressable>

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
                backgroundColor: "rgba(212,175,55,0.14)",
                borderColor: "rgba(212,175,55,0.40)",
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Feather name="plus" size={12} color={colors.gold} />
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
        {reorder && (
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
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderRadius: 14,
    borderWidth: 1,
  },
  playBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  info: {
    flex: 1,
    gap: 2,
  },
  title: {
    fontSize: 14,
    lineHeight: 18,
    letterSpacing: -0.1,
  },
  scripture: {
    fontSize: 11,
    lineHeight: 14,
    letterSpacing: 0.2,
  },
  preview: {
    fontSize: 11,
    lineHeight: 15,
    marginTop: 2,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 6,
    flexWrap: "wrap",
  },
  moodBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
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
    paddingVertical: 3,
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
  },
  iconBtn: {
    width: 28,
    height: 28,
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
  addBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingVertical: 7,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: 1,
  },
  addBtnText: {
    fontSize: 11,
    letterSpacing: 0.2,
  },
});
