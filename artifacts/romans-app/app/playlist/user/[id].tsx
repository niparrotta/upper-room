import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useCallback, useMemo, useState } from "react";
import {
  Alert,
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import DraggableFlatList, {
  type RenderItemParams,
  ScaleDecorator,
  ShadowDecorator,
} from "react-native-draggable-flatlist";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AddToPlaylistSheet } from "@/components/AddToPlaylistSheet";
import { MeditationActionsMenu } from "@/components/MeditationActionsMenu";
import { MeditationRow } from "@/components/MeditationRow";
import { MINI_PLAYER_HEIGHT, MiniPlayer } from "@/components/MiniPlayer";
import { UpgradePromptSheet } from "@/components/UpgradePromptSheet";
import { CUSTOM_PLAYLIST_GRADIENTS } from "@/constants/moods";
import { useAuth } from "@/context/AuthContext";
import {
  MEDITATIONS,
  Meditation,
  meditationIndexById,
  meditationIndicesByIds,
  useMeditation,
} from "@/context/MeditationContext";
import { usePlaylists } from "@/context/PlaylistsContext";
import { useColors } from "@/hooks/useColors";
import { AnalyticsEvents, track, trackEvent } from "@/services/analytics";
import { isMeditationLockedForUser } from "@/services/meditationAccess";

