/**
 * Today screen
 * ────────────
 * Default landing tab introduced in task-505. A calm, low-decision
 * checkpoint that gives the user one obvious action — "Start Today's
 * Renewal" — plus a small focus selector to scope the timed
 * session. Reuses the existing timed-engine wiring on
 * MeditationContext (`loopAllTimed` / `loopCategoryTimed`) so the
 * audio/playback semantics, premium gating, and queue progression
 * match the rest of the app exactly. Nothing new is persisted; the
 * post-session "Today's renewal complete." line is driven by the
 * existing `hasListenedToday()` flag so we don't introduce any new
 * schema or storage keys. As of Task #539 that flag is only stamped
 * on a genuinely completed session — natural timed-session end or
 * crossing the daily 10-minute listening threshold — so an early
 * Stop correctly leaves Today in the "not complete" state.
 *
 * Task #570 — Premium remodel: the surface here is a pure visual
 * upgrade on top of the same effects/handlers/services. Hero, CTA,
 * cards, and chips all received a more mature, Calm/Headspace/Apple
 * leaning treatment, but the wiring is identical to before.
 *
 * Task #590 — Premium reorganization: the page now reads as a true
 * habit-forming home screen. Section order top-to-bottom is hero →
 * focus selector (all five pills always visible) → primary CTA →
 * compact streak card → renew-with-others row → existing content
 * (community caption, celebration banner). Pills got a richer
 * dark-glass / soft-gold treatment, the CTA sits 18–22px below the
 * pills as the page's visual anchor, and spacing follows the
 * spec's hero→pills 20 / pills→CTA 18 / CTA→streak 22 / card→card
 * 16 / horizontal 24 rhythm. All handlers, persistence, streak
 * data sources, and refresh effects are unchanged.
 */

import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { useFocusEffect } from "expo-router";
import React from "react";
import {
  Animated,
  Easing,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MINI_PLAYER_HEIGHT } from "@/components/MiniPlayer";
import { GlassCard } from "@/components/ui/GlassCard";
import { PremiumBackground } from "@/components/ui/PremiumBackground";
import { CATEGORY_LABEL, useMeditation } from "@/context/MeditationContext";
import { useColors } from "@/hooks/useColors";
import { hasListenedToday } from "@/services/listeningTracker";
import {
  consumePendingCelebration,
  getStreakSummary,
  subscribeToStreak,
  type PendingCelebration,
  type StreakSummary,
} from "@/services/streakTracker";
import {
  pickCommunityCardCopy,
  type CommunityCardCopy,
} from "@/services/socialProof";
import {
  getTodayFocus,
  setTodayFocus as persistTodayFocus,
  type TodayFocus,
} from "@/services/todayPreferences";

/**
 * Default copy for the earn celebration banner. Milestone counts
 * (3 / 7 / 14 / 33 / 66) swap the subtitle for the milestone line.
 */
const DEFAULT_CELEBRATION_TITLE = "Day complete.";
const DEFAULT_CELEBRATION_SUBTITLE = "Your renewal streak continues.";
const MILESTONE_SUBTITLES: Record<number, string> = {
  3: "You're building the habit.",
  7: "One week of renewal.",
  14: "Your mind is being trained daily.",
  33: "Thirty three days of renewal.",
  66: "A new pattern is forming.",
};
const CELEBRATION_HOLD_MS = 4000;

// Today's session is fixed at the existing 10-minute default per the
// task spec. The length selector for other surfaces lives elsewhere
// (Library overflow modal); we don't expose duration here.
const TODAY_DURATION_MIN = 10;

