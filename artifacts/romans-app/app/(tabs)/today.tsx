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
const FOCUS_OPTIONS: { value: TodayFocus; label: string }[] = [
  { value: "all", label: "All Meditations" },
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
        if (!cancelled) setFocus(stored);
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
  const hasStreak = streak.currentStreak > 0 || streak.bestStreak > 0;
  const streakHeadline =
    streak.currentStreak > 0
      ? `Day ${streak.currentStreak} Streak`
      : "Day 0 Streak";
  const streakSupport =
    streak.currentStreak > 0
      ? `Best: ${streak.bestStreak} ${streak.bestStreak === 1 ? "day" : "days"}`
      : "Start your journey today";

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
          {/* Hero — bigger title, softer supporting line, more
              breathing room. The eyebrow is kept for continuity with
              Library/About so the family still reads as one app. */}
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
              10 minutes to reset your thoughts and return to peace
            </Text>
          </View>

          {/* Primary CTA — luxurious gold gradient pill. Idle state
              uses a multi-stop warm-gold gradient with an inner top
              highlight and a soft outer gold glow. Active/Stop
              state inverts to a calm navy fill so the user can
              still distinguish "in progress" without competing with
              the idle gold lift. */}
          <Animated.View style={{ transform: [{ scale: ctaPressScale }] }}>
            <Pressable
              onPress={handlePressStart}
              onPressIn={handleCtaPressIn}
              onPressOut={handleCtaPressOut}
              accessibilityRole="button"
              accessibilityLabel={
                isTimedActive
                  ? `Stop — Today's session in progress`
                  : "Start Today's Renewal"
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
                  {/* Top inner highlight — ~36% white at the top
                      edge fading to transparent ~40% down. Gives
                      the button its glassy "lit from above" feel. */}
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
                {isTimedActive ? "Stop" : "Start Today's Renewal"}
              </Text>
            </Pressable>
          </Animated.View>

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

          {/* Streak stat card — large premium glass surface with a
              flame badge, the "Day {N} Streak" headline, a small
              best/zero-state line, and a calm reward sentence at
              the bottom. Reads from the local streak service;
              earn paths still fire from MeditationContext. */}
          <GlassCard
            emphasis
            lifted
            cornerRadius={20}
            borderColor="rgba(212,176,113,0.42)"
            style={styles.streakCard}
            accessibilityRole="summary"
            accessibilityLabel={
              hasStreak
                ? `Current streak ${streak.currentStreak} days. Best ${streak.bestStreak} days.`
                : "Start your streak today."
            }
          >
            <View style={styles.streakRow}>
              <View
                style={[
                  styles.streakBadge,
                  {
                    backgroundColor: hasStreak
                      ? "rgba(212,176,113,0.18)"
                      : "rgba(255,255,255,0.05)",
                    borderColor: hasStreak
                      ? "rgba(212,176,113,0.55)"
                      : "rgba(212,176,113,0.30)",
                  },
                ]}
              >
                <Text style={styles.streakBadgeIcon}>🔥</Text>
              </View>
              <View style={styles.streakBody}>
                <Text
                  style={[
                    styles.streakHeadline,
                    { color: colors.cream, fontFamily: "Inter_700Bold" },
                  ]}
                >
                  {streakHeadline}
                </Text>
                <Text
                  style={[
                    styles.streakSupport,
                    { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
                  ]}
                >
                  {streakSupport}
                </Text>
              </View>
            </View>
            <View
              style={[
                styles.streakDivider,
                { backgroundColor: "rgba(212,176,113,0.18)" },
              ]}
            />
            <Text
              style={[
                styles.streakReward,
                { color: colors.gold, fontFamily: "Inter_500Medium" },
              ]}
            >
              Consistency changes identity.
            </Text>
          </GlassCard>

          {/* Earn celebration banner — appears once when the streak
              flips from "not earned today" to "earned today". Calm
              fade/scale, non-blocking, auto-dismisses after a few
              seconds. Milestone counts swap the subtitle. */}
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

          {/* Daily Reminder card — new visual surface (Task #570).
              Sun icon on the left, "Daily Reminder" eyebrow, and a
              calm reassurance line. Doubles as the renewal-complete
              cue: when `hasListenedToday()` is true, the icon and
              headline swap to the green completion state so the
              existing cue continues to work without an extra card. */}
          <GlassCard
            cornerRadius={18}
            borderColor={
              renewalComplete
                ? "rgba(80, 200, 120, 0.40)"
                : "rgba(212,176,113,0.28)"
            }
            style={{
              ...styles.reminderCard,
              backgroundColor: renewalComplete
                ? "rgba(80, 200, 120, 0.07)"
                : "rgba(255,255,255,0.025)",
            }}
            accessibilityRole="text"
            accessibilityLabel={
              renewalComplete
                ? "Today's renewal complete."
                : "Daily reminder. Press play once today and protect your peace."
            }
          >
            <View
              style={[
                styles.reminderIconWrap,
                {
                  backgroundColor: renewalComplete
                    ? "rgba(80, 200, 120, 0.14)"
                    : "rgba(212,176,113,0.12)",
                  borderColor: renewalComplete
                    ? "rgba(80, 200, 120, 0.45)"
                    : "rgba(212,176,113,0.32)",
                },
              ]}
            >
              <Feather
                name={renewalComplete ? "check-circle" : "sun"}
                size={16}
                color={renewalComplete ? "rgb(80, 200, 120)" : colors.gold}
              />
            </View>
            <View style={styles.reminderBody}>
              <Text
                style={[
                  styles.reminderEyebrow,
                  {
                    color: renewalComplete
                      ? "rgb(80, 200, 120)"
                      : colors.gold,
                    fontFamily: "Inter_600SemiBold",
                  },
                ]}
              >
                {renewalComplete ? "RENEWED TODAY" : "DAILY REMINDER"}
              </Text>
              <Text
                style={[
                  styles.reminderText,
                  { color: colors.cream, fontFamily: "Inter_500Medium" },
                ]}
              >
                {renewalComplete
                  ? "Today's renewal complete."
                  : "Press play once today and protect your peace."}
              </Text>
            </View>
          </GlassCard>

          {/* Focus selector — single-select premium pills, defaults
              to All Meditations. Larger touch target, refined
              borders, and a clearly distinguished selected state
              (gold tint + gold border + bolder type). */}
          <View style={styles.focusGroup}>
            <Text
              style={[
                styles.focusLabel,
                { color: colors.creamMuted, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              CHOOSE YOUR FOCUS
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
                          color: selected ? colors.gold : colors.cream,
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

          {/* Community card (Task #517 + Task #570). Premium glass
              surface with a people icon, "Renew with others"
              headline, and a supporting line driven by the rotating
              social-proof copy so the underlying behaviour is
              preserved. The right-chevron is a subtle affordance —
              nothing is wired to it on purpose; this is purely
              visual presentation per the task spec. */}
          <GlassCard
            cornerRadius={18}
            borderColor="rgba(212,176,113,0.28)"
            style={styles.communityCard}
            accessibilityRole="text"
            accessibilityLabel={`Renew with others. ${communityCopy.text}`}
          >
            <View
              style={[
                styles.reminderIconWrap,
                {
                  backgroundColor: "rgba(212,176,113,0.12)",
                  borderColor: "rgba(212,176,113,0.32)",
                },
              ]}
            >
              <Feather name="users" size={16} color={colors.gold} />
            </View>
            <View style={styles.communityBody}>
              <Text
                style={[
                  styles.communityHeadline,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Renew with others
              </Text>
              <Text
                style={[
                  styles.communitySupport,
                  { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
                ]}
                numberOfLines={2}
              >
                {communityCopy.text}
              </Text>
            </View>
            <Feather
              name="chevron-right"
              size={18}
              color={colors.creamMuted}
              style={styles.communityChevron}
            />
          </GlassCard>
        </Animated.View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scroll: { paddingHorizontal: 20 },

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

  header: {
    marginTop: 4,
    marginBottom: 28,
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

  // ── Primary CTA ────────────────────────────────────────────────
  ctaBtn: {
    minHeight: 68,
    borderRadius: 26,
    paddingVertical: 20,
    paddingHorizontal: 22,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
  },
  ctaBtnIdle: {
    borderColor: "rgba(255,255,255,0.30)",
    shadowColor: "#D4B071",
    shadowOffset: { width: 0, height: 14 },
    shadowOpacity: 0.45,
    shadowRadius: 26,
    elevation: 10,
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
    letterSpacing: 0.5,
    textAlign: "center",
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

  // ── Streak stat card ───────────────────────────────────────────
  streakCard: {
    marginTop: 22,
    paddingHorizontal: 18,
    paddingVertical: 18,
  },
  streakRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
  },
  streakBadge: {
    width: 48,
    height: 48,
    borderRadius: 24,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  streakBadgeIcon: {
    fontSize: 22,
    lineHeight: 26,
  },
  streakBody: {
    flex: 1,
  },
  streakHeadline: {
    fontSize: 19,
    lineHeight: 24,
    letterSpacing: -0.2,
  },
  streakSupport: {
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.4,
    marginTop: 3,
    textTransform: "uppercase",
  },
  streakDivider: {
    height: StyleSheet.hairlineWidth,
    marginTop: 16,
    marginBottom: 12,
  },
  streakReward: {
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.6,
    textAlign: "center",
    textTransform: "uppercase",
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
    marginTop: 12,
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

  // ── Daily Reminder card ────────────────────────────────────────
  reminderCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingHorizontal: 16,
    paddingVertical: 14,
    marginTop: 12,
    borderWidth: 1,
  },
  reminderIconWrap: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  reminderBody: {
    flex: 1,
    gap: 2,
  },
  reminderEyebrow: {
    fontSize: 10,
    lineHeight: 13,
    letterSpacing: 1.4,
    textTransform: "uppercase",
  },
  reminderText: {
    fontSize: 14,
    lineHeight: 19,
    letterSpacing: 0.1,
    marginTop: 2,
  },

  // ── Focus chips ────────────────────────────────────────────────
  focusGroup: {
    marginTop: 28,
    gap: 12,
  },
  focusLabel: {
    fontSize: 11,
    letterSpacing: 1.6,
    textTransform: "uppercase",
  },
  focusRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
  },
  focusChip: {
    paddingVertical: 12,
    paddingHorizontal: 18,
    borderRadius: 999,
    borderWidth: 1,
  },
  focusChipIdle: {
    backgroundColor: "rgba(255,255,255,0.04)",
    borderColor: "rgba(255,255,255,0.10)",
  },
  focusChipSelected: {
    backgroundColor: "rgba(212,176,113,0.20)",
    borderColor: "rgba(212,176,113,0.65)",
  },
  focusChipText: {
    fontSize: 13.5,
    lineHeight: 18,
    letterSpacing: 0.2,
  },

  // ── Community card ─────────────────────────────────────────────
  communityCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingHorizontal: 16,
    paddingVertical: 14,
    marginTop: 28,
    borderWidth: 1,
  },
  communityBody: {
    flex: 1,
    gap: 2,
  },
  communityHeadline: {
    fontSize: 15,
    lineHeight: 20,
    letterSpacing: -0.1,
  },
  communitySupport: {
    fontSize: 12.5,
    lineHeight: 17,
    letterSpacing: 0.1,
    marginTop: 2,
  },
  communityChevron: {
    opacity: 0.7,
  },
});
