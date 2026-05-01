import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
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

import { useAuth } from "@/context/AuthContext";
import { useColors } from "@/hooks/useColors";
import {
  AnalyticsEvents,
  track,
  trackEvent,
  type UpgradePromptSource,
} from "@/services/analytics";
import { pickTrustLine } from "@/services/socialProof";

type Props = {
  visible: boolean;
  /**
   * Optional title of the locked meditation that triggered this sheet.
   * Used to personalise the message — falls back to a generic line when
   * absent.
   */
  meditationTitle?: string | null;
  /**
   * Identifying info about the meditation that triggered the prompt.
   * Forwarded with every Upgrade / Maybe-later analytics event so we
   * can correlate which premium tracks drive the most upgrade intent
   * with what users actually do once the sheet is open. All optional —
   * absent values are simply omitted from the event payload.
   */
  meditationId?: string | null;
  meditationCategory?: string | null;
  /**
   * Where the prompt was opened from. Forwarded with the upgrade /
   * dismiss events so funnels can be sliced by surface (Library vs
   * mood playlist vs user playlist).
   */
  source?: UpgradePromptSource | null;
  onClose: () => void;
};

/**
 * UpgradePromptSheet
 * ──────────────────
 * Persistent (no auto-dismiss) bottom-sheet shown when a free /
 * signed-out user taps a locked premium meditation row anywhere in
 * the app — Library, mood playlist, user playlist. The "Upgrade" CTA
 * routes into the existing `/upgrade` flow; the secondary control
 * just dismisses the sheet so users can keep browsing.
 *
 * Design language matches `AddToPlaylistSheet` / `MeditationActionsMenu`
 * so the prompt feels native to the app rather than a one-off
 * paywall pop-up.
 */
