import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import React from "react";
import {
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AddToPlaylistSheet } from "@/components/AddToPlaylistSheet";
import { MeditationActionsMenu } from "@/components/MeditationActionsMenu";
import { MeditationRow } from "@/components/MeditationRow";
import { MINI_PLAYER_HEIGHT } from "@/components/MiniPlayer";
import { PlaylistCardMenu } from "@/components/PlaylistCardMenu";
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
  // card just below the Start Listening card. Reads the server-stamped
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
  // "More" actions sheet for a meditation in the All Meditations
  // grouped sections — opened from the row's 3-dot affordance or a
  // long-press. Routes Add-to-Playlist back through the same sheet
  // above so the surface matches the rest of the Library.
  const [moreFor, setMoreFor] = React.useState<string | null>(null);
  // Quick rename/delete sheet for a user playlist row on the Library
  const [editPlaylistId, setEditPlaylistId] = React.useState<string | null>(
    null,
  );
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

  // Collapse state for each grouped category in the redesigned All
  // Meditations section. Default collapsed (false = collapsed, true =
  // expanded) so the section opens compact and the user reveals only
  // the categories they care about. Per-category state lets each group
  // toggle independently without blowing away the others.
  const [expandedCategories, setExpandedCategories] = React.useState<
    Record<MeditationCategory, boolean>
  >({
    Peace: false,
    Anxiety: false,
    Grief: false,
    Confidence: false,
  });

  // Scroll target for the "Browse Library" affordance — jumps to the
  // All Meditations section.
  const scrollRef = React.useRef<ScrollView>(null);
  const [allMeditationsY, setAllMeditationsY] = React.useState(0);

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

  const handleBrowseLibrary = () => {
    Haptics.selectionAsync();
    scrollRef.current?.scrollTo({
      y: Math.max(0, allMeditationsY - 8),
      animated: true,
    });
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

  const handleEditPlaylist = (id: string) => {
    Haptics.selectionAsync();
    setEditPlaylistId(id);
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

  const handleToggleCategory = (category: MeditationCategory) => {
    Haptics.selectionAsync();
    setExpandedCategories((prev) => ({
      ...prev,
      [category]: !prev[category],
    }));
  };

  const handleOpenUpgrade = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    router.push("/upgrade");
  };

  // ─── Section JSX (declared once, reordered below) ────────────────
  // Three Library sections — All Meditations, Emotional Playlists, and
  // My Playlists — are declared as JSX constants so we can place them
  // in different orders without duplicating their bodies. The All
  // Meditations header keeps its `onLayout` so the "Browse Library"
  // affordance still scrolls to it regardless of where it sits.

  // Number of meditations to show per category before the user taps
  // "View all" to expand the rest. Three keeps the section visually
  // light (about a screenful even with all four categories collapsed)
  // while still revealing more than one row so people can read the
  // category at a glance.
  const COLLAPSED_PREVIEW_COUNT = 3;

  // Group the full meditation catalogue by category once. We iterate
  // MEDITATIONS (not just `playableMeditations`) so locked premium
  // rows still appear inside their category for free users — the
  // freemium model surfaces them with a lock icon rather than hiding
  // them. Empty groups are filtered out for safety so an empty
  // category never renders an orphan header. Order follows CATEGORIES
  // so Peace → Anxiety → Grief → Confidence stays stable across
  // renders.
  const groupedAllMeditations = React.useMemo(() => {
    return CATEGORIES.map((category) => ({
      category,
      meditations: MEDITATIONS.filter((m) => m.category === category),
    })).filter((group) => group.meditations.length > 0);
  }, []);

  const allMeditationsSection = (
    <React.Fragment key="all-meditations">
      <View
        style={styles.sectionHeader}
        onLayout={(e) => setAllMeditationsY(e.nativeEvent.layout.y)}
      >
        <Text
          style={[
            styles.sectionTitle,
            { color: colors.cream, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          All Meditations
        </Text>
        <Text
          style={[
            styles.sectionSubtitle,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          Browse by mood — tap a category to see more
        </Text>
      </View>

      <View style={styles.categoryGroupList}>
        {groupedAllMeditations.map(({ category, meditations }) => {
          const label = CATEGORY_LABEL[category];
          const subtitle = CATEGORY_META[category].subtitle;
          const isExpanded = expandedCategories[category];
          const playActive = isMoodPlayActive(category);
          const overflowCount = Math.max(
            0,
            meditations.length - COLLAPSED_PREVIEW_COUNT,
          );
          const visibleRows = isExpanded
            ? meditations
            : meditations.slice(0, COLLAPSED_PREVIEW_COUNT);

          return (
            <View key={category} style={styles.categoryGroup}>
              <View style={styles.categoryHeaderRow}>
                <Pressable
                  onPress={() => handleToggleCategory(category)}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityState={{ expanded: isExpanded }}
                  accessibilityLabel={`${label} meditations, ${
                    isExpanded ? "expanded" : "collapsed"
                  }`}
                  accessibilityHint={
                    overflowCount > 0
                      ? `Tap to ${
                          isExpanded ? "collapse" : "show all"
                        } ${meditations.length} meditations`
                      : "Tap to expand or collapse"
                  }
                  style={({ pressed }) => [
                    styles.categoryHeaderTitleRow,
                    { opacity: pressed ? 0.75 : 1 },
                  ]}
                >
                  <View style={styles.categoryHeaderText}>
                    <View style={styles.categoryHeaderTitleLine}>
                      <Text
                        style={[
                          styles.categoryHeaderTitle,
                          {
                            color: colors.cream,
                            fontFamily: "Inter_600SemiBold",
                          },
                        ]}
                      >
                        {label}
                      </Text>
                      <View
                        style={[
                          styles.categoryCountPill,
                          {
                            backgroundColor: "rgba(255,255,255,0.05)",
                            borderColor: "rgba(255,255,255,0.10)",
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.categoryCountText,
                            {
                              color: colors.creamMuted,
                              fontFamily: "Inter_600SemiBold",
                            },
                          ]}
                        >
                          {meditations.length}
                        </Text>
                      </View>
                      <Feather
                        name={isExpanded ? "chevron-up" : "chevron-down"}
                        size={16}
                        color={colors.creamMuted}
                        style={styles.categoryHeaderChevron}
                      />
                    </View>
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.categoryHeaderSubtitle,
                        {
                          color: colors.creamMuted,
                          fontFamily: "Inter_400Regular",
                        },
                      ]}
                    >
                      {subtitle}
                    </Text>
                  </View>
                </Pressable>
                <Pressable
                  onPress={() => handlePlayMood(category)}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel={`${
                    playActive ? "Stop" : "Play"
                  } ${label} category`}
                  accessibilityState={{ selected: playActive }}
                  style={({ pressed }) => [
                    styles.categoryPlayBtn,
                    {
                      backgroundColor: playActive
                        ? colors.gold
                        : "rgba(212,175,55,0.14)",
                      borderColor: playActive
                        ? colors.gold
                        : "rgba(212,175,55,0.45)",
                      opacity: pressed ? 0.85 : 1,
                    },
                  ]}
                >
                  <Feather
                    name={playActive ? "pause" : "play"}
                    size={14}
                    color={playActive ? colors.deepNavy : colors.gold}
                  />
                </Pressable>
              </View>

              <View style={styles.categoryRows}>
                {visibleRows.map((meditation, idx) => (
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

              {overflowCount > 0 && (
                <Pressable
                  onPress={() => handleToggleCategory(category)}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel={
                    isExpanded
                      ? `Show fewer ${label} meditations`
                      : `View ${overflowCount} more ${label} meditation${
                          overflowCount === 1 ? "" : "s"
                        }`
                  }
                  style={({ pressed }) => [
                    styles.categoryViewAllBtn,
                    {
                      borderColor: "rgba(212,175,55,0.30)",
                      opacity: pressed ? 0.7 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.categoryViewAllText,
                      {
                        color: colors.gold,
                        fontFamily: "Inter_600SemiBold",
                      },
                    ]}
                  >
                    {isExpanded
                      ? "Show less"
                      : `View ${overflowCount} more`}
                  </Text>
                  <Feather
                    name={isExpanded ? "chevron-up" : "chevron-down"}
                    size={14}
                    color={colors.gold}
                  />
                </Pressable>
              )}
            </View>
          );
        })}
      </View>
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
          Emotional Playlists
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
                  styles.moodCardEyebrow,
                  {
                    color: "rgba(255,255,255,0.78)",
                    fontFamily: "Inter_600SemiBold",
                  },
                ]}
              >
                PLAYLIST
              </Text>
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
      </View>
    </React.Fragment>
  );

  const myPlaylistsSection = (
    <React.Fragment key="my-playlists">
      <View style={styles.sectionHeaderWithAction}>
        <View style={styles.sectionHeaderTitleRow}>
          <Text
            style={[
              styles.sectionTitle,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            My Playlists
          </Text>
          <Pressable
            onPress={handleCreatePlaylist}
            hitSlop={8}
            style={({ pressed }) => [
              styles.sectionAddBtn,
              {
                backgroundColor: "rgba(212,175,55,0.14)",
                borderColor: "rgba(212,175,55,0.40)",
                opacity: pressed ? 0.7 : 1,
              },
            ]}
          >
            <Feather name="plus" size={14} color={colors.gold} />
          </Pressable>
        </View>
        <Text
          style={[
            styles.sectionSubtitle,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          Your custom meditation sequences
        </Text>
      </View>

      {playlists.length === 0 ? (
        <Pressable
          onPress={handleCreatePlaylist}
          style={({ pressed }) => [
            styles.emptyPlaylistsCard,
            {
              backgroundColor: "rgba(255,255,255,0.025)",
              borderColor: "rgba(212,175,55,0.28)",
              opacity: pressed ? 0.9 : 1,
            },
          ]}
        >
          <View
            style={[
              styles.emptyPlaylistsIcon,
              {
                backgroundColor: "rgba(212,175,55,0.14)",
                borderColor: "rgba(212,175,55,0.30)",
              },
            ]}
          >
            <Feather name="bookmark" size={20} color={colors.gold} />
          </View>
          <Text
            style={[
              styles.emptyPlaylistsTitle,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Create your first playlist
          </Text>
          <Text
            style={[
              styles.emptyPlaylistsHint,
              {
                color: colors.creamMuted,
                fontFamily: "Inter_400Regular",
              },
            ]}
          >
            Build your own sequence for morning, night, or focus.
          </Text>
          <View
            style={[
              styles.emptyPlaylistsBtn,
              { backgroundColor: colors.gold },
            ]}
          >
            <Feather name="plus" size={13} color={colors.deepNavy} />
            <Text
              style={[
                styles.emptyPlaylistsBtnText,
                {
                  color: colors.deepNavy,
                  fontFamily: "Inter_600SemiBold",
                },
              ]}
            >
              Create your first playlist
            </Text>
          </View>
        </Pressable>
      ) : (
        <View style={styles.playlistList}>
          {playlists.map((playlist) => {
            const ids = playlist.meditationIds;
            const playActive = isPlaylistPlayActive(ids);
            const loopActive = isPlaylistLoopActive(ids);
            const isEmpty = ids.length === 0;

            return (
              <Pressable
                key={playlist.id}
                onPress={() => handleOpenUserPlaylist(playlist.id)}
                accessibilityRole="button"
                accessibilityLabel={`Open ${playlist.name} playlist`}
                style={({ pressed }) => [
                  styles.playlistCard,
                  {
                    backgroundColor: colors.card,
                    borderColor: "rgba(255,255,255,0.10)",
                    opacity: pressed ? 0.92 : 1,
                  },
                ]}
              >
                <View style={styles.playlistCardHeader}>
                  <View
                    style={[
                      styles.playlistThumb,
                      {
                        backgroundColor: "rgba(212,175,55,0.16)",
                        borderColor: "rgba(212,175,55,0.40)",
                      },
                    ]}
                  >
                    <Feather name="music" size={18} color={colors.gold} />
                  </View>
                  <View style={styles.playlistInfo}>
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.playlistName,
                        {
                          color: colors.cream,
                          fontFamily: "Inter_600SemiBold",
                        },
                      ]}
                    >
                      {playlist.name}
                    </Text>
                    <Text
                      style={[
                        styles.playlistMeta,
                        {
                          color: colors.creamMuted,
                          fontFamily: "Inter_400Regular",
                        },
                      ]}
                    >
                      {ids.length}{" "}
                      {ids.length === 1 ? "meditation" : "meditations"}
                    </Text>
                  </View>
                  <Feather
                    name="chevron-right"
                    size={18}
                    color={colors.creamMuted}
                  />
                </View>

                <View style={styles.playlistCardActions}>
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
                      styles.playlistActionBtn,
                      {
                        backgroundColor: isEmpty
                          ? "rgba(255,255,255,0.04)"
                          : playActive
                          ? colors.gold
                          : "rgba(212,175,55,0.14)",
                        borderColor: isEmpty
                          ? "rgba(255,255,255,0.10)"
                          : playActive
                          ? colors.gold
                          : "rgba(212,175,55,0.34)",
                        opacity: isEmpty ? 0.5 : pressed ? 0.85 : 1,
                      },
                    ]}
                  >
                    <Feather
                      name={playActive ? "pause" : "play"}
                      size={12}
                      color={playActive ? colors.deepNavy : colors.gold}
                    />
                    <Text
                      style={[
                        styles.playlistActionText,
                        {
                          color: playActive ? colors.deepNavy : colors.gold,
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
                      styles.playlistActionBtn,
                      {
                        backgroundColor: isEmpty
                          ? "rgba(255,255,255,0.04)"
                          : loopActive
                          ? colors.gold
                          : "rgba(255,255,255,0.05)",
                        borderColor: isEmpty
                          ? "rgba(255,255,255,0.10)"
                          : loopActive
                          ? colors.gold
                          : "rgba(255,255,255,0.18)",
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
                        styles.playlistActionText,
                        {
                          color: loopActive ? colors.deepNavy : colors.cream,
                          fontFamily: "Inter_600SemiBold",
                        },
                      ]}
                    >
                      Loop
                    </Text>
                  </Pressable>

                  <Pressable
                    onPress={(e) => {
                      e.stopPropagation();
                      handleEditPlaylist(playlist.id);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={`Edit ${playlist.name}`}
                    style={({ pressed }) => [
                      styles.playlistActionBtn,
                      {
                        backgroundColor: "rgba(255,255,255,0.05)",
                        borderColor: "rgba(255,255,255,0.18)",
                        opacity: pressed ? 0.85 : 1,
                      },
                    ]}
                  >
                    <Feather name="edit-2" size={12} color={colors.cream} />
                    <Text
                      style={[
                        styles.playlistActionText,
                        {
                          color: colors.cream,
                          fontFamily: "Inter_600SemiBold",
                        },
                      ]}
                    >
                      Edit
                    </Text>
                  </Pressable>
                </View>
              </Pressable>
            );
          })}
        </View>
      )}
    </React.Fragment>
  );

  // Section order is fixed for everyone (see task-175). The Start
  // Listening hero is rendered separately above this block, so the
  // full Library order is:
  //   Start Listening → Emotional Playlists → All Meditations →
  //   My Playlists.
  // The mandated "Start Listening → Emotional Playlists → Meditation
  // list" sequence is preserved intact; My Playlists sits after the
  // meditation list so it doesn't break that scan path. The earlier
  // engaged-vs-new conditional reorder was removed.
  const orderedSections = [
    emotionalPlaylistsSection,
    allMeditationsSection,
    myPlaylistsSection,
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
        ref={scrollRef}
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

        {/* Start Listening — primary entry point */}
        <View
          style={[
            styles.startCard,
            {
              backgroundColor: "rgba(255,255,255,0.025)",
              borderColor: "rgba(212,175,55,0.28)",
            },
          ]}
        >
          <Text
            style={[
              styles.startTitle,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Start Listening
          </Text>
          <Text
            style={[
              styles.startSubtitle,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Press play to begin
          </Text>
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
          <Pressable
            onPress={handleBrowseLibrary}
            accessibilityRole="button"
            accessibilityLabel="Browse library"
            hitSlop={8}
            style={({ pressed }) => [
              styles.browseBtn,
              { opacity: pressed ? 0.6 : 1 },
            ]}
          >
            <Text
              style={[
                styles.browseBtnText,
                {
                  color: colors.creamMuted,
                  fontFamily: "Inter_600SemiBold",
                },
              ]}
            >
              Browse Library
            </Text>
          </Pressable>
        </View>

        {/* Free upsell card — appears just below Start Listening for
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

        {/* ─── Library sections (fixed order — see task-175) ────────────
            Always: Emotional Playlists → All Meditations → My Playlists.
            The earlier engaged-vs-new conditional reorder was removed
            in favor of a single predictable order. The All Meditations
            header keeps its `onLayout` so the "Browse Library"
            affordance still scrolls to it. */}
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

      {/* Quick rename / delete from a My Playlists card */}
      <PlaylistCardMenu
        visible={editPlaylistId !== null}
        playlistId={editPlaylistId}
        onClose={() => setEditPlaylistId(null)}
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
  startCard: {
    borderRadius: 20,
    borderWidth: 1,
    paddingHorizontal: 18,
    paddingVertical: 18,
    gap: 12,
    marginTop: 14,
  },
  startTitle: {
    fontSize: 18,
    lineHeight: 24,
    letterSpacing: -0.2,
  },
  startSubtitle: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: -6,
  },
  startBtnPrimary: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 13,
    borderRadius: 12,
    marginTop: 4,
  },
  startBtnPrimaryText: { fontSize: 14, letterSpacing: 0.2 },
  browseBtn: {
    alignSelf: "center",
    paddingVertical: 6,
    paddingHorizontal: 12,
    marginTop: 2,
  },
  browseBtnText: {
    fontSize: 12,
    letterSpacing: 0.4,
  },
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
  sectionHeaderWithAction: {
    gap: 4,
    marginTop: 32,
    marginBottom: 16,
    paddingRight: 4,
  },
  sectionHeaderTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  sectionAddBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  sectionTitle: {
    fontSize: 18,
    lineHeight: 24,
    letterSpacing: -0.2,
  },
  sectionSubtitle: { fontSize: 12, lineHeight: 16 },
  moodGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 14,
  },
  moodCard: {
    flexBasis: "48%",
    flexGrow: 1,
    height: 200,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 12,
    overflow: "hidden",
    gap: 6,
    justifyContent: "space-between",
  },
  moodCardEyebrow: {
    fontSize: 9,
    letterSpacing: 1.4,
  },
  moodCardLabel: {
    fontSize: 16,
    letterSpacing: -0.2,
  },
  moodCardSubtitle: {
    fontSize: 12,
    lineHeight: 16,
    opacity: 0.92,
    flexGrow: 1,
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
  list: { gap: 16 },
  categoryGroupList: {
    gap: 18,
  },
  categoryGroup: {
    gap: 8,
  },
  categoryHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingRight: 2,
  },
  categoryHeaderTitleRow: {
    flex: 1,
    minHeight: 36,
    justifyContent: "center",
  },
  categoryHeaderText: {
    gap: 2,
  },
  categoryHeaderTitleLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  categoryHeaderTitle: {
    fontSize: 15,
    lineHeight: 20,
    letterSpacing: -0.1,
  },
  categoryCountPill: {
    paddingHorizontal: 7,
    paddingVertical: 1,
    borderRadius: 999,
    borderWidth: 1,
    minWidth: 22,
    alignItems: "center",
  },
  categoryCountText: {
    fontSize: 10,
    letterSpacing: 0.4,
  },
  categoryHeaderChevron: {
    marginLeft: -2,
  },
  categoryHeaderSubtitle: {
    fontSize: 11,
    lineHeight: 14,
  },
  categoryPlayBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  categoryRows: {
    // Spotify-style continuous list — no gap between rows; a hairline
    // separator <View> is rendered between each one in the loop above.
    gap: 0,
    marginTop: 4,
  },
  rowSeparator: {
    height: StyleSheet.hairlineWidth,
    marginHorizontal: 4,
  },
  categoryViewAllBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    alignSelf: "flex-start",
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    marginTop: 4,
  },
  categoryViewAllText: {
    fontSize: 12,
    letterSpacing: 0.2,
  },
  emptyPlaylistsCard: {
    borderRadius: 18,
    borderWidth: 1,
    paddingVertical: 24,
    paddingHorizontal: 20,
    alignItems: "center",
    gap: 10,
  },
  emptyPlaylistsIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyPlaylistsTitle: { fontSize: 15, lineHeight: 20 },
  emptyPlaylistsHint: {
    fontSize: 12,
    lineHeight: 17,
    textAlign: "center",
    paddingHorizontal: 12,
  },
  emptyPlaylistsBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 10,
    marginTop: 6,
  },
  emptyPlaylistsBtnText: { fontSize: 12, letterSpacing: 0.2 },
  playlistList: { gap: 14 },
  playlistCard: {
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderRadius: 14,
    borderWidth: 1,
    gap: 10,
  },
  playlistCardHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  playlistCardActions: {
    flexDirection: "row",
    gap: 6,
  },
  playlistActionBtn: {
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
  playlistActionText: {
    fontSize: 11,
    letterSpacing: 0.2,
  },
  playlistThumb: {
    width: 44,
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  playlistInfo: { flex: 1, gap: 3 },
  playlistName: { fontSize: 14, lineHeight: 18 },
  playlistMeta: { fontSize: 11, lineHeight: 14 },
});
