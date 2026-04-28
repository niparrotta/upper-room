import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import React from "react";
import {
  ActivityIndicator,
  Image,
  LayoutAnimation,
  Modal,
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
import { PostUpgradeVoiceCard } from "@/components/PostUpgradeVoiceCard";
import { UpgradePromptSheet } from "@/components/UpgradePromptSheet";
import {
  CATEGORY_ICONS,
  CUSTOM_PLAYLIST_GRADIENTS,
  MOOD_GRADIENTS,
} from "@/constants/moods";
import {
  CATEGORY_LABEL,
  MEDITATIONS,
  MeditationCategory,
  TIMED_DURATION_OPTIONS_MIN,
  meditationIndexById,
  useMeditation,
} from "@/context/MeditationContext";
import { useAuth } from "@/context/AuthContext";
import { usePlaylists } from "@/context/PlaylistsContext";
import { useColors } from "@/hooks/useColors";
import { awaitServerTierPremium, useSubscription } from "@/lib/revenuecat";
import { isPremiumUser } from "@/services/access";
import { hasUsedFreeGeneration } from "@/services/api";
import { AnalyticsEvents, track } from "@/services/analytics";
import { isMeditationLockedForUser } from "@/services/meditationAccess";

const CATEGORIES: MeditationCategory[] = ["Identity", "Peace", "Anxiety", "Healing"];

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

function queuesMatch(a: number[], b: number[]) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

// Single source of truth for the playlist-card meta line. Curated mood
// tiles and user-created playlist tiles both use this so the wording
// stays in lockstep ("1 meditation" / "N meditations" / "Empty
// playlist" for empty user playlists).
function formatMeditationCount(count: number): string {
  if (count === 0) return "Empty playlist";
  return `${count} ${count === 1 ? "meditation" : "meditations"}`;
}

export default function LibraryScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const {
    meditations,
    isPlaying,
    loopMode,
    currentQueue,
    currentTrack,
    isPreparing,
    preparingTitle,
    loopAll,
    loopAllTimed,
    playAll,
    timedDurationMin,
    setTimedDurationMin,
    timedRemainingMs,
    stopPlayback,
    customAudioSyncing,
    bulkGenStatus,
    startBulkGenerate,
  } = useMeditation();
  // RC handle for the post-upgrade pre-flight on "Create in My
  // Voice" (task-498). The premium-branch handler refreshes the SDK
  // customerInfo, then awaits a server-side tier convergence (via
  // `awaitServerTierPremium` below) before navigating to Profile,
  // so the bulk loop's first /generate call doesn't race the
  // per-user tier cache and 403 needlessly.
  const { refreshCustomerInfo } = useSubscription();
  // The "Show all (N)" label has to reflect the live catalogue size
  // after the server sync / cache hydration mutates the in-place
  // `MEDITATIONS` array (see MeditationContext task-347 sync). Reading
  // through the context's `meditations` field — which the provider
  // re-emits on every library tick — guarantees this screen re-renders
  // when N changes, instead of relying on an indirect re-render of the
  // module-scoped import. The same render path is used by all three
  // Library view branches (signed-out, signed-in free, signed-in
  // premium), so a single source here keeps the count consistent
  // across tiers (task-456).
  const meditationCount = meditations.length;
  const [syncBannerDismissed, setSyncBannerDismissed] = React.useState(false);
  // Re-arm the dismissal whenever a fresh sync starts (e.g. user signs
  // out and back in, or AppState foreground re-runs the rehydrate).
  React.useEffect(() => {
    if (customAudioSyncing) setSyncBannerDismissed(false);
  }, [customAudioSyncing]);
  const { playlists } = usePlaylists();
  const { user, refresh: refreshAuth } = useAuth();

  // The Library now shows the full catalogue to every user — including
  // free / signed-out — so a premium meditation appears as a locked row
  // (see `MeditationRow`) rather than disappearing entirely. Visibility
  // is universal; entitlement is enforced via the lock state on each
  // row and the playable subset below.
  //
  // `playableMeditations` is the subset that this user can actually
  // queue — it drives Loop All Meditations, mood card Play & Loop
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

  const playableAllIndices = React.useMemo(
    () => playableMeditations.map((m) => MEDITATIONS.indexOf(m)),
    [playableMeditations],
  );

  // Count of meditations per category for the curated playlist tiles.
  // Computed against the full live catalogue (not the playable subset)
  // so the count on the card matches the number of items the user sees
  // when they open the curated playlist detail screen — locked premium
  // rows still appear there for free users, just gated.
  //
  // NOT memoized: the provider mutates the underlying meditation array
  // in place and re-emits via a tick, so the `meditations` reference
  // stays stable across renders. A `useMemo([meditations])` would never
  // recompute when category distribution changes (e.g. Healing grows to
  // 16, Anxiety shrinks to 14) and the tiles would stay frozen at the
  // mount-time bundled fallback — exactly the bug task-482 fixes. The
  // loop is tiny (one pass over the catalogue, ~16 items) so computing
  // it on every render is cheaper than any memo bookkeeping anyway.
  const meditationCountByCategory: Record<MeditationCategory, number> = {
    Identity: 0,
    Peace: 0,
    Anxiety: 0,
    Healing: 0,
  };
  for (const m of meditations) meditationCountByCategory[m.category] += 1;

  // Tier indicator drives the small "Premium" pill and the Free upsell
  // card just below the Loop All Meditations button. Reads the server-stamped
  // tier via `isPremiumUser` (with the email-allowlist mirror as a
  // defensive fallback for older payloads). Signed-out users see no
  // tier pill — the upsell only nudges authenticated free users since
  // the upgrade flow itself starts with a sign-in prompt and the
  // onboarding flow already covers brand-new users.
  const isPremium = !!user && isPremiumUser(user);
  const showFreeUpsell = !!user && !isPremium;
  // Hero "Create your first voice meditation" card is the primary CTA
  // for brand-new free users. Once the user has actually created their
  // first voice meditation, the card is misleading and is hidden on
  // return visits — see task-330. We prefer the authoritative
  // server-stamped `freeGenerationUsed` flag (which also encodes the
  // unlimited-email allowlist via `hasUsedFreeGeneration`) and
  // additionally treat the presence of a saved `customVoiceId` as a
  // legacy "already created" signal for older payloads issued before
  // `freeGenerationUsed` / `meditationGeneratedAt` were stamped — per
  // the task spec. The secondary "Upgrade to Premium" row underneath
  // continues to render via `showFreeUpsell` so the path to Premium
  // stays visible regardless.
  const heroFirstVoiceUsed =
    !!user && (hasUsedFreeGeneration(user) || !!user.customVoiceId);
  const showFirstVoiceHero = showFreeUpsell && !heroFirstVoiceUsed;
  // Signed-out visitors get a voice-first reframe of the Library: the
  // "Create in My Voice" CTA is promoted above the loop button, the
  // header copy switches to lead with the voice promise, and the
  // create-playlist tile is swapped for a sign-in tile. Signed-in
  // users (free or premium) see the existing Library exactly as it is
  // today — see task-215. Single derived flag so each conditional
  // below reads as a clean signed-out branch.
  const isSignedOut = !user;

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

  // Active when the live queue is the full playable catalogue AND the
  // queue-loop mode is engaged — i.e. this is the looping full-catalogue
  // session started by the "Loop continuously" overflow option. Mood
  // and playlist loops also set loopMode === "queue" but their queues
  // won't match the full playable list so they won't trigger this.
  const isLoopAllActive =
    isPlaying &&
    queuesMatch(currentQueue, playableAllIndices) &&
    loopMode === "queue";

  // Active when the user is mid-session on the timed "Just X minutes"
  // shuffle started from the Library primary. The queue is the full
  // playable catalogue (in shuffled order) and loopMode is "timed".
  // Timed sessions started from a card via "Play X minutes from here"
  // share the same playable queue (same set, different order) and so
  // also flip this active — which is the right behavior since the
  // primary's pause control should stop any in-flight timed session.
  const isTimedAllActive =
    isPlaying &&
    currentQueue.length === playableAllIndices.length &&
    loopMode === "timed";

  // "Just X minutes" — primary library entry point (task #389). Calls
  // `loopAllTimed`, which shuffles the playable catalogue and
  // auto-stops at the first track boundary after the user's window
  // (default 10 min) elapses. Tapping again while a timed session is
  // active stops playback so the button doubles as a pause control.
  const handleTimedAll = () => {
    // Suppress the synthetic onPress that some platforms fire on
    // release after a long-press. The long-press has already opened
    // the session options sheet — we must NOT also toggle playback.
    if (longPressedTimedRef.current) {
      longPressedTimedRef.current = false;
      return;
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (isTimedAllActive) {
      stopPlayback();
      return;
    }
    loopAllTimed();
  };

  // "Loop continuously" — overflow option that preserves the legacy
  // Loop-All-Meditations behavior for users who want an open-ended
  // session without a timer.
  const handleLoopAll = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (isLoopAllActive) {
      stopPlayback();
      return;
    }
    // `loopAll` already drops meditations the current user can't play
    // (locked premium tracks for non-premium users — see
    // `filterPlayableIndices` in MeditationContext) and preserves the
    // chosen-meditation-first ordering for users with a custom voice,
    // so this stays a single call.
    loopAll();
  };

  // "Play once" — overflow option that walks the playable catalogue
  // a single time and stops naturally at the end (no looping, no
  // timer). Reuses the existing `playAll` helper.
  const handlePlayOnce = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    playAll();
  };

  // Overflow chevron sits next to the primary "Play X minutes" button
  // and opens a small modal with the two alternative session shapes.
  const [showSessionOptions, setShowSessionOptions] = React.useState(false);
  // Tracks a long-press on the timed primary so the trailing onPress
  // (fired on release in some React Native versions / web) doesn't
  // also start/stop the timed session. Reset shortly after open so
  // the next legitimate tap still works. See task #395 review notes.
  const longPressedTimedRef = React.useRef(false);
  const openSessionOptions = () => {
    Haptics.selectionAsync();
    setShowSessionOptions(true);
  };
  const handleTimedPrimaryLongPress = () => {
    longPressedTimedRef.current = true;
    openSessionOptions();
  };
  const closeSessionOptions = () => setShowSessionOptions(false);

  // Live MM:SS countdown shown under the primary button while a timed
  // session is in flight. Mirrors the player's loop pill so the
  // remaining-time signal is consistent across surfaces.
  const formatRemaining = (ms: number) => {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${s.toString().padStart(2, "0")}`;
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
    router.push("/paywall");
  };

  // Loading state for the premium branch of "Create in My Voice"
  // (task-498). When set, the button shows a spinner + disabled
  // state so the press is unmistakably acknowledged while the
  // pre-flight refresh + server-tier convergence runs. Cleared in
  // `finally` so a thrown error or abandoned navigation can never
  // wedge the button.
  const [creatingInVoice, setCreatingInVoice] = React.useState(false);

  // Shared voice-generation entry point used by both the signed-out
  // hero CTA (task-215) and the signed-in free-user hero (task-216).
  // Routes into "/upgrade" → pick meditation → record → generate.
  // The /upgrade screen itself handles the "sign-in-then-continue"
  // hand-off for guests (picking a meditation pushes to /upgrade/auth
  // when no user is present) and enforces the free-tier "1 free voice
  // generation" cap for signed-in free users, so this CTA reuses all
  // of that wiring instead of forking a parallel flow.
  //
  // Premium-user race: if the local tier flipped to `premium` between
  // the hero render and the press (RC entitlement landed mid-tap), do
  // NOT push to /upgrade — that screen's premium branch is a
  // dead-end "You have Premium" card that orphans the user. Instead
  // route them to the Profile bulk-generate flow with a deep-link
  // param so the "Generate all in my voice" run kicks off
  // automatically (task-483).
  //
  // Post-upgrade orchestration (task-498): for the premium branch we
  // (a) flip a local "creatingInVoice" loading state immediately so
  // the press is visibly acknowledged, (b) await the RC + server
  // tier convergence here — instead of letting Profile race the bulk
  // loop against a stale tier cache and 403 — and (c) pre-fire the
  // bulk run BEFORE navigating so Profile mounts already in the
  // "running" state on first paint. If convergence times out we
  // still navigate; Profile's existing entitlement banner is the
  // safety net rather than the default outcome.
  const handleCreateInMyVoice = async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (!isPremiumUser(user)) {
      router.push("/upgrade");
      return;
    }
    if (creatingInVoice) return;
    setCreatingInVoice(true);
    try {
      // Pull the latest customerInfo from the RC SDK so the
      // optimistic-premium override on AuthContext is in sync with
      // the storefront before we ask the server to confirm the tier.
      try {
        await refreshCustomerInfo();
      } catch {
        // RC SDK failures are non-fatal — the server still gates the
        // /generate calls and the convergence wait below catches
        // up on its own.
      }
      // Block the navigation on the server actually reporting
      // tier=premium (busts the per-user 60s tierCache on every
      // poll). Returns false on timeout, in which case we fall
      // through to navigation and let the Profile entitlement
      // banner act as the safety net.
      await awaitServerTierPremium(refreshAuth);
      // Kick off the bulk run BEFORE navigation so Profile mounts
      // already showing "Generating in your voice…" on first paint.
      // Guarded on `customVoiceId` because runBulkGenerate would
      // otherwise show a "Record your voice first" toast — leave
      // that user on the idle Profile (the Your Voice section will
      // prompt them to record). Skipped if a run is already in
      // flight (e.g. user hammered the button).
      if (
        user?.customVoiceId &&
        bulkGenStatus.state !== "running"
      ) {
        startBulkGenerate(MEDITATIONS.map((m) => m.id));
      }
      router.push("/(tabs)/profile?action=bulk-generate");
    } finally {
      setCreatingInVoice(false);
    }
  };

  // Standalone sign-in entry — same target the Profile tab uses for
  // its "Sign in" tile so the screen treats this as a non-upgrade
  // sign-in (closes the modal back to the originating tab on success
  // rather than continuing into the record-your-voice flow).
  const handleOpenSignIn = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    router.push("/upgrade/auth?entry=profile");
  };

  // Slice the catalogue down to the first 5 rows when collapsed. We
  // iterate the full MEDITATIONS list (locked premium rows included)
  // so the visible 5 stay stable for free / premium users alike — the
  // collapse behavior is purely visual and doesn't reshape the list
  // around access tier (see task-188).
  const canExpandMeditations = meditationCount > COLLAPSED_MEDITATION_COUNT;
  const visibleMeditations = React.useMemo(() => {
    if (!canExpandMeditations || allMeditationsExpanded) return meditations;
    return meditations.slice(0, COLLAPSED_MEDITATION_COUNT);
  }, [allMeditationsExpanded, canExpandMeditations, meditations]);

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
      <View
        style={[
          styles.sectionHeader,
          // For signed-out users, de-emphasize the All Meditations
          // section so it doesn't compete with the voice CTA above
          // (see task-215). Tighter top margin + softer, smaller
          // title; behavior is unchanged — the section still
          // collapses to the first 5 rows by default and supports
          // the same expand/collapse toggle.
          isSignedOut && styles.sectionHeaderQuiet,
        ]}
      >
        <View style={styles.allMeditationsHeaderRow}>
          <Text
            style={[
              styles.sectionTitle,
              isSignedOut && styles.sectionTitleQuiet,
              {
                color: isSignedOut ? colors.creamMuted : colors.cream,
                fontFamily: "Inter_600SemiBold",
              },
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
            isSignedOut && styles.sectionSubtitleQuiet,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          {/* Signed-in free users see a clarifying line so they can tell at
              a glance which rows are playable today and which are gated.
              Premium users and signed-out users keep the original prompt. */}
          {showFreeUpsell
            ? "Free meditations · the rest are Premium"
            : "Tap any track to play"}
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
              // Task-437 — tapping a row in the Library's "All
              // Meditations" list should start a queue containing the
              // full playable catalogue (this meditation first), not
              // a single-track queue. Looping then cycles through
              // the entire library instead of repeating one track.
              playSource="library"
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
              : `Show all ${meditationCount} meditations`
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
              : `Show all (${meditationCount})`}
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
      <View
        style={[
          styles.sectionHeader,
          // When the free upsell block sits directly above this header,
          // tighten the top margin so the four blocks (Loop All →
          // voice card → Premium card → Playlists) share one ~16px
          // rhythm instead of three different gaps (see task-321).
          showFreeUpsell && styles.sectionHeaderFreeUpsell,
        ]}
      >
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
          const label = CATEGORY_LABEL[category];
          const gradient = MOOD_GRADIENTS[category];
          const count = meditationCountByCategory[category];
          const meta = formatMeditationCount(count);
          const iconName = CATEGORY_ICONS[category];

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
              {/* Soft watermark icon in the bottom-right corner — adds
                  the "subtle background detail" the redesign asks for
                  without introducing new colours; tinted cream at very
                  low alpha so it reads as part of the gradient. */}
              <View
                pointerEvents="none"
                style={styles.moodCardWatermark}
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
              >
                <Feather
                  name={iconName}
                  size={84}
                  color={colors.cream}
                />
              </View>
              <View style={styles.moodCardIconChip}>
                <Feather name={iconName} size={16} color={colors.cream} />
              </View>
              <View style={styles.moodCardBody}>
                <Text
                  style={[
                    styles.moodCardLabel,
                    { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  {label}
                </Text>
                <Text
                  numberOfLines={1}
                  style={[
                    styles.moodCardSubtitle,
                    { color: colors.gold, fontFamily: "Inter_500Medium" },
                  ]}
                >
                  {meta}
                </Text>
              </View>
            </Pressable>
          );
        })}

        {/* User-created playlists rendered as colored grid blocks
            after the curated four. Same card layout/sizing as the
            curated cards; gradient palette cycled from
            CUSTOM_PLAYLIST_GRADIENTS so each playlist has a stable
            but distinct colour. The whole card is pressable and
            opens the playlist detail screen — playback happens from
            inside that screen rather than from the card itself. */}
        {playlists.map((playlist, idx) => {
          const ids = playlist.meditationIds;
          const gradient =
            CUSTOM_PLAYLIST_GRADIENTS[idx % CUSTOM_PLAYLIST_GRADIENTS.length];
          const meta = formatMeditationCount(ids.length);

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
              {/* Generic "list" watermark + chip for user playlists so
                  they share the same visual rhythm as the curated four
                  without competing for the curated icon vocabulary. */}
              <View
                pointerEvents="none"
                style={styles.moodCardWatermark}
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
              >
                <Feather name="list" size={84} color={colors.cream} />
              </View>
              <View style={styles.moodCardIconChip}>
                <Feather name="list" size={16} color={colors.cream} />
              </View>
              <View style={styles.moodCardBody}>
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
                  numberOfLines={1}
                  style={[
                    styles.moodCardSubtitle,
                    { color: colors.gold, fontFamily: "Inter_500Medium" },
                  ]}
                >
                  {meta}
                </Text>
              </View>
            </Pressable>
          );
        })}

        {/* Final tile in the playlist grid. Signed-in users get the
            "Create your own playlist" CTA — the standard entry point
            into the playlist builder. Signed-out visitors get a
            "Save your voice and progress" sign-in tile in the same
            slot (see task-215) so the grid framing stays consistent
            but the call-to-action matches what they need first.
            Both share the moodCard footprint so they wrap cleanly
            with the rest of the grid. */}
        {isSignedOut ? (
          <Pressable
            onPress={handleOpenSignIn}
            accessibilityRole="button"
            accessibilityLabel="Sign in to save your voice and progress"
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
              <Feather name="log-in" size={20} color={colors.gold} />
            </View>
            <Text
              style={[
                styles.createPlaylistTitle,
                { color: colors.gold, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Save your voice and progress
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
              Unlock playlists and Premium access
            </Text>
            <View
              style={[
                styles.signInTilePill,
                {
                  backgroundColor: colors.gold,
                  borderColor: colors.gold,
                },
              ]}
            >
              <Text
                style={[
                  styles.signInTilePillText,
                  {
                    color: colors.deepNavy,
                    fontFamily: "Inter_600SemiBold",
                  },
                ]}
              >
                Sign in to continue
              </Text>
            </View>
          </Pressable>
        ) : (
          <Pressable
            onPress={handleCreatePlaylist}
            accessibilityRole="button"
            accessibilityLabel="Add Your Playlist"
            accessibilityHint="Create a new playlist of meditations"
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
              Add Your Playlist
            </Text>
            <Text
              numberOfLines={2}
              style={[
                styles.createPlaylistSubtitle,
                {
                  color: colors.creamMuted,
                  fontFamily: "Inter_400Regular",
                },
              ]}
            >
              Build your own sequence
            </Text>
          </Pressable>
        )}
      </View>
    </React.Fragment>
  );

  // Section order is fixed for everyone. The Loop All Meditations
  // button is rendered separately above this block, so the full
  // Library order is:
  //   Loop All Meditations → Playlists (curated + user-built + create) →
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
                card below instead. Signed-out visitors get a "Try your
                voice free" badge in this slot instead (see task-215) so
                the very first thing they see hints at the voice promise. */}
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
            ) : isSignedOut ? (
              <View
                style={[
                  styles.tryVoicePill,
                  {
                    backgroundColor: "rgba(212,175,55,0.14)",
                    borderColor: "rgba(212,175,55,0.55)",
                  },
                ]}
              >
                <Feather name="mic" size={10} color={colors.gold} />
                <Text
                  style={[
                    styles.tryVoicePillText,
                    {
                      color: colors.gold,
                      fontFamily: "Inter_600SemiBold",
                    },
                  ]}
                >
                  TRY YOUR VOICE FREE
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
            {isSignedOut
              ? "Hear God's truth in your own voice"
              : "Press play or choose a meditation"}
          </Text>
          {isSignedOut ? (
            <Text
              style={[
                styles.headerSupportLine,
                { color: colors.gold, fontFamily: "Inter_500Medium" },
              ]}
            >
              Try it free in seconds
            </Text>
          ) : null}
        </View>

        {/* "Create in My Voice" — primary CTA for signed-out visitors
            only (see task-215). Sits above the loop button so the very
            first action a new user sees is the voice-cloning promise.
            Routes into the existing /upgrade entry point, which itself
            handles the auth-then-continue hand-off when no user is
            present, so we reuse all of the existing flow. Signed-in
            users (free or premium) never see this — their primary
            action stays the loop button below. */}
        {isSignedOut ? (
          <>
            <Pressable
              onPress={handleCreateInMyVoice}
              disabled={creatingInVoice}
              accessibilityRole="button"
              accessibilityLabel="Create in My Voice"
              accessibilityHint="Generate a meditation in your own voice. Free for your first generation."
              accessibilityState={{ busy: creatingInVoice, disabled: creatingInVoice }}
              style={({ pressed }) => [
                styles.startBtnPrimary,
                {
                  backgroundColor: colors.gold,
                  opacity: creatingInVoice ? 0.7 : pressed ? 0.85 : 1,
                },
              ]}
            >
              {creatingInVoice ? (
                <ActivityIndicator size="small" color={colors.deepNavy} />
              ) : (
                <Feather name="mic" size={15} color={colors.deepNavy} />
              )}
              <Text
                style={[
                  styles.startBtnPrimaryText,
                  { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {creatingInVoice ? "Preparing…" : "Create in My Voice"}
              </Text>
            </Pressable>
            <View
              style={styles.loopAllCaption}
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            >
              <Feather name="gift" size={11} color={colors.creamMuted} />
              <Text
                style={[
                  styles.loopAllCaptionText,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_400Regular",
                  },
                ]}
              >
                1 free meditation included
              </Text>
            </View>
          </>
        ) : null}

        {/* Library primary CTA. Task #389 swaps this from "Loop All
            Meditations" to "Just X minutes" — a shuffled, timed
            session over the full playable catalogue that auto-stops
            after the user's window (default 10 min). The chevron
            sitting flush to the right opens a small overflow menu
            with the alternative session shapes ("Loop continuously"
            and "Play once") so users who want the legacy behaviors
            still have a single-tap path to them. Signed-out visitors
            get the same gold-gradient hero treatment (task-453) but
            without the chevron overflow, since the voice CTA above
            already owns their primary slot and the loop is the only
            session shape they have access to (see task-215). */}
        {isSignedOut ? (
          // Signed-out hero primary. Mirrors the signed-in
          // "Hear today's truth" hero so first-time visitors get the
          // same refreshed premium treatment (task-484) — soft gold
          // gradient, hairline edges, calmer inverted active state.
          // The looping behavior still lives in the label copy here
          // because signed-out users don't get the separate caption
          // row below.
          <View style={styles.heroPrimaryRow}>
            <Pressable
              onPress={handleLoopAll}
              accessibilityRole="button"
              accessibilityLabel={
                isLoopAllActive
                  ? "Pause — looping continuously"
                  : "Play — loops continuously"
              }
              accessibilityHint={
                isLoopAllActive
                  ? "Looping all meditations. Tap to stop."
                  : "Plays every meditation and loops continuously until you stop."
              }
              accessibilityState={{ selected: isLoopAllActive }}
              style={({ pressed }) => [
                styles.heroPrimaryBtn,
                isLoopAllActive
                  ? styles.heroPrimaryBtnActive
                  : styles.heroPrimaryBtnIdle,
                {
                  opacity: pressed ? 0.94 : 1,
                  transform: [{ scale: pressed ? 0.985 : 1 }],
                },
              ]}
            >
              {isLoopAllActive ? (
                // Active state: calm inverted navy with a gold
                // hairline + gold text. No top sheen — the calmer
                // surface is what signals "currently playing".
                <LinearGradient
                  colors={["#1E2A40", "#131929"]}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 0, y: 1 }}
                  style={StyleSheet.absoluteFillObject}
                />
              ) : (
                <>
                  {/* Refined two-stop gold gradient — softer luminance
                      drop than the prior three-stop so it reads as a
                      modern premium fill instead of a glossy sheen. */}
                  <LinearGradient
                    colors={["#D9BB7E", "#B08344"]}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 0, y: 1 }}
                    style={StyleSheet.absoluteFillObject}
                  />
                  {/* Crisp 1px top-edge highlight (was a wide white
                      band) — reads as a brushed-metal edge, not a
                      2011 glassy sheen. Pure cosmetic, hidden from
                      a11y. */}
                  <View
                    pointerEvents="none"
                    style={styles.heroPrimaryEdgeHighlight}
                    accessibilityElementsHidden
                    importantForAccessibility="no-hide-descendants"
                  />
                </>
              )}
              <Text
                style={[
                  styles.heroPrimaryBtnText,
                  {
                    color: isLoopAllActive ? colors.gold : colors.deepNavy,
                    fontFamily: "Inter_700Bold",
                  },
                ]}
                numberOfLines={2}
              >
                {isLoopAllActive
                  ? "Pause — looping continuously"
                  : "Play — loops continuously"}
              </Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.heroPrimaryRow}>
            <Pressable
              onPress={handleTimedAll}
              onLongPress={handleTimedPrimaryLongPress}
              delayLongPress={350}
              accessibilityRole="button"
              accessibilityLabel={
                isTimedAllActive
                  ? `Stop — ${timedDurationMin} minute session in progress`
                  : "Hear today's truth"
              }
              accessibilityHint={
                isTimedAllActive
                  ? "Tap to stop the session. Long-press to change session length."
                  : `Shuffles meditations and auto-loops for ${timedDurationMin} minutes. Long-press to change session length.`
              }
              accessibilityState={{ selected: isTimedAllActive }}
              style={({ pressed }) => [
                styles.heroPrimaryBtn,
                isTimedAllActive
                  ? styles.heroPrimaryBtnActive
                  : styles.heroPrimaryBtnIdle,
                {
                  opacity: pressed ? 0.94 : 1,
                  transform: [{ scale: pressed ? 0.985 : 1 }],
                },
              ]}
            >
              {isTimedAllActive ? (
                // Active "Stop listening": inverted navy with a gold
                // hairline border + gold text. Calmer surface, calmer
                // shadow — clearly distinct from the idle gold fill
                // without competing with it visually.
                <LinearGradient
                  colors={["#1E2A40", "#131929"]}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 0, y: 1 }}
                  style={StyleSheet.absoluteFillObject}
                />
              ) : (
                <>
                  {/* Two-stop gold gradient — refined and quieter than
                      the prior three-stop ramp so the button reads as
                      a modern premium CTA instead of a glossy 2011
                      pill. Stays inside the app's gold-on-navy
                      palette. */}
                  <LinearGradient
                    colors={["#D9BB7E", "#B08344"]}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 0, y: 1 }}
                    style={StyleSheet.absoluteFillObject}
                  />
                  {/* Crisp 1px top-edge highlight replaces the legacy
                      wide white sheen band. Reads as a brushed-metal
                      edge, adds depth without the dated gloss. Pure
                      cosmetic, hidden from a11y. */}
                  <View
                    pointerEvents="none"
                    style={styles.heroPrimaryEdgeHighlight}
                    accessibilityElementsHidden
                    importantForAccessibility="no-hide-descendants"
                  />
                </>
              )}
              <Text
                style={[
                  styles.heroPrimaryBtnText,
                  {
                    color: isTimedAllActive ? colors.gold : colors.deepNavy,
                    fontFamily: "Inter_700Bold",
                  },
                ]}
                numberOfLines={1}
              >
                {isTimedAllActive
                  ? "Stop listening"
                  : "Hear today's truth"}
              </Text>
            </Pressable>
            <Pressable
              onPress={openSessionOptions}
              accessibilityRole="button"
              accessibilityLabel="More session options"
              accessibilityHint="Change session length or pick Loop continuously / Play once"
              hitSlop={8}
              style={({ pressed }) => [
                styles.heroPrimaryOverflow,
                {
                  opacity: pressed ? 0.7 : 1,
                },
              ]}
            >
              <Feather name="chevron-down" size={18} color={colors.gold} />
            </Pressable>
          </View>
        )}
        {/* Caption row. Three states:
              • signed-in + timed session running → live "X:XX left" countdown
              • signed-in + loop-all running → "Looping continuously — tap to stop"
              • signed-in + idle → short helper for the timed primary
            Signed-out users keep the message baked into their button label
            so we don't render a redundant caption for them. */}
        {!isSignedOut ? (
          <View
            style={styles.loopAllCaption}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            <Feather
              name={
                isTimedAllActive
                  ? "clock"
                  : isLoopAllActive
                    ? "refresh-cw"
                    : "clock"
              }
              size={11}
              color={colors.creamMuted}
            />
            <Text
              style={[
                styles.loopAllCaptionText,
                {
                  color: colors.creamMuted,
                  fontFamily: "Inter_400Regular",
                },
              ]}
            >
              {isTimedAllActive
                ? `${formatRemaining(timedRemainingMs)} left — tap to stop`
                : isLoopAllActive
                  ? "Looping continuously — tap to stop"
                  : `auto loops for ${timedDurationMin} minutes`}
            </Text>
          </View>
        ) : null}

        {/* Post-upgrade nudge — visible only when a Premium user with a
            voice on file still has missing in-voice audio AND no bulk
            generate is in flight. Renders nothing for everyone else, so
            it never adds noise to the Library for users it doesn't
            apply to. The card itself owns its render policy
            (`PostUpgradeVoiceCard`) — see the component for the full
            condition list. */}
        <View style={styles.postUpgradeWrap}>
          <PostUpgradeVoiceCard />
        </View>

        {/* Signed-in free user: voice-CTA hero + secondary upgrade row.
            Replaces the old single "Upgrade to Premium" upsell card so
            free users see (a) their included voice generation as the
            primary action and (b) the Premium upsell as a secondary
            option, on the same surface (see task-216).
            Premium users and signed-out users render nothing here —
            the guest view and Premium pill cover those branches.
            The hero card itself is further gated by
            `showFirstVoiceHero` so it disappears once the user has
            already used their free generation (task-330); the
            secondary upgrade row below stays visible to all signed-in
            free users. */}
        {showFreeUpsell ? (
          <View style={styles.freeHeroWrap}>
            {showFirstVoiceHero ? (
            <View
              style={[
                styles.freeHeroCard,
                {
                  backgroundColor: "rgba(212,175,55,0.10)",
                  borderColor: "rgba(212,175,55,0.55)",
                },
              ]}
            >
              <View
                style={[
                  styles.freeHeroIcon,
                  {
                    backgroundColor: "rgba(212,175,55,0.20)",
                    borderColor: "rgba(212,175,55,0.55)",
                  },
                ]}
              >
                <Feather name="mic" size={18} color={colors.gold} />
              </View>
              <Text
                style={[
                  styles.freeHeroTitle,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Create your first voice meditation
              </Text>
              <Text
                style={[
                  styles.freeHeroSubtitle,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_400Regular",
                  },
                ]}
              >
                Create 1 meditation in your voice for free
              </Text>
              <Pressable
                onPress={handleCreateInMyVoice}
                disabled={creatingInVoice}
                accessibilityRole="button"
                accessibilityLabel="Create in My Voice"
                accessibilityHint="Opens the voice recording flow to generate one meditation in your own voice"
                accessibilityState={{ busy: creatingInVoice, disabled: creatingInVoice }}
                style={({ pressed }) => [
                  styles.freeHeroCta,
                  {
                    backgroundColor: colors.gold,
                    opacity: creatingInVoice ? 0.7 : pressed ? 0.85 : 1,
                  },
                ]}
              >
                {creatingInVoice ? (
                  <ActivityIndicator size="small" color={colors.deepNavy} />
                ) : (
                  <Feather name="mic" size={15} color={colors.deepNavy} />
                )}
                <Text
                  style={[
                    styles.freeHeroCtaText,
                    {
                      color: colors.deepNavy,
                      fontFamily: "Inter_600SemiBold",
                    },
                  ]}
                >
                  {creatingInVoice ? "Preparing…" : "Create in My Voice"}
                </Text>
              </Pressable>
            </View>
            ) : null}

            {/* Secondary upgrade row — quieter visual weight than the
                hero so the voice generation reads as the primary CTA,
                but still tappable and clearly labeled as the path to
                "more". Routes into the same paywall the upgrade prompt
                sheet uses. Stays visible for all signed-in free users
                even after the hero card is hidden (task-330). */}
            <Pressable
              onPress={handleOpenUpgrade}
              accessibilityRole="button"
              accessibilityLabel="Upgrade to Premium"
              accessibilityHint="Opens the Premium subscription paywall"
              style={({ pressed }) => [
                styles.freeUpgradeRow,
                {
                  backgroundColor: "rgba(255,255,255,0.025)",
                  borderColor: "rgba(212,175,55,0.30)",
                  opacity: pressed ? 0.9 : 1,
                },
              ]}
            >
              <View style={styles.freeUpgradeTextWrap}>
                <Text
                  style={[
                    styles.freeUpgradeHeading,
                    {
                      color: colors.cream,
                      fontFamily: "Inter_600SemiBold",
                    },
                  ]}
                >
                  Want all 60 in your voice?
                </Text>
                <Text
                  style={[
                    styles.freeUpgradeText,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_400Regular",
                    },
                  ]}
                >
                  Premium unlocks all 60 meditations in your own voice.
                </Text>
              </View>
              <View
                style={[
                  styles.freeUpgradeBtn,
                  {
                    backgroundColor: "rgba(212,175,55,0.18)",
                    borderColor: "rgba(212,175,55,0.55)",
                  },
                ]}
              >
                <Feather name="star" size={12} color={colors.gold} />
                <Text
                  style={[
                    styles.freeUpgradeBtnText,
                    {
                      color: colors.gold,
                      fontFamily: "Inter_600SemiBold",
                    },
                  ]}
                >
                  Upgrade to Premium
                </Text>
              </View>
            </Pressable>
          </View>
        ) : null}

        {/* Cloud-rehydrate sync indicator (task-236 step 7).
            Surfaces only on a fresh sign-in / cold start while the
            rehydrate is actively pulling at least one previously-paid
            track from the cloud, so the user understands why their
            voice tracks may take a moment to appear. Dismissible. */}
        {customAudioSyncing && !syncBannerDismissed && (
          <View
            style={[
              styles.statusBar,
              {
                backgroundColor: colors.highlight,
                borderColor: colors.border,
              },
            ]}
          >
            <Feather name="cloud" size={14} color={colors.gold} />
            <Text
              style={[
                styles.statusText,
                { color: colors.gold, fontFamily: "Inter_400Regular" },
              ]}
            >
              Syncing your meditations…
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Dismiss sync notice"
              onPress={() => setSyncBannerDismissed(true)}
              hitSlop={8}
              style={{ marginLeft: "auto" }}
            >
              <Feather name="x" size={14} color={colors.gold} />
            </Pressable>
          </View>
        )}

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

      {/* Overflow modal for the Library primary — surfaces the legacy
          "Loop continuously" and "Play once" session shapes alongside
          the new timed default (task #389). Bottom-sheet style so it
          feels like a contextual menu rather than a full-screen route. */}
      <Modal
        visible={showSessionOptions}
        animationType="fade"
        transparent
        onRequestClose={closeSessionOptions}
      >
        <Pressable
          style={styles.sessionModalBackdrop}
          onPress={closeSessionOptions}
        >
          <Pressable
            style={[
              styles.sessionModalSheet,
              {
                backgroundColor: colors.deepNavy,
                borderColor: colors.border,
              },
            ]}
            onPress={(e) => e.stopPropagation()}
          >
            <Text
              style={[
                styles.sessionModalTitle,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Session options
            </Text>

            {/* Inline duration picker — surfaces the timed window
                length here so users can change "Just X minutes"
                without opening the player and pausing. Mirrors the
                player's DurationPickerModal options (5/10/15/20) and
                writes through `setTimedDurationMin`, which persists
                the value and re-renders the Library primary label.
                Picking a value keeps the sheet open so the user can
                see the active chip update and (optionally) chain a
                "Loop continuously" or "Play once" choice — see
                task #395. */}
            <View style={styles.sessionModalDurationGroup}>
              <Text
                style={[
                  styles.sessionModalSectionLabel,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_600SemiBold",
                  },
                ]}
              >
                Session length
              </Text>
              <View style={styles.sessionModalDurationChips}>
                {TIMED_DURATION_OPTIONS_MIN.map((n) => {
                  const selected = n === timedDurationMin;
                  return (
                    <Pressable
                      key={n}
                      onPress={() => {
                        Haptics.selectionAsync();
                        setTimedDurationMin(n);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={`Set session length to ${n} minutes`}
                      accessibilityState={{ selected }}
                      style={({ pressed }) => [
                        styles.sessionModalDurationChip,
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
                          styles.sessionModalDurationChipText,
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
              <Text
                style={[
                  styles.sessionModalDurationHint,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_400Regular",
                  },
                ]}
              >
                Updates the “Hear today's truth” auto-loop length
              </Text>
            </View>

            <Text
              style={[
                styles.sessionModalSectionLabel,
                styles.sessionModalSectionLabelSpaced,
                {
                  color: colors.creamMuted,
                  fontFamily: "Inter_600SemiBold",
                },
              ]}
            >
              Listen another way
            </Text>
            <Pressable
              onPress={() => {
                closeSessionOptions();
                handleLoopAll();
              }}
              accessibilityRole="button"
              accessibilityLabel="Loop continuously"
              accessibilityHint="Plays every meditation and loops until you stop."
              style={({ pressed }) => [
                styles.sessionModalOption,
                {
                  borderColor: colors.border,
                  opacity: pressed ? 0.7 : 1,
                },
              ]}
            >
              <Feather name="repeat" size={18} color={colors.gold} />
              <View style={styles.sessionModalOptionText}>
                <Text
                  style={[
                    styles.sessionModalOptionTitle,
                    { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  Loop continuously
                </Text>
                <Text
                  style={[
                    styles.sessionModalOptionHint,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_400Regular",
                    },
                  ]}
                >
                  Wraps from the last meditation back to the first
                </Text>
              </View>
            </Pressable>
            <Pressable
              onPress={() => {
                closeSessionOptions();
                handlePlayOnce();
              }}
              accessibilityRole="button"
              accessibilityLabel="Play once"
              accessibilityHint="Plays every meditation a single time and stops."
              style={({ pressed }) => [
                styles.sessionModalOption,
                {
                  borderColor: colors.border,
                  opacity: pressed ? 0.7 : 1,
                },
              ]}
            >
              <Feather name="play" size={18} color={colors.gold} />
              <View style={styles.sessionModalOptionText}>
                <Text
                  style={[
                    styles.sessionModalOptionTitle,
                    { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  Play once
                </Text>
                <Text
                  style={[
                    styles.sessionModalOptionHint,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_400Regular",
                    },
                  ]}
                >
                  Walks the catalogue a single time and stops
                </Text>
              </View>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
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
  // "Try your voice free" pill shown in the eyebrow row for signed-out
  // visitors only (see task-215). Outlined gold rather than filled so
  // it reads as an inviting hint rather than an entitlement label like
  // the PREMIUM pill.
  tryVoicePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingVertical: 3,
    paddingHorizontal: 8,
    borderRadius: 999,
    borderWidth: 1,
  },
  tryVoicePillText: {
    fontSize: 10,
    letterSpacing: 1.4,
  },
  // Small supporting line that sits directly under the header subtitle
  // for signed-out visitors. Pairs with the "Hear a meditation in your
  // own voice" subtitle to nudge new users into the voice CTA.
  headerSupportLine: {
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.2,
    marginTop: 2,
  },
  // Signed-in free user hero + secondary upgrade row (task-216).
  // The hero is the primary, voice-focused CTA; the secondary row is a
  // quieter Premium upsell. Stacked together with a small gap so they
  // read as a single conversion surface even though they're two
  // distinct affordances.
  freeHeroWrap: {
    marginTop: 16,
    gap: 16,
  },
  // Wrapper for the post-upgrade in-voice nudge. Same horizontal
  // rhythm as the free-hero card directly below so the two surfaces
  // never collide when a user transitions from free→premium during a
  // session.
  postUpgradeWrap: {
    marginTop: 16,
  },
  freeHeroCard: {
    borderRadius: 18,
    borderWidth: 1,
    paddingVertical: 18,
    paddingHorizontal: 18,
    gap: 8,
    alignItems: "flex-start",
  },
  freeHeroIcon: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  freeHeroTitle: {
    fontSize: 18,
    lineHeight: 24,
    letterSpacing: -0.3,
  },
  freeHeroSubtitle: {
    fontSize: 13,
    lineHeight: 18,
  },
  freeHeroCta: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 12,
    marginTop: 8,
    alignSelf: "stretch",
  },
  freeHeroCtaText: {
    fontSize: 14,
    letterSpacing: 0.2,
  },
  freeUpgradeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 14,
    borderWidth: 1,
  },
  freeUpgradeTextWrap: {
    flex: 1,
    gap: 2,
  },
  freeUpgradeHeading: {
    fontSize: 13,
    lineHeight: 18,
    letterSpacing: -0.1,
  },
  freeUpgradeText: {
    fontSize: 12,
    lineHeight: 16,
  },
  freeUpgradeBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingVertical: 7,
    paddingHorizontal: 11,
    borderRadius: 999,
    borderWidth: 1,
  },
  freeUpgradeBtnText: {
    fontSize: 11,
    letterSpacing: 0.4,
    textTransform: "uppercase",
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
  // Outlined / lower-emphasis variant of the primary button used for
  // the "Start Listening Instead" loop CTA when a signed-out visitor
  // is on the Library (see task-215). Same footprint as the primary
  // so it slots into the same vertical rhythm, but transparent
  // background + gold border + gold text so it reads clearly as
  // secondary to the gold "Create in My Voice" button above it.
  // Slightly larger top margin (vs. the primary's 16) creates a
  // breathing-room gap that signals "personalized audio OR existing
  // meditations" — two distinct choices rather than a stacked list.
  startBtnSecondary: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 13,
    borderRadius: 12,
    marginTop: 20,
    borderWidth: 1,
  },
  startBtnPrimaryText: { fontSize: 14, letterSpacing: 0.2 },
  // Row container for the "Hear today's truth" hero primary + the
  // chevron overflow. A bit more breathing room above and a wider
  // gap than the legacy timed row so the new, larger button has
  // space to feel premium without crowding the chevron pill.
  heroPrimaryRow: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 10,
    marginTop: 18,
  },
  // The hero primary itself — taller, softer corners, and a diffuse
  // drop-shadow that lifts the CTA above the surrounding cards.
  // Padding is generous on purpose so the touch target reads as the
  // most important action on the page. `overflow: "hidden"` is
  // required so the absolutely-filled gradient + edge highlight
  // stay clipped to the rounded silhouette. Shadow color and
  // opacity are tuned per state below.
  heroPrimaryBtn: {
    flex: 1,
    minHeight: 60,
    borderRadius: 20,
    paddingVertical: 18,
    paddingHorizontal: 22,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
  },
  // Idle-state lift: warm gold glow paired with a thin white-alpha
  // hairline border so the gradient edge reads as crisp metal
  // rather than a flat fill. Shadow is more diffuse than the
  // legacy 14pt radius for a modern premium feel.
  heroPrimaryBtnIdle: {
    borderColor: "rgba(255,255,255,0.22)",
    shadowColor: "#C9A96E",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.4,
    shadowRadius: 20,
    elevation: 8,
  },
  // Active-state lift: calmer navy shadow + a low-alpha gold
  // hairline so the inverted "Stop listening" surface stays
  // clearly distinct without competing with the idle gold glow.
  heroPrimaryBtnActive: {
    borderColor: "rgba(201,169,110,0.45)",
    shadowColor: "#0A0E1A",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.35,
    shadowRadius: 14,
    elevation: 4,
  },
  heroPrimaryBtnText: {
    fontSize: 17,
    lineHeight: 22,
    letterSpacing: 0.4,
    textAlign: "center",
  },
  // Crisp top-edge highlight — a 1px hairline of warm cream sitting
  // along the very top of the button, which reads as a brushed
  // metal edge rather than the legacy wide glossy band. Pure
  // decoration, hidden from a11y.
  heroPrimaryEdgeHighlight: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: "rgba(255,255,255,0.55)",
  },
  // Chevron overflow — paired secondary control. Matches the
  // primary's corner radius and hairline finish so the two read as
  // one cohesive cluster, while the muted gold-tinted fill keeps it
  // visually subordinate to the gold primary. Stretches vertically
  // to match the primary's height.
  heroPrimaryOverflow: {
    width: 48,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(201,169,110,0.45)",
    backgroundColor: "rgba(201,169,110,0.10)",
    alignItems: "center",
    justifyContent: "center",
  },
  sessionModalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.55)",
    justifyContent: "flex-end",
  },
  sessionModalSheet: {
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 36,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    gap: 10,
  },
  sessionModalTitle: {
    fontSize: 16,
    lineHeight: 22,
    letterSpacing: -0.1,
    marginBottom: 4,
  },
  // Wrapper for the inline duration chips at the top of the session
  // options sheet (task #395). Stays loose vertically so the
  // section label, chip row, and helper hint each get a little
  // breathing room without inflating the modal height.
  sessionModalDurationGroup: {
    gap: 8,
    paddingHorizontal: 2,
    paddingBottom: 4,
  },
  sessionModalSectionLabel: {
    fontSize: 11,
    letterSpacing: 1.4,
    textTransform: "uppercase",
  },
  // Adds a little space above the second "Listen another way" label
  // so it visually separates from the duration group above.
  sessionModalSectionLabelSpaced: {
    marginTop: 8,
  },
  sessionModalDurationChips: {
    flexDirection: "row",
    gap: 8,
  },
  sessionModalDurationChip: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  sessionModalDurationChipText: {
    fontSize: 14,
    letterSpacing: 0.1,
  },
  sessionModalDurationHint: {
    fontSize: 12,
    lineHeight: 16,
  },
  sessionModalOption: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingVertical: 14,
    paddingHorizontal: 14,
    borderRadius: 12,
    borderWidth: 1,
  },
  sessionModalOptionText: {
    flex: 1,
    gap: 2,
  },
  sessionModalOptionTitle: {
    fontSize: 15,
    letterSpacing: 0.1,
  },
  sessionModalOptionHint: {
    fontSize: 12,
    lineHeight: 16,
  },
  // Caption sitting just under the Loop All Meditations button. Pairs a
  // small repeat/refresh glyph with a short line of helper copy so users
  // know the queue keeps looping past the last meditation until they
  // stop it (see task-197).
  loopAllCaption: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    marginTop: 8,
  },
  loopAllCaptionText: {
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.1,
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
    marginTop: 40,
    marginBottom: 18,
  },
  // Tighter top spacing for the All Meditations section header when
  // signed-out (see task-215) so it sits closer to the Playlists grid
  // and reads as a quieter subsection rather than a full-weight peer
  // of the voice CTA above. Bottom margin stays the same so the row
  // list itself is unchanged.
  sectionHeaderQuiet: {
    marginTop: 24,
    marginBottom: 10,
  },
  // When the free upsell block is shown above the Playlists section,
  // the default 40px top gap creates an obvious break in the rhythm
  // (Loop All → voice card → Premium card all sit ~16px apart, then
  // a big jump). This override pulls the Playlists header up to match
  // that 16px rhythm. Scoped locally — `sectionHeader` is shared with
  // other branches and stays unchanged (see task-321).
  sectionHeaderFreeUpsell: {
    marginTop: 16,
  },
  sectionTitle: {
    fontSize: 18,
    lineHeight: 24,
    letterSpacing: -0.2,
  },
  // Smaller, softer All Meditations title for signed-out users so it
  // doesn't compete with the voice CTA for visual weight.
  sectionTitleQuiet: {
    fontSize: 14,
    lineHeight: 20,
    letterSpacing: 0,
  },
  sectionSubtitle: { fontSize: 12, lineHeight: 16 },
  // Slightly smaller subtitle to match the quieter title above when
  // signed-out.
  sectionSubtitleQuiet: {
    fontSize: 11,
    lineHeight: 15,
  },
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
  // Premium playlist tile. Locked to a 48% flexBasis with no flexGrow
  // so the grid stays a clean 2-column rhythm even when the row has
  // an odd number of cards (a lone tile in the last row stays half
  // width rather than ballooning). minHeight gives every tile the
  // same generous footprint regardless of content length.
  moodCard: {
    flexBasis: "48%",
    flexGrow: 0,
    minHeight: 158,
    borderRadius: 18,
    borderWidth: 1,
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 16,
    overflow: "hidden",
    justifyContent: "space-between",
  },
  // Body holds title + meta line at the bottom-left of the card.
  // Pushed to the bottom by `justifyContent: space-between` on the
  // parent so the small icon chip sits at the top.
  moodCardBody: {
    gap: 4,
  },
  // Small icon chip at the top-left of each card. Tinted cream on a
  // soft white wash so it reads as a friendly badge against any of
  // the gradient backgrounds without introducing new colours.
  moodCardIconChip: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "rgba(255,255,255,0.10)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.18)",
    alignItems: "center",
    justifyContent: "center",
  },
  // Large, very low-opacity watermark of the same icon in the bottom
  // right corner — the "subtle background detail" the redesign asks
  // for. Pointer events are disabled so it never blocks taps and the
  // entire card stays a single press target.
  moodCardWatermark: {
    position: "absolute",
    right: -10,
    bottom: -14,
    opacity: 0.10,
  },
  moodCardLabel: {
    fontSize: 19,
    lineHeight: 24,
    letterSpacing: -0.3,
  },
  // Meta line ("4 meditations" / "Empty playlist"). Tinted gold so it
  // pops as the secondary line under the title and matches the
  // app-wide gold accent without changing the palette.
  moodCardSubtitle: {
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.3,
    textTransform: "uppercase",
  },
  // "Add Your Playlist" / sign-in tile. Lives in the same 2-column
  // grid as the playlist cards above so it shares the same footprint
  // (minHeight 158, flexBasis 48%). Centers icon + label + helper
  // text vertically; dashed gold border distinguishes it as the
  // empty-state slot.
  createPlaylistCard: {
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingVertical: 14,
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
    fontSize: 15,
    lineHeight: 20,
    letterSpacing: -0.1,
    textAlign: "center",
  },
  createPlaylistSubtitle: {
    fontSize: 11,
    lineHeight: 15,
    textAlign: "center",
    paddingHorizontal: 4,
  },
  // Filled gold pill that sits inside the signed-out "Sign in to
  // continue" tile (see task-215). Reads as the actionable element on
  // the card so the whole tile clearly invites a tap.
  signInTilePill: {
    marginTop: 4,
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 999,
    borderWidth: 1,
  },
  signInTilePillText: {
    fontSize: 11,
    letterSpacing: 0.4,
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
