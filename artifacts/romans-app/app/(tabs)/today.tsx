/**
 * Today screen
 * ────────────
 * Default landing tab introduced in task-505. A calm, low-decision
 * checkpoint that gives the user one obvious action — "Start Today's
 * 10 Minutes" — plus a small focus selector to scope the timed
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
 */

import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { useFocusEffect } from "expo-router";
import React from "react";
import {
  Animated,
  Easing,
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MINI_PLAYER_HEIGHT } from "@/components/MiniPlayer";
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

  const topPad = Platform.OS === "web" ? 67 + 16 : insets.top + 16;
  const baseBotPad = Platform.OS === "web" ? 34 + 220 : insets.bottom + 220;
  const botPad = baseBotPad + (currentTrack ? MINI_PLAYER_HEIGHT + 16 : 0);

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
        {/* Header — matches Library / About cadence (eyebrow → title
            → subtitle) so the new tab feels like part of the same
            family rather than a one-off. */}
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
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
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
            10 minutes to renew your mind
          </Text>
        </View>

        {/* Streak card — small premium summary of the user's daily
            listening streak. Reads from the local streak service;
            nothing here writes. The earn paths fire from
            MeditationContext (timed-session end, ten minutes of real
            listening, full queue completion). */}
        <View
          style={[
            styles.streakCard,
            {
              backgroundColor: "rgba(212,175,55,0.07)",
              borderColor: "rgba(212,175,55,0.40)",
            },
          ]}
          accessibilityRole="summary"
          accessibilityLabel={
            streak.currentStreak > 0
              ? `Current streak ${streak.currentStreak} days. Best ${streak.bestStreak} days.`
              : "Start your streak today."
          }
        >
          <View style={styles.streakRow}>
            <Text
              style={[
                styles.streakPrimary,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              {streak.currentStreak === 0 && streak.bestStreak === 0
                ? "🔥 Start your streak today"
                : `🔥 ${streak.currentStreak} Day Streak`}
            </Text>
            {streak.currentStreak === 0 && streak.bestStreak === 0 ? null : (
              <Text
                style={[
                  styles.streakSecondary,
                  { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
                ]}
              >
                Best: {streak.bestStreak}
              </Text>
            )}
          </View>
        </View>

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

        {/* Cue line / completion line. Swaps copy after a session
            ends so the user gets a calm "you're done for today"
            confirmation that stays visible until the next local
            calendar day. */}
        <View
          style={[
            styles.cueCard,
            {
              backgroundColor: renewalComplete
                ? "rgba(80, 200, 120, 0.07)"
                : "rgba(255,255,255,0.025)",
              borderColor: renewalComplete
                ? "rgba(80, 200, 120, 0.40)"
                : "rgba(212,175,55,0.32)",
            },
          ]}
        >
          <Feather
            name={renewalComplete ? "check-circle" : "sun"}
            size={16}
            color={renewalComplete ? "rgb(80, 200, 120)" : colors.gold}
          />
          <Text
            style={[
              styles.cueText,
              { color: colors.cream, fontFamily: "Inter_500Medium" },
            ]}
          >
            {renewalComplete
              ? "Today's renewal complete."
              : "Press play. Let truth renew your mind today."}
          </Text>
        </View>

        {/* Primary CTA — gold gradient pill matching Library's
            "Hear today's truth" hero. Flips to a calmer inverted
            navy fill + gold text while a session is active so Stop
            reads as a distinct state without competing with the
            idle gold lift. */}
        <Pressable
          onPress={handlePressStart}
          accessibilityRole="button"
          accessibilityLabel={
            isTimedActive
              ? `Stop — Today's session in progress`
              : "Start Today's 10 Minutes"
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
              opacity: pressed ? 0.94 : 1,
              transform: [{ scale: pressed ? 0.985 : 1 }],
            },
          ]}
        >
          {isTimedActive ? (
            <LinearGradient
              colors={["#1E2A40", "#131929"]}
              start={{ x: 0, y: 0 }}
              end={{ x: 0, y: 1 }}
              style={StyleSheet.absoluteFillObject}
            />
          ) : (
            <>
              <LinearGradient
                colors={["#D9BB7E", "#B08344"]}
                start={{ x: 0, y: 0 }}
                end={{ x: 0, y: 1 }}
                style={StyleSheet.absoluteFillObject}
              />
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
                color: isTimedActive ? colors.gold : colors.deepNavy,
                fontFamily: "Inter_700Bold",
              },
            ]}
            numberOfLines={1}
          >
            {isTimedActive ? "Stop" : "Start Today's 10 Minutes"}
          </Text>
        </Pressable>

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

        {/* Focus selector — single-select chips, defaults to All
            Meditations. Five wrap-friendly pills so the row stays
            calm on small screens while reading clearly as one
            choice. */}
        <View style={styles.focusGroup}>
          <Text
            style={[
              styles.focusLabel,
              { color: colors.creamMuted, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            FOCUS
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
                      styles.focusChipText,
                      {
                        color: selected ? colors.gold : colors.cream,
                        fontFamily: selected
                          ? "Inter_600SemiBold"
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

        {/* Community proof card (Task #517). Calm gold-on-navy line
            that lives below the focus selector and above the bottom
            padding. Mirrors the streak / cue card chrome (faint
            gold border, low-opacity gold background, Inter
            typography) so it reads as part of the same family
            without competing with the celebration banner. The line
            is picked by `services/socialProof.ts` and rotates
            day-to-day via the focus effect above — no animation,
            no LiveRegion, no banners. */}
        <View
          style={[
            styles.communityCard,
            {
              backgroundColor: "rgba(212,175,55,0.07)",
              borderColor: "rgba(212,175,55,0.32)",
            },
          ]}
          accessibilityRole="text"
          accessibilityLabel={communityCopy.text}
        >
          <Feather name="users" size={14} color={colors.gold} />
          <Text
            style={[
              styles.communityCardText,
              { color: colors.cream, fontFamily: "Inter_400Regular" },
            ]}
          >
            {communityCopy.text}
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scroll: { paddingHorizontal: 20 },

  header: {
    marginBottom: 18,
    gap: 6,
  },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 1.6,
    textTransform: "uppercase",
  },
  title: {
    fontSize: 28,
    lineHeight: 34,
    letterSpacing: -0.4,
  },
  subtitle: {
    fontSize: 14,
    lineHeight: 20,
    marginTop: 2,
  },

  // Streak card — small premium navy + gold surface that mirrors
  // the cue card treatment so it feels like part of the same
  // family. Sits directly above the cue line.
  streakCard: {
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderRadius: 14,
    borderWidth: 1,
    marginBottom: 10,
  },
  streakRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  streakPrimary: {
    fontSize: 15,
    lineHeight: 20,
    letterSpacing: 0.1,
    flexShrink: 1,
  },
  streakSecondary: {
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.4,
  },

  // Earn celebration banner — calm green-tinted pill that appears
  // once per earn. Same border-radius family as the other cards so
  // it nests cleanly with the surrounding stack.
  celebrationBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 14,
    borderWidth: 1,
    marginBottom: 10,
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

  // Cue / completion card. Soft surface so it reads as a calm hint,
  // not a status banner.
  cueCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderRadius: 14,
    borderWidth: 1,
    marginBottom: 18,
  },
  cueText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    letterSpacing: 0.1,
  },

  // Primary CTA — mirrors Library's hero treatment so the new tab
  // shares one visual vocabulary for the gold-on-navy CTA.
  ctaBtn: {
    minHeight: 60,
    borderRadius: 20,
    paddingVertical: 18,
    paddingHorizontal: 22,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
  },
  ctaBtnIdle: {
    borderColor: "rgba(255,255,255,0.22)",
    shadowColor: "#C9A96E",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.4,
    shadowRadius: 20,
    elevation: 8,
  },
  ctaBtnActive: {
    borderColor: "rgba(201,169,110,0.45)",
    shadowColor: "#0A0E1A",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.35,
    shadowRadius: 14,
    elevation: 4,
  },
  ctaBtnText: {
    fontSize: 17,
    lineHeight: 22,
    letterSpacing: 0.4,
    textAlign: "center",
  },
  ctaEdgeHighlight: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: "rgba(255,255,255,0.55)",
  },

  ctaCaption: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    marginTop: 8,
  },
  ctaCaptionText: {
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.1,
  },

  focusGroup: {
    marginTop: 28,
    gap: 10,
  },
  focusLabel: {
    fontSize: 11,
    letterSpacing: 1.4,
    textTransform: "uppercase",
  },
  focusRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  focusChip: {
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 999,
    borderWidth: 1,
  },
  focusChipText: {
    fontSize: 13,
    letterSpacing: 0.1,
  },

  // Community proof card (Task #517). Mirrors the streak / cue card
  // border-radius family so it nests cleanly with the rest of the
  // navy + gold stack. Sits below the focus selector with a generous
  // top margin so it reads as a calm coda to the page rather than a
  // continuation of the chip row.
  communityCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 14,
    borderWidth: 1,
    marginTop: 28,
  },
  communityCardText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    letterSpacing: 0.1,
  },
});