// Single-select focus options. "all" maps to the catalogue-wide
// `loopAllTimed`; the four named categories map to
// `loopCategoryTimed(category)`. `TodayFocus` is shared with
// `services/todayPreferences.ts` so the persisted value matches the
// in-memory shape exactly.
//
// Task #590 — all five options are now always visible; the row wraps
// to two lines on narrow widths. The previous "More focus options"
// toggle is gone so the user can see every focus at a glance.
const FOCUS_OPTIONS: { value: TodayFocus; label: string }[] = [
  { value: "all", label: "All" },
  { value: "Identity", label: CATEGORY_LABEL.Identity },
  { value: "Peace", label: CATEGORY_LABEL.Peace },
  { value: "Anxiety", label: CATEGORY_LABEL.Anxiety },
  { value: "Healing", label: CATEGORY_LABEL.Healing },
];

export default function TodayScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const {
    currentTrack,
    timedRemainingMs,
    timedDurationMin,
    setTimedDurationMin,
    loopAllTimed,
    loopCategoryTimed,
    stopPlayback,
    loopMode,
    isPlaying,
  } = useMeditation();

  // Default to "all" pre-hydration so the chip row renders immediately
  // (no skeleton flash) and corrects on the next frame if the user
  // had previously chosen something else. The persisted value is read
  // once at mount via `getTodayFocus()` and then written every time
  // the user picks a different chip — surviving full app restarts.
  const [focus, setFocus] = React.useState<TodayFocus>("all");
  const [renewalComplete, setRenewalComplete] = React.useState(false);
  const [streak, setStreak] = React.useState<StreakSummary>({
    currentStreak: 0,
    bestStreak: 0,
    totalListeningMinutes: 0,
    totalSessionsCompleted: 0,
  });
  const [celebration, setCelebration] =
    React.useState<PendingCelebration | null>(null);
  // Community proof line (Task #517). Picked once on mount, then
  // re-picked each time the tab gains focus so it softly rotates
  // day-to-day without re-rendering on every state change. The
  // picker itself is deterministic by local date, so opening Today
  // multiple times in one day shows the same line.
  const [communityCopy, setCommunityCopy] = React.useState<CommunityCardCopy>(
    () => pickCommunityCardCopy(),
  );

  // Calm fade-in / fade-out for the success banner. Native driver
  // throughout — opacity + transform only — so the rest of the page
  // is never blocked while it shows.
  const celebrationOpacity = React.useRef(new Animated.Value(0)).current;
  const celebrationScale = React.useRef(new Animated.Value(0.96)).current;

  // Mount fade + lift for the page content (Task #570 motion pass).
  // Native driver only — opacity + translateY — so it never blocks
  // the celebration banner or other animations on the screen.
  const mountOpacity = React.useRef(new Animated.Value(0)).current;
  const mountTranslate = React.useRef(new Animated.Value(10)).current;

  // Soft press feedback for the primary CTA (Task #570 motion pass).
  // Animated.Value held outside the renderer so the spring lands
  // smoothly on rapid taps.
  const ctaPressScale = React.useRef(new Animated.Value(1)).current;

  React.useEffect(() => {
    Animated.parallel([
      Animated.timing(mountOpacity, {
        toValue: 1,
        duration: 480,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }),
      Animated.timing(mountTranslate, {
        toValue: 0,
        duration: 520,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
    ]).start();
  }, [mountOpacity, mountTranslate]);

  React.useEffect(() => {
    let cancelled = false;
    getTodayFocus()
      .then((stored) => {
        if (cancelled) return;
        setFocus(stored);
      })
      .catch(() => {
        // Best-effort — leave the "all" default in place on read
        // failure so the screen stays usable.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Force the timed window to 10 minutes whenever Today comes into
  // focus so the CTA's "10 minutes" promise is honored regardless of
  // any earlier user choice on Library or the player. Persists via
  // `setTimedDurationMin` so it sticks across surfaces for the rest
  // of the session — that's intentional and matches what the user
  // sees when they kick off from Today.
  useFocusEffect(
    React.useCallback(() => {
      if (timedDurationMin !== TODAY_DURATION_MIN) {
        setTimedDurationMin(TODAY_DURATION_MIN);
      }
    }, [timedDurationMin, setTimedDurationMin]),
  );

  // Re-check the "listened today" flag every time the tab gains focus
  // and once more when the timed session ends naturally so the cue
  // line swaps to the calm completion copy without restarting the
  // app. Reads the existing `hasListenedToday()` helper — no new
  // storage keys.
  const refreshRenewalState = React.useCallback(() => {
    let cancelled = false;
    hasListenedToday()
      .then((done) => {
        if (!cancelled) setRenewalComplete(done);
      })
      .catch(() => {
        // Best-effort — a storage failure just keeps the cue line
        // showing, which is the safer default.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useFocusEffect(
    React.useCallback(() => {
      const cleanup = refreshRenewalState();
      return cleanup;
    }, [refreshRenewalState]),
  );

  // Re-pick the community line on every tab focus so it rotates
  // calmly across days. The picker is deterministic by local date,
  // so multiple focuses on the same day return the same line — no
  // flicker. No `aggregateData` is passed, so numeric variants stay
  // out of the rotation by default (Task #517).
  useFocusEffect(
    React.useCallback(() => {
      setCommunityCopy(pickCommunityCardCopy());
    }, []),
  );

  // Detect natural session end: when timedRemainingMs transitions
  // back to 0 (and we're no longer mid-playback in timed mode), the
  // engine has stopped at its track boundary. Re-poll the listened
  // flag so the completion line appears immediately.
  const prevRemainingRef = React.useRef(timedRemainingMs);
  React.useEffect(() => {
    if (prevRemainingRef.current > 0 && timedRemainingMs === 0) {
      refreshRenewalState();
    }
    prevRemainingRef.current = timedRemainingMs;
  }, [timedRemainingMs, refreshRenewalState]);

  // ── Streak summary + pending celebration ────────────────────────
  // Re-read the streak summary on focus and whenever the streak
  // service signals an earn so the small streak card stays in sync
  // without polling. Drains any pending celebration on the same
  // beat — if the user earned the streak from another tab, the
  // banner shows the next time they open Today.
  const refreshStreakState = React.useCallback(() => {
    let cancelled = false;
    getStreakSummary()
      .then((summary) => {
        if (!cancelled) setStreak(summary);
      })
      .catch(() => {});
    consumePendingCelebration()
      .then((pending) => {
        if (!cancelled && pending) setCelebration(pending);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useFocusEffect(
    React.useCallback(() => {
      const cleanup = refreshStreakState();
      // Subscribe so an earn event that happens while Today is the
      // active tab (the most common case) updates the card and pops
      // the banner without waiting for a focus change. Task #539:
      // the same emit also fires when the 10-minute listening
      // threshold crosses mid-playback, so re-poll the renewal flag
      // here too — the cue line flips to "renewal complete." the
      // moment the user crosses the threshold, without needing to
      // leave and re-enter the tab.
      const unsubscribe = subscribeToStreak(() => {
        refreshStreakState();
        refreshRenewalState();
      });
      return () => {
        cleanup();
        unsubscribe();
      };
    }, [refreshStreakState, refreshRenewalState]),
  );

  // Drive the calm fade/scale on the celebration banner. When a new
  // celebration arrives, fade in, hold for ~4s, then fade out and
  // clear. A single light haptic fires on display — matches the
  // app's existing success vocabulary in MeditationContext.
  React.useEffect(() => {
    if (!celebration) return;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(
      () => {},
    );
    celebrationOpacity.setValue(0);
    celebrationScale.setValue(0.96);
    const sequence = Animated.sequence([
      Animated.parallel([
        Animated.timing(celebrationOpacity, {
          toValue: 1,
          duration: 280,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(celebrationScale, {
          toValue: 1,
          duration: 320,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
      ]),
      Animated.delay(CELEBRATION_HOLD_MS),
      Animated.timing(celebrationOpacity, {
        toValue: 0,
        duration: 360,
        easing: Easing.in(Easing.quad),
        useNativeDriver: true,
      }),
    ]);
    sequence.start(({ finished }) => {
      if (finished) setCelebration(null);
    });
    return () => {
      sequence.stop();
    };
  }, [celebration, celebrationOpacity, celebrationScale]);

  const celebrationSubtitle = React.useMemo(() => {
    if (!celebration) return DEFAULT_CELEBRATION_SUBTITLE;
    if (celebration.isMilestone && celebration.milestone != null) {
      return (
        MILESTONE_SUBTITLES[celebration.milestone] ??
        DEFAULT_CELEBRATION_SUBTITLE
      );
    }
    return DEFAULT_CELEBRATION_SUBTITLE;
  }, [celebration]);

  // Active when the engine is mid-timed-session. We don't try to
  // distinguish "session started from Today" from "session started
  // elsewhere" — if a timed session is running, the CTA flips to
  // Stop so users have one consistent control surface. Mirrors the
  // Library treatment.
  const isTimedActive = isPlaying && loopMode === "timed";

  const formatRemaining = (ms: number) => {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${s.toString().padStart(2, "0")}`;
  };

  const handlePressStart = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    if (isTimedActive) {
      stopPlayback();
      return;
    }
    if (focus === "all") {
      loopAllTimed();
    } else {
      loopCategoryTimed(focus);
    }
  };

  const handleSelectFocus = (next: TodayFocus) => {
    if (next === focus) return;
    Haptics.selectionAsync().catch(() => {});
    setFocus(next);
    // Fire-and-forget — `persistTodayFocus` swallows storage errors
    // internally, so we don't need to await or surface anything here.
    void persistTodayFocus(next);
  };

  const handleCtaPressIn = () => {
    Animated.spring(ctaPressScale, {
      toValue: 0.975,
      useNativeDriver: true,
      friction: 8,
      tension: 180,
    }).start();
  };

  const handleCtaPressOut = () => {
    Animated.spring(ctaPressScale, {
      toValue: 1,
      useNativeDriver: true,
      friction: 6,
      tension: 140,
    }).start();
  };

  const topPad = Platform.OS === "web" ? 67 + 24 : insets.top + 20;
  const baseBotPad = Platform.OS === "web" ? 34 + 220 : insets.bottom + 220;
  const botPad = baseBotPad + (currentTrack ? MINI_PLAYER_HEIGHT + 16 : 0);

  // Derived streak copy — handled here so the JSX stays calm.
  // Task #590: the compact streak card uses a flame + "Day N Streak"
  // headline, a right-aligned status label that mirrors the existing
  // `renewalComplete` flag, and a smaller helper line. The helper
  // line uses the spec's onboarding copy when no streak exists, and
  // otherwise keeps the existing dynamic phrasing.
  const streakHeadline =
    streak.currentStreak > 0
      ? `Day ${streak.currentStreak} Streak`
      : "Day 0 Streak";
  const streakStatus = renewalComplete ? "Completed today" : "Today not completed";
  const streakHelper =
    streak.currentStreak === 0
      ? "Press play once today to begin your streak."
      : renewalComplete
        ? "You've renewed today."
        : "Press play once today to keep your streak going.";

  return (
    <View style={[styles.container, { backgroundColor: colors.deepNavy }]}>
      <PremiumBackground />

      {/* Sunrise / divine-light ambient — pinned to the top of the
          page above PremiumBackground but below the scroll. Layered
          from a warm cream-gold core out to a soft amber, fading
          into the navy field. Strictly decorative. */}
      <View pointerEvents="none" style={styles.sunriseLayer}>
        <LinearGradient
          colors={[
            "rgba(245, 218, 168, 0.22)",
            "rgba(212, 176, 113, 0.10)",
            "rgba(7, 11, 22, 0)",
          ]}
          start={{ x: 0.5, y: 0 }}
          end={{ x: 0.5, y: 1 }}
          style={StyleSheet.absoluteFillObject}
        />
        <LinearGradient
          colors={[
            "rgba(232, 199, 140, 0.22)",
            "rgba(232, 199, 140, 0)",
          ]}
          start={{ x: 0.2, y: 0.1 }}
          end={{ x: 0.8, y: 0.9 }}
          style={[StyleSheet.absoluteFillObject, { opacity: 0.85 }]}
        />
      </View>

      <ScrollView
        contentContainerStyle={[
          styles.scroll,
          { paddingTop: topPad, paddingBottom: botPad },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <Animated.View
          style={{
            opacity: mountOpacity,
            transform: [{ translateY: mountTranslate }],
          }}
        >
          {/* 1. Hero — eyebrow, large bold title, soft subtitle.
                Strongly left-aligned with generous breathing room
                so the page feels like a calm morning checkpoint. */}
          <View style={styles.header}>
            <Text
              style={[
                styles.eyebrow,
                { color: colors.gold, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              TODAY
            </Text>
            <Text
              style={[
                styles.title,
                { color: colors.cream, fontFamily: "Inter_700Bold" },
              ]}
            >
              Today's Renewal
            </Text>
            <Text
              style={[
                styles.subtitle,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              10 minutes to reset and return to peace.
            </Text>
          </View>

          {/* 2. Focus selector — heading + all five pills, always
                visible, wrapping to two rows on narrow widths. */}
          <View style={styles.focusGroup}>
            <Text
              style={[
                styles.focusLabel,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Choose your focus
            </Text>
            <View
              style={styles.focusRow}
              accessibilityRole="radiogroup"
              accessibilityLabel="Today's session focus"
            >
              {FOCUS_OPTIONS.map((opt) => {
                const selected = opt.value === focus;
                return (
                  <Pressable
                    key={opt.value}
                    onPress={() => handleSelectFocus(opt.value)}
                    accessibilityRole="radio"
                    accessibilityLabel={opt.label}
                    accessibilityState={{ selected }}
                    style={({ pressed }) => [
                      styles.focusChip,
                      selected
                        ? styles.focusChipSelected
                        : styles.focusChipIdle,
                      {
                        opacity: pressed ? 0.85 : 1,
                        transform: [{ scale: pressed ? 0.98 : 1 }],
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.focusChipText,
                        {
                          color: selected ? "#2A1B07" : colors.cream,
                          fontFamily: selected
                            ? "Inter_700Bold"
                            : "Inter_500Medium",
                        },
                      ]}
                    >
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          {/* 3. Primary CTA — full-width gold gradient pill, sits
                directly under the pills as the page's visual
                anchor. Active state inverts to a calm navy fill so
                the user can still distinguish "in progress". */}
          <Animated.View
            style={[
              styles.ctaWrap,
              { transform: [{ scale: ctaPressScale }] },
            ]}
          >
            <Pressable
              onPress={handlePressStart}
              onPressIn={handleCtaPressIn}
              onPressOut={handleCtaPressOut}
              accessibilityRole="button"
              accessibilityLabel={
                isTimedActive
                  ? `Stop — Today's session in progress`
                  : "Start 10 Minute Renewal"
              }
              accessibilityHint={
                isTimedActive
                  ? "Tap to stop today's session."
                  : `Plays a ${TODAY_DURATION_MIN}-minute session for your selected focus.`
              }
              accessibilityState={{ selected: isTimedActive }}
              style={({ pressed }) => [
                styles.ctaBtn,
                isTimedActive ? styles.ctaBtnActive : styles.ctaBtnIdle,
                {
                  opacity: pressed ? 0.96 : 1,
                },
              ]}
            >
              {isTimedActive ? (
                <>
                  <LinearGradient
                    colors={["#1E2A40", "#0F1726"]}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 0, y: 1 }}
                    style={StyleSheet.absoluteFillObject}
                  />
                  <View
                    pointerEvents="none"
                    style={styles.ctaActiveBorder}
                    accessibilityElementsHidden
                    importantForAccessibility="no-hide-descendants"
                  />
                </>
              ) : (
                <>
                  <LinearGradient
                    colors={["#F1D391", "#D9B26B", "#A47A3D"]}
                    locations={[0, 0.55, 1]}
                    start={{ x: 0.1, y: 0 }}
                    end={{ x: 0.9, y: 1 }}
                    style={StyleSheet.absoluteFillObject}
                  />
                  {/* Top inner highlight — gives the button its
                      glassy "lit from above" feel. */}
                  <LinearGradient
                    colors={[
                      "rgba(255,255,255,0.42)",
                      "rgba(255,255,255,0.10)",
                      "rgba(255,255,255,0)",
                    ]}
                    locations={[0, 0.45, 1]}
                    start={{ x: 0.5, y: 0 }}
                    end={{ x: 0.5, y: 1 }}
                    style={[styles.ctaInnerHighlight]}
                    pointerEvents="none"
                  />
                  {/* Crisp 1px hairline along the top edge so the
                      surface reads as a real raised pill. */}
                  <View
                    pointerEvents="none"
                    style={styles.ctaEdgeHighlight}
                    accessibilityElementsHidden
                    importantForAccessibility="no-hide-descendants"
                  />
                </>
              )}
              <Text
                style={[
                  styles.ctaBtnText,
                  {
                    color: isTimedActive ? colors.gold : "#2A1B07",
                    fontFamily: "Inter_700Bold",
                  },
                ]}
                numberOfLines={1}
              >
                {isTimedActive ? "Stop" : "Start 10 Minute Renewal"}
              </Text>
            </Pressable>
          </Animated.View>

          {/* Small, understated trust line directly under the CTA.
              Hidden while a session is running so it doesn't compete
              with the live countdown caption. */}
          {!isTimedActive ? (
            <Text
              style={[
                styles.ctaTrust,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            >
              Used daily by members seeking peace
            </Text>
          ) : null}

          {/* Live countdown caption — only when a timed session is
              actually running. Mirrors Library's `M:SS left — tap to
              stop` line so the signal is consistent across surfaces. */}
          {isTimedActive ? (
            <View
              style={styles.ctaCaption}
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            >
              <Feather name="clock" size={11} color={colors.creamMuted} />
              <Text
                style={[
                  styles.ctaCaptionText,
                  { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
                ]}
              >
                {formatRemaining(timedRemainingMs)} left — tap to stop
              </Text>
            </View>
          ) : null}

          {/* 4. Compact streak card — tighter glass surface with a
                gold outline. Header row carries the flame + day
                count and a right-aligned status label, then a thin
                divider, the dynamic helper line, and the calm
                tagline. Sources are unchanged from before. */}
          <GlassCard
            emphasis
            lifted
            cornerRadius={18}
            borderColor={
              renewalComplete
                ? "rgba(80, 200, 120, 0.40)"
                : "rgba(212,176,113,0.45)"
            }
            style={styles.streakCard}
            accessibilityRole="summary"
            accessibilityLabel={`${streakHeadline}. ${streakStatus}. ${streakHelper}`}
          >
            <View style={styles.streakHeaderRow}>
              <View style={styles.streakHeaderLeft}>
                <Text style={styles.streakFlame}>🔥</Text>
                <Text
                  style={[
                    styles.streakHeadlineText,
                    { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                  ]}
                  numberOfLines={1}
                >
                  {streakHeadline}
                </Text>
              </View>
              <Text
                style={[
                  styles.streakStatusText,
                  {
                    color: renewalComplete
                      ? "rgb(80, 200, 120)"
                      : colors.creamMuted,
                    fontFamily: "Inter_500Medium",
                  },
                ]}
                numberOfLines={1}
              >
                {streakStatus}
              </Text>
            </View>
            <View
              style={[
                styles.streakDivider,
                { backgroundColor: "rgba(212,176,113,0.18)" },
              ]}
            />
            <Text
              style={[
                styles.streakHelperText,
                { color: colors.cream, fontFamily: "Inter_400Regular" },
              ]}
            >
              {streakHelper}
            </Text>
            <Text
              style={[
                styles.streakTaglineText,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              Consistency changes identity.
            </Text>
          </GlassCard>

          {/* 5. Renew with others — slim horizontal glass row. The
                rotating social-proof copy still drives the
                accessibility label so screen readers hear the live
                community line. Visually this is a calm cue card. */}
          <GlassCard
            cornerRadius={16}
            style={styles.communityCard}
            accessibilityRole="text"
            accessibilityLabel={`Renew with others. ${communityCopy.text}`}
          >
            <View style={styles.communityRowInner}>
              <View style={styles.communityIconWrap}>
                <Text style={styles.communityIcon}>👥</Text>
              </View>
              <View style={styles.communityTextWrap}>
                <Text
                  style={[
                    styles.communityHeadline,
                    { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                  ]}
                  numberOfLines={1}
                >
                  Renew with others →
                </Text>
                <Text
                  style={[
                    styles.communitySupport,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_400Regular",
                    },
                  ]}
                  numberOfLines={2}
                >
                  Step into today's renewal with others.
                </Text>
              </View>
            </View>
          </GlassCard>

          {/* 6. Existing content below the fold — celebration banner
                continues to fade in/out exactly as before. */}
          {celebration ? (
            <Animated.View
              pointerEvents="none"
              style={[
                styles.celebrationBanner,
                {
                  opacity: celebrationOpacity,
                  transform: [{ scale: celebrationScale }],
                  backgroundColor: "rgba(80, 200, 120, 0.10)",
                  borderColor: "rgba(80, 200, 120, 0.45)",
                },
              ]}
              accessibilityLiveRegion="polite"
              accessibilityRole="alert"
            >
              <Feather
                name="check-circle"
                size={16}
                color="rgb(80, 200, 120)"
              />
              <View style={styles.celebrationText}>
                <Text
                  style={[
                    styles.celebrationTitle,
                    { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  {DEFAULT_CELEBRATION_TITLE}
                </Text>
                <Text
                  style={[
                    styles.celebrationSubtitle,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_400Regular",
                    },
                  ]}
                >
                  {celebrationSubtitle}
                </Text>
              </View>
            </Animated.View>
          ) : null}
        </Animated.View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  // Spec horizontal page padding — 24 across the whole scroll body.
  scroll: { paddingHorizontal: 24 },

  // Sunrise / divine-light ambient layer — sits above PremiumBackground
  // but below the scroll content. Anchored to the top of the screen so
  // the page reads as if the morning is breaking from the headline.
  sunriseLayer: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: 360,
    overflow: "hidden",
  },

  // ── Hero ───────────────────────────────────────────────────────
  // Hero → focus selector spacing = 20 (the focus group adds the
  // gap; here we keep header bottom margin minimal).
  header: {
    marginTop: 4,
    marginBottom: 20,
    gap: 8,
  },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 2.0,
    textTransform: "uppercase",
  },
  title: {
    fontSize: 34,
    lineHeight: 40,
    letterSpacing: -0.6,
    marginTop: 2,
  },
  subtitle: {
    fontSize: 15,
    lineHeight: 22,
    letterSpacing: 0.1,
    marginTop: 4,
    maxWidth: 320,
  },

  // ── Focus chips ────────────────────────────────────────────────
  // Heading + always-visible row of all five pills.
  focusGroup: {
    gap: 12,
  },
  focusLabel: {
    fontSize: 14,
    lineHeight: 18,
    letterSpacing: 0.1,
  },
  focusRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: 12,
    rowGap: 12,
  },
  focusChip: {
    minHeight: 48,
    paddingVertical: 12,
    paddingHorizontal: 20,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    // Quiet shadow so the pills feel like real surfaces, not flat
    // outlines. Only renders on iOS / Android (web no-ops).
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.18,
    shadowRadius: 4,
    elevation: 2,
  },
  focusChipIdle: {
    backgroundColor: "rgba(15, 22, 38, 0.55)",
    borderColor: "rgba(212,176,113,0.22)",
  },
  focusChipSelected: {
    backgroundColor: "rgba(212,176,113,0.85)",
    borderColor: "rgba(236, 211, 160, 0.95)",
    // Small outer glow on the selected pill so the active focus is
    // unmistakable at a glance.
    shadowColor: "#D4B071",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.45,
    shadowRadius: 10,
    elevation: 5,
  },
  focusChipText: {
    fontSize: 14,
    lineHeight: 18,
    letterSpacing: 0.2,
  },

  // ── Primary CTA ────────────────────────────────────────────────
  // Pills → CTA spacing = 18, anchoring the page.
  ctaWrap: {
    marginTop: 18,
  },
  ctaBtn: {
    minHeight: 64,
    borderRadius: 999,
    paddingVertical: 20,
    paddingHorizontal: 24,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
  },
  ctaBtnIdle: {
    borderColor: "rgba(255,255,255,0.30)",
    shadowColor: "#D4B071",
    shadowOffset: { width: 0, height: 14 },
    shadowOpacity: 0.50,
    shadowRadius: 26,
    elevation: 12,
  },
  ctaBtnActive: {
    borderColor: "rgba(212,176,113,0.40)",
    shadowColor: "#070B16",
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.40,
    shadowRadius: 16,
    elevation: 5,
  },
  ctaBtnText: {
    fontSize: 17,
    lineHeight: 22,
    letterSpacing: 0.4,
    textAlign: "center",
  },
  ctaTrust: {
    marginTop: 12,
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.2,
    textAlign: "center",
    opacity: 0.85,
  },
  ctaInnerHighlight: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: "55%",
  },
  ctaEdgeHighlight: {
    position: "absolute",
    top: 0,
    left: 14,
    right: 14,
    height: StyleSheet.hairlineWidth,
    backgroundColor: "rgba(255,255,255,0.65)",
  },
  ctaActiveBorder: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: "rgba(212,176,113,0.30)",
  },
  ctaCaption: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    marginTop: 10,
  },
  ctaCaptionText: {
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.1,
  },

  // ── Streak card (compact, gold outline) ─────────────────────────
  // CTA → streak card spacing = 22.
  streakCard: {
    marginTop: 22,
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 14,
  },
  streakHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  streakHeaderLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexShrink: 1,
  },
  streakFlame: {
    fontSize: 16,
    lineHeight: 20,
  },
  streakHeadlineText: {
    fontSize: 15,
    lineHeight: 20,
    letterSpacing: -0.1,
    flexShrink: 1,
  },
  streakStatusText: {
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.1,
  },
  streakDivider: {
    height: StyleSheet.hairlineWidth,
    marginTop: 10,
    marginBottom: 10,
  },
  streakHelperText: {
    fontSize: 13.5,
    lineHeight: 19,
    letterSpacing: 0.05,
  },
  streakTaglineText: {
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.15,
    marginTop: 6,
    opacity: 0.85,
  },

  // ── Renew with others (slim glass row, card→card spacing 16) ────
  communityCard: {
    marginTop: 16,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  communityRowInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  communityIconWrap: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(212,176,113,0.16)",
    borderWidth: 1,
    borderColor: "rgba(212,176,113,0.28)",
  },
  communityIcon: {
    fontSize: 16,
    lineHeight: 20,
  },
  communityTextWrap: {
    flex: 1,
    gap: 2,
  },
  communityHeadline: {
    fontSize: 14.5,
    lineHeight: 19,
    letterSpacing: 0.1,
  },
  communitySupport: {
    fontSize: 12.5,
    lineHeight: 17,
    letterSpacing: 0.1,
  },

  // ── Celebration banner ─────────────────────────────────────────
  celebrationBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 14,
    borderWidth: 1,
    marginTop: 16,
  },
  celebrationText: {
    flex: 1,
  },
  celebrationTitle: {
    fontSize: 13,
    lineHeight: 18,
    letterSpacing: 0.1,
  },
  celebrationSubtitle: {
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.1,
    marginTop: 1,
  },
});
