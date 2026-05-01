import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import React, { useEffect, useRef } from "react";
import {
  Animated,
  Easing,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { MOOD_TILE_GRADIENTS } from "@/constants/moods";
import { useAuth } from "@/context/AuthContext";
import {
  Meditation,
  MeditationCategory,
  useMeditation,
} from "@/context/MeditationContext";
import { useColors } from "@/hooks/useColors";
import { isMeditationLockedForUser } from "@/services/meditationAccess";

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
  /**
   * Kept for API compatibility — the mood badge is no longer rendered
   * inline on the card (the artwork tile now carries mood identity), but
   * callers continue to pass this prop and we honor the signature so the
   * API doesn't shift under them.
   */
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
  /**
   * Called when a locked premium meditation row is tapped by a non-
   * premium user. The parent should open the upgrade-prompt sheet.
   * When omitted, locked rows still render in the dimmed/locked style
   * and tap is a no-op — but every screen that renders meditation rows
   * is expected to wire this up so free users always get the prompt.
   */
  onLocked?: (meditationId: string) => void;
  /**
   * Compact display variant — opt-in by the All Meditations grouped
   * sections so dense category lists feel lighter. Reduces vertical
   * padding, tightens title/scripture spacing, slightly shrinks the
   * artwork, title, scripture and primary play button, and replaces the
   * always-visible "+" add-to-playlist control with a single "more"
   * affordance (3-dot) that opens the same sheets via `onMore`. All
   * other usages (playlist detail, mood detail, queue, reorder) keep
   * the original size by leaving this off.
   */
  compact?: boolean;
  /**
   * How tapping the row should start playback when the row is not
   * already the active track.
   *
   * - `"single"` (default) — plays just this meditation, mirroring the
   *   existing single-track behavior. Used by playlist / mood detail
   *   screens where the user has already selected a specific list and
   *   tapping a track in it shouldn't bleed into the rest of the
   *   library.
   * - `"library"` — starts a queue containing every meditation the
   *   current user can play, with this one pinned first, so
   *   advancing/looping walks through the full catalogue. Used by the
   *   Library tab's "All Meditations" list (task-437).
   */
  playSource?: "single" | "library";
};

// Subtle Feather symbol layered on top of each mood gradient tile.
const MOOD_TILE_ICON: Record<
  MeditationCategory,
  React.ComponentProps<typeof Feather>["name"]
> = {
  Identity: "sun",
  Peace: "feather",
  Anxiety: "wind",
  Healing: "heart",
};

// Three-bar equalizer used as the "now playing" indicator next to an
// active row's title. Stops cleanly on unmount.
function NowPlayingBars({ color }: { color: string }) {
  const a = useRef(new Animated.Value(0.45)).current;
  const b = useRef(new Animated.Value(0.95)).current;
  const c = useRef(new Animated.Value(0.65)).current;

  useEffect(() => {
    const make = (val: Animated.Value, dur: number, delay: number) =>
      Animated.loop(
        Animated.sequence([
          Animated.timing(val, {
            toValue: 1,
            duration: dur,
            delay,
            useNativeDriver: false,
            easing: Easing.inOut(Easing.ease),
          }),
          Animated.timing(val, {
            toValue: 0.3,
            duration: dur,
            useNativeDriver: false,
            easing: Easing.inOut(Easing.ease),
          }),
        ]),
      );
    const anims = [make(a, 420, 0), make(b, 540, 120), make(c, 380, 60)];
    anims.forEach((x) => x.start());
    return () => anims.forEach((x) => x.stop());
  }, [a, b, c]);

  const bar = (val: Animated.Value, key: string) => (
    <Animated.View
      key={key}
      style={{
        width: 2.5,
        marginHorizontal: 1,
        backgroundColor: color,
        borderRadius: 1,
        height: val.interpolate({ inputRange: [0, 1], outputRange: [3, 12] }),
      }}
    />
  );

  return (
    <View style={styles.nowPlayingBars}>
      {bar(a, "a")}
      {bar(b, "b")}
      {bar(c, "c")}
    </View>
  );
}

/**
 * MeditationRow — premium audio-track card used in the Library and
 * playlist screens. The whole card is one tappable surface that toggles
 * play/pause; the right-edge play icon is a visual primary-action
 * affordance. Secondary controls (Add, drag handle, reorder, remove,
 * more) sit quietly to the left and keep their own actions via nested
 * Pressables.
 */
