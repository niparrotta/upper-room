import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import React from "react";
import {
  Image,
  LayoutAnimation,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  UIManager,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AddToPlaylistSheet } from "@/components/AddToPlaylistSheet";
import { MeditationActionsMenu } from "@/components/MeditationActionsMenu";
import { MeditationRow } from "@/components/MeditationRow";
import { MINI_PLAYER_HEIGHT } from "@/components/MiniPlayer";
import { UpgradePromptSheet } from "@/components/UpgradePromptSheet";
import { MOOD_GRADIENTS } from "@/constants/moods";
import {
  CATEGORY_LABEL,
  CATEGORY_META,
  MEDITATIONS,
  MeditationCategory,
  meditationIndexById,
  meditationIndicesByIds,
  useMeditation,
} from "@/context/MeditationContext";
import { useAuth } from "@/context/AuthContext";
import { usePlaylists } from "@/context/PlaylistsContext";
import { useColors } from "@/hooks/useColors";
import { isPremiumUser } from "@/services/access";
import { AnalyticsEvents, track } from "@/services/analytics";
import { isMeditationLockedForUser } from "@/services/meditationAccess";

const CATEGORIES: MeditationCategory[] = ["Peace", "Anxiety", "Grief", "Confidence"];

// All Meditations is collapsed by default to keep the page short and
// preserve scroll context to the rest of the Library — see task-188.
// Five rows comfortably preview the catalogue without dominating the
// page; the rest are one tap away via the chevron control below.
const COLLAPSED_MEDITATION_COUNT = 5;

// LayoutAnimation needs to be opted in on Android. Calling enable
// repeatedly is a no-op so it's safe at module scope; on iOS this
// helper isn't required but the call is harmless when guarded.
if (
  Platform.OS === "android" &&
  UIManager.setLayoutAnimationEnabledExperimental
) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

// Gradient palette for user playlist blocks in the playlist grid.
// Distinct from the curated four (Peace/Anxiety/Grief/Confidence) but
// in the same dusk-tinted family so the grid reads as one unified set.
// Cycled by index so each user playlist gets a stable colour.
const CUSTOM_PLAYLIST_GRADIENTS: [string, string][] = [
  ["rgba(168, 102, 130, 0.55)", "rgba(78, 32, 56, 0.85)"], // rose
  ["rgba(102, 168, 138, 0.55)", "rgba(32, 68, 52, 0.85)"], // emerald
  ["rgba(140, 122, 198, 0.55)", "rgba(56, 42, 96, 0.85)"], // lavender
  ["rgba(168, 138, 102, 0.55)", "rgba(78, 56, 32, 0.85)"], // bronze
  ["rgba(102, 138, 168, 0.55)", "rgba(32, 52, 78, 0.85)"], // dusk blue
  ["rgba(168, 122, 102, 0.55)", "rgba(78, 48, 32, 0.85)"], // terracotta
];

