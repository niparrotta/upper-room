import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import React from "react";
import {
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  CATEGORY_LABEL,
  MEDITATIONS,
  useMeditation,
} from "@/context/MeditationContext";
import { useFavorites } from "@/context/FavoritesContext";
import { useColors } from "@/hooks/useColors";

type Props = {
  visible: boolean;
  meditationIndex: number | null;
  onClose: () => void;
  /**
   * Called when the user taps "Add to Playlist". The parent should then
   * open `AddToPlaylistSheet` for this meditation. Hidden when omitted.
   */
  onAddToPlaylist?: (meditationId: string) => void;
};

/**
 * MeditationActionsMenu
 * ─────────────────────
 * Bottom-sheet action menu opened from the "more" affordance on a
 * meditation card. Adds a queue entry, loops just that track, or
 * shows a disabled "Save to Playlist" placeholder for the future.
 */
export function MeditationActionsMenu({
  visible,
  meditationIndex,
  onClose,
  onAddToPlaylist,
}: Props) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const {
    addToQueue,
    loopMeditation,
    startTimedFromHere,
    timedDurationMin,
  } = useMeditation();
  const { isFavorite, toggleFavorite } = useFavorites();

  const meditation =
    meditationIndex !== null && meditationIndex >= 0
      ? MEDITATIONS[meditationIndex]
      : null;
  const isCurrentFavorited = meditation ? isFavorite(meditation.id) : false;

  const handleAddToQueue = () => {
    if (meditationIndex === null) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    addToQueue(meditationIndex);
    onClose();
  };

  // Task #529 — heart toggle. Pure UI affordance: never consults
  // subscription tier or voice generation; persistence is local-only
  // through `services/favoritesService`.
  const handleToggleFavorite = () => {
    if (!meditation) return;
    Haptics.selectionAsync().catch(() => {});
    void toggleFavorite(meditation.id);
    onClose();
  };

  const handleLoopOne = () => {
    if (meditationIndex === null) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    loopMeditation(meditationIndex);
    onClose();
  };

  // Task #389 — start a timed shuffle pinned with this meditation
  // first, then auto-stop at the next track boundary after the
  // user's window elapses.
  const handleTimedFromHere = () => {
    if (meditationIndex === null) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    startTimedFromHere(meditationIndex);
    onClose();
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable
          onPress={() => {}}
          style={[
            styles.sheet,
            {
              backgroundColor: colors.midNavy,
              borderColor: "rgba(212,175,55,0.28)",
              paddingBottom: Platform.OS === "web" ? 16 : insets.bottom + 12,
            },
          ]}
        >
          <View style={styles.handleWrap}>
            <View
              style={[styles.handle, { backgroundColor: colors.creamMuted }]}
            />
          </View>

          {meditation ? (
            <View style={styles.header}>
              <Text
                style={[
                  styles.eyebrow,
                  { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {CATEGORY_LABEL[meditation.category].toUpperCase()}
              </Text>
              <Text
                numberOfLines={1}
                style={[
                  styles.title,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {meditation.title}
              </Text>
            </View>
          ) : null}

          <ActionRow
            icon={isCurrentFavorited ? "heart" : "heart"}
            iconFilled={isCurrentFavorited}
            label={isCurrentFavorited ? "Remove from Favorites" : "Add to Favorites"}
            onPress={handleToggleFavorite}
            colors={colors}
          />
          <ActionRow
            icon="plus-circle"
            label="Add to Queue"
            onPress={handleAddToQueue}
            colors={colors}
          />
          <ActionRow
            icon="clock"
            label={`Play ${timedDurationMin} minutes from here`}
            onPress={handleTimedFromHere}
            colors={colors}
          />
          <ActionRow
            icon="repeat"
            label="Loop this meditation"
            onPress={handleLoopOne}
            colors={colors}
          />
          {onAddToPlaylist && meditation ? (
            <ActionRow
              icon="plus"
              label="Add to Playlist"
              onPress={() => {
                Haptics.selectionAsync();
                onAddToPlaylist(meditation.id);
                onClose();
              }}
              colors={colors}
            />
          ) : null}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function ActionRow({
  icon,
  iconFilled,
  label,
  onPress,
  disabled,
  badge,
  colors,
}: {
  icon: keyof typeof Feather.glyphMap;
  /** When true, renders the gold-tinted accent for already-active actions (e.g. heart filled). */
  iconFilled?: boolean;
  label: string;
  onPress?: () => void;
  disabled?: boolean;
  badge?: string;
  colors: ReturnType<typeof useColors>;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.actionRow,
        {
          backgroundColor: pressed
            ? "rgba(212,175,55,0.10)"
            : "rgba(255,255,255,0.025)",
          borderColor: colors.border,
          opacity: disabled ? 0.5 : 1,
        },
      ]}
    >
      <View
        style={[
          styles.actionIcon,
          {
            backgroundColor: iconFilled
              ? "rgba(212,175,55,0.32)"
              : "rgba(212,175,55,0.14)",
            borderColor: iconFilled
              ? "rgba(212,175,55,0.55)"
              : "rgba(212,175,55,0.30)",
          },
        ]}
      >
        <Feather name={icon} size={16} color={colors.gold} />
      </View>
      <Text
        style={[
          styles.actionLabel,
          { color: colors.cream, fontFamily: "Inter_500Medium" },
        ]}
      >
        {label}
      </Text>
      {badge ? (
        <View
          style={[
            styles.badge,
            { backgroundColor: "rgba(255,255,255,0.06)" },
          ]}
        >
          <Text
            style={[
              styles.badgeText,
              { color: colors.creamMuted, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            {badge}
          </Text>
        </View>
      ) : null}
    </Pressable>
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
    gap: 8,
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
  header: {
    paddingHorizontal: 4,
    paddingBottom: 14,
    gap: 4,
  },
  eyebrow: {
    fontSize: 10,
    letterSpacing: 1.6,
    textTransform: "uppercase",
  },
  title: {
    fontSize: 17,
    lineHeight: 23,
    letterSpacing: -0.1,
  },
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderRadius: 14,
    borderWidth: 1,
  },
  actionIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  actionLabel: {
    flex: 1,
    fontSize: 14,
    lineHeight: 18,
  },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 10,
  },
  badgeText: {
    fontSize: 9,
    letterSpacing: 1,
    textTransform: "uppercase",
  },
});