export function MeditationRow({
  meditation,
  // showMoodBadge is intentionally accepted but unused — kept for caller
  // API stability now that mood identity is carried by the artwork tile.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  showMoodBadge: _showMoodBadge = true,
  onAddToPlaylist,
  onMore,
  reorder,
  onRemove,
  onLocked,
  compact = false,
  playSource = "single",
}: Props) {
  const colors = useColors();
  const { user } = useAuth();
  const {
    currentMeditationIndex,
    isPlaying,
    isPaused,
    playMeditation,
    playMeditationFromLibrary,
    pause,
    resume,
    meditations,
  } = useMeditation();

  // Locked rows (premium meditations for non-premium users) are
  // visible-but-non-playable — tap opens the upgrade prompt instead of
  // starting playback. Active-state visuals are suppressed so the row
  // never reads as "now playing" when it can't actually be queued.
  const isLocked = isMeditationLockedForUser(meditation, user);

  const myIndex = meditations.findIndex((m) => m.id === meditation.id);
  const isActive =
    !isLocked &&
    myIndex >= 0 &&
    currentMeditationIndex === myIndex &&
    isPlaying;
  const showingPaused = isActive && isPaused;

  const handlePlay = () => {
    if (isLocked) {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      onLocked?.(meditation.id);
      return;
    }
    if (myIndex < 0) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (isActive && !isPaused) {
      pause();
    } else if (isActive && isPaused) {
      resume();
    } else if (playSource === "library") {
      // Task-437 — Library tab row tap. Builds the full playable
      // catalogue queue with this meditation pinned first, in queue-
      // loop mode, so playback walks through the whole library and
      // looping cycles through the entire set instead of repeating
      // just one track.
      playMeditationFromLibrary(myIndex);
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

  // Long-press in compact mode opens the more-sheet. On some platforms
  // (notably react-native-web) Pressable can fire `onPress` after
  // `onLongPress`, which would toggle playback right after the user
  // already saw the menu. We flip this ref true on long-press and
  // ignore the next `onPress` so long-press cleanly replaces tap.
  const longPressFiredRef = useRef(false);

  const playIconName = isActive && !showingPaused ? "pause" : "play";
  const accessibilityHint = isLocked
    ? `${meditation.title}. Premium meditation, tap to upgrade.`
    : isActive && !showingPaused
    ? `Pause ${meditation.title}`
    : `Play ${meditation.title}`;

  // Locked rows are dimmed visually so the contrast with playable rows
  // is unmistakable, and the artwork / text fade together as a unit.
  const lockedDimOpacity = 0.5;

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

  // In compact mode, long-pressing the row opens the "more" menu so the
  // 3-dot affordance has a gestural twin (matches the spec's
  // "3-dot menu and/or long-press" phrasing). No-op when compact is off
  // so playlist/queue rows keep their existing behavior.
  const handleRowLongPress =
    compact && onMore
      ? () => {
          longPressFiredRef.current = true;
          Haptics.selectionAsync();
          onMore(meditation.id);
        }
      : undefined;

  // Wraps the play handler so a long-press that opened the more-sheet
  // doesn't also fire a tap (and toggle playback / show the upgrade
  // prompt) when the press is released. The flag is consumed on the
  // first call and reset for the next gesture.
  const handleRowPress = () => {
    if (longPressFiredRef.current) {
      longPressFiredRef.current = false;
      return;
    }
    handlePlay();
  };

  return (
    <Pressable
      onPress={handleRowPress}
      onLongPress={handleRowLongPress}
      onPressOut={() => {
        // Safety net: clear the flag a tick after press release so a
        // stale "true" can't suppress the next legitimate tap.
        setTimeout(() => {
          longPressFiredRef.current = false;
        }, 0);
      }}
      accessibilityLabel={accessibilityHint}
      accessibilityHint={
        isLocked
          ? "Tap to see upgrade options"
          : "Tap to play or pause this meditation"
      }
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
        compact && styles.rowCompact,
        compact
          ? {
              // Spotify-style track row: no card chrome, no border, just
              // a transparent surface that picks up a soft gold tint when
              // active. Keeps the list reading as one continuous column.
              backgroundColor: isActive
                ? "rgba(212,176,113,0.08)"
                : "transparent",
              borderColor: "transparent",
              opacity: isBeingDragged ? 0.4 : pressed ? 0.7 : 1,
            }
          : {
              backgroundColor: isActive
                ? "rgba(212,176,113,0.09)"
                : colors.card,
              borderColor: isActive
                ? "rgba(212,176,113,0.50)"
                : "rgba(255,255,255,0.10)",
              opacity: isBeingDragged ? 0.4 : pressed ? 0.94 : 1,
            },
        isActive && !compact && styles.rowActiveGlow,
      ]}
    >
      {/* Left: mood-gradient artwork tile — visual anchor that carries
          mood identity in place of the old inline badge. Dimmed on
          locked rows so the whole left edge reads as "gated". */}
      <View
        style={[
          styles.artworkWrap,
          compact && styles.artworkWrapCompact,
          isLocked && { opacity: lockedDimOpacity },
        ]}
      >
        <LinearGradient
          colors={MOOD_TILE_GRADIENTS[meditation.category]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.artwork}
        >
          <Feather
            name={MOOD_TILE_ICON[meditation.category]}
            size={compact ? 20 : 22}
            color="rgba(245,230,211,0.65)"
          />
        </LinearGradient>
      </View>

      {/* Middle: title + scripture only. pointerEvents:"none" lets taps
          fall through to the row press. */}
      <View
        style={[
          styles.info,
          styles.infoNoPointer,
          compact && styles.infoCompact,
          isLocked && { opacity: lockedDimOpacity },
        ]}
      >
        <View style={styles.titleRow}>
          <Text
            numberOfLines={1}
            style={[
              styles.title,
              compact && styles.titleCompact,
              { color: colors.cream, fontFamily: "Inter_700Bold" },
            ]}
          >
            {meditation.title}
          </Text>
          {/* Locked rows carry a small "PREMIUM" pill next to the title so
              the gating reason is unmistakable — the lock icon on the
              right-edge play affordance alone is too subtle for first-time
              free users (see task-216). */}
          {isLocked && (
            <View
              style={[
                styles.premiumPill,
                {
                  backgroundColor: "rgba(212,176,113,0.18)",
                  borderColor: "rgba(212,176,113,0.55)",
                },
              ]}
            >
              <Text
                style={[
                  styles.premiumPillText,
                  { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Premium
              </Text>
            </View>
          )}
          {isActive && !showingPaused && (
            <NowPlayingBars color={colors.gold} />
          )}
          {isActive && showingPaused && (
            <View
              style={[styles.pausedDot, { backgroundColor: colors.gold }]}
            />
          )}
        </View>
        <Text
          numberOfLines={1}
          style={[
            styles.scripture,
            compact && styles.scriptureCompact,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          {meditation.scripture}
        </Text>
      </View>

      {/* Right: secondary controls (visually quiet) followed by the
          dominant play / pause affordance on the outer edge. The
          Add-to-Playlist button is hidden on locked rows since the
          meditation can't enter any queue or playlist anyway. */}
      <View style={styles.actions}>
        {/* Compact rows hide the always-visible "+" and reach
            add-to-playlist via the "more" menu instead, so the row's
            primary affordances stay tap-to-play and the play button.
            Locked rows also hide the "+" since the meditation can't
            enter any queue or playlist. */}
        {!compact && onAddToPlaylist && !isLocked && (
          <Pressable
            onPress={handleAdd}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={`Add ${meditation.title} to a playlist`}
            style={({ pressed }) => [
              styles.iconBtnQuiet,
              { opacity: pressed ? 0.55 : 1 },
            ]}
          >
            <Feather name="plus" size={18} color={colors.creamMuted} />
          </Pressable>
        )}
        {reorder?.onDragStart && (
          <Pressable
            onLongPress={handleDragStart}
            // Tapping (without holding) the handle nudges the row down by
            // one slot — a no-gesture fallback for web/mouse users where
            // long-press-and-drag is finicky. Tapping the bottom item nudges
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
              styles.iconBtnQuiet,
              {
                opacity: pressed || isBeingDragged ? 0.55 : 1,
                backgroundColor: isBeingDragged
                  ? "rgba(212,176,113,0.18)"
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
                { opacity: reorder.isFirst ? 0.25 : pressed ? 0.5 : 1 },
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
                { opacity: reorder.isLast ? 0.25 : pressed ? 0.5 : 1 },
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
              styles.iconBtnQuiet,
              { opacity: pressed ? 0.55 : 1 },
            ]}
          >
            <Feather
              name="minus-circle"
              size={18}
              color={colors.creamMuted}
            />
          </Pressable>
        )}
        {/* Compact rows hide the visible 3-dot affordance — long-press
            on the row opens the same `onMore` sheet (wired above), so
            no functionality is lost. Non-compact usages keep the dot. */}
        {onMore && !isLocked && !compact && (
          <Pressable
            onPress={handleMore}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={`More options for ${meditation.title}`}
            style={({ pressed }) => [
              styles.iconBtnQuiet,
              { opacity: pressed ? 0.55 : 1 },
            ]}
          >
            <Feather
              name="more-horizontal"
              size={18}
              color={colors.creamMuted}
            />
          </Pressable>
        )}

        {/* Primary action — visual only. The row press handles play /
            pause (or upgrade-prompt for locked rows), so this stays a
            View to avoid nested-press conflicts. Locked rows swap the
            play glyph for a lock and use a muted neutral chrome so the
            row reads as gated, not "ready to play". */}
        <View
          style={[
            styles.playPrimary,
            compact && styles.playPrimaryCompact,
            {
              backgroundColor: isLocked
                ? "rgba(255,255,255,0.05)"
                : isActive
                ? colors.gold
                : "rgba(212,176,113,0.14)",
              borderColor: isLocked
                ? "rgba(245,230,211,0.20)"
                : isActive
                ? "rgba(212,176,113,0.85)"
                : "rgba(212,176,113,0.45)",
            },
            isActive && !isLocked && styles.playPrimaryGlow,
          ]}
        >
          <Feather
            name={isLocked ? "lock" : playIconName}
            size={isLocked ? 16 : 18}
            color={
              isLocked
                ? colors.creamMuted
                : isActive
                ? colors.deepNavy
                : colors.gold
            }
          />
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 16,
    borderWidth: 1,
    minHeight: 80,
  },
  rowCompact: {
    // Luxury media row (task-571). Generous vertical breathing room so
    // the list reads as a premium streaming surface rather than a
    // dense Spotify list. Parent owns the near-invisible separators
    // between rows.
    gap: 14,
    paddingVertical: 12,
    paddingHorizontal: 6,
    borderRadius: 14,
    borderWidth: 0,
    minHeight: 72,
  },
  rowActiveGlow: Platform.select({
    ios: {
      shadowColor: "#D4B071",
      shadowOpacity: 0.22,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: 0 },
    },
    android: {
      elevation: 2,
    },
    default: {},
  }) as object,
  artworkWrap: {
    width: 60,
    height: 60,
    borderRadius: 12,
    overflow: "hidden",
  },
  artworkWrapCompact: {
    width: 52,
    height: 52,
    borderRadius: 12,
  },
  artwork: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  info: {
    flex: 1,
    gap: 3,
    alignSelf: "center",
  },
  infoCompact: {
    gap: 1,
  },
  infoNoPointer: {
    pointerEvents: "none",
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  title: {
    fontSize: 17,
    lineHeight: 22,
    letterSpacing: -0.2,
    flexShrink: 1,
  },
  titleCompact: {
    fontSize: 15,
    lineHeight: 20,
    letterSpacing: -0.15,
  },
  scripture: {
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.2,
  },
  scriptureCompact: {
    fontSize: 11,
    lineHeight: 14,
    letterSpacing: 0.15,
  },
  nowPlayingBars: {
    flexDirection: "row",
    alignItems: "flex-end",
    height: 12,
  },
  pausedDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    opacity: 0.85,
  },
  premiumPill: {
    paddingVertical: 2,
    paddingHorizontal: 7,
    borderRadius: 999,
    borderWidth: 1,
  },
  premiumPillText: {
    fontSize: 9,
    letterSpacing: 1.2,
    textTransform: "uppercase",
    lineHeight: 12,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  iconBtnQuiet: {
    width: 30,
    height: 30,
    borderRadius: 15,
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
  playPrimary: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    marginLeft: 4,
  },
  playPrimaryCompact: {
    width: 40,
    height: 40,
    borderRadius: 20,
    marginLeft: 4,
    borderWidth: 1,
  },
  playPrimaryGlow: Platform.select({
    ios: {
      shadowColor: "#D4B071",
      shadowOpacity: 0.55,
      shadowRadius: 8,
      shadowOffset: { width: 0, height: 0 },
    },
    android: {
      elevation: 4,
    },
    default: {},
  }) as object,
});