export function UpgradePromptSheet({
  visible,
  meditationTitle,
  meditationId,
  meditationCategory,
  source,
  onClose,
}: Props) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  // Server-side analytics needs the caller's bearer token. Signed-out
  // visitors can also see the prompt (the route is auth-gated, so
  // their server-side write will simply no-op inside `trackEvent`)
  // but the local `track()` log still fires for parity with today.
  const { token } = useAuth();

  // Light social proof trust line (Task #517). Same module the
  // paywall pulls from so editing the copy in one place updates
  // both surfaces. Pinned for the lifetime of the mount via
  // `useMemo` so the line never flickers between renders triggered
  // by the parent (e.g. the same sheet is reopened with a different
  // meditation).
  const trustLine = React.useMemo(
    () => pickTrustLine({ context: "upgrade_prompt" }),
    [],
  );

  // Build the analytics payload once per render so every event from this
  // sheet carries the same identifying fields. `track()` ignores
  // undefined values implicitly via the sink, but we keep this strict
  // so dashboards see a consistent shape.
  const eventProps = {
    meditation_id: meditationId ?? null,
    mood: meditationCategory ?? null,
    source: source ?? null,
  };

  const handleUpgrade = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    track(AnalyticsEvents.UPGRADE_PROMPT_UPGRADE_TAPPED, eventProps);
    // Mirror the local `track()` log to the server-side analytics
    // table (task #549) so the prompt-to-paid funnel is queryable
    // alongside the voice-sample events. Fire-and-forget — never await.
    void trackEvent(
      token,
      AnalyticsEvents.UPGRADE_PROMPT_UPGRADE_TAPPED,
      eventProps,
    );
    onClose();
    // Forward the originating prompt context to the upgrade flow so it
    // can fire `upgrade_started` / `upgrade_completed` with the same
    // `meditation_id` / `mood` / `source` slice the prompt-shown event
    // used. Router params are always strings, so we omit any field
    // that's null/undefined and let the receiver default it back to
    // null — that keeps the URL clean and avoids the literal string
    // "null" leaking into analytics.
    const params: Record<string, string> = {};
    if (meditationId) params.prompt_meditation_id = meditationId;
    if (meditationCategory) params.prompt_mood = meditationCategory;
    if (source) params.prompt_source = source;
    router.push({ pathname: "/paywall", params });
  };

  const handleClose = () => {
    Haptics.selectionAsync();
    const dismissProps = {
      ...eventProps,
      dismiss_method: "maybe_later" as const,
    };
    track(AnalyticsEvents.UPGRADE_PROMPT_DISMISSED, dismissProps);
    void trackEvent(
      token,
      AnalyticsEvents.UPGRADE_PROMPT_DISMISSED,
      dismissProps,
    );
    onClose();
  };

  // Backdrop / hardware-back dismissal is also a "no thanks" signal, but
  // a softer one than tapping the labeled CTA. Tag it separately so we
  // can see how many users opt out by tapping outside the sheet.
  const handleBackdropDismiss = () => {
    const dismissProps = {
      ...eventProps,
      dismiss_method: "backdrop" as const,
    };
    track(AnalyticsEvents.UPGRADE_PROMPT_DISMISSED, dismissProps);
    void trackEvent(
      token,
      AnalyticsEvents.UPGRADE_PROMPT_DISMISSED,
      dismissProps,
    );
    onClose();
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={handleBackdropDismiss}
    >
      {/* Backdrop tap dismisses — same affordance as the other sheets.
          The sheet itself stops the press from propagating so taps on
          buttons inside don't accidentally close it. */}
      <Pressable style={styles.backdrop} onPress={handleBackdropDismiss}>
        <Pressable
          onPress={() => {}}
          style={[
            styles.sheet,
            {
              backgroundColor: colors.midNavy,
              borderColor: "rgba(212,175,55,0.40)",
              paddingBottom: Platform.OS === "web" ? 24 : insets.bottom + 16,
            },
          ]}
        >
          <View style={styles.handleWrap}>
            <View
              style={[styles.handle, { backgroundColor: colors.creamMuted }]}
            />
          </View>

          <View
            style={[
              styles.lockBadge,
              {
                backgroundColor: "rgba(212,175,55,0.18)",
                borderColor: "rgba(212,175,55,0.55)",
              },
            ]}
          >
            <Feather name="lock" size={18} color={colors.gold} />
          </View>

          <Text
            style={[
              styles.eyebrow,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            PREMIUM MEDITATION
          </Text>

          <Text
            style={[
              styles.title,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Want to hear these in your voice?
          </Text>
          <Text
            style={[
              styles.body,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            {meditationTitle
              ? `“${meditationTitle}” is a Premium meditation. Upgrade for access to all 60 meditations in your own voice.`
              : "Upgrade to Premium for access to all 60 meditations in your own voice."}
          </Text>

          {/* Light social proof trust line (Task #517). Sits under
              the description so the soft sell carries through both
              the paywall and the prompt that opens it. Same
              `creamMuted` Inter treatment — no badges, no icons. */}
          <Text
            style={[
              styles.trustLine,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
            accessibilityRole="text"
          >
            {trustLine.text}
          </Text>

          <Pressable
            onPress={handleUpgrade}
            accessibilityRole="button"
            accessibilityLabel="Upgrade to Premium"
            style={({ pressed }) => [
              styles.cta,
              { backgroundColor: colors.gold, opacity: pressed ? 0.85 : 1 },
            ]}
          >
            <Feather name="star" size={16} color={colors.deepNavy} />
            <Text
              style={[
                styles.ctaText,
                { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Upgrade
            </Text>
          </Pressable>

          <Pressable
            onPress={handleClose}
            accessibilityRole="button"
            accessibilityLabel="Maybe later"
            hitSlop={6}
            style={({ pressed }) => [
              styles.dismiss,
              { opacity: pressed ? 0.6 : 1 },
            ]}
          >
            <Text
              style={[
                styles.dismissText,
                { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
              ]}
            >
              Maybe later
            </Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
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
    paddingHorizontal: 22,
    paddingTop: 8,
    gap: 10,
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
  lockBadge: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 1.6,
    textTransform: "uppercase",
  },
  title: {
    fontSize: 22,
    lineHeight: 28,
    letterSpacing: -0.3,
  },
  body: {
    fontSize: 14,
    lineHeight: 20,
    marginTop: 2,
    marginBottom: 8,
  },
  trustLine: {
    fontSize: 13,
    lineHeight: 18,
    letterSpacing: 0.1,
    marginTop: -2,
    marginBottom: 8,
  },
  cta: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 14,
    borderRadius: 14,
  },
  ctaText: {
    fontSize: 15,
    letterSpacing: 0.2,
  },
  dismiss: {
    alignSelf: "center",
    paddingVertical: 10,
    paddingHorizontal: 16,
    marginTop: 2,
  },
  dismissText: {
    fontSize: 13,
    letterSpacing: 0.2,
  },
});
