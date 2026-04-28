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
import { useRouter } from "expo-router";
import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Image,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { KeyboardAwareScrollViewCompat } from "@/components/KeyboardAwareScrollViewCompat";
import { MINI_PLAYER_HEIGHT } from "@/components/MiniPlayer";
import { PostUpgradeVoiceCard } from "@/components/PostUpgradeVoiceCard";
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
  classifyRevenueCatError,
  getRevenueCatDiagnostics,
  PREMIUM_TIER_PROPAGATING_MESSAGE,
  type RevenueCatErrorClassification,
  useSubscription,
  waitForPremiumTier,
} from "@/lib/revenuecat";
import { isOwnerEmail, isPremiumUser } from "@/services/access";
import {
  apiDeleteVoice,
  apiListDevices,
  apiRevokeDevice,
  apiUpdateProfile,
  hasUsedFreeGeneration,
  isApiHttpError,
  type DeviceInfo,
} from "@/services/api";
import type { DefaultVoice, VoicePreference } from "@/services/bundledAudio";
import {
  disableSmartReminders,
  enableSmartReminders,
  getNotificationPermissionStatus,
  getReminderPromptShown,
  getRemindersEnabled,
  markReminderPromptShown,
} from "@/services/notifications";
import {
  PROFILE_REMINDERS_COPY,
} from "@/services/notificationsCopy";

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
   * Invoked from the entitlement-stopped completion shape ("Premium not
   * yet recognised"). Re-runs RevenueCat restore + reloads server-side
   * `tier` so a follow-up retry sees the user as Premium.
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
  // Tracks the post-SDK polling window where we wait for the
  // server-stamped tier to flip to "premium". `isRestoring` only
  // covers the SDK round-trip itself, so without this flag a user
  // could tap Restore again mid-poll and stack two notices that
  // disagree about the current state.
  const [isPolling, setIsPolling] = useState(false);
  const busy = isRestoring || isPolling;

  const handleRestore = async () => {
    setNotice(null);
    setShowDetailsLink(false);
    try {
      const info = await restore();
      const hasPremium = Boolean(info.entitlements.active.premium);
      await refreshCustomerInfo();
      if (hasPremium) {
        // Same retry contract the paywall uses after purchase /
        // restore — RC may report the entitlement immediately while
        // our server still returns a cached "free" tier. We only
        // claim "Premium restored" after the server tier flip lands
        // so the success message and the rest of the UI (Library
        // locks, Upgrade button) agree at the same instant.
        setIsPolling(true);
        let flipped = false;
        try {
          flipped = await waitForPremiumTier(refresh);
        } finally {
          setIsPolling(false);
        }
        setNoticeTone("info");
        setNotice(
          flipped
            ? "Premium restored — enjoy!"
            : PREMIUM_TIER_PROPAGATING_MESSAGE,
        );
      } else {
        // Nothing for the server to catch up to — skip the poll.
        await refresh();
        setNoticeTone("info");
        setNotice("No active Premium subscription found on this account.");
      }
    } catch (err) {
      setIsPolling(false);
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
      headline = "Premium not yet recognised on this device";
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
      sublineText =
        "Your subscription isn't visible to the server yet. Tap Restore Purchases, then try again.";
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
            <Pressable
              onPress={onRestorePurchases}
              disabled={isRestoringEntitlement}
              accessibilityRole="button"
              accessibilityLabel="Restore purchases and refresh premium status"
              style={({ pressed }) => [
                styles.btnSecondary,
                {
                  flex: 1,
                  backgroundColor: "rgba(212,175,55,0.10)",
                  borderColor: "rgba(212,175,55,0.45)",
                  opacity: isRestoringEntitlement ? 0.6 : pressed ? 0.85 : 1,
                },
              ]}
            >
              {isRestoringEntitlement ? (
                <ActivityIndicator size="small" color={colors.gold} />
              ) : (
                <Feather name="refresh-ccw" size={14} color={colors.gold} />
              )}
              <Text
                style={[
                  styles.btnSecondaryText,
                  { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Restore Purchases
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
    refreshVoiceLibrary,
    meditationsNeedingUpdate,
    updateStaleMeditations,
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
  // Also track "Refresh my voice library" busy state for the new
  // Profile button so taps aren't queued while a pull is in flight.
  const [voiceLibraryNotice, setVoiceLibraryNotice] = useState<string | null>(
    null,
  );

  // "Generate all in my voice" entry point: before kicking off the
  // bulk loop, force a fresh read of RevenueCat + API tier. Otherwise
  // a brand-new device whose RC sync is still in flight would race the
  // server's 60-second tier cache and the loop's first few items would
  // hit 403 needlessly. After the refresh we delegate to the context
  // action — the underlying entitlement guard there is the source of
  // truth either way.
  const handleStartBulkGenerate = async () => {
    try {
      await refreshCustomerInfo();
    } catch {
      // RevenueCat sync errors are non-fatal here — the context
      // action and the server still gate properly.
    }
    try {
      await refresh();
    } catch {
      // Same: a stale tier just produces the entitlement
      // completion banner instead of a silent failure.
    }
    startBulkGenerate();
  };

  const handleRestoreFromBulk = async () => {
    if (restoringEntitlement) return;
    setRestoringEntitlement(true);
    try {
      await restore();
      await refreshCustomerInfo();
      await refresh();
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

  const handleRefreshVoiceLibrary = async () => {
    setVoiceLibraryNotice(null);
    const result = await refreshVoiceLibrary();
    if (!result.ok) {
      // Leave `voiceLibraryNotice` null on failure — the dedicated
      // `voiceLibraryStatus.lastRefreshError` block in the UI renders
      // the actual error message in the right colour. Showing a
      // misleading "Already up to date" here on failure (the previous
      // bug) hid sync issues from the user.
      return;
    }
    if (result.skipped) return;
    // "Already up to date" is only honest when this device actually
    // holds every meditation the user is entitled to in their voice.
    // When `missing > 0` we surface the actionable count instead — the
    // post-upgrade card right above this row carries the matching
    // one-tap "Generate the rest in your voice" CTA.
    if (result.missing > 0) {
      setVoiceLibraryNotice(
        `${result.downloaded > 0 ? `Pulled ${result.downloaded} new file${result.downloaded === 1 ? "" : "s"}. ` : ""}` +
          `${result.missing} of ${result.total} still need to be generated in your voice.`,
      );
      return;
    }
    setVoiceLibraryNotice(
      result.downloaded > 0
        ? `Pulled ${result.downloaded} new file${result.downloaded === 1 ? "" : "s"} from the cloud.`
        : "Already up to date.",
    );
  };

  const topPad = Platform.OS === "web" ? 67 + 16 : insets.top + 16;
  const baseBotPad = Platform.OS === "web" ? 34 + 220 : insets.bottom + 220;
  // Reserve extra space at the bottom so the mini player never covers
  // the last row when audio is loaded.
  const botPad = baseBotPad + (currentTrack ? MINI_PLAYER_HEIGHT + 16 : 0);

  const chosenMeditation = user?.chosenMeditationId
    ? MEDITATIONS.find((m) => m.id === user.chosenMeditationId) ?? null
    : null;
  const isLocked = hasUsedFreeGeneration(user);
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
  // always see the section so they can re-record / bulk-generate /
  // refresh / delete.
  const showYourVoiceSection =
    !!user &&
    (isPremium || (!hasUsedFreeGeneration(user) && !user.customVoiceId));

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
  // generation. Used by Profile's "Record your voice" and "Re-record"
  // buttons for Premium users. Free users continue to flow through
  // `startUpgrade` so the existing free-trial pipeline is untouched.
  const startVoiceRecord = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    router.push("/upgrade/record?mode=voice-only");
  };

  const openPaywall = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    router.push("/paywall");
  };

  // ─── Daily reminders (Task #371) ────────────────────────────────────────
  //
  // `remindersOn` mirrors the persisted opt-in toggle, hydrated on
  // mount. `remindersBusy` blocks concurrent toggles while the OS
  // permission sheet / scheduler call is in-flight. `promptVisible`
  // gates the calm in-app permission prompt — surfaced when the user
  // opens Profile, has a custom voice (i.e. has reached the "Your
  // Voice" section organically), the OS perm is undetermined, and the
  // prompt has not been shown before. The first-listen path inside
  // MeditationContext uses the same AsyncStorage flag so the prompt
  // never double-fires.
  const [remindersOn, setRemindersOn] = useState(false);
  const [remindersBusy, setRemindersBusy] = useState(false);
  const [promptVisible, setPromptVisible] = useState(false);
  const hasOwnVoice = Boolean(user?.customVoiceId);

  useEffect(() => {
    if (Platform.OS === "web") return;
    let cancelled = false;
    (async () => {
      const enabled = await getRemindersEnabled();
      if (!cancelled) setRemindersOn(enabled);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Surface the calm prompt the first time a signed-in user lands on
  // Profile while their voice section is visible (i.e. they've
  // engaged enough that asking about reminders feels relevant rather
  // than premature). Single-fire — `markReminderPromptShown` runs
  // from both branches of the prompt below.
  useEffect(() => {
    if (Platform.OS === "web") return;
    if (!user) return;
    let cancelled = false;
    (async () => {
      const [shown, status, enabled] = await Promise.all([
        getReminderPromptShown(),
        getNotificationPermissionStatus(),
        getRemindersEnabled(),
      ]);
      if (cancelled) return;
      if (shown) return;
      if (enabled) return;
      // Only surface when the OS hasn't asked the user yet — prompting
      // a user who already denied would just waste a slot.
      if (status !== "undetermined") return;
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
      const status = await enableSmartReminders({ hasOwnVoice });
      setRemindersOn(status === "granted");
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
          const status = await enableSmartReminders({ hasOwnVoice });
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
          await disableSmartReminders();
          setRemindersOn(false);
        }
      } finally {
        setRemindersBusy(false);
      }
    },
    [hasOwnVoice, remindersBusy],
  );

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
        </View>

        {/*
          Section ordering depends on auth state:
            • Signed in (Free or Premium):
                Account → Plan → Default Voice → Your Voice
              (unchanged from previous behavior)
            • Signed out:
                Your Voice (primary CTA) → Account (secondary) → Default Voice
              (Task #223 — make "Try Your Voice" the obvious primary action
               and de-prioritize the sign-in card so it reads like a
               supporting step rather than a gate.)
        */}
        {user ? (
          <>
            {/* Account section (signed in) */}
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

            {/* "Your devices" section (Task #427) — surfaces every
                device that's currently signed in to this account so
                the user can revoke a stale one. The cap is enforced
                server-side; this card just lets the user manage the
                list. Hidden for signed-out users (we're already inside
                the signed-in branch). */}
            <SectionHeader
              title="Your devices"
              subtitle="Up to 5 devices can be signed in at once"
              colors={colors}
            />
            <YourDevicesCard token={token} colors={colors} />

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
              accessibilityRole="button"
              accessibilityLabel="Plan card"
              accessibilityHint="Long-press to show subscription diagnostic details for support"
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
                    { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  {isPremium ? "Premium Active" : "Free Plan"}
                </Text>
              </View>
              <Text
                style={[
                  styles.planSubtitle,
                  { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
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
                re-record / bulk-generate / refresh / delete. */}
            {showYourVoiceSection ? (
            <>
            <SectionHeader
              title="Your Voice"
              subtitle={
                user.customVoiceId
                  ? "Your custom-voice meditation"
                  : isLocked
                    ? "Premium unlocks more voice meditations"
                    : "Hear one meditation in your own voice — free"
              }
              colors={colors}
            />

            {user.customVoiceId ? (
              // Voice-on-file card. Gated on `customVoiceId` ALONE so the
              // bulk-generate, library-refresh, and re-record/delete
              // actions remain reachable even when `chosenMeditationId`
              // is null (task-314: an unlimited / premium account that
              // re-recorded after a server-side reset can still hit
              // "Generate all in my voice" without first having to pick
              // a chosen meditation).
              <View
                style={[
                  styles.card,
                  {
                    backgroundColor: "rgba(255,255,255,0.025)",
                    borderColor: "rgba(212,175,55,0.40)",
                  },
                ]}
              >
                <View style={styles.voiceStatusHeader}>
                  <View
                    style={[
                      styles.voiceStatusIcon,
                      { backgroundColor: colors.gold },
                    ]}
                  >
                    <Feather name="check" size={18} color={colors.deepNavy} />
                  </View>
                  <Text
                    style={[
                      styles.cardTitle,
                      { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                    ]}
                  >
                    Your voice is ready
                  </Text>
                </View>
                <Text
                  style={[
                    styles.cardBody,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_400Regular",
                    },
                  ]}
                >
                  {chosenMeditation
                    ? `"${chosenMeditation.title}" plays in your own voice and appears first when you press Loop All. The other three meditations play in your default voice.`
                    : "Your voice is saved to the cloud. Generate any meditation in your voice from the library, or use the bulk action below."}
                </Text>
                {isLocked && chosenMeditation ? (
                  <View
                    style={[
                      styles.lockedBanner,
                      {
                        backgroundColor: colors.highlight,
                        borderColor: "rgba(212,175,55,0.40)",
                      },
                    ]}
                  >
                    <Feather name="lock" size={14} color={colors.gold} />
                    <Text
                      style={[
                        styles.lockedBannerText,
                        {
                          color: colors.cream,
                          fontFamily: "Inter_500Medium",
                        },
                      ]}
                    >
                      Free upgrade used — voice and meditation are locked in.
                    </Text>
                  </View>
                ) : null}
                {/* "X meditations to update" banner (Task #385). Visible
                    only to premium users with a custom voice on file
                    when the server has flagged at least one of their
                    previously-rendered meditations as stale (admin
                    edited the text after the user generated it).
                    "Update now" reuses the existing bulk-generate
                    pipeline so progress flows into the same status
                    block below. */}
                {isPremium && meditationsNeedingUpdate.length > 0 ? (
                  <View
                    style={[
                      styles.bulkGenBlock,
                      {
                        backgroundColor: "rgba(212,175,55,0.10)",
                        borderColor: "rgba(212,175,55,0.45)",
                        marginBottom: 12,
                      },
                    ]}
                    accessibilityRole="summary"
                    accessibilityLabel={`${meditationsNeedingUpdate.length} ${meditationsNeedingUpdate.length === 1 ? "meditation has" : "meditations have"} new text to update in your voice`}
                  >
                    <View style={styles.bulkGenHeader}>
                      <Feather
                        name="refresh-cw"
                        size={16}
                        color={colors.gold}
                      />
                      <Text
                        style={[
                          styles.bulkGenTitle,
                          {
                            color: colors.cream,
                            fontFamily: "Inter_600SemiBold",
                          },
                        ]}
                      >
                        {meditationsNeedingUpdate.length === 1
                          ? "1 meditation to update"
                          : `${meditationsNeedingUpdate.length} meditations to update`}
                      </Text>
                    </View>
                    <Text
                      style={[
                        styles.bulkGenSubtle,
                        {
                          color: colors.creamMuted,
                          fontFamily: "Inter_400Regular",
                        },
                      ]}
                    >
                      The text was updated by the team. Tap below to
                      re-render in your own voice.
                    </Text>
                    <Pressable
                      onPress={() => updateStaleMeditations()}
                      disabled={bulkGenStatus.state === "running"}
                      accessibilityRole="button"
                      accessibilityLabel="Update meditations now in your voice"
                      style={({ pressed }) => [
                        styles.btnPrimary,
                        {
                          backgroundColor: colors.gold,
                          opacity:
                            bulkGenStatus.state === "running"
                              ? 0.6
                              : pressed
                                ? 0.9
                                : 1,
                        },
                      ]}
                    >
                      {bulkGenStatus.state === "running" ? (
                        <ActivityIndicator
                          size="small"
                          color={colors.deepNavy}
                        />
                      ) : (
                        <Feather
                          name="refresh-cw"
                          size={16}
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
                        {bulkGenStatus.state === "running"
                          ? "Updating…"
                          : "Update now"}
                      </Text>
                    </Pressable>
                  </View>
                ) : null}
                {/* Post-upgrade nudge — owns its own render policy
                    (premium + voice on file + missing > 0 + no bulk in
                    flight) so it disappears once the user kicks off
                    generation or the library is fully in their voice.
                    Sits above the BulkGenerateBlock so a freshly-upgraded
                    user lands on a clear "Generate the remaining N"
                    affordance before scrolling further. */}
                <View style={{ marginBottom: 12 }}>
                  <PostUpgradeVoiceCard />
                </View>
                {/* Bulk "generate all in my voice" — premium / unlimited
                    only. Free users (whose entitlement covers exactly one
                    meditation) don't see the button at all so we never
                    tease an action they can't take. The progress + retry
                    UI lives in the meditation context so it survives
                    navigation away from Profile. */}
                {isPremium ? (
                  <BulkGenerateBlock
                    colors={colors}
                    status={bulkGenStatus}
                    onStart={handleStartBulkGenerate}
                    onCancel={cancelBulkGenerate}
                    onRetry={retryFailedBulkGenerate}
                    onDismiss={cancelBulkGenerate}
                    onRestorePurchases={handleRestoreFromBulk}
                    onSignInAgain={handleSignInAgainFromBulk}
                    isRestoringEntitlement={restoringEntitlement}
                  />
                ) : null}
                {/* "Refresh my voice library" — explicit user-driven mirror
                    of the automatic sign-in rehydrate. Surfaces the same
                    "X of Y in your voice on this device" line so the
                    user always knows what synced down for free vs. what
                    still needs generating, and lets them re-pull on
                    demand (e.g. after using another device or a fresh
                    install). Visible to anyone with a custom voice on
                    file, including free users on their one entitled
                    track. */}
                <View
                  style={[
                    styles.bulkGenBlock,
                    {
                      backgroundColor: "rgba(255,255,255,0.03)",
                      borderColor: "rgba(255,255,255,0.16)",
                      marginTop: 12,
                    },
                  ]}
                >
                  <View style={styles.bulkGenHeader}>
                    <Feather name="cloud" size={16} color={colors.gold} />
                    <Text
                      style={[
                        styles.bulkGenTitle,
                        {
                          color: colors.cream,
                          fontFamily: "Inter_600SemiBold",
                        },
                      ]}
                    >
                      Your voice library
                    </Text>
                  </View>
                  <Text
                    style={[
                      styles.bulkGenSubtle,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_400Regular",
                      },
                    ]}
                  >
                    {voiceLibraryStatus.total > 0
                      ? `${voiceLibraryStatus.available} of ${voiceLibraryStatus.total} available in your voice on this device.`
                      : "0 available in your voice on this device."}
                  </Text>
                  {voiceLibraryNotice ? (
                    <Text
                      style={[
                        styles.bulkGenSubtle,
                        {
                          color: colors.gold,
                          fontFamily: "Inter_500Medium",
                        },
                      ]}
                    >
                      {voiceLibraryNotice}
                    </Text>
                  ) : voiceLibraryStatus.lastRefreshError ? (
                    <Text
                      style={[
                        styles.bulkGenSubtle,
                        {
                          color: colors.destructive,
                          fontFamily: "Inter_500Medium",
                        },
                      ]}
                    >
                      {voiceLibraryStatus.lastRefreshError}
                    </Text>
                  ) : null}
                  <Pressable
                    onPress={handleRefreshVoiceLibrary}
                    disabled={voiceLibraryStatus.isRefreshing}
                    accessibilityRole="button"
                    accessibilityLabel="Refresh my voice library from the cloud"
                    style={({ pressed }) => [
                      styles.btnSecondary,
                      {
                        backgroundColor: "rgba(212,175,55,0.10)",
                        borderColor: "rgba(212,175,55,0.45)",
                        opacity: voiceLibraryStatus.isRefreshing
                          ? 0.6
                          : pressed
                            ? 0.85
                            : 1,
                      },
                    ]}
                  >
                    {voiceLibraryStatus.isRefreshing ? (
                      <ActivityIndicator size="small" color={colors.gold} />
                    ) : (
                      <Feather
                        name="refresh-ccw"
                        size={14}
                        color={colors.gold}
                      />
                    )}
                    <Text
                      style={[
                        styles.btnSecondaryText,
                        {
                          color: colors.gold,
                          fontFamily: "Inter_600SemiBold",
                        },
                      ]}
                    >
                      {voiceLibraryStatus.isRefreshing
                        ? "Refreshing…"
                        : "Refresh my voice library"}
                    </Text>
                  </Pressable>
                </View>
                <View style={styles.voiceStatusActions}>
                  {isLocked ? null : (
                    <Pressable
                      onPress={isPremium ? startVoiceRecord : startUpgrade}
                      accessibilityRole="button"
                      accessibilityLabel="Re-record your voice"
                      style={({ pressed }) => [
                        styles.btnSecondary,
                        {
                          flex: 1,
                          backgroundColor: "rgba(255,255,255,0.04)",
                          borderColor: "rgba(212,175,55,0.40)",
                          opacity: pressed ? 0.85 : 1,
                        },
                      ]}
                    >
                      <Feather
                        name="refresh-ccw"
                        size={14}
                        color={colors.gold}
                      />
                      <Text
                        style={[
                          styles.btnSecondaryText,
                          {
                            color: colors.gold,
                            fontFamily: "Inter_600SemiBold",
                          },
                        ]}
                      >
                        Re-record
                      </Text>
                    </Pressable>
                  )}
                  <Pressable
                    onPress={handleDeleteVoice}
                    disabled={deleting}
                    accessibilityRole="button"
                    accessibilityLabel="Delete your voice"
                    style={({ pressed }) => [
                      styles.btnSecondary,
                      {
                        flex: 1,
                        backgroundColor: "rgba(255,255,255,0.04)",
                        borderColor: colors.destructive,
                        opacity: deleting ? 0.5 : pressed ? 0.85 : 1,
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
                      Delete
                    </Text>
                  </Pressable>
                </View>
              </View>
            ) : isLocked ? (
              // Locked free user without a custom voice on file (edge
              // case: they deleted their voice after generating). The
              // free generation is already spent, so the only forward
              // path is Premium — never re-open the upload flow per the
              // spec.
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
                    styles.cardTitle,
                    { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  Your free voice generation has been used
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
                  Premium unlocks more voice meditations and full access to
                  the library.
                </Text>
                <Pressable
                  onPress={openPaywall}
                  accessibilityRole="button"
                  accessibilityLabel="Upgrade to Create More"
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
                    Upgrade to Create More
                  </Text>
                </Pressable>
              </View>
            ) : (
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
                  Record your own voice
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
                    ? "Affirmations land deeper in your own voice. Record a short sample and we'll save it as your custom voice for every meditation."
                    : "Affirmations land deeper in your own voice. Record a short sample and we'll generate one meditation in your voice — free."}
                </Text>
                <Pressable
                  onPress={isPremium ? startVoiceRecord : startUpgrade}
                  accessibilityRole="button"
                  accessibilityLabel="Record your voice"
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
                    Record your voice
                  </Text>
                </Pressable>
              </View>
            )}
            </>
            ) : null}

            {/* Daily reminders (Task #371). Calm, opt-in toggle that
                schedules one local notification per day in a smart
                window (morning/afternoon/night), skipping days the
                user has already listened. The OS permission sheet
                fires only when the user flips the toggle ON for the
                first time — never speculatively. */}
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
                </View>
              </>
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

/**
 * "Your devices" card (Task #427).
 * ────────────────────────────────
 * Self-contained: loads the device list on mount, lets the user
 * revoke any device other than the one they're signed in on, and
 * refreshes the list after each revoke. Errors surface inline so a
 * transient failure doesn't break the rest of the Profile screen.
 *
 * Hidden when there are zero devices (defensive — the signed-in user
 * always has at least their own session, but a network failure could
 * leave us with an empty list and we'd rather show the loader than a
 * confusing empty card).
 */
interface YourDevicesCardProps {
  token: string | null;
  colors: ReturnType<typeof useColors>;
}

function YourDevicesCard({ token, colors }: YourDevicesCardProps) {
  const [devices, setDevices] = useState<DeviceInfo[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError(null);
    try {
      const list = await apiListDevices(token);
      setDevices(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load devices");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRevoke = (device: DeviceInfo) => {
    if (!token || revokingId) return;
    Alert.alert(
      "Sign out this device?",
      `${device.label} will need to sign in again to use Romans 12:2.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Sign out device",
          style: "destructive",
          onPress: async () => {
            setRevokingId(device.deviceId);
            setError(null);
            try {
              const fresh = await apiRevokeDevice(token, device.deviceId);
              setDevices(fresh);
            } catch (err) {
              const msg =
                err instanceof Error ? err.message : "Could not revoke device";
              setError(msg);
              Alert.alert("Could not sign out device", msg);
            } finally {
              setRevokingId(null);
            }
          },
        },
      ],
    );
  };

  if (!token) return null;

  // Most-recently-used first so the user's primary device is at the top
  // and the stale ones they probably want to revoke fall to the bottom.
  const sorted = devices
    ? [...devices].sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt))
    : [];

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: "rgba(255,255,255,0.025)",
          borderColor: "rgba(212,175,55,0.28)",
        },
      ]}
    >
      {loading && !devices ? (
        <View style={{ paddingVertical: 8 }}>
          <ActivityIndicator color={colors.gold} />
        </View>
      ) : sorted.length === 0 ? (
        <Text
          style={[
            styles.cardBody,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          No active devices.
        </Text>
      ) : (
        sorted.map((device, idx) => {
          const isLast = idx === sorted.length - 1;
          const isRevoking = revokingId === device.deviceId;
          return (
            <View
              key={device.deviceId}
              style={[
                deviceRowStyles.row,
                {
                  borderBottomColor: "rgba(212,175,55,0.14)",
                  borderBottomWidth: isLast ? 0 : StyleSheet.hairlineWidth,
                  paddingBottom: isLast ? 0 : 12,
                  marginBottom: isLast ? 0 : 4,
                },
              ]}
            >
              <View style={{ flex: 1 }}>
                <Text
                  style={[
                    deviceRowStyles.label,
                    { color: colors.cream, fontFamily: "Inter_500Medium" },
                  ]}
                  numberOfLines={1}
                >
                  {device.label}
                  {device.isCurrent ? "  ·  This device" : ""}
                </Text>
                <Text
                  style={[
                    deviceRowStyles.meta,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_400Regular",
                    },
                  ]}
                >
                  Last used {formatDeviceTimestamp(device.lastUsedAt)}
                </Text>
              </View>
              {device.isCurrent ? (
                <Text
                  style={[
                    deviceRowStyles.currentTag,
                    { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  CURRENT
                </Text>
              ) : (
                <Pressable
                  onPress={() => handleRevoke(device)}
                  disabled={isRevoking}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={`Sign out ${device.label}`}
                  style={({ pressed }) => [
                    deviceRowStyles.revokeBtn,
                    {
                      borderColor: colors.destructive,
                      opacity: isRevoking ? 0.5 : pressed ? 0.85 : 1,
                    },
                  ]}
                >
                  {isRevoking ? (
                    <ActivityIndicator size="small" color={colors.destructive} />
                  ) : (
                    <Text
                      style={[
                        deviceRowStyles.revokeBtnText,
                        {
                          color: colors.destructive,
                          fontFamily: "Inter_600SemiBold",
                        },
                      ]}
                    >
                      Sign out
                    </Text>
                  )}
                </Pressable>
              )}
            </View>
          );
        })
      )}
      {error ? (
        <Text
          style={[
            deviceRowStyles.error,
            { color: colors.destructive, fontFamily: "Inter_400Regular" },
          ]}
        >
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const deviceRowStyles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  label: { fontSize: 14, lineHeight: 20 },
  meta: { fontSize: 12, lineHeight: 16, marginTop: 2 },
  currentTag: { fontSize: 11, letterSpacing: 1.2 },
  revokeBtn: {
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 8,
    borderWidth: 1,
  },
  revokeBtnText: { fontSize: 12, letterSpacing: 0.2 },
  error: { fontSize: 12, lineHeight: 16, marginTop: 4 },
});

function formatDeviceTimestamp(iso: string): string {
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return "recently";
  const diffMs = Date.now() - then;
  const minutes = Math.round(diffMs / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return "yesterday";
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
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
});