function queuesMatch(a: number[], b: number[]) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export default function UserPlaylistScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();

  const {
    playlists,
    renamePlaylist,
    deletePlaylist,
    removeMeditationFromPlaylist,
    reorderMeditationInPlaylist,
    setPlaylistOrder,
  } = usePlaylists();
  const {
    currentTrack,
    loopMode,
    currentQueue,
    playMeditationsByIds,
    loopMeditationsByIds,
    loopMeditationsByIdsTimed,
    timedDurationMin,
  } = useMeditation();
  const { user, token } = useAuth();

  const playlist = useMemo(
    () => playlists.find((p) => p.id === id) ?? null,
    [playlists, id],
  );

  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(playlist?.name ?? "");
  const [addingFor, setAddingFor] = useState<string | null>(null);
  const [moreFor, setMoreFor] = useState<string | null>(null);
  const [upgradePromptFor, setUpgradePromptFor] = useState<string | null>(
    null,
  );

  const upgradePromptMeditation = useMemo(() => {
    if (!upgradePromptFor) return null;
    return MEDITATIONS.find((m) => m.id === upgradePromptFor) ?? null;
  }, [upgradePromptFor]);

  const handleLockedTap = useCallback(
    (meditationId: string) => {
      const med = MEDITATIONS.find((m) => m.id === meditationId);
      const shownProps = {
        meditation_id: meditationId,
        mood: med?.category ?? null,
        source: "user_playlist" as const,
      };
      track(AnalyticsEvents.UPGRADE_PROMPT_SHOWN, shownProps);
      // Mirror to the server-side analytics table (task #549) so the
      // prompt-to-paid funnel is queryable end-to-end. Fire-and-forget;
      // signed-out visitors no-op inside trackEvent.
      void trackEvent(token, AnalyticsEvents.UPGRADE_PROMPT_SHOWN, shownProps);
      setUpgradePromptFor(meditationId);
    },
    [token],
  );

  React.useEffect(() => {
    if (playlist) setName(playlist.name);
  }, [playlist?.id]);

  // Pin the mini-player above the safe-area inset whenever something is
  // playing. MiniPlayer returns null when nothing is loaded, so we also
  // gate the bottom padding on `currentTrack` to keep the layout tight
  // when there's nothing to show. Mirrors the mood playlist screen.
  const hasActiveTrack = currentTrack !== null;
  const bottomSafe = Platform.OS === "web" ? 16 : insets.bottom;
  const topPad = Platform.OS === "web" ? 67 + 12 : insets.top + 12;
  const botPad =
    bottomSafe + 24 + (hasActiveTrack ? MINI_PLAYER_HEIGHT + 12 : 0);

  const items = useMemo<Meditation[]>(() => {
    if (!playlist) return [];
    return playlist.meditationIds
      .map((mid) => MEDITATIONS.find((m) => m.id === mid))
      .filter((m): m is Meditation => Boolean(m));
  }, [playlist]);

  const handleBack = useCallback(() => {
    Haptics.selectionAsync();
    if (router.canGoBack()) router.back();
    else router.replace("/");
  }, [router]);

  // Hooks that depend on `playlist` need stable references even on the
  // not-found render path, so we declare them before any early return.
  const handlePlay = useCallback(() => {
    if (!playlist) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    playMeditationsByIds(playlist.meditationIds);
  }, [playlist, playMeditationsByIds]);

  const handleLoop = useCallback(() => {
    if (!playlist) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    loopMeditationsByIds(playlist.meditationIds);
  }, [playlist, loopMeditationsByIds]);

  // Task #535 — Smart Session entry from a user playlist. Mirrors the
  // Favorites screen: budget-bound queue using the user's selected
  // `timedDurationMin`. `loopMeditationsByIdsTimed` already drops
  // locked items and applies the smart-timed builder under the hood.
  const handleSmartSession = useCallback(() => {
    if (!playlist) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    loopMeditationsByIdsTimed(playlist.meditationIds);
  }, [playlist, loopMeditationsByIdsTimed]);

  const handleSaveName = useCallback(async () => {
    if (!playlist) return;
    const trimmed = name.trim();
    if (!trimmed || trimmed === playlist.name) {
      setName(playlist.name);
      setEditing(false);
      return;
    }
    await renamePlaylist(playlist.id, trimmed);
    setEditing(false);
  }, [name, playlist, renamePlaylist]);

  const runDelete = useCallback(async () => {
    if (!playlist) return;
    await deletePlaylist(playlist.id);
    if (router.canGoBack()) router.back();
    else router.replace("/");
  }, [playlist, deletePlaylist, router]);

  const confirmDelete = useCallback(() => {
    if (!playlist) return;
    if (Platform.OS === "web") {
      // eslint-disable-next-line no-alert
      if (window.confirm(`Delete "${playlist.name}"?`)) {
        void runDelete();
      }
      return;
    }
    Alert.alert(
      "Delete playlist",
      `"${playlist.name}" will be removed permanently.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => void runDelete(),
        },
      ],
    );
  }, [playlist, runDelete]);

  const handleMoveUp = useCallback(
    async (idx: number) => {
      if (!playlist || idx <= 0) return;
      await reorderMeditationInPlaylist(playlist.id, idx, idx - 1);
    },
    [playlist, reorderMeditationInPlaylist],
  );

  const handleMoveDown = useCallback(
    async (idx: number) => {
      if (!playlist) return;
      if (idx >= playlist.meditationIds.length - 1) return;
      await reorderMeditationInPlaylist(playlist.id, idx, idx + 1);
    },
    [playlist, reorderMeditationInPlaylist],
  );

  const handleRemove = useCallback(
    async (mid: string) => {
      if (!playlist) return;
      await removeMeditationFromPlaylist(playlist.id, mid);
    },
    [playlist, removeMeditationFromPlaylist],
  );

  const handleDragEnd = useCallback(
    async ({ data, from, to }: { data: Meditation[]; from: number; to: number }) => {
      if (!playlist) return;
      if (from === to) return;
      // A subtle confirmation buzz at the end of a successful drop.
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      await setPlaylistOrder(
        playlist.id,
        data.map((m) => m.id),
      );
    },
    [playlist, setPlaylistOrder],
  );

  const isSingleItem = items.length === 1;

  const renderDraggableItem = useCallback(
    ({ item, drag, isActive, getIndex }: RenderItemParams<Meditation>) => (
      <ScaleDecorator activeScale={1.03}>
        <ShadowDecorator>
          <View style={styles.rowSpacer}>
            <MeditationRow
              meditation={item}
              onMore={(mid) => setMoreFor(mid)}
              reorder={
                isSingleItem
                  ? undefined
                  : {
                      isFirst: (getIndex() ?? 0) === 0,
                      isLast: (getIndex() ?? 0) === items.length - 1,
                      onMoveUp: () => void handleMoveUp(getIndex() ?? 0),
                      onMoveDown: () => void handleMoveDown(getIndex() ?? 0),
                      onDragStart: drag,
                      isDragging: isActive,
                    }
              }
              onRemove={(mid) => void handleRemove(mid)}
              onLocked={handleLockedTap}
            />
          </View>
        </ShadowDecorator>
      </ScaleDecorator>
    ),
    [
      handleLockedTap,
      handleMoveDown,
      handleMoveUp,
      handleRemove,
      isSingleItem,
      items.length,
    ],
  );

  if (!playlist) {
    return (
      <View
        style={[
          styles.container,
          { backgroundColor: colors.deepNavy, paddingTop: topPad },
        ]}
      >
        <View style={[styles.emptyWrap, { paddingHorizontal: 24 }]}>
          <Text
            style={[
              styles.emptyTitle,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Playlist not found
          </Text>
          <Text
            style={[
              styles.emptyHint,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            It may have been deleted.
          </Text>
          <Pressable
            onPress={() => router.replace("/")}
            style={({ pressed }) => [
              styles.backToLibBtn,
              {
                backgroundColor: colors.gold,
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Text
              style={[
                styles.backToLibText,
                { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Back to Library
            </Text>
          </Pressable>
        </View>
      </View>
    );
  }

  // Loop button still reflects whether THIS playlist is currently looping,
  // so the active-state highlight reads correctly. Play button intentionally
  // never flips its label — it always reads "Play Playlist", matching the
  // emotional playlist screens. Comparison uses the playable subset
  // because `loopMeditationsByIds` drops locked items, so the live queue
  // for a free user with mixed-tier playlists won't include premium ids.
  const playablePlaylistIndices = meditationIndicesByIds(
    playlist.meditationIds,
  ).filter((i) => {
    const m = MEDITATIONS[i];
    return m ? !isMeditationLockedForUser(m, user) : false;
  });
  const loopActive =
    playablePlaylistIndices.length > 0 &&
    queuesMatch(currentQueue, playablePlaylistIndices) &&
    loopMode === "queue";

  // Pick the same gradient slot the Library tile uses for this
  // playlist (cycled by position in the user's playlists array). Stays
  // in sync with task-300's premium card look so the tile and detail
  // hero share a colour. Falls back to the first gradient if the
  // playlist somehow isn't in the array (defensive — shouldn't happen
  // because `playlist` was looked up out of `playlists` above).
  const playlistGradientIdx = playlists.findIndex(
    (p) => p.id === playlist.id,
  );
  const playlistGradient =
    CUSTOM_PLAYLIST_GRADIENTS[
      (playlistGradientIdx >= 0 ? playlistGradientIdx : 0) %
        CUSTOM_PLAYLIST_GRADIENTS.length
    ];
  // Same lockstep meta line as the mood detail screen. Uppercased via
  // styles.heroMeta so it reads identically to the Library tile.
  const countLine =
    items.length === 0
      ? "Empty playlist"
      : `${items.length} ${items.length === 1 ? "meditation" : "meditations"}`;

  const header = (
    <>
      <View style={styles.headerRow}>
        <Pressable
          onPress={handleBack}
          hitSlop={10}
          style={({ pressed }) => [
            styles.backBtn,
            {
              backgroundColor: "rgba(255,255,255,0.06)",
              borderColor: colors.border,
              opacity: pressed ? 0.7 : 1,
            },
          ]}
        >
          <Feather name="chevron-left" size={20} color={colors.cream} />
        </Pressable>
        <View style={styles.headerSpacer} />
        <Pressable
          onPress={confirmDelete}
          hitSlop={10}
          style={({ pressed }) => [
            styles.deleteBtn,
            {
              borderColor: colors.destructive,
              backgroundColor: "rgba(192,57,43,0.10)",
              opacity: pressed ? 0.7 : 1,
            },
          ]}
        >
          <Feather name="trash-2" size={14} color={colors.destructive} />
          <Text
            style={[
              styles.deleteBtnText,
              {
                color: colors.destructive,
                fontFamily: "Inter_600SemiBold",
              },
            ]}
          >
            Delete
          </Text>
        </Pressable>
      </View>

      {/* Hero card — same premium card pattern as the user-playlist
          tile in the Library grid (task-300): cycled gradient + soft
          generic-list icon chip top-left + matching watermark
          bottom-right + gold uppercase meta line. Carries the
          redesigned tile look into the detail screen so the tap
          transition feels seamless. Edit and Delete affordances are
          unchanged — only the visual chrome was reworked. */}
      <View
        style={[
          styles.heroCard,
          {
            borderColor: "rgba(212,175,55,0.30)",
          },
        ]}
      >
        <LinearGradient
          colors={playlistGradient}
          style={StyleSheet.absoluteFillObject}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
        />
        {/* Watermark — large low-opacity "list" icon in the
            bottom-right. Pointer events disabled so the hero stays
            tap-inert and never blocks the name-edit affordance. */}
        <View
          pointerEvents="none"
          style={styles.heroWatermark}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <Feather name="list" size={120} color={colors.cream} />
        </View>
        {/* Soft icon chip — same recipe as the Library tile's
            user-playlist chip (generic "list" icon), scaled up to
            40px so it reads as a hero element on the detail surface. */}
        <View style={styles.heroIconChip}>
          <Feather name="list" size={18} color={colors.cream} />
        </View>
        <View style={styles.heroBody}>
          {editing ? (
            <View style={styles.nameEditWrap}>
              <TextInput
                value={name}
                onChangeText={setName}
                autoFocus
                returnKeyType="done"
                onSubmitEditing={handleSaveName}
                onBlur={handleSaveName}
                maxLength={40}
                placeholderTextColor={colors.creamMuted}
                style={[
                  styles.nameInput,
                  {
                    color: colors.cream,
                    borderColor: colors.border,
                    backgroundColor: "rgba(255,255,255,0.04)",
                    fontFamily: "Inter_600SemiBold",
                  },
                ]}
              />
              <Pressable
                onPress={handleSaveName}
                hitSlop={8}
                style={({ pressed }) => [
                  styles.saveNameBtn,
                  {
                    backgroundColor: colors.gold,
                    opacity: pressed ? 0.85 : 1,
                  },
                ]}
              >
                <Feather name="check" size={14} color={colors.deepNavy} />
              </Pressable>
            </View>
          ) : (
            <Pressable
              onPress={() => {
                Haptics.selectionAsync();
                setEditing(true);
              }}
              style={styles.nameDisplay}
              hitSlop={4}
            >
              <Text
                numberOfLines={2}
                style={[
                  styles.heroTitle,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {playlist.name}
              </Text>
              <Feather name="edit-2" size={14} color={colors.cream} />
            </Pressable>
          )}
          <Text
            style={[
              styles.heroMeta,
              { color: colors.gold, fontFamily: "Inter_500Medium" },
            ]}
          >
            {countLine}
          </Text>
        </View>
      </View>

      {/* Single-item playlists drop the playlist framing — no Play/Loop
          buttons, the lone meditation is presented as a standalone track.
          Matches the emotional playlist screens. */}
      {!isSingleItem && items.length > 0 && (
        <Pressable
          onPress={handleSmartSession}
          accessibilityRole="button"
          accessibilityLabel={`Play ${timedDurationMin} minute smart session of ${playlist.name} playlist`}
          style={({ pressed }) => [
            styles.smartBtn,
            {
              backgroundColor: colors.gold,
              opacity: pressed ? 0.85 : 1,
            },
          ]}
        >
          <Feather name="clock" size={15} color={colors.deepNavy} />
          <Text
            style={[
              styles.smartBtnText,
              { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Play {timedDurationMin} min
          </Text>
        </Pressable>
      )}

      {!isSingleItem && items.length > 0 && (
        <View style={styles.playRow}>
          <Pressable
            onPress={handlePlay}
            accessibilityRole="button"
            accessibilityLabel={`Play ${playlist.name} playlist`}
            style={({ pressed }) => [
              styles.playBtn,
              {
                backgroundColor: colors.gold,
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Feather name="play" size={15} color={colors.deepNavy} />
            <Text
              style={[
                styles.playBtnText,
                { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Play Playlist
            </Text>
          </Pressable>

          <Pressable
            onPress={handleLoop}
            accessibilityRole="button"
            accessibilityLabel={`${
              loopActive ? "Stop looping" : "Loop"
            } ${playlist.name} playlist`}
            style={({ pressed }) => [
              styles.loopBtn,
              {
                backgroundColor: loopActive
                  ? "rgba(212,175,55,0.20)"
                  : "rgba(255,255,255,0.04)",
                borderColor: loopActive
                  ? "rgba(212,175,55,0.55)"
                  : "rgba(212,175,55,0.30)",
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Feather
              name="repeat"
              size={15}
              color={loopActive ? colors.gold : colors.creamMuted}
            />
            <Text
              style={[
                styles.loopBtnText,
                {
                  color: loopActive ? colors.gold : colors.creamMuted,
                  fontFamily: "Inter_600SemiBold",
                },
              ]}
            >
              Loop Playlist
            </Text>
          </Pressable>
        </View>
      )}

      {/* Reorder hint shown above the list when there's something to reorder. */}
      {!isSingleItem && items.length > 1 && (
        <View style={styles.reorderHint}>
          <Feather name="menu" size={12} color={colors.creamMuted} />
          <Text
            style={[
              styles.reorderHintText,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Long-press the handle to drag. Tap to nudge.
          </Text>
        </View>
      )}
    </>
  );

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

      {items.length === 0 ? (
        // Empty state: keep the original ScrollView layout — there's nothing
        // to drag, so the draggable list isn't needed and the empty card
        // looks better as static content.
        <ScrollView
          contentContainerStyle={[
            styles.scroll,
            { paddingTop: topPad, paddingBottom: botPad },
          ]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {header}
          <View
            style={[
              styles.emptyList,
              {
                backgroundColor: "rgba(255,255,255,0.025)",
                borderColor: colors.border,
              },
            ]}
          >
            <Feather name="music" size={28} color={colors.creamMuted} />
            <Text
              style={[
                styles.emptyTitle,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              No meditations yet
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
              Add meditations from the Library to start building your playlist.
            </Text>
            <Pressable
              onPress={handleBack}
              style={({ pressed }) => [
                styles.backToLibBtn,
                {
                  backgroundColor: colors.gold,
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              <Text
                style={[
                  styles.backToLibText,
                  { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Browse Library
              </Text>
            </Pressable>
          </View>
        </ScrollView>
      ) : (
        <DraggableFlatList
          data={items}
          keyExtractor={(item) => item.id}
          renderItem={renderDraggableItem}
          onDragEnd={({ data, from, to }) =>
            void handleDragEnd({ data, from, to })
          }
          ListHeaderComponent={header}
          contentContainerStyle={[
            styles.scroll,
            { paddingTop: topPad, paddingBottom: botPad },
          ]}
          showsVerticalScrollIndicator={false}
          activationDistance={Platform.OS === "web" ? 5 : 8}
          dragItemOverflow
          onDragBegin={() =>
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)
          }
        />
      )}

      {/* Sticky mini-player. MiniPlayer renders null while nothing is
          playing, so this is invisible until audio is loaded. The user
          playlist screen lives outside the (tabs) layout, so we offset
          from the safe-area inset rather than the tab bar height. */}
      <MiniPlayer bottomOffset={bottomSafe + 8} />

      <AddToPlaylistSheet
        visible={addingFor !== null}
        meditationId={addingFor}
        onClose={() => setAddingFor(null)}
      />

      <MeditationActionsMenu
        visible={moreFor !== null}
        meditationIndex={moreFor !== null ? meditationIndexById(moreFor) : null}
        onClose={() => setMoreFor(null)}
        onAddToPlaylist={(mid) => setAddingFor(mid)}
      />

      <UpgradePromptSheet
        visible={upgradePromptFor !== null}
        meditationTitle={upgradePromptMeditation?.title ?? null}
        meditationId={upgradePromptMeditation?.id ?? null}
        meditationCategory={upgradePromptMeditation?.category ?? null}
        source="user_playlist"
        onClose={() => setUpgradePromptFor(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scroll: { paddingHorizontal: 20 },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 10,
  },
  backBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  headerSpacer: { flex: 1 },
  deleteBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
  },
  deleteBtnText: { fontSize: 12 },
  // Hero card matches the Library tile's premium look (task-300):
  // same radius/border, soft icon chip top-left, large low-opacity
  // "list" watermark bottom-right, gold uppercase meta line.
  // minHeight gives every playlist hero a consistent footprint
  // regardless of name length.
  heroCard: {
    borderRadius: 18,
    borderWidth: 1,
    paddingHorizontal: 18,
    paddingTop: 16,
    paddingBottom: 18,
    overflow: "hidden",
    marginBottom: 12,
    minHeight: 158,
    gap: 14,
  },
  heroBody: {
    gap: 4,
  },
  // Soft icon chip — same recipe as the Library tile's user-playlist
  // chip, scaled up to 40px so it reads as a hero element on the
  // detail surface.
  heroIconChip: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "rgba(255,255,255,0.10)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.18)",
    alignItems: "center",
    justifyContent: "center",
  },
  // Large low-opacity "list" watermark in the bottom-right. Pointer
  // events disabled so the hero stays tap-inert.
  heroWatermark: {
    position: "absolute",
    right: -14,
    bottom: -22,
    opacity: 0.10,
  },
  nameDisplay: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  heroTitle: {
    fontSize: 22,
    lineHeight: 28,
    letterSpacing: -0.4,
    flex: 1,
  },
  nameEditWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  nameInput: {
    flex: 1,
    fontSize: 20,
    lineHeight: 26,
    letterSpacing: -0.3,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderWidth: 1,
    borderRadius: 10,
  },
  saveNameBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  // Gold accent meta line below the title — mirrors the Library
  // tile's moodCardSubtitle (uppercased, gold, slight letter spacing)
  // so the count reads identically across the two surfaces.
  heroMeta: {
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.3,
    textTransform: "uppercase",
    marginTop: 2,
  },
  // Task #535 — Smart Session entry button. Full-width gold pill above
  // the Play/Loop row so the budget-bound option reads as the primary
  // CTA, mirroring the Favorites screen's "Play X min" button.
  smartBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
    borderRadius: 12,
    marginBottom: 10,
  },
  smartBtnText: { fontSize: 14, letterSpacing: 0.2 },
  playRow: {
    flexDirection: "row",
    gap: 10,
    marginBottom: 14,
  },
  playBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
    borderRadius: 12,
  },
  playBtnText: { fontSize: 14, letterSpacing: 0.2 },
  loopBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  loopBtnText: { fontSize: 13, letterSpacing: 0.2 },
  reorderHint: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 4,
    marginBottom: 8,
  },
  reorderHintText: {
    fontSize: 11,
    letterSpacing: 0.2,
  },
  rowSpacer: {
    paddingBottom: 10,
  },
  emptyList: {
    paddingVertical: 32,
    paddingHorizontal: 20,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: "center",
    gap: 10,
  },
  emptyWrap: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 14,
  },
  emptyTitle: {
    fontSize: 16,
    lineHeight: 22,
    textAlign: "center",
  },
  emptyHint: {
    fontSize: 13,
    lineHeight: 18,
    textAlign: "center",
    paddingHorizontal: 8,
  },
  backToLibBtn: {
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderRadius: 10,
    marginTop: 6,
  },
  backToLibText: { fontSize: 13, letterSpacing: 0.2 },
});
