/**
 * Profile screen
 * ──────────────
 * Account info, default-voice setting, custom-voice status + delete,
 * sign-in/up entry point, and sign-out.
 *
 * The full record/clone/generate flow lives at /upgrade — this screen
 * only summarises status and links into it.
 */

import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import {
  useFocusEffect,
  useLocalSearchParams,
  useRouter,
} from "expo-router";
import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Image,
  LayoutAnimation,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  UIManager,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { KeyboardAwareScrollViewCompat } from "@/components/KeyboardAwareScrollViewCompat";
import { MINI_PLAYER_HEIGHT } from "@/components/MiniPlayer";
import { ReminderPromptSheet } from "@/components/ReminderPromptSheet";
import { useAuth } from "@/context/AuthContext";
import {
  MEDITATIONS,
  useMeditation,
  type BulkGenStatus,
} from "@/context/MeditationContext";
import { useOnboarding } from "@/context/OnboardingContext";
import { useColors } from "@/hooks/useColors";
import {
  LEGAL_PRIVACY_URL,
  LEGAL_TERMS_URL,
  openLegalUrl,
} from "@/lib/legal";
import {
  awaitServerTierPremium,
  classifyRevenueCatError,
  convergeServerTierInBackground,
  getRevenueCatDiagnostics,
  type RevenueCatErrorClassification,
  useSubscription,
} from "@/lib/revenuecat";
import { isOwnerEmail, isPremiumUser } from "@/services/access";
import {
  apiDeleteVoice,
  apiUpdateProfile,
  hasUsedFreeGeneration,
  isApiHttpError,
} from "@/services/api";
import {
  getPushReminderTime,
  getPushRemindersPreference,
  setMarketingEmailConsent,
  setProductEmailConsent,
  setPushReminderTime,
  setPushRemindersEnabled,
} from "@/services/userPreferences";
import {
  pickProfileInsight,
  type ProfileInsightStats,
} from "@/services/socialProof";
import {
  getWeeklyComparison,
  type WeeklyComparison,
} from "@/services/listeningTracker";
import {
  getStreakSummary,
  subscribeToStreak,
  type StreakSummary,
} from "@/services/streakTracker";
import { useFavorites } from "@/context/FavoritesContext";
import type { DefaultVoice, VoicePreference } from "@/services/bundledAudio";
// `notifications.ts` is intentionally still imported here for the
// OS-permission + prompt-bookkeeping helpers. Those legitimately
// belong to the OS / scheduler layer (not "preferences"), so they
// don't flow through `userPreferences`. The reminder toggle + window
// (preference state) DO go through `userPreferences` so there's only
// one path to read or write them — see Task #516.
import {
  getNotificationPermissionStatus,
  getReminderPromptShown,
  markReminderPromptShown,
} from "@/services/notifications";
import {
  PROFILE_REMINDERS_COPY,
  REMINDER_WINDOW_LABELS,
  type ReminderWindow,
} from "@/services/notificationsCopy";

// LayoutAnimation needs to be opted in on Android so the collapsible Plan
// block animates smoothly (no-op on iOS, idempotent at module scope).
if (
  Platform.OS === "android" &&
  UIManager.setLayoutAnimationEnabledExperimental
) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

// ─── Bulk-generate sub-component ──────────────────────────────────────────
// Lives in this file (kept colocated with the only screen that renders it)
// because it only consumes state already passed in via props — no extra
// context plumbing — and stays small enough to read inline. State for the
// run itself lives on MeditationContext so leaving Profile and coming back
// keeps the live progress visible.

interface BulkGenerateBlockProps {
  colors: ReturnType<typeof useColors>;
  status: BulkGenStatus;
  onStart: () => void;
  onCancel: () => void;
  onRetry: () => void;
  onDismiss: () => void;
  /**
   * Invoked from the entitlement-stopped completion shape (the
   * "Finishing up your upgrade" Retry button — task-483). Re-runs
   * RevenueCat restore, force-refreshes the server-side `tier` so a
   * follow-up /generate sees the user as Premium, and replays the
   * failed items in the same gesture.
   */
  onRestorePurchases: () => void;
  /**
   * Invoked from the auth-stopped completion shape (server returned
   * 401). Sends the user to the sign-in screen so they can refresh
   * their token before retrying.
   */
  onSignInAgain: () => void;
  /**
   * Invoked from a "premium not yet recognised" completion AFTER the
   * user taps Restore — so they can immediately re-attempt the bulk
   * generate without manually going back to the start.
   */
  isRestoringEntitlement: boolean;
}

// ─── Subscription management rows ─────────────────────────────────────────
// Sit inside the Plan card and call into RevenueCat for the underlying
// actions. Restore is shown for everyone (a returning user with a prior
// purchase needs it before they're recognised as Premium); Manage is
// only meaningful when there's an active subscription with a
// store-provided management URL.