function queuesMatch(a: number[], b: number[]) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export default function LibraryScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const {
    isPlaying,
    loopMode,
    currentQueue,
    currentTrack,
    isPreparing,
    preparingTitle,
    playAll,
    stopPlayback,
    playMeditationsByIds,
    loopMeditationsByIds,
  } = useMeditation();
  const { playlists } = usePlaylists();
  const { user } = useAuth();

  // The Library now shows the full catalogue to every user — including
  // free / signed-out — so a premium meditation appears as a locked row
  // (see `MeditationRow`) rather than disappearing entirely. Visibility
  // is universal; entitlement is enforced via the lock state on each
  // row and the playable subset below.
  //
  // `playableMeditations` is the subset that this user can actually
  // queue — it drives Play All / Play Today, mood card Play & Loop
  // payloads, and the active-state checks that compare the live queue
  // back to those lists. Building active-state lists against
  // `playableMeditations` (rather than the full `MEDITATIONS`) is
  // important so the play/loop highlights flip correctly: the
  // MeditationContext's queue helpers also drop locked indices, so the
  // queues we compare against here must match.
  //
  // Server-side, `/api/meditations/generate` still refuses to render
  // premium audio for free users — see
  // artifacts/api-server/src/lib/access.ts. The client lock cannot be
  // bypassed by hitting the API directly.
  const playableMeditations = React.useMemo(
    () => MEDITATIONS.filter((m) => !isMeditationLockedForUser(m, user)),
    [user],
  );

  const playableCategoryIndices = React.useCallback(
    (category: MeditationCategory) =>
      playableMeditations
        .filter((m) => m.category === category)
        .map((m) => MEDITATIONS.indexOf(m)),
    [playableMeditations],
  );

  const playableAllIndices = React.useMemo(
    () => playableMeditations.map((m) => MEDITATIONS.indexOf(m)),
    [playableMeditations],
  );

  // Tier indicator drives the small "Premium" pill and the Free upsell
  // card just below the Play Today button. Reads the server-stamped
  // tier via `isPremiumUser` (with the email-allowlist mirror as a
  // defensive fallback for older payloads). Signed-out users see no
  // tier pill — the upsell only nudges authenticated free users since
  // the upgrade flow itself starts with a sign-in prompt and the
  // onboarding flow already covers brand-new users.
  const isPremium = !!user && isPremiumUser(user);
  const showFreeUpsell = !!user && !isPremium;

  // Add-to-playlist sheet (per meditation)
  const [addToPlaylistFor, setAddToPlaylistFor] = React.useState<string | null>(
    null,
  );
  // All Meditations expand/collapse — collapsed by default so the list
  // shows just the first 5 rows. Session-only state (intentionally not
  // persisted across app launches per task-188).
  const [allMeditationsExpanded, setAllMeditationsExpanded] =
    React.useState(false);
  // "More" actions sheet for a meditation in the All Meditations
  // grouped sections — opened from the row's 3-dot affordance or a
  // long-press. Routes Add-to-Playlist back through the same sheet
  // above so the surface matches the rest of the Library.
  const [moreFor, setMoreFor] = React.useState<string | null>(null);
  // Upgrade prompt sheet — shown when a free / signed-out user taps
  // a locked premium meditation row. Stores the meditation id so the
  // sheet can personalise its message; cleared on dismiss.
  const [upgradePromptFor, setUpgradePromptFor] = React.useState<
    string | null
  >(null);

  const handleLockedTap = React.useCallback((meditationId: string) => {
    const med = MEDITATIONS.find((m) => m.id === meditationId);
    track(AnalyticsEvents.UPGRADE_PROMPT_SHOWN, {
      meditation_id: meditationId,
      mood: med?.category ?? null,
      source: "library",
    });
    setUpgradePromptFor(meditationId);
  }, []);

  const upgradePromptMeditation = React.useMemo(() => {
    if (!upgradePromptFor) return null;
    return MEDITATIONS.find((m) => m.id === upgradePromptFor) ?? null;
  }, [upgradePromptFor]);

  const topPad = Platform.OS === "web" ? 67 + 16 : insets.top + 16;
  // Base padding clears the bottom tab bar with breathing room. When a
  // track is loaded the sticky mini player sits just above the tab bar,
  // so reserve additional space so the last row never hides behind it.
  const baseBotPad = Platform.OS === "web" ? 34 + 220 : insets.bottom + 220;
  const botPad = baseBotPad + (currentTrack ? MINI_PLAYER_HEIGHT + 16 : 0);

  const isPlayAllActive =
    isPlaying &&
    queuesMatch(currentQueue, playableAllIndices) &&
    loopMode !== "queue";

  const handlePlayAll = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (isPlayAllActive) {
      stopPlayback();
      return;
    }
    // `playAll` already drops meditations the current user can't play
    // (locked premium tracks for non-premium users — see
    // `filterPlayableIndices` in MeditationContext) and preserves the
    // chosen-meditation-first ordering for users with a custom voice,
    // so this stays a single call.
    playAll();
  };

  const handleCreatePlaylist = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    router.push("/playlist/new");
  };

  const handleOpenMood = (category: MeditationCategory) => {
    Haptics.selectionAsync();
    router.push(`/playlist/mood/${category}`);
  };

  const handleOpenUserPlaylist = (id: string) => {
    Haptics.selectionAsync();
    router.push(`/playlist/user/${id}`);
  };

  const isMoodPlayActive = (category: MeditationCategory) =>
    isPlaying &&
    queuesMatch(currentQueue, playableCategoryIndices(category)) &&
    loopMode !== "queue";

  const isMoodLoopActive = (category: MeditationCategory) =>
    isPlaying &&
    queuesMatch(currentQueue, playableCategoryIndices(category)) &&
    loopMode === "queue";

  const handlePlayMood = (category: MeditationCategory) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (isMoodPlayActive(category)) {
      stopPlayback();
      return;
    }
    const ids = playableMeditations
      .filter((m) => m.category === category)
      .map((m) => m.id);
    playMeditationsByIds(ids);
  };

  const handleLoopMood = (category: MeditationCategory) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (isMoodLoopActive(category)) {
      stopPlayback();
      return;
    }
    const ids = playableMeditations
      .filter((m) => m.category === category)
      .map((m) => m.id);
    loopMeditationsByIds(ids);
  };

  // Custom playlists may contain ids the current user can't play (e.g.
  // a free user who saved a playlist when they were premium). The
  // queue helpers in MeditationContext silently drop those locked ids,
  // so the active-state comparison must do the same — otherwise the
  // play/loop highlight on a Library playlist card would never light
  // up for free users with mixed-tier playlists. We resolve ids to
  // indices, then strip locked ones, mirroring `playMeditationsByIds`.
  const playablePlaylistIndices = React.useCallback(
    (ids: string[]): number[] =>
      meditationIndicesByIds(ids).filter((i) => {
        const m = MEDITATIONS[i];
        return m ? !isMeditationLockedForUser(m, user) : false;
      }),
    [user],
  );

  const isPlaylistPlayActive = (ids: string[]) => {
    if (ids.length === 0) return false;
    const indices = playablePlaylistIndices(ids);
    if (indices.length === 0) return false;
    return (
      isPlaying &&
      queuesMatch(currentQueue, indices) &&
      loopMode !== "queue"
    );
  };

  const isPlaylistLoopActive = (ids: string[]) => {
    if (ids.length === 0) return false;
    const indices = playablePlaylistIndices(ids);
    if (indices.length === 0) return false;
    return (
      isPlaying &&
      queuesMatch(currentQueue, indices) &&
      loopMode === "queue"
    );
  };

  const handlePlayPlaylist = (ids: string[]) => {
    if (ids.length === 0) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (isPlaylistPlayActive(ids)) {
      stopPlayback();
      return;
    }
    playMeditationsByIds(ids);
  };

  const handleLoopPlaylist = (ids: string[]) => {
    if (ids.length === 0) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (isPlaylistLoopActive(ids)) {
      stopPlayback();
      return;
    }
    loopMeditationsByIds(ids);
  };

  const handleAddToPlaylist = (meditationId: string) => {
    Haptics.selectionAsync();
    setAddToPlaylistFor(meditationId);
  };

  const handleOpenMore = (meditationId: string) => {
    // No haptic here — `MeditationRow` already fires
    // `Haptics.selectionAsync()` from its own `handleMore`, so adding
    // a second one would double-buzz on every tap.
    setMoreFor(meditationId);
  };

  const handleOpenUpgrade = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    router.push("/upgrade");
  };

  // Slice the catalogue down to the first 5 rows when collapsed. We
  // iterate the full MEDITATIONS list (locked premium rows included)
  // so the visible 5 stay stable for free / premium users alike — the
  // collapse behavior is purely visual and doesn't reshape the list
  // around access tier (see task-188).
  const canExpandMeditations =
    MEDITATIONS.length > COLLAPSED_MEDITATION_COUNT;
  const visibleMeditations = React.useMemo(() => {
    if (!canExpandMeditations || allMeditationsExpanded) return MEDITATIONS;
    return MEDITATIONS.slice(0, COLLAPSED_MEDITATION_COUNT);
  }, [allMeditationsExpanded, canExpandMeditations]);

  const handleToggleMeditationsExpanded = () => {
    Haptics.selectionAsync();
    // LayoutAnimation gives a smooth height/fade transition on iOS and
    // Android; on web it's a no-op which is acceptable — the toggle
    // still works, it just snaps. Configure before the state update so
    // the animation is queued for the next layout pass.
    if (Platform.OS !== "web") {
      LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    }
    setAllMeditationsExpanded((prev) => !prev);
  };

  // ─── Section JSX (declared once, reordered below) ────────────────
  // Three Library sections — All Meditations, Emotional Playlists, and
  // My Playlists — are declared as JSX constants so we can place them
  // in different orders without duplicating their bodies.

  // Flat Spotify-style track list. We iterate the full MEDITATIONS
  // catalogue (not just `playableMeditations`) so locked premium rows
  // still appear with a lock icon for free users. No category
  // grouping here — the Emotional Playlists section above already
  // covers the "browse by mood" intent, and re-grouping the same
  // meditations again read as repetitive (see task-181).
  const allMeditationsSection = (
    <React.Fragment key="all-meditations">
      <View style={styles.sectionHeader}>
        <View style={styles.allMeditationsHeaderRow}>
          <Text
            style={[
              styles.sectionTitle,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            All Meditations
          </Text>
          {canExpandMeditations && allMeditationsExpanded && (
            <Pressable
              onPress={handleToggleMeditationsExpanded}
              accessibilityRole="button"
              accessibilityLabel="Show fewer meditations"
              accessibilityState={{ expanded: true }}
              hitSlop={8}
              style={({ pressed }) => [
                styles.headerCollapseToggle,
                { opacity: pressed ? 0.6 : 1 },
              ]}
            >
              <Text
                style={[
                  styles.headerCollapseText,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_600SemiBold",
                  },
                ]}
              >
                Show less
              </Text>
              <Feather
                name="chevron-up"
                size={14}
                color={colors.creamMuted}
              />
            </Pressable>
          )}
        </View>
        <Text
          style={[
            styles.sectionSubtitle,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          Tap any track to play
        </Text>
      </View>

      <View style={styles.flatTrackList}>
        {visibleMeditations.map((meditation, idx) => (
          <React.Fragment key={meditation.id}>
            {idx > 0 && (
              <View
                style={[
                  styles.rowSeparator,
                  { backgroundColor: "rgba(255,255,255,0.06)" },
                ]}
              />
            )}
            <MeditationRow
              meditation={meditation}
              showMoodBadge
              compact
              onAddToPlaylist={handleAddToPlaylist}
              onMore={handleOpenMore}
              onLocked={handleLockedTap}
            />
          </React.Fragment>
        ))}
      </View>

      {canExpandMeditations && (
        <Pressable
          onPress={handleToggleMeditationsExpanded}
          accessibilityRole="button"
          accessibilityLabel={
            allMeditationsExpanded
              ? "Show fewer meditations"
              : `Show all ${MEDITATIONS.length} meditations`
          }
          accessibilityState={{ expanded: allMeditationsExpanded }}
          style={({ pressed }) => [
            styles.expandToggle,
            { opacity: pressed ? 0.6 : 1 },
          ]}
        >
          <Text
            style={[
              styles.expandToggleText,
              { color: colors.creamMuted, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            {allMeditationsExpanded
              ? "Show less"
              : `Show all (${MEDITATIONS.length})`}
          </Text>
          <Feather
            name={allMeditationsExpanded ? "chevron-up" : "chevron-down"}
            size={16}
            color={colors.creamMuted}
          />
        </Pressable>
      )}
    </React.Fragment>
  );

  const emotionalPlaylistsSection = (
    <React.Fragment key="emotional-playlists">
      <View style={styles.sectionHeader}>
        <Text
          style={[
            styles.sectionTitle,
            { color: colors.cream, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          Playlists
        </Text>
        <Text
          style={[
            styles.sectionSubtitle,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          Curated meditations for what you're feeling
        </Text>
      </View>

      <View style={styles.moodGrid}>
        {CATEGORIES.map((category) => {
          const meta = CATEGORY_META[category];
          const label = CATEGORY_LABEL[category];
          const gradient = MOOD_GRADIENTS[category];
          const playActive = isMoodPlayActive(category);
          const loopActive = isMoodLoopActive(category);

          return (
            <Pressable
              key={category}
              onPress={() => handleOpenMood(category)}
              accessibilityRole="button"
              accessibilityLabel={`Open ${label} playlist`}
              style={({ pressed }) => [
                styles.moodCard,
                {
                  borderColor: "rgba(212,175,55,0.30)",
                  opacity: pressed ? 0.92 : 1,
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
                  styles.moodCardLabel,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {label}
              </Text>
              <Text
                numberOfLines={3}
                style={[
                  styles.moodCardSubtitle,
                  { color: colors.cream, fontFamily: "Inter_400Regular" },
                ]}
              >
                {meta.description}
              </Text>
              <View style={styles.moodCardActions}>
                <Pressable
                  onPress={(e) => {
                    e.stopPropagation();
                    handlePlayMood(category);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={`${
                    playActive ? "Stop" : "Play"
                  } ${label} playlist`}
                  style={({ pressed }) => [
                    styles.moodActionBtn,
                    {
                      backgroundColor: playActive
                        ? colors.gold
                        : "rgba(255,255,255,0.16)",
                      borderColor: playActive
                        ? colors.gold
                        : "rgba(255,255,255,0.22)",
                      opacity: pressed ? 0.85 : 1,
                    },
                  ]}
                >
                  <Feather
                    name={playActive ? "pause" : "play"}
                    size={12}
                    color={playActive ? colors.deepNavy : colors.cream}
                  />
                  <Text
                    style={[
                      styles.moodActionText,
                      {
                        color: playActive ? colors.deepNavy : colors.cream,
                        fontFamily: "Inter_600SemiBold",
                      },
                    ]}
                  >
                    Play
                  </Text>
                </Pressable>
                <Pressable
                  onPress={(e) => {
                    e.stopPropagation();
                    handleLoopMood(category);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={`${
                    loopActive ? "Stop looping" : "Loop"
                  } ${label} playlist`}
                  style={({ pressed }) => [
                    styles.moodActionBtn,
                    {
                      backgroundColor: loopActive
                        ? colors.gold
                        : "rgba(255,255,255,0.10)",
                      borderColor: loopActive
                        ? colors.gold
                        : "rgba(255,255,255,0.22)",
                      opacity: pressed ? 0.85 : 1,
                    },
                  ]}
                >
                  <Feather
                    name="repeat"
                    size={12}
                    color={loopActive ? colors.deepNavy : colors.cream}
                  />
                  <Text
                    style={[
                      styles.moodActionText,
                      {
                        color: loopActive ? colors.deepNavy : colors.cream,
                        fontFamily: "Inter_600SemiBold",
                      },
                    ]}
                  >
                    Loop
                  </Text>
                </Pressable>
              </View>
            </Pressable>
          );
        })}

        {/* User-created playlists rendered as colored grid blocks
            after the curated four. Same card layout/sizing as the
            curated cards; gradient palette cycled from
            CUSTOM_PLAYLIST_GRADIENTS so each playlist has a stable
            but distinct colour. Tapping the body opens the playlist
            detail screen; Play / Loop buttons mirror the previous
            user-playlist row behavior, including the disabled state
            when the playlist is empty. */}
        {playlists.map((playlist, idx) => {
          const ids = playlist.meditationIds;
          const playActive = isPlaylistPlayActive(ids);
          const loopActive = isPlaylistLoopActive(ids);
          const isEmpty = ids.length === 0;
          const gradient =
            CUSTOM_PLAYLIST_GRADIENTS[idx % CUSTOM_PLAYLIST_GRADIENTS.length];
          const meta = isEmpty
            ? "Empty playlist"
            : `${ids.length} ${
                ids.length === 1 ? "meditation" : "meditations"
              }`;

          return (
            <Pressable
              key={playlist.id}
              onPress={() => handleOpenUserPlaylist(playlist.id)}
              accessibilityRole="button"
              accessibilityLabel={`Open ${playlist.name} playlist`}
              style={({ pressed }) => [
                styles.moodCard,
                {
                  borderColor: "rgba(212,175,55,0.30)",
                  opacity: pressed ? 0.92 : 1,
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
                numberOfLines={2}
                style={[
                  styles.moodCardLabel,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {playlist.name}
              </Text>
              <Text
                numberOfLines={3}
                style={[
                  styles.moodCardSubtitle,
                  { color: colors.cream, fontFamily: "Inter_400Regular" },
                ]}
              >
                {meta}
              </Text>
              <View style={styles.moodCardActions}>
                <Pressable
                  onPress={(e) => {
                    e.stopPropagation();
                    handlePlayPlaylist(ids);
                  }}
                  disabled={isEmpty}
                  accessibilityRole="button"
                  accessibilityLabel={`${
                    playActive ? "Stop" : "Play"
                  } ${playlist.name}`}
                  style={({ pressed }) => [
                    styles.moodActionBtn,
                    {
                      backgroundColor: playActive
                        ? colors.gold
                        : "rgba(255,255,255,0.16)",
                      borderColor: playActive
                        ? colors.gold
                        : "rgba(255,255,255,0.22)",
                      opacity: isEmpty ? 0.5 : pressed ? 0.85 : 1,
                    },
                  ]}
                >
                  <Feather
                    name={playActive ? "pause" : "play"}
                    size={12}
                    color={playActive ? colors.deepNavy : colors.cream}
                  />
                  <Text
                    style={[
                      styles.moodActionText,
                      {
                        color: playActive ? colors.deepNavy : colors.cream,
                        fontFamily: "Inter_600SemiBold",
                      },
                    ]}
                  >
                    Play
                  </Text>
                </Pressable>
                <Pressable
                  onPress={(e) => {
                    e.stopPropagation();
                    handleLoopPlaylist(ids);
                  }}
                  disabled={isEmpty}
                  accessibilityRole="button"
                  accessibilityLabel={`${
                    loopActive ? "Stop looping" : "Loop"
                  } ${playlist.name}`}
                  style={({ pressed }) => [
                    styles.moodActionBtn,
                    {
                      backgroundColor: loopActive
                        ? colors.gold
                        : "rgba(255,255,255,0.10)",
                      borderColor: loopActive
                        ? colors.gold
                        : "rgba(255,255,255,0.22)",
                      opacity: isEmpty ? 0.5 : pressed ? 0.85 : 1,
                    },
                  ]}
                >
                  <Feather
                    name="repeat"
                    size={12}
                    color={loopActive ? colors.deepNavy : colors.cream}
                  />
                  <Text
                    style={[
                      styles.moodActionText,
                      {
                        color: loopActive ? colors.deepNavy : colors.cream,
                        fontFamily: "Inter_600SemiBold",
                      },
                    ]}
                  >
                    Loop
                  </Text>
                </Pressable>
              </View>
            </Pressable>
          );
        })}

        {/* Final "Create your own playlist" block — always the last
            tile in the grid. Shares the moodCard footprint so it
            wraps cleanly with the others, but uses a muted gold-tinted
            gradient + solid gold border + centred plus icon to read
            as a distinct call-to-action rather than a playlist. Tapping
            anywhere on the card triggers the existing create-playlist
            flow. */}
        <Pressable
          onPress={handleCreatePlaylist}
          accessibilityRole="button"
          accessibilityLabel="Create your own playlist"
          style={({ pressed }) => [
            styles.moodCard,
            styles.createPlaylistCard,
            {
              borderColor: colors.gold,
              opacity: pressed ? 0.85 : 1,
            },
          ]}
        >
          <LinearGradient
            colors={["rgba(212,175,55,0.16)", "rgba(212,175,55,0.04)"]}
            style={StyleSheet.absoluteFillObject}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
          />
          <View
            style={[
              styles.createPlaylistIcon,
              {
                backgroundColor: "rgba(212,175,55,0.18)",
                borderColor: colors.gold,
              },
            ]}
          >
            <Feather name="plus" size={22} color={colors.gold} />
          </View>
          <Text
            style={[
              styles.createPlaylistTitle,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Create your own playlist
          </Text>
          <Text
            style={[
              styles.createPlaylistSubtitle,
              {
                color: colors.creamMuted,
                fontFamily: "Inter_400Regular",
              },
            ]}
          >
            Build your own meditation sequence
          </Text>
        </Pressable>
      </View>
    </React.Fragment>
  );

  // Section order is fixed for everyone. The Play Today button is
  // rendered separately above this block, so the full Library order
  // is:
  //   Play Today → Playlists (curated + user-built + create) →
  //   All Meditations.
  // The previous standalone "My Playlists" section was folded into
  // the Playlists grid (task-183) so user-created playlists now appear
  // as colored blocks alongside the curated four, with a final
  // "Create your own playlist" tile as the entry point.
  const orderedSections = [
    emotionalPlaylistsSection,
    allMeditationsSection,
  ];

  return (
    <View style={[styles.container, { backgroundColor: colors.deepNavy }]}>
      <Image
        source={require("@/assets/images/meditation_bg.png")}
        style={StyleSheet.absoluteFillObject}
        resizeMode="cover"
      />
      <LinearGradient
        colors={[
          "rgba(10,14,26,0.7)",
          "rgba(10,14,26,0.85)",
          "rgba(10,14,26,0.97)",
        ]}
        style={StyleSheet.absoluteFillObject}
      />

      <ScrollView
        contentContainerStyle={[
          styles.scroll,
          { paddingTop: topPad, paddingBottom: botPad },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* Header */}
        <View style={styles.header}>
          <View style={styles.eyebrowRow}>
            <Text
              style={[
                styles.eyebrow,
                { color: colors.gold, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              LIBRARY
            </Text>
            {/* Tier pill — shown only for signed-in Premium users so the
                Library header surfaces "you're on the paid plan" without
                making free users feel labeled. Free users see the upsell
                card below instead. */}
            {isPremium ? (
              <View
                style={[
                  styles.tierPill,
                  {
                    backgroundColor: colors.gold,
                    borderColor: colors.gold,
                  },
                ]}
              >
                <Feather name="star" size={11} color={colors.deepNavy} />
                <Text
                  style={[
                    styles.tierPillText,
                    {
                      color: colors.deepNavy,
                      fontFamily: "Inter_600SemiBold",
                    },
                  ]}
                >
                  PREMIUM
                </Text>
              </View>
            ) : null}
          </View>
          <Text
            style={[
              styles.title,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            What do you need right now?
          </Text>
          <Text
            style={[
              styles.headerSubtitle,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Press play or choose a meditation
          </Text>
        </View>

        {/* Play Today — primary entry point */}
        <Pressable
          onPress={handlePlayAll}
          accessibilityRole="button"
          accessibilityLabel="Play Today"
          accessibilityState={{ selected: isPlayAllActive }}
          style={({ pressed }) => [
            styles.startBtnPrimary,
            {
              backgroundColor: colors.gold,
              opacity: pressed ? 0.85 : 1,
            },
          ]}
        >
          <Feather
            name={isPlayAllActive ? "pause" : "play"}
            size={15}
            color={colors.deepNavy}
          />
          <Text
            style={[
              styles.startBtnPrimaryText,
              { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Play Today
          </Text>
        </Pressable>

        {/* Free upsell card — appears just below the Play Today button for
            authenticated free users. Single, low-key entry point to
            /upgrade so we don't litter the Library with multiple
            upsells. Premium users (and signed-out users) see nothing
            here. */}
        {showFreeUpsell ? (
          <Pressable
            onPress={handleOpenUpgrade}
            accessibilityRole="button"
            accessibilityLabel="Upgrade to Premium"
            style={({ pressed }) => [
              styles.upsellCard,
              {
                backgroundColor: "rgba(212,175,55,0.08)",
                borderColor: "rgba(212,175,55,0.45)",
                opacity: pressed ? 0.9 : 1,
              },
            ]}
          >
            <View
              style={[
                styles.upsellIcon,
                {
                  backgroundColor: "rgba(212,175,55,0.18)",
                  borderColor: "rgba(212,175,55,0.55)",
                },
              ]}
            >
              <Feather name="star" size={15} color={colors.gold} />
            </View>
            <View style={styles.upsellTextWrap}>
              <Text
                style={[
                  styles.upsellTitle,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Upgrade to Premium
              </Text>
              <Text
                style={[
                  styles.upsellSubtitle,
                  { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
                ]}
              >
                Unlock all 25 meditations in your voice
              </Text>
            </View>
            <Feather name="chevron-right" size={18} color={colors.gold} />
          </Pressable>
        ) : null}

        {/* Preparing status */}
        {isPreparing && (
          <View
            style={[
              styles.statusBar,
              {
                backgroundColor: colors.highlight,
                borderColor: colors.border,
              },
            ]}
          >
            <Feather name="loader" size={14} color={colors.gold} />
            <Text
              style={[
                styles.statusText,
                { color: colors.gold, fontFamily: "Inter_400Regular" },
              ]}
            >
              {preparingTitle ? `Preparing "${preparingTitle}"…` : "Preparing audio…"}
            </Text>
          </View>
        )}

        {/* ─── Library sections (fixed order — see task-175 / task-183)
            Playlists (curated + user-built + create tile) → All
            Meditations. The standalone "My Playlists" section was
            removed in task-183; user playlists now appear as colored
            blocks in the Playlists grid. */}
        {orderedSections}

      </ScrollView>

      {/* Add-to-playlist sheet */}
      <AddToPlaylistSheet
        visible={addToPlaylistFor !== null}
        meditationId={addToPlaylistFor}
        onClose={() => setAddToPlaylistFor(null)}
      />

      {/* "More" actions sheet for compact rows in the All Meditations
          grouped sections. Mirrors the mood/playlist screens so the
          add-to-playlist, queue, and loop actions live in one place
          even though the row no longer carries a visible "+". */}
      <MeditationActionsMenu
        visible={moreFor !== null}
        meditationIndex={
          moreFor !== null ? meditationIndexById(moreFor) : null
        }
        onClose={() => setMoreFor(null)}
        onAddToPlaylist={(mid) => setAddToPlaylistFor(mid)}
      />

      {/* Upgrade prompt — opens when a free / signed-out user taps a
          locked premium meditation row anywhere on the Library. The
          sheet is persistent: dismiss is explicit (Maybe later or
          backdrop tap), there is no auto-close, and the primary CTA
          routes into /upgrade. */}
      <UpgradePromptSheet
        visible={upgradePromptFor !== null}
        meditationTitle={upgradePromptMeditation?.title ?? null}
        meditationId={upgradePromptMeditation?.id ?? null}
        meditationCategory={upgradePromptMeditation?.category ?? null}
        source="library"
        onClose={() => setUpgradePromptFor(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scroll: { paddingHorizontal: 20 },
  header: {
    marginBottom: 20,
    gap: 6,
  },
  eyebrowRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 1.6,
    textTransform: "uppercase",
  },
  tierPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingVertical: 3,
    paddingHorizontal: 8,
    borderRadius: 999,
    borderWidth: 1,
  },
  tierPillText: {
    fontSize: 10,
    letterSpacing: 1.4,
  },
  upsellCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: 16,
    borderWidth: 1,
    paddingVertical: 12,
    paddingHorizontal: 14,
    marginTop: 14,
  },
  upsellIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  upsellTextWrap: {
    flex: 1,
    gap: 2,
  },
  upsellTitle: {
    fontSize: 14,
    lineHeight: 19,
    letterSpacing: -0.1,
  },
  upsellSubtitle: {
    fontSize: 12,
    lineHeight: 16,
  },
  title: {
    fontSize: 26,
    lineHeight: 32,
    letterSpacing: -0.4,
  },
  headerSubtitle: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: 2,
  },
  startBtnPrimary: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 13,
    borderRadius: 12,
    marginTop: 16,
  },
  startBtnPrimaryText: { fontSize: 14, letterSpacing: 0.2 },
  statusBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 18,
  },
  statusText: { fontSize: 12, lineHeight: 16 },
  sectionHeader: {
    gap: 4,
    marginTop: 32,
    marginBottom: 16,
  },
  sectionTitle: {
    fontSize: 18,
    lineHeight: 24,
    letterSpacing: -0.2,
  },
  sectionSubtitle: { fontSize: 12, lineHeight: 16 },
  // Row that pairs the All Meditations title with an inline "Show
  // less" control on the right when the list is expanded. Lets users
  // collapse from the top of the section instead of scrolling all the
  // way down to the bottom toggle (see task-192).
  allMeditationsHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  headerCollapseToggle: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingVertical: 4,
    paddingHorizontal: 4,
  },
  headerCollapseText: {
    fontSize: 11,
    letterSpacing: 0.4,
    textTransform: "uppercase",
  },
  moodGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 14,
  },
  moodCard: {
    flexBasis: "48%",
    flexGrow: 1,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 12,
    overflow: "hidden",
    gap: 6,
  },
  moodCardLabel: {
    fontSize: 16,
    letterSpacing: -0.2,
  },
  moodCardSubtitle: {
    fontSize: 12,
    lineHeight: 16,
    opacity: 0.92,
  },
  moodCardActions: {
    flexDirection: "row",
    gap: 6,
    marginTop: 6,
  },
  moodActionBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    flex: 1,
    paddingVertical: 7,
    paddingHorizontal: 8,
    borderRadius: 8,
    borderWidth: 1,
  },
  moodActionText: {
    fontSize: 11,
    letterSpacing: 0.2,
  },
  // Distinct treatment for the "+ Create your own playlist" tile that
  // sits as the last block in the playlist grid. Inherits the moodCard
  // footprint so it wraps with the rest, but stacks the icon, title,
  // and helper text vertically and centers them — clearly reading as
  // a CTA rather than a playlist card.
  createPlaylistCard: {
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    borderStyle: "dashed",
  },
  createPlaylistIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  createPlaylistTitle: {
    fontSize: 14,
    lineHeight: 18,
    letterSpacing: -0.1,
    textAlign: "center",
  },
  createPlaylistSubtitle: {
    fontSize: 11,
    lineHeight: 15,
    textAlign: "center",
    paddingHorizontal: 8,
  },
  list: { gap: 16 },
  flatTrackList: {
    // Spotify-style continuous track list — no gap between rows; a
    // hairline separator <View> is rendered between each one in the
    // loop above. Sits directly under the section header.
    gap: 0,
    marginTop: 4,
  },
  rowSeparator: {
    height: StyleSheet.hairlineWidth,
    marginHorizontal: 4,
  },
  // Expand / collapse control that lives directly under the All
  // Meditations list. Centered, low-key chrome — a subtle row that
  // reads as continuation of the list rather than a competing CTA.
  expandToggle: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 14,
    marginTop: 4,
  },
  expandToggleText: {
    fontSize: 12,
    letterSpacing: 0.4,
    textTransform: "uppercase",
  },
});