function RestorePurchasesRow({
  colors,
  isPremium,
  onError,
  onShowDiagnostics,
}: {
  colors: ReturnType<typeof useColors>;
  /** Already-Premium users (e.g. unlimited-email accounts) should
   *  never see a "credentials issue" / "Invalid API Key" warning
   *  when they tap Restore — the entitlement is already active, the
   *  SDK error is noise. We swap in a calm "You're already Premium"
   *  message instead. */
  isPremium: boolean;
  /** Bubble the raw classification up so the parent's diagnostic
   *  long-press alert can include the underlying error code/message
   *  for support to read back. */
  onError?: (err: RevenueCatErrorClassification) => void;
  /** Opens the parent's diagnostic alert. Surfaced as a discreet
   *  "Show details" link below a credentials/unknown error so users
   *  who want the underlying SDK text can still get it without
   *  having to discover the long-press affordance. */
  onShowDiagnostics: () => void;
}) {
  const { restore, isRestoring, refreshCustomerInfo } = useSubscription();
  const { refresh } = useAuth();
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeTone, setNoticeTone] = useState<"info" | "error">("info");
  const [showDetailsLink, setShowDetailsLink] = useState(false);
  const busy = isRestoring;

  const handleRestore = async () => {
    setNotice(null);
    setShowDetailsLink(false);
    try {
      const info = await restore();
      const hasPremium = Boolean(info.entitlements.active.premium);
      await refreshCustomerInfo();
      if (hasPremium) {
        // Unlock immediately on the strength of the RevenueCat client
        // confirmation (Task #461). Refreshing customerInfo lets the
        // SubscriptionProvider effect flip AuthContext's optimistic
        // tier override, so the Library locks, Upgrade button and
        // success message all agree at the same instant. Background
        // convergence keeps the server-stamped `tier` in sync silently.
        convergeServerTierInBackground(refresh);
        setNoticeTone("info");
        setNotice("Premium restored — enjoy!");
      } else {
        // Nothing for the server to catch up to — skip background convergence.
        await refresh();
        setNoticeTone("info");
        setNotice("No active Premium subscription found on this account.");
      }
    } catch (err) {
      const classification = classifyRevenueCatError(err);
      onError?.(classification);
      // Premium users don't need to see a "credentials issue" — their
      // entitlement is already active (often via the unlimited-email
      // allowlist), so a failed Restore round-trip is purely cosmetic.
      if (isPremium && classification.kind === "credentials") {
        setNoticeTone("info");
        setNotice("You're already Premium — nothing to restore.");
        return;
      }
      setNoticeTone("error");
      setNotice(classification.friendlyMessage);
      // Offer a discreet way to see the raw SDK error for any
      // non-cancellation failure — useful for support to ask the
      // user to read back the underlying code/message.
      setShowDetailsLink(!classification.userCancelled);
    }
  };

  return (
    <View style={styles.subscriptionRowWrap}>
      <Pressable
        onPress={handleRestore}
        disabled={busy}
        accessibilityRole="button"
        accessibilityLabel="Restore purchases"
        style={({ pressed }) => [
          styles.subscriptionRow,
          {
            borderColor: "rgba(212,175,55,0.30)",
            opacity: pressed || busy ? 0.7 : 1,
          },
        ]}
      >
        {busy ? (
          <ActivityIndicator size="small" color={colors.gold} />
        ) : (
          <Feather name="refresh-ccw" size={14} color={colors.gold} />
        )}
        <Text
          style={[
            styles.subscriptionRowText,
            { color: colors.cream, fontFamily: "Inter_500Medium" },
          ]}
        >
          Restore purchases
        </Text>
      </Pressable>
      {notice ? (
        <Text
          style={[
            styles.subscriptionNotice,
            {
              color:
                noticeTone === "error" ? "#F2A6A6" : colors.creamMuted,
              fontFamily: "Inter_400Regular",
            },
          ]}
        >
          {notice}
        </Text>
      ) : null}
      {showDetailsLink ? (
        <Pressable
          onPress={onShowDiagnostics}
          accessibilityRole="button"
          accessibilityLabel="Show subscription diagnostic details"
          hitSlop={8}
          style={({ pressed }) => ({
            alignSelf: "center",
            opacity: pressed ? 0.6 : 1,
          })}
        >
          <Text
            style={[
              styles.subscriptionNotice,
              {
                color: colors.creamMuted,
                fontFamily: "Inter_500Medium",
                textDecorationLine: "underline",
              },
            ]}
          >
            Show details
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function ManageSubscriptionRow({
  colors,
}: {
  colors: ReturnType<typeof useColors>;
}) {
  const { customerInfo } = useSubscription();
  const managementURL = customerInfo?.managementURL ?? null;

  const handleManage = async () => {
    if (!managementURL) {
      Alert.alert(
        "Manage subscription",
        Platform.OS === "ios"
          ? "Open the Settings app and tap your Apple ID → Subscriptions to manage your Romans 12:2 Premium subscription."
          : "Open the Google Play Store, tap your profile and choose Payments & subscriptions → Subscriptions to manage Romans 12:2 Premium.",
      );
      return;
    }
    try {
      await Linking.openURL(managementURL);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Could not open the subscription page.";
      Alert.alert("Manage subscription", msg);
    }
  };

  return (
    <View style={styles.subscriptionRowWrap}>
      <Pressable
        onPress={handleManage}
        accessibilityRole="button"
        accessibilityLabel="Manage subscription"
        style={({ pressed }) => [
          styles.subscriptionRow,
          styles.upgradeCta,
          {
            borderColor: "rgba(212,175,55,0.45)",
            opacity: pressed ? 0.85 : 1,
          },
        ]}
      >
        <Feather name="external-link" size={14} color={colors.gold} />
        <Text
          style={[
            styles.subscriptionRowText,
            { color: colors.cream, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          Manage subscription
        </Text>
      </Pressable>
    </View>
  );
}

function BulkGenerateBlock({
  colors,
  status,
  onStart,
  onCancel,
  onRetry,
  onDismiss,
  onRestorePurchases,
  onSignInAgain,
  isRestoringEntitlement,
}: BulkGenerateBlockProps) {
  if (status.state === "running") {
    const pct =
      status.total > 0
        ? Math.min(100, Math.round((status.currentIndex / status.total) * 100))
        : 0;
    return (
      <View
        style={[
          styles.bulkGenBlock,
          {
            backgroundColor: "rgba(212,175,55,0.06)",
            borderColor: "rgba(212,175,55,0.40)",
          },
        ]}
      >
        <View style={styles.bulkGenHeader}>
          <ActivityIndicator size="small" color={colors.gold} />
          <Text
            style={[
              styles.bulkGenTitle,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Generating {status.currentIndex} of {status.total} in your voice…
          </Text>
        </View>
        <View
          style={[
            styles.bulkGenProgressTrack,
            { backgroundColor: "rgba(255,255,255,0.08)" },
          ]}
        >
          <View
            style={[
              styles.bulkGenProgressFill,
              { width: `${pct}%`, backgroundColor: colors.gold },
            ]}
          />
        </View>
        <Text
          style={[
            styles.bulkGenSubtle,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          You can leave this screen — generation keeps running.
        </Text>
        <Pressable
          onPress={onCancel}
          accessibilityRole="button"
          accessibilityLabel="Cancel bulk generation"
          style={({ pressed }) => [
            styles.btnSecondary,
            {
              backgroundColor: "rgba(255,255,255,0.04)",
              borderColor: "rgba(255,255,255,0.18)",
              opacity: pressed ? 0.85 : 1,
            },
          ]}
        >
          <Feather name="x" size={14} color={colors.cream} />
          <Text
            style={[
              styles.btnSecondaryText,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Cancel
          </Text>
        </Pressable>
      </View>
    );
  }

  if (status.state === "completed") {
    // Five completion shapes, all rendered in the same block:
    //   • Up-to-date (nothing to do)         → success row + Dismiss
    //   • All-success (some new ones)        → success row + Dismiss
    //   • Per-item failures (no early stop)  → counts + Retry failed
    //   • Stopped: auth (401)                → "Sign in again" CTA
    //   • Stopped: entitlement (403)         → "Restore purchases" CTA
    //   • Stopped: user-cancelled            → cancelled note + Dismiss
    // Note: when downloaded > 0 we surface a sub-line so the user
    // understands those came from the cloud (no ElevenLabs spend).
    const stoppedAuth = status.stoppedReason === "auth";
    const stoppedEntitlement = status.stoppedReason === "entitlement";
    const stoppedByUser = status.stoppedReason === "user";
    const upToDate = status.total === 0;
    const allSuccess =
      status.failed === 0 && !status.cancelled && !upToDate;
    const partialFailure =
      status.failed > 0 && !stoppedAuth && !stoppedEntitlement;

    const tone: "success" | "warn" | "error" = upToDate || allSuccess
      ? "success"
      : stoppedAuth || stoppedEntitlement || partialFailure
        ? "error"
        : "warn";

    const bg =
      tone === "success"
        ? "rgba(80, 200, 120, 0.07)"
        : tone === "error"
          ? "rgba(220, 80, 60, 0.07)"
          : "rgba(255,255,255,0.04)";
    const border =
      tone === "success"
        ? "rgba(80, 200, 120, 0.40)"
        : tone === "error"
          ? "rgba(220, 80, 60, 0.40)"
          : "rgba(255,255,255,0.20)";
    const icon: "check-circle" | "alert-circle" | "pause-circle" =
      tone === "success"
        ? "check-circle"
        : tone === "error"
          ? "alert-circle"
          : "pause-circle";
    const iconColor =
      tone === "success"
        ? "rgb(80, 200, 120)"
        : tone === "error"
          ? colors.destructive
          : colors.creamMuted;

    let headline: string;
    if (upToDate) {
      headline = "All meditations already in your voice";
    } else if (stoppedAuth) {
      headline = "Signed out — please sign in again to continue";
    } else if (stoppedEntitlement) {
      // Calmer, action-oriented phrasing (task-483). The previous
      // "Premium not yet recognised on this device" sounded like the
      // purchase had failed; in reality RC just hasn't propagated to
      // the server yet and a single Retry tap almost always
      // resolves it. The new copy + the dedicated Retry button below
      // do the restore + tier-refresh + replay in one gesture so the
      // user is never left with a "what now?" screen.
      headline = "Finishing up your upgrade — just a few seconds";
    } else if (stoppedByUser) {
      headline = `Cancelled — ${status.succeeded} generated, ${status.failed} failed`;
    } else if (allSuccess) {
      headline = `${status.succeeded} meditation${status.succeeded === 1 ? "" : "s"} generated in your voice`;
    } else {
      headline = `${status.succeeded} succeeded, ${status.failed} failed`;
    }

    // Sub-line. When the run pulled ANY items from the cloud, mention it
    // — that's the moment a returning user realises their library
    // synced for free instead of being re-billed.
    let sublineText: string | null = null;
    if (stoppedEntitlement) {
      // Re-affirm to the user that no generation was charged for the
      // halted items — pairs with the runId-coalescing guarantee on
      // the server (task-483).
      sublineText =
        "Your generations weren't used. Tap Retry to finish — we'll re-confirm your subscription and pick up where we stopped.";
    } else if (stoppedAuth) {
      sublineText = "Your session expired during generation.";
    } else if (status.downloaded > 0 && status.succeeded > 0) {
      sublineText = `${status.downloaded} pulled from the cloud (already in your voice — no extra generation needed).`;
    }

    return (
      <View
        style={[
          styles.bulkGenBlock,
          { backgroundColor: bg, borderColor: border },
        ]}
      >
        <View style={styles.bulkGenHeader}>
          <Feather name={icon} size={18} color={iconColor} />
          <Text
            style={[
              styles.bulkGenTitle,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            {headline}
          </Text>
        </View>
        {sublineText ? (
          <Text
            style={[
              styles.bulkGenSubtle,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            {sublineText}
          </Text>
        ) : null}
        <View style={styles.bulkGenActions}>
          {stoppedEntitlement ? (
            // One-tap Retry (task-483). The handler under the hood
            // re-runs Restore Purchases, force-refreshes the server
            // tier so RC's freshly-landed entitlement is visible to
            // the next /generate call, and replays the failed items
            // — all without the user having to find the right
            // sequence of buttons themselves.
            <Pressable
              onPress={onRestorePurchases}
              disabled={isRestoringEntitlement}
              accessibilityRole="button"
              accessibilityLabel="Retry generating in your voice"
              style={({ pressed }) => [
                styles.btnPrimary,
                {
                  flex: 1,
                  backgroundColor: colors.gold,
                  opacity: isRestoringEntitlement ? 0.6 : pressed ? 0.85 : 1,
                },
              ]}
            >
              {isRestoringEntitlement ? (
                <ActivityIndicator size="small" color={colors.deepNavy} />
              ) : (
                <Feather
                  name="refresh-ccw"
                  size={15}
                  color={colors.deepNavy}
                />
              )}
              <Text
                style={[
                  styles.btnPrimaryText,
                  {
                    color: colors.deepNavy,
                    fontFamily: "Inter_600SemiBold",
                  },
                ]}
              >
                {isRestoringEntitlement ? "Retrying…" : "Retry"}
              </Text>
            </Pressable>
          ) : stoppedAuth ? (
            <Pressable
              onPress={onSignInAgain}
              accessibilityRole="button"
              accessibilityLabel="Sign in again to continue generating"
              style={({ pressed }) => [
                styles.btnSecondary,
                {
                  flex: 1,
                  backgroundColor: "rgba(212,175,55,0.10)",
                  borderColor: "rgba(212,175,55,0.45)",
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              <Feather name="log-in" size={14} color={colors.gold} />
              <Text
                style={[
                  styles.btnSecondaryText,
                  { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Sign in again
              </Text>
            </Pressable>
          ) : status.failed > 0 ? (
            <Pressable
              onPress={onRetry}
              accessibilityRole="button"
              accessibilityLabel={`Retry ${status.failed} failed meditation${status.failed === 1 ? "" : "s"}`}
              style={({ pressed }) => [
                styles.btnSecondary,
                {
                  flex: 1,
                  backgroundColor: "rgba(212,175,55,0.10)",
                  borderColor: "rgba(212,175,55,0.45)",
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              <Feather name="refresh-ccw" size={14} color={colors.gold} />
              <Text
                style={[
                  styles.btnSecondaryText,
                  { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Retry failed
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            onPress={onDismiss}
            accessibilityRole="button"
            accessibilityLabel="Dismiss generation summary"
            style={({ pressed }) => [
              styles.btnSecondary,
              {
                flex: 1,
                backgroundColor: "rgba(255,255,255,0.04)",
                borderColor: "rgba(255,255,255,0.18)",
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Text
              style={[
                styles.btnSecondaryText,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Dismiss
            </Text>
          </Pressable>
        </View>
      </View>
    );
  }

  // idle
  return (
    <Pressable
      onPress={onStart}
      accessibilityRole="button"
      accessibilityLabel="Generate every meditation in your voice"
      style={({ pressed }) => [
        styles.btnPrimary,
        {
          backgroundColor: colors.gold,
          opacity: pressed ? 0.9 : 1,
        },
      ]}
    >
      <Feather name="zap" size={16} color={colors.deepNavy} />
      <Text
        style={[
          styles.btnPrimaryText,
          { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
        ]}
      >
        Generate all in my voice
      </Text>
    </Pressable>
  );
}

export default function ProfileScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user, token, signOut, deleteAccount, refresh, setUser } = useAuth();
  const {
    voicePreference,
    defaultNarrator,
    setVoicePreference,
  } = useOnboarding();
  const {
    currentTrack,
    bulkGenStatus,
    startBulkGenerate,
    cancelBulkGenerate,
    retryFailedBulkGenerate,
    voiceLibraryStatus,
  } = useMeditation();
  const { restore, refreshCustomerInfo, customerInfo } = useSubscription();

  const [voiceBusy, setVoiceBusy] = useState<VoicePreference | null>(null);
  const [deleting, setDeleting] = useState(false);
  // Spinner / disabled state for the destructive "Delete account" row
  // (Task #377). Kept separate from `deleting` (which gates the
  // "Delete voice" button) so the two never share a busy indicator.
  const [deletingAccount, setDeletingAccount] = useState(false);
  // Inline name-editor state for the account card. `editingName` toggles
  // the input vs. the read-only label; `nameDraft` holds the in-progress
  // value; `nameSaving` disables the save row while we round-trip the
  // PATCH; `nameError` surfaces validation / network errors next to the
  // input so the user can fix them in place.
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [nameSaving, setNameSaving] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  // Tracks the entitlement-recovery flow triggered by the
  // "Premium not yet recognised" completion shape so the bulk block
  // can show a spinner on its own button while we round-trip
  // RevenueCat + the API.
  const [restoringEntitlement, setRestoringEntitlement] = useState(false);
  // Last RC error captured by either Restore Purchases row or the
  // bulk-generate restore button. Surfaced ONLY through the
  // long-press diagnostic alert on the Plan card — it never renders
  // as visible UI text on its own. Lets support ask the user to
  // long-press the card and read back the underlying SDK code/message
  // even if they didn't take a screenshot of the original failure.
  const [lastRestoreError, setLastRestoreError] =
    useState<RevenueCatErrorClassification | null>(null);

  // Profile insight line (Task #517). Composed from the local
  // weekly listening rollup and the existing streak summary. Held
  // in component state so the line softly refreshes whenever the
  // Profile tab gains focus or the streak tracker emits a change.
  // `null` means the helper found nothing usable to say — the
  // render path simply omits the line in that case (no fake number
  // ever appears).
  const [profileInsight, setProfileInsight] = useState<string | null>(null);

  // Progress section data (Task #554). Reads the same two
  // substrates as `profileInsight` above (streak summary + weekly
  // listening rollup) plus the favorites count from
  // `FavoritesContext`. Held in component state so the section
  // re-renders the moment a session ends or the user comes back
  // to the tab — no polling, no new storage keys.
  const [progressStreak, setProgressStreak] = useState<StreakSummary>({
    currentStreak: 0,
    bestStreak: 0,
    totalListeningMinutes: 0,
    totalSessionsCompleted: 0,
  });
  const [progressWeekly, setProgressWeekly] = useState<WeeklyComparison>({
    thisWeekKey: null,
    thisWeekMinutes: 0,
    lastWeekKey: null,
    lastWeekMinutes: 0,
  });
  const { favoriteIds } = useFavorites();
  const favoritesCount = favoriteIds.length;

  // Plan card collapsible state (task-455). Defaults to collapsed every
  // time the Profile tab gains focus so the card always opens compact —
  // we don't persist the expanded state across sessions or tab switches.
  const [planExpanded, setPlanExpanded] = useState(false);
  useFocusEffect(
    useCallback(() => {
      setPlanExpanded(false);
    }, []),
  );

  // Recompute the Profile insight on tab focus and whenever the
  // streak tracker signals a change (e.g. user earned the daily
  // streak from another tab while Profile was already mounted).
  // The reads are defensive: if either substrate fails the helper
  // sees zeros and returns `null`, which the render path treats as
  // "show nothing" — never a fake number.
  const refreshProfileInsight = useCallback(() => {
    let cancelled = false;
    Promise.all([
      getWeeklyComparison().catch(() => ({
        thisWeekKey: null,
        thisWeekMinutes: 0,
        lastWeekKey: null,
        lastWeekMinutes: 0,
      })),
      getStreakSummary().catch(() => ({
        currentStreak: 0,
        bestStreak: 0,
        totalListeningMinutes: 0,
        totalSessionsCompleted: 0,
      })),
    ])
      .then(([weekly, streak]) => {
        if (cancelled) return;
        const stats: ProfileInsightStats = {
          thisWeekMinutes: weekly.thisWeekMinutes,
          lastWeekMinutes: weekly.lastWeekMinutes,
          lifetimeSessions: streak.totalSessionsCompleted,
          currentStreak: streak.currentStreak,
        };
        setProfileInsight(pickProfileInsight(stats));
        // Reuse the same fetch to populate the Progress section
        // (Task #554) — both surfaces read from exactly the same
        // streak / weekly substrates, so a single round-trip keeps
        // them perfectly in sync.
        setProgressStreak(streak);
        setProgressWeekly(weekly);
      })
      .catch(() => {
        // Promise.all itself shouldn't throw given the per-promise
        // catches, but defend anyway — leave the insight as-is.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useFocusEffect(
    useCallback(() => {
      const cleanup = refreshProfileInsight();
      const unsubscribe = subscribeToStreak(() => {
        refreshProfileInsight();
      });
      return () => {
        cleanup();
        unsubscribe();
      };
    }, [refreshProfileInsight]),
  );
  const togglePlanExpanded = useCallback(() => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setPlanExpanded((prev) => !prev);
  }, []);

  // Deep-link entry: `?action=bulk-generate` (task-483). Sent by the
  // Home "Create in My Voice" CTA when the user is already premium
  // (e.g. RC entitlement landed mid-tap) and by /upgrade's premium
  // redirect. Auto-fires the same start-bulk-generate path the
  // primary card button uses, so the user lands on Profile and the
  // run is already in flight without an extra tap. The `consumed`
  // ref + router.setParams reset guarantee we only fire once per
  // deep-link event — re-focusing the tab later won't re-trigger.
  const searchParams = useLocalSearchParams<{ action?: string }>();
  const bulkActionConsumedRef = React.useRef(false);

  // "Generate all in my voice" entry point: before kicking off the
  // bulk loop, force a fresh read of RevenueCat + API tier. Otherwise
  // a brand-new device whose RC sync is still in flight would race the
  // server's 60-second tier cache and the loop's first few items would
  // hit 403 needlessly. After the refresh we delegate to the context
  // action — the underlying entitlement guard there is the source of
  // truth either way.
  //
  // Task #498: for users that already look premium client-side
  // (deep-link from Library, or freshly-upgraded users tapping the
  // Profile primary directly) we use the convergence helper so a
  // freshly-landed RC purchase has a real chance to propagate
  // through the server's 60s tier cache before the bulk loop fires
  // its first /generate. For free users with remaining quota we
  // keep the original single forced refresh — they will never flip
  // to premium, so polling would just add a ~12s timeout to every
  // tap of the free-generation button.
  const handleStartBulkGenerate = async (idsToGenerate?: string[]) => {
    try {
      await refreshCustomerInfo();
    } catch {
      // RevenueCat sync errors are non-fatal here — the context
      // action and the server still gate properly.
    }
    if (isPremiumUser(user)) {
      // `awaitServerTierPremium` calls `refresh({ force: true })`
      // internally on every poll, busting the server's per-user
      // 60s tier cache so a freshly-purchased subscription is
      // recognised on the very next /generate call. On timeout we
      // still proceed — the entitlement banner remains the safety
      // net for the rare case where convergence never lands.
      await awaitServerTierPremium(refresh);
    } else {
      // Free user (or signed-out): one forced refresh is enough to
      // bust the per-user 60s tier cache. Polling would never see
      // tier flip to "premium" and would just add a 12s wait to
      // the free 1-of-1 generation flow.
      try {
        await refresh({ force: true });
      } catch {
        // Tier read failures fall through to the entitlement guard
        // in the context action.
      }
    }
    startBulkGenerate(idsToGenerate);
  };

  const handleRestoreFromBulk = async () => {
    if (restoringEntitlement) return;
    setRestoringEntitlement(true);
    try {
      await restore();
      await refreshCustomerInfo();
      // `force: true` busts the server's per-user 60s tier cache so
      // the restore is reflected in the very next /generate call. A
      // plain `refresh()` here would happily return the stale "free"
      // tier from before the restore and the auto-retry below would
      // hit the entitlement banner all over again.
      await refresh({ force: true });
      // Keep nudging the server in the background in case RevenueCat's
      // entitlement propagation lags the restore by a few seconds —
      // the convergence loop swallows errors and stops the moment the
      // server reports premium.
      convergeServerTierInBackground(refresh);
      // Auto-retry the failed items so a successful restore feels
      // like one tap. retryFailedBulkGenerate is a no-op when the
      // failed list is empty, which is the correct fallback.
      retryFailedBulkGenerate();
    } catch (err) {
      const classification = classifyRevenueCatError(err);
      setLastRestoreError(classification);
      // Translate raw SDK strings ("Invalid API Key", "credentials
      // issue") into a friendly alert. The diagnostic long-press on
      // the Plan card still surfaces the underlying details for
      // support.
      if (!classification.userCancelled) {
        Alert.alert("Restore failed", classification.friendlyMessage);
      }
    } finally {
      setRestoringEntitlement(false);
    }
  };

  const handleSignInAgainFromBulk = () => {
    router.push("/upgrade/auth?entry=profile");
  };

  // The standalone "Refresh my voice library" button was removed in
  // Task #441 (everything funnels through the single primary CTA).
  // The auto-rehydrate path inside MeditationContext continues to
  // populate `voiceLibraryStatus.lastRefreshError` on failure, which
  // the consolidated card surfaces inline.

  const topPad = Platform.OS === "web" ? 67 + 16 : insets.top + 16;
  const baseBotPad = Platform.OS === "web" ? 34 + 220 : insets.bottom + 220;
  // Reserve extra space at the bottom so the mini player never covers
  // the last row when audio is loaded.
  const botPad = baseBotPad + (currentTrack ? MINI_PLAYER_HEIGHT + 16 : 0);

  const chosenMeditation = user?.chosenMeditationId
    ? MEDITATIONS.find((m) => m.id === user.chosenMeditationId) ?? null
    : null;
  // Tier indicator drives the Plan section. Reads the server-stamped
  // `tier` field via `isPremiumUser` (with the email-allowlist mirror as
  // a defensive fallback for older payloads). Signed-out users have no
  // plan to show.
  const isPremium = isPremiumUser(user);
  // Whole "Your Voice" section visibility on the signed-in Profile —
  // task-330. Free users who have already created their first voice
  // meditation no longer need the section at all (the prompt-style
  // copy is misleading and the only remaining action is delete /
  // refresh, which the average user doesn't need front-and-center).
  // We hide it for any free user who has either used their free
  // generation (server-stamped `freeGenerationUsed`, with the
  // `meditationGeneratedAt` fallback inside `hasUsedFreeGeneration`)
  // or has a saved `customVoiceId` (legacy fallback for older
  // payloads issued before those flags existed). Premium users
  // always see the section so they can bulk-generate / refresh /
  // delete.
  // Always show the Your Voice section for any signed-in user under
  // the per-cycle quota model (Task #530, formerly #441). Free users
  // with a saved voice need to see their lifetime counter and the
  // single primary action (Upgrade once spent); free users without a
  // voice still see the "Record my voice" empty state.
  const showYourVoiceSection = !!user;

  // ─── Per-cycle quota line (Task #530, formerly #441) ───────────────────
  // Surfaces the per-user "N library generations remaining" line right
  // inside the Your Voice card. Under Task #530 the rules are:
  //   • Free tier  → 1 generation FOREVER (no reset). When used we say
  //                  "You've used your free generation. Upgrade to
  //                   Premium for more." — no "resets on …" tail
  //                   because there is no reset.
  //   • Paid tier  → 3 in the user's first paid billing cycle, then
  //                  1/cycle thereafter. We render "X of Y remaining
  //                  this cycle." with a "resets <date>" tail when
  //                  the cycle is exhausted.
  //   • Unlimited  → "Unlimited library generations."
  //
  // We prefer the new `*ThisCycle` fields and fall back to the legacy
  // `*ThisMonth` aliases (kept for one release per the task spec) so a
  // stale cached /me payload still renders the right copy.
  const quotaCap =
    typeof user?.generationsCapThisCycle === "number"
      ? user.generationsCapThisCycle
      : typeof user?.generationsCapThisMonth === "number"
        ? user.generationsCapThisMonth
        : null;
  const quotaRemaining =
    typeof user?.generationsRemainingThisCycle === "number"
      ? user.generationsRemainingThisCycle
      : typeof user?.generationsRemainingThisMonth === "number"
        ? user.generationsRemainingThisMonth
        : null;
  const quotaUnlimited =
    user?.generationsCapThisCycle === null ||
    user?.generationsRemainingThisCycle === null ||
    user?.generationsCapThisMonth === null ||
    user?.generationsRemainingThisMonth === null;
  const quotaResetAt = user?.generationsResetAt ?? null;
  const quotaResetLabel = (() => {
    if (!quotaResetAt) return null;
    try {
      const d = new Date(quotaResetAt);
      return d.toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
      });
    } catch {
      return null;
    }
  })();
  // Free-tier "used your one-and-only generation" is the cleanest
  // signal — server stamps `freeGenerationUsedForever` once, and the
  // legacy `freeGenerationUsed` flag has the same meaning for free
  // users (it only differs for paid mid-cycle exhaustion). Fall back
  // to the marker-based helper for very old payloads.
  const freeUsedForever = (() => {
    if (!user) return false;
    if (isPremium) return false;
    if (typeof user.freeGenerationUsedForever === "boolean") {
      return user.freeGenerationUsedForever;
    }
    return hasUsedFreeGeneration(user);
  })();
  const quotaLine: string | null = (() => {
    if (!user) return null;
    if (quotaUnlimited) return "Unlimited library generations.";
    // Free tier — Task #530: 1 forever, no reset language.
    if (!isPremium) {
      if (freeUsedForever) {
        return "You've used your free generation. Upgrade to Premium for more.";
      }
      return "1 free library generation available.";
    }
    // Paid tier — per-cycle counter with reset date when exhausted.
    if (quotaRemaining === null || quotaCap === null) return null;
    const noun =
      quotaCap === 1 ? "library generation" : "library generations";
    if (quotaRemaining === 0) {
      return quotaResetLabel
        ? `0 of ${quotaCap} ${noun} this cycle — resets ${quotaResetLabel}.`
        : `0 of ${quotaCap} ${noun} this cycle.`;
    }
    return `${quotaRemaining} of ${quotaCap} ${noun} remaining this cycle.`;
  })();

  // List of meditation ids the primary action should refresh.
  //
  // Free users get exactly ONE meditation rendered in their voice —
  // matching the server's 1-forever cap under Task #530. RunId-
  // coalescing is enabled for free under task-483 so a single bulk
  // run with one target consumes the user's one-and-only slot
  // exactly once. We pick the user's chosen meditation when it is
  // a free pick, otherwise the catalogue's first free meditation.
  //
  // Premium / unlimited users get every active meditation (their
  // per-cycle slots — 3 in the first paid cycle, 1/cycle thereafter
  // under Task #530 — each cover a full bulk run via runId
  // coalescing).
  const refreshTargetIds = isPremium
    ? MEDITATIONS.map((m) => m.id)
    : (() => {
        const chosen = user?.chosenMeditationId
          ? MEDITATIONS.find(
              (m) => m.id === user.chosenMeditationId && m.isFree,
            )
          : null;
        const pick = chosen ?? MEDITATIONS.find((m) => m.isFree) ?? null;
        return pick ? [pick.id] : [];
      })();

  // Auto-start bulk generation when arriving via the
  // `?action=bulk-generate` deep link (task-483). Guarded by a ref
  // so a re-focus / re-render does not retrigger, and gated on a
  // signed-in user with a recorded voice — otherwise we silently
  // ignore the param so the screen doesn't try to bulk-generate
  // before the user has a custom voice on file. Param is cleared
  // via `router.setParams` so a back-navigation to this screen
  // does not auto-replay the run.
  useEffect(() => {
    if (bulkActionConsumedRef.current) return;
    if (searchParams.action !== "bulk-generate") return;
    if (!user || !user.customVoiceId) return;
    if (refreshTargetIds.length === 0) return;
    if (
      bulkGenStatus.state === "running" ||
      bulkGenStatus.state === "completed"
    ) {
      // Already showing a run — consume the param without
      // restarting so the user sees the live progress / summary
      // instead of a silent re-trigger.
      bulkActionConsumedRef.current = true;
      router.setParams({ action: undefined });
      return;
    }
    bulkActionConsumedRef.current = true;
    router.setParams({ action: undefined });
    void handleStartBulkGenerate(refreshTargetIds);
    // handleStartBulkGenerate is a stable closure over refresh /
    // refreshCustomerInfo / startBulkGenerate so we intentionally
    // omit it from deps to avoid re-firing on identity churn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams.action, user, refreshTargetIds.length, bulkGenStatus.state]);

  /**
   * Long-press the Plan card to dump the active RC configuration +
   * the most recent Restore error into a system Alert. Mirrors the
   * paywall's error-card long-press so support can ask the user to
   * "long-press the subscription card and read what it says" and get
   * back which storefront key the build picked up, whether it's
   * present, the 5-char prefix, and the underlying SDK code/message
   * if a Restore round-trip failed.
   *
   * Intentionally lightweight (no in-app sheet) so it works on any
   * screen state and produces a screenshot the user can send.
   */
  const handlePlanCardDiagnostic = useCallback(() => {
    Haptics.selectionAsync();
    const diagnostics = getRevenueCatDiagnostics();
    const lines = [
      `mode: ${diagnostics.mode}`,
      `platform: ${diagnostics.platform}`,
      `executionEnvironment: ${diagnostics.executionEnvironment}`,
      `apiKeyPresent: ${diagnostics.apiKeyPresent}`,
      `apiKeyPrefix: ${diagnostics.apiKeyPrefix ?? "(none)"}`,
      `apiKeyLooksValid: ${diagnostics.apiKeyLooksValid}`,
      `initialised: ${diagnostics.initialised}`,
      `bundleId: ${diagnostics.bundleId ?? "(unknown)"}`,
      `appVersion: ${diagnostics.appVersion ?? "(unknown)"}`,
      `tier: ${user?.tier ?? "(unknown)"}`,
      `isPremium: ${isPremium}`,
      `lastRestoreErrorKind: ${lastRestoreError?.kind ?? "(none)"}`,
      `lastRestoreErrorCode: ${lastRestoreError?.details.code ?? "(none)"}`,
      `lastRestoreReadable: ${lastRestoreError?.details.readableErrorCode ?? "(none)"}`,
      `lastRestoreUnderlying: ${lastRestoreError?.details.underlyingErrorMessage ?? "(none)"}`,
      `lastRestoreMessage: ${lastRestoreError?.details.message ?? "(none)"}`,
    ].join("\n");
    Alert.alert("Subscription diagnostic", lines, [{ text: "OK" }]);
  }, [isPremium, lastRestoreError, user?.tier]);

  // Whether the three-button picker (Female / Male / Original) should
  // render. Original only makes sense once the user has actually
  // recorded a voice — if they delete it later the picker collapses
  // back to the two-button layout, which mirrors the existing behaviour
  // of the "Your voice" card below.
  const showOriginalOption = !!user?.customVoiceId;

  // The active highlight reflects what's actually about to play. We
  // intentionally do NOT light up "Original" when a user with no
  // custom voice has a stale `voicePreference === "original"` value
  // (edge case: deleted voice while pref was original) — that would
  // mislead them into thinking the bundled-narrator fallback was their
  // own voice. In that case we fall back to highlighting the bundled
  // narrator that will actually be heard.
  const activeVoiceKey: VoicePreference =
    voicePreference === "original" && showOriginalOption
      ? "original"
      : voicePreference === "female" || voicePreference === "male"
        ? voicePreference
        : defaultNarrator;

  const pickVoicePreference = async (v: VoicePreference) => {
    if (voiceBusy || activeVoiceKey === v) return;
    setVoiceBusy(v);
    try {
      await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    } catch {}
    await setVoicePreference(v);
    setVoiceBusy(null);
  };

  const startUpgrade = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    router.push("/upgrade");
  };

  // Premium voice-only entry point (Task #342). Bypasses /upgrade
  // (which dead-ends on a "You have Premium / Close" screen for paid
  // users) and routes straight into the recording UI in voice-only
  // mode — no meditation picker, no post-record per-meditation
  // generation. Used by Profile's "Record my voice" empty-state CTA
  // for Premium users (the in-card Re-record entry was removed in
  // task-448 — users start over by deleting and recording again).
  // Free users continue to flow through `startUpgrade` so the
  // existing free-trial pipeline is untouched.
  const startVoiceRecord = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    // Task #459: route through the quiet-place prepare warning before
    // landing on the recording screen, even for the Premium voice-only
    // re-record path.
    router.push("/upgrade/prepare?mode=voice-only");
  };

  const openPaywall = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    router.push("/paywall");
  };

  // ─── Daily reminders (Task #371, default-on rollout in Task #485) ───────
  //
  // `remindersOn` mirrors the *effective* state of the toggle: it's
  // ON when the user is in the explicit `on` state OR the implicit
  // `unset` (default-on) state AND the OS notification permission is
  // granted. It reads OFF when the user has explicitly opted out OR
  // the OS-level permission isn't granted — so the toggle never lies
  // about whether reminders will actually fire. `remindersBusy`
  // blocks concurrent toggles while the OS permission sheet /
  // scheduler call is in-flight. `promptVisible` gates the calm
  // in-app permission prompt — now suppressed for the default-on
  // path, only surfaced for the unusual case where the OS perm is
  // still undetermined AND the user previously opted out (i.e. the
  // only situation where there's actually something useful to ask
  // about).
  const [remindersOn, setRemindersOn] = useState(false);
  const [remindersBusy, setRemindersBusy] = useState(false);
  const [promptVisible, setPromptVisible] = useState(false);
  // Reminder-window selector + OS push permission status (Task #511).
  // Both are loaded once on mount alongside the existing preference
  // read; the window selector is also re-saved + reschedules on every
  // pick. `pushStatus` reads the live OS tri-state ("granted" /
  // "denied" / "undetermined") so the Profile row can stay honest
  // about whether a notification would actually fire.
  const [reminderWindow, setReminderWindowState] =
    useState<ReminderWindow>("morning");
  const [windowBusy, setWindowBusy] = useState(false);
  const [pushStatus, setPushStatus] = useState<
    "granted" | "denied" | "undetermined"
  >("undetermined");
  const hasOwnVoice = Boolean(user?.customVoiceId);

  useEffect(() => {
    if (Platform.OS === "web") return;
    let cancelled = false;
    (async () => {
      const [pref, status, window] = await Promise.all([
        getPushRemindersPreference(),
        getNotificationPermissionStatus(),
        getPushReminderTime(),
      ]);
      if (cancelled) return;
      // Show ON when the user is on the default-on path (`unset`) or
      // explicitly opted in (`on`) AND the OS will actually deliver
      // the notification. Anything else reads OFF so the UI stays
      // honest about whether reminders fire.
      const effectiveOn =
        (pref === "unset" || pref === "on") && status === "granted";
      setRemindersOn(effectiveOn);
      setReminderWindowState(window);
      setPushStatus(
        status === "granted"
          ? "granted"
          : status === "denied"
            ? "denied"
            : "undetermined",
      );
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Surface the calm prompt only in the narrow case where it's
  // actually useful: the OS hasn't asked the user yet AND the user
  // has explicitly opted out at some point (so they're effectively
  // off, but a single permission grant could flip them back on).
  // For the default-on majority, we don't ask people to enable
  // something that's already on — see Task #485.
  useEffect(() => {
    if (Platform.OS === "web") return;
    if (!user) return;
    let cancelled = false;
    (async () => {
      const [shown, status, pref] = await Promise.all([
        getReminderPromptShown(),
        getNotificationPermissionStatus(),
        getPushRemindersPreference(),
      ]);
      if (cancelled) return;
      if (shown) return;
      // Only surface when the OS hasn't asked the user yet — prompting
      // a user who already granted or denied would just waste a slot.
      if (status !== "undetermined") return;
      // Default-on (`unset`) and explicit-on users don't need the
      // prompt — they're either already enabled or will be the
      // moment OS permission is granted.
      if (pref !== "off") return;
      setPromptVisible(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [user]);

  const handlePromptEnable = useCallback(async () => {
    setPromptVisible(false);
    await markReminderPromptShown();
    setRemindersBusy(true);
    try {
      const status = await setPushRemindersEnabled(true, { hasOwnVoice });
      setRemindersOn(status === "granted");
      setPushStatus(
        status === "granted"
          ? "granted"
          : status === "denied"
            ? "denied"
            : "undetermined",
      );
    } finally {
      setRemindersBusy(false);
    }
  }, [hasOwnVoice]);

  const handlePromptLater = useCallback(async () => {
    setPromptVisible(false);
    await markReminderPromptShown();
  }, []);

  const handleToggleReminders = useCallback(
    async (next: boolean) => {
      if (remindersBusy) return;
      Haptics.selectionAsync();
      setRemindersBusy(true);
      try {
        if (next) {
          await markReminderPromptShown();
          const status = await setPushRemindersEnabled(true, { hasOwnVoice });
          setPushStatus(
            status === "granted"
              ? "granted"
              : status === "denied"
                ? "denied"
                : "undetermined",
          );
          if (status === "granted") {
            setRemindersOn(true);
          } else {
            setRemindersOn(false);
            // Permission was denied at the OS level — surface a path
            // to system Settings so the user can flip it back on
            // without us having to keep re-prompting.
            Alert.alert(
              "Notifications are off",
              "Enable notifications for Romans 12:2 in your device settings to receive daily reminders.",
              [
                { text: "Not now", style: "cancel" },
                {
                  text: "Open Settings",
                  onPress: () => {
                    Linking.openSettings().catch(() => {});
                  },
                },
              ],
            );
          }
        } else {
          await setPushRemindersEnabled(false, { hasOwnVoice });
          setRemindersOn(false);
        }
      } finally {
        setRemindersBusy(false);
      }
    },
    [hasOwnVoice, remindersBusy],
  );

  // ─── Email consent toggles (Task #514) ───────────────────────────────────
  //
  // Mirror the server-owned `marketingEmailConsent` /
  // `productEmailConsent` columns into local state so the toggles
  // can flip optimistically while the PATCH is in-flight. The
  // initial value comes from the AuthContext user object — which is
  // already populated from `/api/auth/me` on app start — and is
  // re-synced whenever that object changes (e.g. a `refresh()` call
  // after sign-in). On failure we revert and surface a calm Alert.
  // No marketing emails are sent today; this is foundational data
  // plumbing only.
  // Default ON (Task #540) so the toggles never momentarily flash
  // OFF before the server response lands. `?? true` (not
  // `Boolean(...)`) treats `undefined`/`null` as the new ON default
  // while still honoring an explicit `false` from a user who has
  // previously toggled the channel OFF.
  const [marketingConsent, setMarketingConsentState] = useState<boolean>(
    user?.marketingEmailConsent ?? true,
  );
  const [productConsent, setProductConsentState] = useState<boolean>(
    user?.productEmailConsent ?? true,
  );
  const [consentBusy, setConsentBusy] = useState<
    "marketing" | "product" | null
  >(null);

  useEffect(() => {
    setMarketingConsentState(user?.marketingEmailConsent ?? true);
    setProductConsentState(user?.productEmailConsent ?? true);
  }, [user?.marketingEmailConsent, user?.productEmailConsent]);

  const handleToggleMarketingConsent = useCallback(
    async (next: boolean) => {
      if (!token || consentBusy) return;
      Haptics.selectionAsync();
      const previous = marketingConsent;
      setMarketingConsentState(next);
      setConsentBusy("marketing");
      try {
        const updated = await setMarketingEmailConsent(token, next);
        setUser(updated);
      } catch (err) {
        setMarketingConsentState(previous);
        Alert.alert(
          "Couldn't save",
          err instanceof Error
            ? err.message
            : "Please try again in a moment.",
        );
      } finally {
        setConsentBusy(null);
      }
    },
    [token, consentBusy, marketingConsent, setUser],
  );

  const handleToggleProductConsent = useCallback(
    async (next: boolean) => {
      if (!token || consentBusy) return;
      Haptics.selectionAsync();
      const previous = productConsent;
      setProductConsentState(next);
      setConsentBusy("product");
      try {
        const updated = await setProductEmailConsent(token, next);
        setUser(updated);
      } catch (err) {
        setProductConsentState(previous);
        Alert.alert(
          "Couldn't save",
          err instanceof Error
            ? err.message
            : "Please try again in a moment.",
        );
      } finally {
        setConsentBusy(null);
      }
    },
    [token, consentBusy, productConsent, setUser],
  );

  // Window selector handler. Persists the new pick and immediately
  // reschedules so the next reminder lands in the chosen window
  // without waiting for the next foreground transition. Optimistic
  // UI: state flips first so the row never feels laggy; on failure
  // we re-read from storage to converge.
  const handleSelectWindow = useCallback(
    async (next: ReminderWindow) => {
      if (windowBusy) return;
      if (next === reminderWindow) return;
      Haptics.selectionAsync();
      const previous = reminderWindow;
      setReminderWindowState(next);
      setWindowBusy(true);
      try {
        await setPushReminderTime(next, { hasOwnVoice });
      } catch {
        setReminderWindowState(previous);
      } finally {
        setWindowBusy(false);
      }
    },
    [hasOwnVoice, reminderWindow, windowBusy],
  );

  // Open the OS Settings app so a user with denied notification
  // permission can flip it back on. iOS / Android handle this
  // identically via `Linking.openSettings`. We deliberately swallow
  // errors — the worst case is a no-op, which is fine for a Settings
  // shortcut.
  const handleOpenNotificationSettings = useCallback(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    Linking.openSettings().catch(() => {});
  }, []);

  const isOwner = isOwnerEmail(user?.email);
  const openMeditationsAdmin = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    router.push("/meditations-admin");
  };
  const openUsersAdmin = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    router.push("/users-admin");
  };

  const goToSignIn = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    router.push("/upgrade/auth?entry=profile");
  };

  // Primary signed-out CTA on Profile. Signed-in users would normally
  // reach the upgrade picker via `startUpgrade`; we mirror that behavior
  // here so the button stays correct even if a future change surfaces it
  // for signed-in users. For signed-out visitors we route to the auth
  // screen with `entry=tryVoice`, which on success continues into the
  // upgrade picker (instead of bouncing back to Profile, which is what
  // `entry=profile` does for the secondary "Sign in" card below).
  const tryYourVoice = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (user) {
      router.push("/upgrade");
    } else {
      router.push("/upgrade/auth?entry=tryVoice");
    }
  };

  const confirmAnd = (
    title: string,
    message: string,
    confirmLabel: string,
    onConfirm: () => void,
  ) => {
    if (Platform.OS === "web") {
      // eslint-disable-next-line no-alert
      if (window.confirm(`${title}\n\n${message}`)) onConfirm();
      return;
    }
    Alert.alert(title, message, [
      { text: "Cancel", style: "cancel" },
      { text: confirmLabel, style: "destructive", onPress: onConfirm },
    ]);
  };

  const handleDeleteVoice = () => {
    if (!token) return;
    confirmAnd(
      "Delete your voice",
      "Your custom-voice meditation will be removed. The default voice will play instead. You can re-record any time.",
      "Delete",
      async () => {
        setDeleting(true);
        try {
          await apiDeleteVoice(token);
          await refresh();
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Could not delete voice";
          Alert.alert("Error", msg);
        } finally {
          setDeleting(false);
        }
      },
    );
  };

  const beginEditName = () => {
    setNameDraft(user?.name ?? "");
    setNameError(null);
    setEditingName(true);
  };

  const cancelEditName = () => {
    setEditingName(false);
    setNameError(null);
    setNameDraft("");
  };

  const handleSaveName = async () => {
    if (!token || nameSaving) return;
    const trimmed = nameDraft.trim();
    if (!trimmed) {
      setNameError("Please enter a name.");
      return;
    }
    if (trimmed === (user?.name ?? "")) {
      // Nothing changed — just close the editor without a network call.
      cancelEditName();
      return;
    }
    setNameSaving(true);
    setNameError(null);
    try {
      const updated = await apiUpdateProfile(token, { name: trimmed });
      setUser(updated);
      setEditingName(false);
      setNameDraft("");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not save your name";
      setNameError(msg);
    } finally {
      setNameSaving(false);
    }
  };

  const handleContactSupport = () => {
    Haptics.selectionAsync().catch(() => {});
    router.push("/contact-support");
  };

  const openSupportAdmin = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    router.push("/support-admin");
  };

  const openMarketingEmailsAdmin = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    router.push("/marketing-emails-admin");
  };

  const handleSignOut = () => {
    confirmAnd(
      "Sign out",
      "You'll keep your default voice and offline meditations. Sign in again to use your custom voice.",
      "Sign out",
      () => {
        signOut().catch(() => {});
      },
    );
  };

  /**
   * Open the storefront's "manage subscription" deep link. Used by
   * the delete-account confirmation dialog (Task #377 step 3 — the
   * dialog must let the user jump straight to the storefront so they
   * can cancel the recurring charge that survives our account delete).
   */
  const openManageSubscription = useCallback(async () => {
    const managementURL = customerInfo?.managementURL ?? null;
    if (!managementURL) {
      Alert.alert(
        "Manage subscription",
        Platform.OS === "ios"
          ? "Open the Settings app and tap your Apple ID → Subscriptions to manage your Romans 12:2 Premium subscription."
          : "Open the Google Play Store, tap your profile and choose Payments & subscriptions → Subscriptions to manage Romans 12:2 Premium.",
      );
      return;
    }
    try {
      await Linking.openURL(managementURL);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Could not open the subscription page.";
      Alert.alert("Manage subscription", msg);
    }
  }, [customerInfo]);

  /**
   * Permanent account deletion (Task #377 — App Store Guideline
   * 5.1.1(v)). Confirmation flow:
   *   - Native + storefront link known: 3-button dialog (Cancel /
   *     Manage subscription / Delete account). "Manage subscription"
   *     deep-links to App Store / Play Store and does NOT proceed.
   *   - Otherwise: 2-button confirm with the storefront warning copy.
   *   - Final "are you sure?" guard before the destructive call.
   * Errors are surfaced inline; on success the AuthContext signs the
   * user out as part of `deleteAccount`, so the screen will re-render
   * to the signed-out state automatically.
   */
  const handleDeleteAccount = () => {
    if (!user || deletingAccount) return;
    const subscriptionWarning =
      Platform.OS === "ios"
        ? " If you have an active subscription, you'll also need to cancel it from the App Store " +
          "(Settings → your Apple ID → Subscriptions). Apple doesn't allow apps to cancel subscriptions for you."
        : Platform.OS === "android"
          ? " If you have an active subscription, you'll also need to cancel it from Google Play " +
            "(Play Store → Profile → Payments & subscriptions → Subscriptions). Google doesn't allow apps to cancel subscriptions for you."
          : " If you have an active subscription, remember to cancel it from the App Store or Google Play — those are managed by the storefront.";

    const message =
      "This permanently deletes your Romans 12:2 account, your custom voice, and any meditations rendered in your voice. This cannot be undone." +
      subscriptionWarning;

    // Final-confirm + delete chain, factored out so both the
    // 2-button (no managementURL / web) and 3-button (native with a
    // known storefront link) paths reuse the same logic.
    const proceedToFinalConfirm = () => {
      confirmAnd(
        "Are you sure?",
        "This will sign you out and permanently remove your account. There's no way to recover it.",
        "Yes, delete",
        async () => {
          setDeletingAccount(true);
          try {
            await deleteAccount();
            // No follow-up navigation needed — once the auth context
            // clears `user`, the Profile screen flips to its signed-
            // out layout on the next render.
          } catch (err) {
            // 401 means the bearer was rejected by the server. The
            // account row was NOT deleted, so we must not pretend it
            // was. Show a specific "session expired" message and sign
            // the user out so they can re-authenticate cleanly and
            // retry — `deleteAccount()` already left local state
            // intact, so we drive the sign-out from here.
            if (isApiHttpError(err) && err.status === 401) {
              Alert.alert(
                "Session expired",
                "Your session expired before we could delete your account. " +
                  "Sign in again and try once more — your account has not been deleted.",
                [
                  {
                    text: "OK",
                    onPress: () => {
                      signOut().catch(() => {});
                    },
                  },
                ],
              );
            } else {
              const msg =
                err instanceof Error
                  ? err.message
                  : "Could not delete your account. Please try again.";
              Alert.alert("Account deletion failed", msg);
            }
          } finally {
            setDeletingAccount(false);
          }
        },
      );
    };

    // 3-button path (native + active subscription known): Cancel /
    // Manage subscription / Delete account. The "Manage subscription"
    // button deep-links into the storefront and DOES NOT proceed to
    // delete — Apple/Play own the recurring charge, and the user
    // typically wants to handle that first, then come back and tap
    // "Delete account" again. This satisfies the task spec line:
    // "links them to Manage Subscription".
    //
    // Falls back to the original 2-button confirm on web (no native
    // Alert), or when we don't have a storefront managementURL (free
    // user, or RevenueCat hasn't loaded customerInfo yet — in which
    // case the warning copy alone is enough).
    const managementURL = customerInfo?.managementURL ?? null;
    if (Platform.OS !== "web" && managementURL) {
      Alert.alert("Delete account", message, [
        { text: "Cancel", style: "cancel" },
        {
          text: "Manage subscription",
          onPress: () => {
            void openManageSubscription();
          },
        },
        {
          text: "Delete account",
          style: "destructive",
          onPress: proceedToFinalConfirm,
        },
      ]);
      return;
    }

    confirmAnd("Delete account", message, "Delete account", proceedToFinalConfirm);
  };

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

      <KeyboardAwareScrollViewCompat
        contentContainerStyle={[
          styles.scroll,
          { paddingTop: topPad, paddingBottom: botPad },
        ]}
        showsVerticalScrollIndicator={false}
        bottomOffset={24}
        keyboardShouldPersistTaps="handled"
      >
        {/* Hero header — mirrors Library */}
        <View style={styles.header}>
          <Text
            style={[
              styles.eyebrow,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            PROFILE
          </Text>
          <Text
            style={[
              styles.title,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Your voice, your account
          </Text>
          <Text
            style={[
              styles.headerSubtitle,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Manage how you sound and where you sign in
          </Text>
          {/* Light social proof insight (Task #517). Data-driven —
              `pickProfileInsight` returns `null` rather than fabricate
              a number when both weeks are zero / no usable history
              exists, in which case we render nothing. Reuses the
              existing `headerSubtitle` typography so it sits inside
              the header stack without introducing new card chrome. */}
          {profileInsight ? (
            <Text
              style={[
                styles.headerSubtitle,
                {
                  color: colors.creamMuted,
                  fontFamily: "Inter_400Regular",
                },
              ]}
              accessibilityRole="text"
            >
              {profileInsight}
            </Text>
          ) : null}
        </View>

        {/*
          Section ordering depends on auth state:
            • Signed in (Free or Premium):
                Plan → Owner Tools (owner-only) → Your Voice →
                Daily reminders → Default Voice → Account
              (Task #474 — moved Account to the bottom so day-to-day
               controls are seen first and the destructive sign-out /
               delete affordances live out of the way at the end.)
            • Signed out:
                Your Voice (primary CTA) → Account (secondary) → Default Voice
              (Task #223 — make "Try Your Voice" the obvious primary action
               and de-prioritize the sign-in card so it reads like a
               supporting step rather than a gate.)
        */}
        {user ? (
          <>
            {/* Progress section (Task #554) — first thing the signed-in
                user sees about themselves on Profile. Reads from the
                same `streakTracker` + `listeningTracker` substrates
                the Today tab uses so the numbers stay consistent
                across surfaces. Hidden for signed-out users (rendered
                only inside this branch). */}
            <ProgressSection
              colors={colors}
              streak={progressStreak}
              weekly={progressWeekly}
              favoritesCount={favoritesCount}
            />
            {/* Plan section — shows the tier of the signed-in user and a
                showcase of Premium benefits. Free users see an aspirational
                list with a visual-only "Coming soon" CTA; Premium users see
                the same benefits marked as already-unlocked. Hidden for
                signed-out users since they have no account. */}
            <SectionHeader
              title="Plan"
              subtitle={
                isPremium
                  ? "You have full access"
                  : "Unlock the full Romans 12:2 experience"
              }
              colors={colors}
            />
            <Pressable
              onLongPress={handlePlanCardDiagnostic}
              delayLongPress={600}
              style={[
                styles.card,
                {
                  backgroundColor: "rgba(255,255,255,0.025)",
                  borderColor: isPremium
                    ? "rgba(212,175,55,0.55)"
                    : "rgba(212,175,55,0.28)",
                },
              ]}
            >
              {/* Compact, always-visible header row (task-455). Tap to
                  expand / collapse the existing plan details below.
                  This row is the announced actionable control for the
                  Plan card; the outer Pressable only carries the
                  long-press diagnostic, so it intentionally has no
                  accessibility role. Long-press is also wired here so
                  it works from the header alone when collapsed. */}
              <Pressable
                onPress={togglePlanExpanded}
                onLongPress={handlePlanCardDiagnostic}
                delayLongPress={600}
                accessibilityRole="button"
                accessibilityLabel={`Membership: ${isPremium ? "Premium" : "Free"}`}
                accessibilityState={{ expanded: planExpanded }}
                accessibilityHint={
                  planExpanded
                    ? "Tap to collapse plan details"
                    : "Tap to expand plan details"
                }
                hitSlop={8}
                style={({ pressed }) => [
                  styles.planToggleRow,
                  { opacity: pressed ? 0.7 : 1 },
                ]}
              >
                <Text
                  style={[
                    styles.planToggleLabel,
                    { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  Membership:{" "}
                  <Text
                    style={{
                      color: isPremium ? colors.gold : colors.creamMuted,
                    }}
                  >
                    {isPremium ? "Premium" : "Free"}
                  </Text>
                </Text>
                <Feather
                  name={planExpanded ? "chevron-up" : "chevron-down"}
                  size={20}
                  color={colors.creamMuted}
                />
              </Pressable>
              {planExpanded ? (
                <>
                  <View style={styles.planHeader}>
                    <View
                      style={[
                        styles.planBadge,
                        {
                          backgroundColor: isPremium
                            ? colors.gold
                            : "rgba(255,255,255,0.06)",
                          borderColor: isPremium
                            ? colors.gold
                            : "rgba(212,175,55,0.40)",
                        },
                      ]}
                    >
                      <Feather
                        name={isPremium ? "star" : "user"}
                        size={13}
                        color={isPremium ? colors.deepNavy : colors.gold}
                      />
                      <Text
                        style={[
                          styles.planBadgeText,
                          {
                            color: isPremium ? colors.deepNavy : colors.gold,
                            fontFamily: "Inter_600SemiBold",
                          },
                        ]}
                      >
                        {isPremium ? "PREMIUM" : "FREE"}
                      </Text>
                    </View>
                    <Text
                      style={[
                        styles.planTitle,
                        {
                          color: colors.cream,
                          fontFamily: "Inter_600SemiBold",
                        },
                      ]}
                    >
                      {isPremium ? "Premium Active" : "Free Plan"}
                    </Text>
                  </View>
                  <Text
                    style={[
                      styles.planSubtitle,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_400Regular",
                      },
                    ]}
                  >
                    {isPremium
                      ? "Thanks for being a Premium member — every benefit below is included in your plan."
                      : "With Premium you unlock the full Romans 12:2 experience:"}
                  </Text>
                  <View style={styles.planFeatureList}>
                    {PREMIUM_FEATURES.map((feature) => (
                      <PlanFeatureRow
                        key={feature.text}
                        icon={feature.icon}
                        text={feature.text}
                        unlocked={isPremium}
                        colors={colors}
                      />
                    ))}
                  </View>
                  {isPremium ? (
                    <ManageSubscriptionRow colors={colors} />
                  ) : (
                    <Pressable
                      onPress={openPaywall}
                      accessibilityRole="button"
                      accessibilityLabel="Upgrade to Premium"
                      style={({ pressed }) => [
                        styles.btnPrimary,
                        styles.upgradeCta,
                        {
                          backgroundColor: colors.gold,
                          opacity: pressed ? 0.85 : 1,
                        },
                      ]}
                    >
                      <Feather
                        name="arrow-up-circle"
                        size={15}
                        color={colors.deepNavy}
                      />
                      <Text
                        style={[
                          styles.btnPrimaryText,
                          {
                            color: colors.deepNavy,
                            fontFamily: "Inter_600SemiBold",
                          },
                        ]}
                      >
                        Upgrade to Premium
                      </Text>
                    </Pressable>
                  )}
                  <RestorePurchasesRow
                    colors={colors}
                    isPremium={isPremium}
                    onError={setLastRestoreError}
                    onShowDiagnostics={handlePlanCardDiagnostic}
                  />
                </>
              ) : null}
            </Pressable>

            {/* Owner-only admin entry rows. Mirror of the server-side
                `isOwnerEmail` gate so non-owners never see them. The
                two entries (Meditation Library, Users) live together
                in a single grouped "Owner Tools" card so the Profile
                tab doesn't sprout two near-duplicate one-button
                sections. */}
            {isOwner ? (
              <>
                <SectionHeader
                  title="Owner Tools"
                  subtitle="Owner-only — library content & user accounts"
                  colors={colors}
                />
                <View
                  style={[
                    styles.card,
                    {
                      backgroundColor: "rgba(255,255,255,0.025)",
                      borderColor: "rgba(212,175,55,0.40)",
                      gap: 0,
                      paddingVertical: 4,
                      paddingHorizontal: 4,
                    },
                  ]}
                >
                  <Pressable
                    onPress={openMeditationsAdmin}
                    accessibilityRole="button"
                    accessibilityLabel="Manage meditations"
                    style={({ pressed }) => [
                      styles.ownerRow,
                      { opacity: pressed ? 0.7 : 1 },
                    ]}
                  >
                    <View
                      style={[
                        styles.ownerRowIcon,
                        { backgroundColor: "rgba(212,175,55,0.12)" },
                      ]}
                    >
                      <Feather name="book-open" size={16} color={colors.gold} />
                    </View>
                    <View style={styles.ownerRowText}>
                      <Text
                        style={[
                          styles.ownerRowLabel,
                          {
                            color: colors.cream,
                            fontFamily: "Inter_600SemiBold",
                          },
                        ]}
                      >
                        Meditation Library
                      </Text>
                      <Text
                        style={[
                          styles.ownerRowHint,
                          {
                            color: colors.creamMuted,
                            fontFamily: "Inter_400Regular",
                          },
                        ]}
                      >
                        Add, edit, regenerate audio
                      </Text>
                    </View>
                    <Feather
                      name="chevron-right"
                      size={18}
                      color={colors.creamMuted}
                    />
                  </Pressable>

                  <View
                    style={[
                      styles.ownerRowDivider,
                      { backgroundColor: "rgba(212,175,55,0.18)" },
                    ]}
                  />

                  <Pressable
                    onPress={openUsersAdmin}
                    accessibilityRole="button"
                    accessibilityLabel="Manage users"
                    style={({ pressed }) => [
                      styles.ownerRow,
                      { opacity: pressed ? 0.7 : 1 },
                    ]}
                  >
                    <View
                      style={[
                        styles.ownerRowIcon,
                        { backgroundColor: "rgba(212,175,55,0.12)" },
                      ]}
                    >
                      <Feather name="users" size={16} color={colors.gold} />
                    </View>
                    <View style={styles.ownerRowText}>
                      <Text
                        style={[
                          styles.ownerRowLabel,
                          {
                            color: colors.cream,
                            fontFamily: "Inter_600SemiBold",
                          },
                        ]}
                      >
                        Users
                      </Text>
                      <Text
                        style={[
                          styles.ownerRowHint,
                          {
                            color: colors.creamMuted,
                            fontFamily: "Inter_400Regular",
                          },
                        ]}
                      >
                        Look up users, reset quotas & passwords
                      </Text>
                    </View>
                    <Feather
                      name="chevron-right"
                      size={18}
                      color={colors.creamMuted}
                    />
                  </Pressable>

                  <View
                    style={[
                      styles.ownerRowDivider,
                      { backgroundColor: "rgba(212,175,55,0.18)" },
                    ]}
                  />

                  <Pressable
                    onPress={openSupportAdmin}
                    accessibilityRole="button"
                    accessibilityLabel="Support inbox"
                    style={({ pressed }) => [
                      styles.ownerRow,
                      { opacity: pressed ? 0.7 : 1 },
                    ]}
                  >
                    <View
                      style={[
                        styles.ownerRowIcon,
                        { backgroundColor: "rgba(212,175,55,0.12)" },
                      ]}
                    >
                      <Feather
                        name="inbox"
                        size={16}
                        color={colors.gold}
                      />
                    </View>
                    <View style={styles.ownerRowText}>
                      <Text
                        style={[
                          styles.ownerRowLabel,
                          {
                            color: colors.cream,
                            fontFamily: "Inter_600SemiBold",
                          },
                        ]}
                      >
                        Support Inbox
                      </Text>
                      <Text
                        style={[
                          styles.ownerRowHint,
                          {
                            color: colors.creamMuted,
                            fontFamily: "Inter_400Regular",
                          },
                        ]}
                      >
                        Read messages sent from Contact Support
                      </Text>
                    </View>
                    <Feather
                      name="chevron-right"
                      size={18}
                      color={colors.creamMuted}
                    />
                  </Pressable>

                  <View
                    style={[
                      styles.ownerRowDivider,
                      { backgroundColor: "rgba(212,175,55,0.18)" },
                    ]}
                  />

                  <Pressable
                    onPress={openMarketingEmailsAdmin}
                    accessibilityRole="button"
                    accessibilityLabel="Marketing emails"
                    style={({ pressed }) => [
                      styles.ownerRow,
                      { opacity: pressed ? 0.7 : 1 },
                    ]}
                  >
                    <View
                      style={[
                        styles.ownerRowIcon,
                        { backgroundColor: "rgba(212,175,55,0.12)" },
                      ]}
                    >
                      <Feather name="mail" size={16} color={colors.gold} />
                    </View>
                    <View style={styles.ownerRowText}>
                      <Text
                        style={[
                          styles.ownerRowLabel,
                          {
                            color: colors.cream,
                            fontFamily: "Inter_600SemiBold",
                          },
                        ]}
                      >
                        Marketing emails
                      </Text>
                      <Text
                        style={[
                          styles.ownerRowHint,
                          {
                            color: colors.creamMuted,
                            fontFamily: "Inter_400Regular",
                          },
                        ]}
                      >
                        Compose & send encouragement and product updates
                      </Text>
                    </View>
                    <Feather
                      name="chevron-right"
                      size={18}
                      color={colors.creamMuted}
                    />
                  </Pressable>
                </View>
              </>
            ) : null}

            {/* Your voice section (signed-in). The subtitle reflects three
                states:
                  1. User has a custom voice → describe what's saved.
                  2. No custom voice but already locked (edge case where
                     the user deleted their voice after generating) →
                     push them toward Premium instead of dangling the
                     free offer.
                  3. No custom voice and unlocked → existing free-offer
                     copy.
                The whole section is hidden for free users who have
                already created their first voice meditation (task-330)
                — at that point the prompt-style copy is misleading
                and the only remaining controls are delete / refresh,
                which most users don't need surfaced front-and-center.
                Premium users always see the section so they can
                bulk-generate / refresh / delete. */}
            {showYourVoiceSection ? (
            <>
            <SectionHeader
              title="Your Voice"
              subtitle={
                user.customVoiceId
                  ? "Your meditations in your own voice"
                  : "Record once, hear yourself in every meditation"
              }
              colors={colors}
            />

            {/* Task #441: ONE consolidated card. Empty state shows
                "Record my voice"; voice-on-file shows status + a single
                tier-appropriate primary action + small Delete row.
                Bulk progress (running / completed) renders inline
                below the primary CTA via BulkGenerateBlock so the
                user sees status without leaving Profile, but we no
                longer surface separate banners for stale meditations,
                post-upgrade nudges, or library-refresh — they're all
                folded into the single CTA. */}
            {!user.customVoiceId ? (
              // ─── Empty state: no voice on file yet. ────────────────
              // Free and premium users alike land here when they have
              // never recorded; the CTA points at the tier-correct
              // entry (Premium → voice-only record route; Free →
              // upgrade flow which still walks them through their
              // first free generation).
              <View
                style={[
                  styles.card,
                  {
                    backgroundColor: "rgba(255,255,255,0.025)",
                    borderColor: "rgba(212,175,55,0.28)",
                  },
                ]}
              >
                <Text
                  style={[
                    styles.cardTitle,
                    { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  Use your own voice
                </Text>
                <Text
                  style={[
                    styles.cardBody,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_400Regular",
                    },
                  ]}
                >
                  {isPremium
                    ? "Affirmations land deeper in your own voice. Record a short sample and we'll save it as your custom voice."
                    : "Affirmations land deeper in your own voice. Record a short sample and your one free generation lets you hear it back."}
                </Text>
                {quotaLine ? (
                  <Text
                    style={[
                      styles.cardBody,
                      {
                        color: colors.gold,
                        fontFamily: "Inter_500Medium",
                        marginTop: -4,
                      },
                    ]}
                  >
                    {quotaLine}
                  </Text>
                ) : null}
                <Pressable
                  onPress={isPremium ? startVoiceRecord : startUpgrade}
                  accessibilityRole="button"
                  accessibilityLabel="Record my voice"
                  style={({ pressed }) => [
                    styles.btnPrimary,
                    {
                      backgroundColor: colors.gold,
                      opacity: pressed ? 0.85 : 1,
                    },
                  ]}
                >
                  <Feather name="mic" size={15} color={colors.deepNavy} />
                  <Text
                    style={[
                      styles.btnPrimaryText,
                      {
                        color: colors.deepNavy,
                        fontFamily: "Inter_600SemiBold",
                      },
                    ]}
                  >
                    Record my voice
                  </Text>
                </Pressable>
              </View>
            ) : (
              // ─── Voice-on-file: ONE card, ONE primary action. ─────
              <View
                style={[
                  styles.card,
                  {
                    backgroundColor: "rgba(255,255,255,0.025)",
                    borderColor: "rgba(212,175,55,0.40)",
                  },
                ]}
              >
                {/* State-aware card header (task-483).
                    The static "Your voice is ready" badge sits
                    awkwardly above an in-flight progress bar or a
                    halted-with-error block — it tells the user
                    everything is done while the block underneath
                    contradicts that. We swap to a "Generating in your
                    voice…" header while a run is active, and to a
                    quieter "Your voice library" header when a run
                    halted on entitlement / auth so the body
                    block becomes the source of truth. The original
                    success badge remains for idle / completed-OK. */}
                {(() => {
                  const isRunning = bulkGenStatus.state === "running";
                  const stoppedAuthCard =
                    bulkGenStatus.state === "completed" &&
                    bulkGenStatus.stoppedReason === "auth";
                  const stoppedEntitlementCard =
                    bulkGenStatus.state === "completed" &&
                    bulkGenStatus.stoppedReason === "entitlement";
                  const stoppedNeutral =
                    isRunning || stoppedAuthCard || stoppedEntitlementCard;
                  const headerIcon = isRunning
                    ? "loader"
                    : stoppedNeutral
                      ? "mic"
                      : "check";
                  const headerText = isRunning
                    ? "Generating in your voice…"
                    : stoppedNeutral
                      ? "Your voice library"
                      : "Your voice is ready";
                  return (
                    <View style={styles.voiceStatusHeader}>
                      <View
                        style={[
                          styles.voiceStatusIcon,
                          {
                            backgroundColor: stoppedNeutral
                              ? "rgba(212,175,55,0.20)"
                              : colors.gold,
                          },
                        ]}
                      >
                        <Feather
                          name={headerIcon}
                          size={18}
                          color={
                            stoppedNeutral ? colors.gold : colors.deepNavy
                          }
                        />
                      </View>
                      <Text
                        style={[
                          styles.cardTitle,
                          {
                            color: colors.cream,
                            fontFamily: "Inter_600SemiBold",
                          },
                        ]}
                      >
                        {headerText}
                      </Text>
                    </View>
                  );
                })()}

                {/* Library availability + monthly counter, two flat lines
                    of text — no nested boxes. The first line answers
                    "what's actually on this device?" and the second
                    answers "how many more can I generate this month?". */}
                <Text
                  style={[
                    styles.cardBody,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_400Regular",
                    },
                  ]}
                >
                  {voiceLibraryStatus.total > 0
                    ? `${voiceLibraryStatus.available} of ${voiceLibraryStatus.total} meditations in your voice on this device.`
                    : "0 meditations in your voice on this device."}
                </Text>
                {quotaLine ? (
                  <Text
                    style={[
                      styles.cardBody,
                      {
                        color: colors.gold,
                        fontFamily: "Inter_500Medium",
                        marginTop: -4,
                      },
                    ]}
                  >
                    {quotaLine}
                  </Text>
                ) : null}
                {voiceLibraryStatus.lastRefreshError ? (
                  <Text
                    style={[
                      styles.cardBody,
                      {
                        color: colors.destructive,
                        fontFamily: "Inter_500Medium",
                        marginTop: -4,
                      },
                    ]}
                  >
                    {voiceLibraryStatus.lastRefreshError}
                  </Text>
                ) : null}

                {/* Single primary action. Three branches:
                    1. Bulk run is in flight or just finished — render
                       BulkGenerateBlock inline so progress + retry /
                       restore CTAs flow into the same card.
                    2. Free user with 0 remaining → Upgrade for more.
                    3. Otherwise → "Refresh all N in my voice", which
                       coalesces N renders into one monthly slot via
                       runId on the server. */}
                {bulkGenStatus.state === "running" ||
                bulkGenStatus.state === "completed" ? (
                  <BulkGenerateBlock
                    colors={colors}
                    status={bulkGenStatus}
                    onStart={() => handleStartBulkGenerate(refreshTargetIds)}
                    onCancel={cancelBulkGenerate}
                    onRetry={retryFailedBulkGenerate}
                    onDismiss={cancelBulkGenerate}
                    onRestorePurchases={handleRestoreFromBulk}
                    onSignInAgain={handleSignInAgainFromBulk}
                    isRestoringEntitlement={restoringEntitlement}
                  />
                ) : !isPremium && quotaRemaining === 0 ? (
                  <Pressable
                    onPress={openPaywall}
                    accessibilityRole="button"
                    accessibilityLabel="Upgrade to Premium"
                    style={({ pressed }) => [
                      styles.btnPrimary,
                      {
                        backgroundColor: colors.gold,
                        opacity: pressed ? 0.85 : 1,
                      },
                    ]}
                  >
                    <Feather name="star" size={15} color={colors.deepNavy} />
                    <Text
                      style={[
                        styles.btnPrimaryText,
                        {
                          color: colors.deepNavy,
                          fontFamily: "Inter_600SemiBold",
                        },
                      ]}
                    >
                      Upgrade to Premium for more
                    </Text>
                  </Pressable>
                ) : (
                  <Pressable
                    onPress={() => handleStartBulkGenerate(refreshTargetIds)}
                    disabled={
                      voiceLibraryStatus.isRefreshing ||
                      (!quotaUnlimited && quotaRemaining === 0)
                    }
                    accessibilityRole="button"
                    accessibilityLabel={
                      refreshTargetIds.length === 1
                        ? "Refresh my meditation in my voice"
                        : `Refresh ${refreshTargetIds.length} meditations in my voice`
                    }
                    style={({ pressed }) => [
                      styles.btnPrimary,
                      {
                        backgroundColor: colors.gold,
                        opacity:
                          voiceLibraryStatus.isRefreshing ||
                          (!quotaUnlimited && quotaRemaining === 0)
                            ? 0.55
                            : pressed
                              ? 0.85
                              : 1,
                      },
                    ]}
                  >
                    <Feather
                      name="refresh-cw"
                      size={15}
                      color={colors.deepNavy}
                    />
                    <Text
                      style={[
                        styles.btnPrimaryText,
                        {
                          color: colors.deepNavy,
                          fontFamily: "Inter_600SemiBold",
                        },
                      ]}
                    >
                      {refreshTargetIds.length === 1
                        ? "Refresh my meditation in my voice"
                        : `Refresh all ${refreshTargetIds.length} in my voice`}
                    </Text>
                  </Pressable>
                )}

                {/* Polished footer row: tiny text-link Delete. The
                    Re-record entry was removed (task-448) — to start
                    over the user deletes the voice and records a new
                    one from the empty-state CTA. Delete is
                    intentionally minimal — text-link style with the
                    destructive colour — so it stops competing visually
                    with the primary CTA. */}
                <View style={styles.voiceFooterActions}>
                  <Pressable
                    onPress={handleDeleteVoice}
                    disabled={deleting}
                    accessibilityRole="button"
                    accessibilityLabel="Delete my voice"
                    style={({ pressed }) => [
                      styles.voiceFooterLink,
                      {
                        opacity: deleting ? 0.4 : pressed ? 0.6 : 1,
                      },
                    ]}
                  >
                    {deleting ? (
                      <ActivityIndicator
                        size="small"
                        color={colors.destructive}
                      />
                    ) : (
                      <Feather
                        name="trash-2"
                        size={13}
                        color={colors.destructive}
                      />
                    )}
                    <Text
                      style={[
                        styles.voiceFooterLinkText,
                        {
                          color: colors.destructive,
                          fontFamily: "Inter_500Medium",
                        },
                      ]}
                    >
                      Delete
                    </Text>
                  </Pressable>
                </View>
              </View>
            )}
            </>
            ) : null}

            {/* Communication Preferences (Task #514). One umbrella
                section that wraps both the device push reminders
                (Task #511, kept verbatim) and the new email-consent
                toggles. Push lives inside `Platform.OS !== "web"`
                because neither local notifications nor
                `Linking.openSettings` make sense on web; the email
                consent card renders on every platform because email
                works the same everywhere. No marketing or product
                emails are sent today — these toggles persist consent
                only, see `services/userPreferences.ts` for the seam
                where a future provider would be wired in. */}
            <SectionHeader
              title="Communication Preferences"
              subtitle="Choose how Romans 12:2 reaches you."
              colors={colors}
            />
            {Platform.OS !== "web" ? (
              <>
                <SectionHeader
                  title={PROFILE_REMINDERS_COPY.sectionTitle}
                  subtitle={PROFILE_REMINDERS_COPY.sectionBody}
                  colors={colors}
                />
                <View
                  style={[
                    styles.card,
                    {
                      backgroundColor: "rgba(255,255,255,0.025)",
                      borderColor: "rgba(212,175,55,0.40)",
                    },
                  ]}
                >
                  <View style={styles.reminderRow}>
                    <View style={styles.reminderRowText}>
                      <Text
                        style={[
                          styles.cardTitle,
                          {
                            color: colors.cream,
                            fontFamily: "Inter_600SemiBold",
                          },
                        ]}
                      >
                        {remindersOn
                          ? PROFILE_REMINDERS_COPY.toggleLabelOn
                          : PROFILE_REMINDERS_COPY.toggleLabelOff}
                      </Text>
                      <Text
                        style={[
                          styles.cardBody,
                          {
                            color: colors.creamMuted,
                            fontFamily: "Inter_400Regular",
                          },
                        ]}
                      >
                        One peaceful note a day, only when you haven't
                        listened.
                      </Text>
                    </View>
                    <Switch
                      value={remindersOn}
                      onValueChange={handleToggleReminders}
                      disabled={remindersBusy}
                      trackColor={{
                        false: "rgba(255,255,255,0.18)",
                        true: colors.gold,
                      }}
                      thumbColor={
                        Platform.OS === "android"
                          ? remindersOn
                            ? colors.deepNavy
                            : colors.cream
                          : undefined
                      }
                      accessibilityLabel="Toggle daily reminders"
                    />
                  </View>

                  {/* Reminder window selector. Three calm rows that
                      reflect the WINDOWS table in services/notifications.ts.
                      Picking a row persists the choice and immediately
                      reschedules — see `handleSelectWindow`. */}
                  <View style={styles.reminderDivider} />
                  <View style={styles.reminderSubsection}>
                    <Text
                      style={[
                        styles.cardTitle,
                        {
                          color: colors.cream,
                          fontFamily: "Inter_600SemiBold",
                        },
                      ]}
                    >
                      {PROFILE_REMINDERS_COPY.windowSectionTitle}
                    </Text>
                    <Text
                      style={[
                        styles.cardBody,
                        {
                          color: colors.creamMuted,
                          fontFamily: "Inter_400Regular",
                        },
                      ]}
                    >
                      {PROFILE_REMINDERS_COPY.windowSectionBody}
                    </Text>
                    <View style={styles.windowOptions}>
                      {(
                        ["morning", "afternoon", "night"] as ReminderWindow[]
                      ).map((w) => {
                        const active = reminderWindow === w;
                        const label = REMINDER_WINDOW_LABELS[w];
                        return (
                          <Pressable
                            key={w}
                            onPress={() => handleSelectWindow(w)}
                            disabled={windowBusy}
                            accessibilityRole="button"
                            accessibilityState={{ selected: active }}
                            accessibilityLabel={`Set reminder time to ${label.title} ${label.range}`}
                            style={({ pressed }) => [
                              styles.windowOption,
                              {
                                backgroundColor: active
                                  ? "rgba(212,175,55,0.18)"
                                  : "rgba(255,255,255,0.04)",
                                borderColor: active
                                  ? colors.gold
                                  : "rgba(255,255,255,0.18)",
                                opacity: pressed ? 0.85 : 1,
                              },
                            ]}
                          >
                            <View style={styles.windowOptionText}>
                              <Text
                                style={[
                                  styles.windowOptionTitle,
                                  {
                                    color: colors.cream,
                                    fontFamily: active
                                      ? "Inter_600SemiBold"
                                      : "Inter_500Medium",
                                  },
                                ]}
                              >
                                {label.title}
                              </Text>
                              <Text
                                style={[
                                  styles.windowOptionRange,
                                  {
                                    color: colors.creamMuted,
                                    fontFamily: "Inter_400Regular",
                                  },
                                ]}
                              >
                                {label.range}
                              </Text>
                            </View>
                            {active ? (
                              <Feather
                                name="check"
                                size={16}
                                color={colors.gold}
                              />
                            ) : null}
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>

                  {/* OS push-permission status row. Reads the live
                      tri-state so users can see at a glance whether a
                      reminder would actually fire — and tap "Open
                      Settings" to flip the OS-level switch back on
                      when it's been denied. */}
                  <View style={styles.reminderDivider} />
                  <View style={styles.reminderSubsection}>
                    <View style={styles.reminderRow}>
                      <View style={styles.reminderRowText}>
                        <Text
                          style={[
                            styles.cardTitle,
                            {
                              color: colors.cream,
                              fontFamily: "Inter_600SemiBold",
                            },
                          ]}
                        >
                          {PROFILE_REMINDERS_COPY.pushSectionTitle}
                        </Text>
                        <Text
                          style={[
                            styles.cardBody,
                            {
                              color: colors.creamMuted,
                              fontFamily: "Inter_400Regular",
                            },
                          ]}
                        >
                          {pushStatus === "granted"
                            ? PROFILE_REMINDERS_COPY.pushHelperAllowed
                            : pushStatus === "denied"
                              ? PROFILE_REMINDERS_COPY.pushHelperNotAllowed
                              : PROFILE_REMINDERS_COPY.pushHelperNotAsked}
                        </Text>
                      </View>
                      <View
                        style={[
                          styles.pushStatusPill,
                          {
                            backgroundColor:
                              pushStatus === "granted"
                                ? "rgba(212,175,55,0.18)"
                                : "rgba(255,255,255,0.06)",
                            borderColor:
                              pushStatus === "granted"
                                ? colors.gold
                                : "rgba(255,255,255,0.18)",
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.pushStatusPillText,
                            {
                              color:
                                pushStatus === "granted"
                                  ? colors.gold
                                  : colors.creamMuted,
                              fontFamily: "Inter_600SemiBold",
                            },
                          ]}
                        >
                          {pushStatus === "granted"
                            ? PROFILE_REMINDERS_COPY.pushStatusAllowed
                            : pushStatus === "denied"
                              ? PROFILE_REMINDERS_COPY.pushStatusNotAllowed
                              : PROFILE_REMINDERS_COPY.pushStatusNotAsked}
                        </Text>
                      </View>
                    </View>
                    {pushStatus === "denied" ? (
                      <Pressable
                        onPress={handleOpenNotificationSettings}
                        accessibilityRole="button"
                        accessibilityLabel="Open notification settings"
                        style={({ pressed }) => [
                          styles.btnSecondary,
                          {
                            backgroundColor: "rgba(255,255,255,0.04)",
                            borderColor: "rgba(255,255,255,0.18)",
                            borderWidth: 1,
                            opacity: pressed ? 0.85 : 1,
                          },
                        ]}
                      >
                        <Feather
                          name="settings"
                          size={14}
                          color={colors.cream}
                        />
                        <Text
                          style={[
                            styles.btnSecondaryText,
                            {
                              color: colors.cream,
                              fontFamily: "Inter_600SemiBold",
                            },
                          ]}
                        >
                          {PROFILE_REMINDERS_COPY.pushOpenSettings}
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>

                  {/* EMAIL: plug in here — when the email channel is
                      wired up, render an additional toggle row below
                      that calls `setEmailRemindersEnabled` and reads
                      `getEmailRemindersEnabled()`. The recipient
                      address is resolved server-side from the signed-in
                      user's email (see `getEmailReminderAddress`). */}
                </View>
              </>
            ) : null}

            {/* Email consent (Task #514). Two toggles persisted via
                `services/userPreferences.ts` →
                `PATCH /api/auth/me/preferences`. The card renders for
                signed-in users on every platform; signed-out users
                won't have a token and the underlying handlers no-op.
                FUTURE: when an email service provider is wired up,
                the server route already has a marker for forwarding
                consent changes; nothing in the UI needs to change. */}
            {user ? (
              <View
                style={[
                  styles.card,
                  {
                    backgroundColor: "rgba(255,255,255,0.025)",
                    borderColor: "rgba(212,175,55,0.40)",
                  },
                ]}
              >
                <View style={styles.reminderRow}>
                  <View style={styles.reminderRowText}>
                    <Text
                      style={[
                        styles.cardTitle,
                        {
                          color: colors.cream,
                          fontFamily: "Inter_600SemiBold",
                        },
                      ]}
                    >
                      Encouragement & updates
                    </Text>
                    <Text
                      style={[
                        styles.cardBody,
                        {
                          color: colors.creamMuted,
                          fontFamily: "Inter_400Regular",
                        },
                      ]}
                    >
                      Receive encouragement, app updates, and renewal
                      resources by email.
                    </Text>
                  </View>
                  <Switch
                    value={marketingConsent}
                    onValueChange={handleToggleMarketingConsent}
                    disabled={consentBusy !== null}
                    trackColor={{
                      false: "rgba(255,255,255,0.18)",
                      true: colors.gold,
                    }}
                    thumbColor={
                      Platform.OS === "android"
                        ? marketingConsent
                          ? colors.deepNavy
                          : colors.cream
                        : undefined
                    }
                    accessibilityLabel="Toggle encouragement and marketing emails"
                  />
                </View>

                <View style={styles.reminderDivider} />

                <View style={styles.reminderRow}>
                  <View style={styles.reminderRowText}>
                    <Text
                      style={[
                        styles.cardTitle,
                        {
                          color: colors.cream,
                          fontFamily: "Inter_600SemiBold",
                        },
                      ]}
                    >
                      Account & app updates
                    </Text>
                    <Text
                      style={[
                        styles.cardBody,
                        {
                          color: colors.creamMuted,
                          fontFamily: "Inter_400Regular",
                        },
                      ]}
                    >
                      Receive important account and app updates by
                      email.
                    </Text>
                  </View>
                  <Switch
                    value={productConsent}
                    onValueChange={handleToggleProductConsent}
                    disabled={consentBusy !== null}
                    trackColor={{
                      false: "rgba(255,255,255,0.18)",
                      true: colors.gold,
                    }}
                    thumbColor={
                      Platform.OS === "android"
                        ? productConsent
                          ? colors.deepNavy
                          : colors.cream
                        : undefined
                    }
                    accessibilityLabel="Toggle product update emails"
                  />
                </View>
              </View>
            ) : null}

            {/* Default voice section. Sits below Your Voice for signed-in
                users (per task #324) so the more personal "Your Voice" card
                leads. With a recorded custom voice this expands to a
                3-button picker (Female / Male / Original); otherwise it
                stays as the original 2-button picker. Switching is instant
                and never re-runs generation — see Task #274. */}
            <SectionHeader
              title="Default Voice"
              subtitle={
                isPremium
                  ? "Switch or update your voice anytime."
                  : "Switch between available voices."
              }
              colors={colors}
            />
            <View style={styles.voiceRow}>
              <DefaultVoiceCard
                label="Female"
                description="Warm, gentle"
                active={activeVoiceKey === "female"}
                loading={voiceBusy === "female"}
                onPress={() => pickVoicePreference("female")}
                colors={colors}
              />
              <DefaultVoiceCard
                label="Male"
                description="Steady, grounded"
                active={activeVoiceKey === "male"}
                loading={voiceBusy === "male"}
                onPress={() => pickVoicePreference("male")}
                colors={colors}
              />
              {showOriginalOption ? (
                <DefaultVoiceCard
                  label="Your voice"
                  description="Plays your own recording"
                  active={activeVoiceKey === "original"}
                  loading={voiceBusy === "original"}
                  onPress={() => pickVoicePreference("original")}
                  colors={colors}
                />
              ) : null}
            </View>

            {/* Account section (signed in) — rendered last; see Task #474. */}
            <SectionHeader
              title="Account"
              subtitle="You're signed in to Romans 12:2"
              colors={colors}
            />
            <View
              style={[
                styles.card,
                {
                  backgroundColor: "rgba(255,255,255,0.025)",
                  borderColor: "rgba(212,175,55,0.28)",
                },
              ]}
            >
              <View style={styles.accountRow}>
                <View
                  style={[
                    styles.accountIcon,
                    {
                      backgroundColor: colors.highlightStrong,
                      borderColor: "rgba(212,175,55,0.40)",
                    },
                  ]}
                >
                  <Feather name="user" size={20} color={colors.gold} />
                </View>
                <View style={styles.accountText}>
                  {editingName ? (
                    <>
                      <TextInput
                        value={nameDraft}
                        onChangeText={setNameDraft}
                        autoFocus
                        autoCapitalize="words"
                        autoCorrect={false}
                        editable={!nameSaving}
                        placeholder="Your name"
                        placeholderTextColor={colors.mutedForeground}
                        onSubmitEditing={handleSaveName}
                        returnKeyType="done"
                        style={[
                          styles.accountNameInput,
                          {
                            color: colors.cream,
                            backgroundColor: "rgba(255,255,255,0.04)",
                            borderColor: "rgba(212,175,55,0.40)",
                            fontFamily: "Inter_600SemiBold",
                          },
                        ]}
                      />
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.accountMeta,
                          {
                            color: colors.creamMuted,
                            fontFamily: "Inter_400Regular",
                          },
                        ]}
                      >
                        {user.email}
                      </Text>
                    </>
                  ) : user.name ? (
                    <>
                      <Pressable
                        onPress={beginEditName}
                        accessibilityRole="button"
                        accessibilityLabel="Edit your name"
                        hitSlop={6}
                        style={styles.accountNameRow}
                      >
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.accountName,
                            {
                              color: colors.cream,
                              fontFamily: "Inter_600SemiBold",
                            },
                          ]}
                        >
                          {user.name}
                        </Text>
                        <Feather
                          name="edit-2"
                          size={12}
                          color={colors.creamMuted}
                          style={styles.accountNameEditIcon}
                        />
                      </Pressable>
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.accountMeta,
                          {
                            color: colors.creamMuted,
                            fontFamily: "Inter_400Regular",
                          },
                        ]}
                      >
                        {user.email}
                      </Text>
                    </>
                  ) : (
                    <>
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.accountEmail,
                          {
                            color: colors.cream,
                            fontFamily: "Inter_600SemiBold",
                          },
                        ]}
                      >
                        {user.email}
                      </Text>
                      <Pressable
                        onPress={beginEditName}
                        accessibilityRole="button"
                        accessibilityLabel="Add your name"
                        hitSlop={6}
                        style={styles.accountAddNameRow}
                      >
                        <Feather
                          name="plus"
                          size={12}
                          color={colors.gold}
                        />
                        <Text
                          style={[
                            styles.accountAddNameText,
                            {
                              color: colors.gold,
                              fontFamily: "Inter_600SemiBold",
                            },
                          ]}
                        >
                          Add your name
                        </Text>
                      </Pressable>
                    </>
                  )}
                </View>
              </View>
              {editingName ? (
                <>
                  {nameError ? (
                    <Text
                      style={[
                        styles.accountNameError,
                        {
                          color: colors.destructive,
                          fontFamily: "Inter_400Regular",
                        },
                      ]}
                    >
                      {nameError}
                    </Text>
                  ) : null}
                  <View style={styles.accountNameActions}>
                    <Pressable
                      onPress={cancelEditName}
                      disabled={nameSaving}
                      accessibilityRole="button"
                      accessibilityLabel="Cancel editing name"
                      style={({ pressed }) => [
                        styles.btnSecondary,
                        styles.accountNameActionBtn,
                        {
                          borderColor: "rgba(212,175,55,0.40)",
                          backgroundColor: "rgba(255,255,255,0.04)",
                          opacity: pressed || nameSaving ? 0.85 : 1,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.btnSecondaryText,
                          {
                            color: colors.creamMuted,
                            fontFamily: "Inter_600SemiBold",
                          },
                        ]}
                      >
                        Cancel
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={handleSaveName}
                      disabled={nameSaving}
                      accessibilityRole="button"
                      accessibilityLabel="Save your name"
                      style={({ pressed }) => [
                        styles.btnSecondary,
                        styles.accountNameActionBtn,
                        {
                          borderColor: colors.gold,
                          backgroundColor: colors.gold,
                          opacity: nameSaving ? 0.6 : pressed ? 0.85 : 1,
                        },
                      ]}
                    >
                      {nameSaving ? (
                        <ActivityIndicator
                          color={colors.deepNavy}
                          size="small"
                        />
                      ) : (
                        <Text
                          style={[
                            styles.btnSecondaryText,
                            {
                              color: colors.deepNavy,
                              fontFamily: "Inter_600SemiBold",
                            },
                          ]}
                        >
                          Save
                        </Text>
                      )}
                    </Pressable>
                  </View>
                </>
              ) : null}
              <Pressable
                onPress={handleSignOut}
                accessibilityRole="button"
                accessibilityLabel="Sign out"
                style={({ pressed }) => [
                  styles.btnSecondary,
                  {
                    borderColor: "rgba(212,175,55,0.40)",
                    backgroundColor: "rgba(255,255,255,0.04)",
                    opacity: pressed ? 0.85 : 1,
                  },
                ]}
              >
                <Feather name="log-out" size={14} color={colors.creamMuted} />
                <Text
                  style={[
                    styles.btnSecondaryText,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_600SemiBold",
                    },
                  ]}
                >
                  Sign out
                </Text>
              </Pressable>
              {/*
                Permanent account deletion — App Store Guideline
                5.1.1(v) requires this affordance live inside the app
                (Task #377). Styled in the destructive colour so it
                reads clearly as a one-way door, and gated behind a
                two-step confirmation in `handleDeleteAccount` so a
                stray tap can't wipe an account.
              */}
              <Pressable
                onPress={handleDeleteAccount}
                disabled={deletingAccount}
                accessibilityRole="button"
                accessibilityLabel="Delete account"
                accessibilityHint="Permanently deletes your account and all data associated with it"
                style={({ pressed }) => [
                  styles.btnSecondary,
                  {
                    borderColor: colors.destructive,
                    backgroundColor: "rgba(255,255,255,0.04)",
                    opacity: deletingAccount ? 0.5 : pressed ? 0.85 : 1,
                  },
                ]}
              >
                {deletingAccount ? (
                  <ActivityIndicator
                    size="small"
                    color={colors.destructive}
                  />
                ) : (
                  <Feather
                    name="trash-2"
                    size={14}
                    color={colors.destructive}
                  />
                )}
                <Text
                  style={[
                    styles.btnSecondaryText,
                    {
                      color: colors.destructive,
                      fontFamily: "Inter_600SemiBold",
                    },
                  ]}
                >
                  {deletingAccount ? "Deleting…" : "Delete account"}
                </Text>
              </Pressable>
            </View>
          </>
        ) : (
          <>
            {/* Your Voice — primary signed-out CTA. The "Try Your Voice"
                button is the only gold/primary button on the signed-out
                Profile so the conversion path is unmissable. */}
            <SectionHeader
              title="Your Voice"
              subtitle="Hear a meditation in your own voice"
              colors={colors}
            />
            <View
              style={[
                styles.card,
                {
                  backgroundColor: "rgba(255,255,255,0.025)",
                  borderColor: "rgba(212,175,55,0.40)",
                },
              ]}
            >
              <Text
                style={[
                  styles.cardBody,
                  { color: colors.cream, fontFamily: "Inter_400Regular" },
                ]}
              >
                What you repeatedly hear shapes your mind. When you hear truth
                in your own voice, it goes deeper.
              </Text>
              <Pressable
                onPress={tryYourVoice}
                accessibilityRole="button"
                accessibilityLabel="Try your voice — record a meditation in your own voice"
                style={({ pressed }) => [
                  styles.btnPrimary,
                  {
                    backgroundColor: colors.gold,
                    opacity: pressed ? 0.85 : 1,
                  },
                ]}
              >
                <Feather name="mic" size={15} color={colors.deepNavy} />
                <Text
                  style={[
                    styles.btnPrimaryText,
                    { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  Try Your Voice
                </Text>
              </Pressable>
              <Text
                style={[
                  styles.btnHelperText,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_400Regular",
                  },
                ]}
              >
                1 free meditation included
              </Text>
            </View>

            {/* Account — secondary, de-prioritized so signing in reads as
                a supporting step rather than a gate. Uses the secondary
                button style to keep "Try Your Voice" above as the only
                gold button on screen. */}
            <SectionHeader
              title="Account"
              subtitle="Sign in to keep your voice and progress"
              colors={colors}
            />
            <View
              style={[
                styles.card,
                {
                  backgroundColor: "rgba(255,255,255,0.025)",
                  borderColor: "rgba(212,175,55,0.28)",
                },
              ]}
            >
              <Text
                style={[
                  styles.cardTitle,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Save your voice and progress
              </Text>
              <Text
                style={[
                  styles.cardBody,
                  { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
                ]}
              >
                Sign in to access your voice and continue your journey
              </Text>
              <Pressable
                onPress={goToSignIn}
                accessibilityRole="button"
                accessibilityLabel="Sign in"
                style={({ pressed }) => [
                  styles.btnSecondary,
                  {
                    borderColor: "rgba(212,175,55,0.40)",
                    backgroundColor: "rgba(255,255,255,0.04)",
                    opacity: pressed ? 0.85 : 1,
                  },
                ]}
              >
                <Feather name="log-in" size={14} color={colors.gold} />
                <Text
                  style={[
                    styles.btnSecondaryText,
                    { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  Sign in
                </Text>
              </Pressable>
            </View>

            {/* Default voice section — signed-out users can never have a
                custom voice, so the picker stays as the original
                two-button layout (Task #274). */}
            <SectionHeader
              title="Default Voice"
              subtitle="Used for every meditation that isn't in your own voice"
              colors={colors}
            />
            <View style={styles.voiceRow}>
              <DefaultVoiceCard
                label="Female"
                description="Warm, gentle"
                active={activeVoiceKey === "female"}
                loading={voiceBusy === "female"}
                onPress={() => pickVoicePreference("female")}
                colors={colors}
              />
              <DefaultVoiceCard
                label="Male"
                description="Steady, grounded"
                active={activeVoiceKey === "male"}
                loading={voiceBusy === "male"}
                onPress={() => pickVoicePreference("male")}
                colors={colors}
              />
            </View>
          </>
        )}

        {/* Support — placed at the end for both signed-in and signed-out
            users so anyone managing their account can reach support
            without signing in or out first. Opens the in-app contact
            form (Task #409) instead of routing through a mail client. */}
        <SectionHeader
          title="Support"
          subtitle="Questions, feedback, or trouble? We'd love to hear from you."
          colors={colors}
        />
        <Pressable
          onPress={handleContactSupport}
          accessibilityRole="button"
          accessibilityLabel="Contact support"
          accessibilityHint="Opens an in-app form to send us a message"
          style={({ pressed }) => [
            styles.card,
            styles.supportCard,
            {
              backgroundColor: "rgba(255,255,255,0.025)",
              borderColor: "rgba(212,175,55,0.28)",
              opacity: pressed ? 0.85 : 1,
            },
          ]}
        >
          <View
            style={[
              styles.supportIcon,
              {
                backgroundColor: "rgba(212,175,55,0.16)",
                borderColor: "rgba(212,175,55,0.40)",
              },
            ]}
          >
            <Feather name="message-circle" size={18} color={colors.gold} />
          </View>
          <View style={styles.supportText}>
            <Text
              style={[
                styles.cardTitle,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Contact Support
            </Text>
            <Text
              style={[
                styles.cardBody,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              Send us a message and we'll get back to you.
            </Text>
          </View>
          <Feather
            name="chevron-right"
            size={18}
            color={colors.creamMuted}
          />
        </Pressable>

        {/*
          Legal — App Store Guideline 3.1.2(c) requires functional
          links to the EULA and Privacy Policy in the app, not just
          inside the purchase flow. Surfacing them here means users
          can find both at any time without having to reopen the
          paywall. URLs are shared with `app/paywall.tsx` via the
          re-exported constants below.
        */}
        <SectionHeader
          title="Legal"
          subtitle="Read the Terms and Privacy Policy"
          colors={colors}
        />
        <View style={styles.legalRow}>
          <Pressable
            onPress={() => openLegalUrl(LEGAL_TERMS_URL)}
            accessibilityRole="link"
            accessibilityLabel="Terms of Use"
            hitSlop={10}
            style={({ pressed }) => [
              styles.legalLinkPressable,
              { opacity: pressed ? 0.6 : 1 },
            ]}
          >
            <Text
              style={[
                styles.legalLinkText,
                {
                  color: colors.creamMuted,
                  fontFamily: "Inter_400Regular",
                },
              ]}
            >
              Terms of Use (EULA)
            </Text>
          </Pressable>
          <Text
            style={[
              styles.legalSeparator,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            ·
          </Text>
          <Pressable
            onPress={() => openLegalUrl(LEGAL_PRIVACY_URL)}
            accessibilityRole="link"
            accessibilityLabel="Privacy Policy"
            hitSlop={10}
            style={({ pressed }) => [
              styles.legalLinkPressable,
              { opacity: pressed ? 0.6 : 1 },
            ]}
          >
            <Text
              style={[
                styles.legalLinkText,
                {
                  color: colors.creamMuted,
                  fontFamily: "Inter_400Regular",
                },
              ]}
            >
              Privacy Policy
            </Text>
          </Pressable>
        </View>
      </KeyboardAwareScrollViewCompat>

      {/* Calm in-app permission prompt for daily reminders (Task
          #371). Mounted at the root so it sits above the entire
          Profile and shrugs off scroll position. Single-fire — both
          buttons mark the prompt as shown. */}
      <ReminderPromptSheet
        visible={promptVisible}
        onEnable={handlePromptEnable}
        onLater={handlePromptLater}
      />
    </View>
  );
}

/**
 * Concrete Premium benefits surfaced on the Profile Plan card. Kept in
 * sync with the paywall bullets so users see consistent value props
 * everywhere Premium is described. Free users only see the four `isFree`
 * meditations; premium unlocks every active entry in the library (see
 * `services/meditationAccess.ts`) and can generate any of them in their
 * own voice. Update this list if a new premium-only capability is added.
 */
const PREMIUM_FEATURES: ReadonlyArray<{
  icon: keyof typeof Feather.glyphMap;
  text: string;
}> = [
  { icon: "headphones", text: "Unlock all 60 meditations" },
  { icon: "mic", text: "Generate every meditation in your own voice" },
  { icon: "repeat", text: "Listen to scripture as often as you like" },
  { icon: "heart", text: "Support the Romans 12:2 mission" },
];

interface PlanFeatureRowProps {
  icon: keyof typeof Feather.glyphMap;
  text: string;
  unlocked: boolean;
  colors: ReturnType<typeof useColors>;
}

function PlanFeatureRow({ icon, text, unlocked, colors }: PlanFeatureRowProps) {
  return (
    <View style={styles.planFeatureRow}>
      <View
        style={[
          styles.planFeatureIcon,
          unlocked
            ? {
                backgroundColor: colors.gold,
                borderColor: colors.gold,
              }
            : {
                backgroundColor: "rgba(212,175,55,0.16)",
                borderColor: "rgba(212,175,55,0.40)",
              },
        ]}
      >
        <Feather
          name={unlocked ? "check" : icon}
          size={11}
          color={unlocked ? colors.deepNavy : colors.gold}
        />
      </View>
      <Text
        style={[
          styles.planFeatureText,
          { color: colors.cream, fontFamily: "Inter_400Regular" },
        ]}
      >
        {text}
      </Text>
      {unlocked ? (
        <Text
          style={[
            styles.planFeatureBadge,
            { color: colors.gold, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          Included
        </Text>
      ) : null}
    </View>
  );
}

interface SectionHeaderProps {
  title: string;
  subtitle: string;
  colors: ReturnType<typeof useColors>;
}

function SectionHeader({ title, subtitle, colors }: SectionHeaderProps) {
  return (
    <View style={styles.sectionHeader}>
      <Text
        style={[
          styles.sectionTitle,
          { color: colors.cream, fontFamily: "Inter_600SemiBold" },
        ]}
      >
        {title}
      </Text>
      <Text
        style={[
          styles.sectionSubtitle,
          { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
        ]}
      >
        {subtitle}
      </Text>
    </View>
  );
}

// ─── Progress section ──────────────────────────────────────────────
// Surfaces the user's renewal journey numbers (streak, lifetime
// totals, week-over-week trend, favorites count) at the top of the
// signed-in Profile screen (Task #554). Reads only — no new
// tracking, storage keys, or server endpoints. The streak and
// weekly numbers come pre-fetched from the parent's existing
// useFocusEffect, so this component is intentionally pure.
interface ProgressSectionProps {
  colors: ReturnType<typeof useColors>;
  streak: StreakSummary;
  weekly: WeeklyComparison;
  favoritesCount: number;
}

function formatLifetimeMinutes(totalMinutes: number): string {
  // Lifetime minutes are accumulated as floating-point deltas in
  // `streakTracker.addListeningMinutes`; floor to avoid presenting
  // a half-minute (e.g. 17.4 → "17 min", 84.6 → "1h 24m").
  const mins = Math.max(0, Math.floor(totalMinutes));
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

function ProgressSection({
  colors,
  streak,
  weekly,
  favoritesCount,
}: ProgressSectionProps) {
  const hasAnyStreak = streak.currentStreak > 0 || streak.bestStreak > 0;
  const lifetimeMinutesLabel = formatLifetimeMinutes(
    streak.totalListeningMinutes,
  );
  const thisWeekMins = Math.max(0, Math.floor(weekly.thisWeekMinutes));
  const lastWeekMins = Math.max(0, Math.floor(weekly.lastWeekMinutes));
  // Hide gracefully when both weeks are zero — a brand-new user
  // would otherwise see "This week: 0 min · Last week: 0 min" which
  // reads as a sad scoreboard rather than a calm starting point.
  const showWeeklyRow = thisWeekMins > 0 || lastWeekMins > 0;
  let trendSymbol = "—";
  let trendColor = colors.creamMuted;
  if (showWeeklyRow) {
    if (thisWeekMins > lastWeekMins) {
      trendSymbol = "▲";
      trendColor = colors.gold;
    } else if (thisWeekMins < lastWeekMins) {
      trendSymbol = "▼";
      // Muted-red — slightly desaturated against the navy surface so
      // a downward week never reads as an alarm. Not from
      // `colors.destructive` (which is the harsher delete-account
      // tone) — kept inline so a future palette tweak doesn't make
      // this row shout.
      trendColor = "#C97A7A";
    }
  }

  return (
    <>
      <View style={styles.sectionHeader}>
        <Text
          style={[
            styles.eyebrow,
            { color: colors.gold, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          PROGRESS
        </Text>
        <Text
          style={[
            styles.sectionTitle,
            { color: colors.cream, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          Your journey
        </Text>
      </View>
      <View
        style={[
          styles.card,
          {
            backgroundColor: "rgba(255,255,255,0.025)",
            borderColor: "rgba(212,175,55,0.28)",
            gap: 18,
          },
        ]}
        accessibilityRole="summary"
        accessibilityLabel={
          hasAnyStreak
            ? `Current streak ${streak.currentStreak} days, best ${streak.bestStreak}. ${streak.totalSessionsCompleted} sessions completed, ${lifetimeMinutesLabel} listened.`
            : `No streak yet. ${streak.totalSessionsCompleted} sessions completed, ${lifetimeMinutesLabel} listened.`
        }
      >
        {/* Streak hero — current streak is the visual anchor. */}
        {hasAnyStreak ? (
          <View style={styles.progressStreakRow}>
            <Text
              style={[
                styles.progressStreakNumber,
                { color: colors.gold, fontFamily: "Inter_700Bold" },
              ]}
            >
              🔥 {streak.currentStreak}
            </Text>
            <View style={styles.progressStreakLabels}>
              <Text
                style={[
                  styles.progressStreakLabel,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {streak.currentStreak === 1 ? "Day streak" : "Day streak"}
              </Text>
              <Text
                style={[
                  styles.progressStreakSecondary,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_500Medium",
                  },
                ]}
              >
                Best: {streak.bestStreak}{" "}
                {streak.bestStreak === 1 ? "day" : "days"}
              </Text>
            </View>
          </View>
        ) : (
          <View style={styles.progressStreakRow}>
            <Text
              style={[
                styles.progressStreakEmptyEmoji,
                { color: colors.gold, fontFamily: "Inter_700Bold" },
              ]}
            >
              🔥
            </Text>
            <View style={styles.progressStreakLabels}>
              <Text
                style={[
                  styles.progressStreakLabel,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Start your streak today
              </Text>
              <Text
                style={[
                  styles.progressStreakSecondary,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_400Regular",
                  },
                ]}
              >
                Listen for 10 minutes to earn day one
              </Text>
            </View>
          </View>
        )}

        {/* Subtle divider so the streak hero reads as its own block
            above the lifetime tiles without splitting into two
            cards. Same tone as the existing reminderDivider. */}
        <View
          style={[
            styles.progressDivider,
            { backgroundColor: "rgba(255,255,255,0.08)" },
          ]}
        />

        {/* Lifetime stats — two equally-weighted tiles. */}
        <View style={styles.progressStatsRow}>
          <View style={styles.progressStatTile}>
            <Text
              style={[
                styles.progressStatValue,
                { color: colors.cream, fontFamily: "Inter_700Bold" },
              ]}
            >
              {streak.totalSessionsCompleted}
            </Text>
            <Text
              style={[
                styles.progressStatLabel,
                {
                  color: colors.creamMuted,
                  fontFamily: "Inter_600SemiBold",
                },
              ]}
            >
              SESSIONS COMPLETED
            </Text>
          </View>
          <View style={styles.progressStatDividerVertical} />
          <View style={styles.progressStatTile}>
            <Text
              style={[
                styles.progressStatValue,
                { color: colors.cream, fontFamily: "Inter_700Bold" },
              ]}
            >
              {lifetimeMinutesLabel}
            </Text>
            <Text
              style={[
                styles.progressStatLabel,
                {
                  color: colors.creamMuted,
                  fontFamily: "Inter_600SemiBold",
                },
              ]}
            >
              MINUTES LISTENED
            </Text>
          </View>
        </View>

        {/* Weekly compare — one compact line with a tinted trend
            indicator. Hidden when both weeks are zero so a brand-new
            user doesn't see a sad scoreboard. */}
        {showWeeklyRow ? (
          <View style={styles.progressWeeklyRow}>
            <Text
              style={[
                styles.progressWeeklyText,
                { color: colors.cream, fontFamily: "Inter_400Regular" },
              ]}
            >
              <Text style={{ fontFamily: "Inter_600SemiBold" }}>
                This week:
              </Text>{" "}
              {thisWeekMins} min{"  ·  "}
              <Text style={{ fontFamily: "Inter_600SemiBold" }}>
                Last week:
              </Text>{" "}
              {lastWeekMins} min
            </Text>
            <Text
              style={[
                styles.progressTrendIndicator,
                { color: trendColor, fontFamily: "Inter_700Bold" },
              ]}
              accessibilityLabel={
                trendSymbol === "▲"
                  ? "Up from last week"
                  : trendSymbol === "▼"
                    ? "Down from last week"
                    : "Same as last week"
              }
            >
              {trendSymbol}
            </Text>
          </View>
        ) : null}

        {/* Favorites footer — purely informational, no nav. Hidden
            when zero so the section doesn't trail off into an empty
            line for users who haven't saved anything yet. */}
        {favoritesCount > 0 ? (
          <Text
            style={[
              styles.progressFavoritesFooter,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            {favoritesCount}{" "}
            {favoritesCount === 1
              ? "saved meditation"
              : "saved meditations"}
          </Text>
        ) : null}
      </View>
    </>
  );
}

interface DefaultVoiceCardProps {
  label: string;
  description: string;
  active: boolean;
  loading: boolean;
  onPress: () => void;
  colors: ReturnType<typeof useColors>;
}

function DefaultVoiceCard({
  label,
  description,
  active,
  loading,
  onPress,
  colors,
}: DefaultVoiceCardProps) {
  return (
    <Pressable
      onPress={onPress}
      disabled={loading}
      accessibilityRole="button"
      accessibilityLabel={`Set default voice to ${label}`}
      accessibilityState={{ selected: active }}
      style={({ pressed }) => [
        styles.voiceCard,
        {
          backgroundColor: active
            ? colors.highlightStrong
            : "rgba(255,255,255,0.025)",
          borderColor: active
            ? "rgba(212,175,55,0.55)"
            : "rgba(212,175,55,0.28)",
          opacity: pressed ? 0.85 : 1,
        },
      ]}
    >
      <Feather
        name={active ? "check-circle" : "circle"}
        size={18}
        color={active ? colors.gold : colors.creamMuted}
      />
      <Text
        style={[
          styles.voiceCardLabel,
          { color: colors.cream, fontFamily: "Inter_600SemiBold" },
        ]}
      >
        {label}
      </Text>
      <Text
        style={[
          styles.voiceCardDesc,
          { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
        ]}
      >
        {description}
      </Text>
      {loading ? (
        <ActivityIndicator
          size="small"
          color={colors.gold}
          style={styles.voiceCardSpinner}
        />
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scroll: { paddingHorizontal: 20 },

  // Hero header — matches Library
  header: { marginBottom: 20, gap: 6 },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 1.6,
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

  // Section headers — matches Library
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

  // Card surface — matches Library start card / mood card / playlist row
  card: {
    borderRadius: 20,
    borderWidth: 1,
    paddingHorizontal: 18,
    paddingVertical: 18,
    gap: 12,
  },
  cardTitle: {
    fontSize: 16,
    lineHeight: 22,
    letterSpacing: -0.2,
  },
  cardBody: {
    fontSize: 13,
    lineHeight: 19,
  },

  // Buttons — matches Library Loop All Meditations / Browse Library
  btnPrimary: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 13,
    borderRadius: 12,
    marginTop: 4,
  },
  btnPrimaryText: { fontSize: 14, letterSpacing: 0.2 },
  btnSecondary: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 11,
    paddingHorizontal: 14,
    borderRadius: 10,
    borderWidth: 1,
  },
  btnSecondaryText: { fontSize: 13, letterSpacing: 0.2 },

  // Owner Tools — list-row style entries inside one grouped card so
  // the two admin entries (Meditation Library, Users) read as one
  // tidy section instead of two stacked one-button cards.
  ownerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderRadius: 12,
  },
  ownerRowIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  ownerRowText: { flex: 1, gap: 2 },
  ownerRowLabel: { fontSize: 14, lineHeight: 18, letterSpacing: -0.1 },
  ownerRowHint: { fontSize: 12, lineHeight: 16 },
  ownerRowDivider: { height: 1, marginHorizontal: 12 },
  // Small helper line that sits directly under the "Try Your Voice"
  // primary CTA on the signed-out Profile, e.g. "1 free meditation
  // included". Centered to align with the button it qualifies.
  btnHelperText: {
    fontSize: 12,
    lineHeight: 16,
    textAlign: "center",
    marginTop: 6,
  },

  // Account
  accountRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  accountIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
  accountText: { flex: 1, minWidth: 0 },
  accountEmail: { fontSize: 14, marginBottom: 2 },
  accountMeta: { fontSize: 12 },
  accountName: { fontSize: 15, marginBottom: 2 },
  accountNameRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginBottom: 2,
  },
  accountNameEditIcon: { opacity: 0.7 },
  accountAddNameRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: 4,
  },
  accountAddNameText: {
    fontSize: 12,
    letterSpacing: 0.4,
  },
  accountNameInput: {
    borderRadius: 10,
    borderWidth: 1,
    paddingVertical: 8,
    paddingHorizontal: 10,
    fontSize: 15,
    marginBottom: 6,
  },
  accountNameError: {
    fontSize: 12,
    lineHeight: 16,
    marginTop: 8,
  },
  accountNameActions: {
    flexDirection: "row",
    gap: 10,
    marginTop: 10,
  },
  accountNameActionBtn: {
    flex: 1,
  },

  // Default voice cards
  voiceRow: { flexDirection: "row", gap: 12 },

  // Daily reminders toggle row inside the Profile reminders card.
  // Mirrors the cardTitle / cardBody pairing used elsewhere in the
  // section but adds a Switch on the right; the text column flexes
  // so multi-line bodies wrap cleanly without pushing the switch.
  reminderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
  },
  reminderRowText: { flex: 1, gap: 4 },
  // Subdued separator between the toggle / window-picker /
  // permission-status subsections inside the single Reminders card,
  // so each subsection reads as its own block without splitting them
  // into separate cards (Task #511).
  reminderDivider: {
    height: 1,
    backgroundColor: "rgba(255,255,255,0.08)",
    marginVertical: 4,
  },
  reminderSubsection: { gap: 10 },
  windowOptions: { gap: 8 },
  windowOption: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  windowOptionText: { flex: 1, gap: 2 },
  windowOptionTitle: { fontSize: 14, letterSpacing: -0.1 },
  windowOptionRange: { fontSize: 12, lineHeight: 16 },
  pushStatusPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
  },
  pushStatusPillText: { fontSize: 11, letterSpacing: 0.2 },
  voiceCard: {
    flex: 1,
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
    gap: 6,
    minHeight: 100,
  },
  voiceCardLabel: { fontSize: 14 },
  voiceCardDesc: { fontSize: 11, lineHeight: 15 },
  voiceCardSpinner: { position: "absolute", top: 12, right: 12 },

  // Your voice
  voiceStatusHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  voiceStatusIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  voiceStatusActions: {
    flexDirection: "row",
    gap: 10,
    marginTop: 4,
  },
  // Polished footer row used by the consolidated Your Voice card
  // (Task #441 / Task #448). Just the small Delete text link now —
  // the Re-record entry was removed in #448 (users start over via
  // delete + record from the empty state).
  voiceFooterActions: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 14,
    marginTop: 4,
    paddingTop: 10,
  },
  voiceFooterLink: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 4,
    paddingHorizontal: 4,
  },
  voiceFooterLinkText: {
    fontSize: 12.5,
    letterSpacing: 0.1,
  },
  lockedBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
  },
  lockedBannerText: { flex: 1, fontSize: 12, lineHeight: 17 },

  // Bulk "generate all in my voice"
  bulkGenBlock: {
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 14,
    gap: 10,
    marginTop: 4,
  },
  bulkGenHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  bulkGenTitle: { flex: 1, fontSize: 13, lineHeight: 18 },
  bulkGenSubtle: { fontSize: 11, lineHeight: 15 },
  bulkGenProgressTrack: {
    height: 6,
    borderRadius: 999,
    overflow: "hidden",
  },
  bulkGenProgressFill: {
    height: "100%",
    borderRadius: 999,
  },
  bulkGenActions: {
    flexDirection: "row",
    gap: 10,
  },

  // Plan / tier
  planToggleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    minHeight: 28,
  },
  planToggleLabel: {
    flex: 1,
    fontSize: 15,
    lineHeight: 20,
    letterSpacing: -0.1,
  },
  planHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flexWrap: "wrap",
  },
  planBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingVertical: 4,
    paddingHorizontal: 9,
    borderRadius: 999,
    borderWidth: 1,
  },
  planBadgeText: {
    fontSize: 10,
    letterSpacing: 1.4,
  },
  planTitle: {
    fontSize: 16,
    lineHeight: 22,
    letterSpacing: -0.2,
  },
  planSubtitle: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: -2,
  },
  planFeatureList: {
    gap: 10,
    marginTop: 2,
  },
  planFeatureRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  planFeatureIcon: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  planFeatureText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  planFeatureBadge: {
    fontSize: 10,
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  upgradeCta: {
    paddingHorizontal: 14,
    gap: 8,
  },
  comingSoonPill: {
    paddingVertical: 2,
    paddingHorizontal: 8,
    borderRadius: 999,
    borderWidth: 1,
    marginLeft: 4,
  },
  comingSoonText: {
    fontSize: 10,
    letterSpacing: 0.8,
    textTransform: "uppercase",
  },
  subscriptionRowWrap: {
    marginTop: 10,
    gap: 6,
  },
  subscriptionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 12,
    borderWidth: 1,
    backgroundColor: "rgba(255,255,255,0.025)",
  },
  subscriptionRowText: {
    fontSize: 14,
    letterSpacing: 0.2,
  },
  subscriptionNotice: {
    fontSize: 12,
    lineHeight: 16,
    textAlign: "center",
    paddingHorizontal: 8,
  },

  // Support row — laid out horizontally inside the standard card surface
  // so it reads as a tappable, navigable row.
  supportCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
  },
  supportIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  supportText: { flex: 1, gap: 2 },

  // Legal links row — same muted aesthetic as the existing fineprint
  // (Inter_400Regular at 12px) with an underline so the words read as
  // links. Wraps on narrow widths so the row stays tap-friendly on
  // small phones.
  legalRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    flexWrap: "wrap",
    marginTop: 4,
    paddingHorizontal: 8,
    columnGap: 10,
    rowGap: 4,
  },
  legalLinkPressable: {
    paddingVertical: 6,
  },
  legalLinkText: {
    fontSize: 13,
    lineHeight: 18,
    textDecorationLine: "underline",
  },
  legalSeparator: {
    fontSize: 13,
    lineHeight: 18,
  },

  // ── Progress section (Task #554) ─────────────────────────────────
  // The streak hero row is the visual anchor — large gold streak
  // number on the left, small label stack on the right. The
  // lifetime tiles use a thin vertical divider to read as two
  // equally-weighted columns rather than a fluid stat row.
  progressStreakRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
  },
  progressStreakNumber: {
    fontSize: 40,
    lineHeight: 44,
    letterSpacing: -1,
    minWidth: 64,
  },
  progressStreakEmptyEmoji: {
    fontSize: 32,
    lineHeight: 40,
    minWidth: 44,
  },
  progressStreakLabels: {
    flex: 1,
    gap: 2,
  },
  progressStreakLabel: {
    fontSize: 16,
    lineHeight: 20,
    letterSpacing: -0.2,
  },
  progressStreakSecondary: {
    fontSize: 12,
    lineHeight: 16,
  },
  progressDivider: {
    height: 1,
  },
  progressStatsRow: {
    flexDirection: "row",
    alignItems: "stretch",
  },
  progressStatTile: {
    flex: 1,
    gap: 4,
  },
  progressStatDividerVertical: {
    width: 1,
    backgroundColor: "rgba(255,255,255,0.08)",
    marginHorizontal: 14,
  },
  progressStatValue: {
    fontSize: 22,
    lineHeight: 26,
    letterSpacing: -0.4,
  },
  progressStatLabel: {
    fontSize: 10,
    lineHeight: 14,
    letterSpacing: 1.2,
    textTransform: "uppercase",
  },
  progressWeeklyRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  progressWeeklyText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  progressTrendIndicator: {
    fontSize: 14,
    lineHeight: 18,
    letterSpacing: 0,
  },
  progressFavoritesFooter: {
    fontSize: 12,
    lineHeight: 16,
  },
});
