/**
 * Profile screen — premium member dashboard (Task #575).
 * ─────────────────────────────────────────────────────────
 * Top-down structure:
 *   Hero header (PROFILE eyebrow + "Welcome back, {name}" + Premium badge)
 *   → Journey card (streak / sessions / minutes / milestone progress)
 *   → Membership card (status pill + 3 benefits + CTA + Restore)
 *   → Your Voice card (status + animated progress + CTA + Refresh + Delete)
 *   → Preferences (Daily Reminder + window chip + Email Updates + Default Voice)
 *   → Account (email, name, sign out, delete account)
 *   → Support (Contact Support row)
 *   → Owner Tools (collapsed disclosure, owner-only)
 *   → Legal footer (Terms / Privacy / version)
 *
 * The full record/clone/generate flow lives at /upgrade — this screen
 * only summarises status and links into it. All backend logic, auth,
 * RevenueCat, ElevenLabs, notifications and routing behave exactly as
 * before — only the presentation/IA changed.
 */

import { Feather } from "@expo/vector-icons";
import Constants from "expo-constants";
import * as Haptics from "expo-haptics";
import {
  useFocusEffect,
  useLocalSearchParams,
  useRouter,
} from "expo-router";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Animated,
  Easing,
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
import { GoldButton } from "@/components/ui/GoldButton";
import { PremiumBackground } from "@/components/ui/PremiumBackground";
import { useAuth } from "@/context/AuthContext";
import {
  MEDITATIONS,
  useMeditation,
  type BulkGenStatus,
} from "@/context/MeditationContext";
import { useOnboarding } from "@/context/OnboardingContext";
import { useColors } from "@/hooks/useColors";
import { useVoiceLibraryStatus } from "@/hooks/useVoiceLibraryStatus";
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
  getPushReminderCustomTime,
  getPushReminderTime,
  getPushRemindersPreference,
  setMarketingEmailConsent,
  setProductEmailConsent,
  setPushReminderCustomTime,
  setPushReminderTime,
  setPushRemindersEnabled,
} from "@/services/userPreferences";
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
import type { VoicePreference } from "@/services/bundledAudio";
import {
  getNotificationPermissionStatus,
  getReminderPromptShown,
  markReminderPromptShown,
} from "@/services/notifications";
import {
  PROFILE_REMINDERS_COPY,
  REMINDER_WINDOW_LABELS,
  formatReminderClock,
  type ReminderWindow,
} from "@/services/notificationsCopy";
import DateTimePicker, {
  DateTimePickerAndroid,
  type DateTimePickerEvent,
} from "@react-native-community/datetimepicker";

// LayoutAnimation needs to be opted in on Android so the collapsible
// Owner Tools disclosure animates smoothly (no-op on iOS, idempotent
// at module scope).
if (
  Platform.OS === "android" &&
  UIManager.setLayoutAnimationEnabledExperimental
) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

// ─── Membership benefits ──────────────────────────────────────────────
// Three premium benefits surfaced on the Membership card. Kept in sync
// with the paywall bullets so users see consistent value props
// everywhere Premium is described. Update this list if a new
// premium-only capability is added.
const PREMIUM_FEATURES: ReadonlyArray<{
  icon: keyof typeof Feather.glyphMap;
  text: string;
}> = [
  { icon: "headphones", text: "Unlock all 60 meditations" },
  { icon: "mic", text: "Generate every meditation in your own voice" },
  { icon: "repeat", text: "Listen as often as you like — no limits" },
];

// First-listen milestone the Journey card animates toward when a user
// hasn't yet logged 10 lifetime listening minutes. Once past, the
// card switches to streak-milestone framing (3 → 7 → 14 → 30 → 60 →
// 100 → 365 days).
const FIRST_LISTEN_MILESTONE_MIN = 10;
const STREAK_MILESTONES: ReadonlyArray<number> = [3, 7, 14, 30, 60, 100, 365];

// ─── Bulk-generate sub-component ──────────────────────────────────────
// Lives in this file (kept colocated with the only screen that renders
// it) because it only consumes state already passed in via props — no
// extra context plumbing — and stays small enough to read inline. State
// for the run itself lives on MeditationContext so leaving Profile and
// coming back keeps the live progress visible.

interface BulkGenerateBlockProps {
  colors: ReturnType<typeof useColors>;
  status: BulkGenStatus;
  onStart: () => void;
  onCancel: () => void;
  onRetry: () => void;
  onDismiss: () => void;
  /** Re-runs RevenueCat restore + tier refresh + replays failed items. */
  onRestorePurchases: () => void;
  /** Sends the user to the sign-in screen so they can refresh their token. */
  onSignInAgain: () => void;
  isRestoringEntitlement: boolean;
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
            backgroundColor: "rgba(212,176,113,0.06)",
            borderColor: "rgba(212,176,113,0.40)",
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
            styles.progressTrack,
            { backgroundColor: "rgba(255,255,255,0.08)" },
          ]}
        >
          <View
            style={[
              styles.progressFill,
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
    const stoppedAuth = status.stoppedReason === "auth";
    const stoppedEntitlement = status.stoppedReason === "entitlement";
    const stoppedByUser = status.stoppedReason === "user";
    const upToDate = status.total === 0;
    const allSuccess =
      status.failed === 0 && !status.cancelled && !upToDate;
    const partialFailure =
      status.failed > 0 && !stoppedAuth && !stoppedEntitlement;

    const tone: "success" | "warn" | "error" =
      upToDate || allSuccess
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
      headline = "Finishing up your upgrade — just a few seconds";
    } else if (stoppedByUser) {
      headline = `Cancelled — ${status.succeeded} generated, ${status.failed} failed`;
    } else if (allSuccess) {
      headline = `${status.succeeded} meditation${
        status.succeeded === 1 ? "" : "s"
      } generated in your voice`;
    } else {
      headline = `${status.succeeded} succeeded, ${status.failed} failed`;
    }

    let sublineText: string | null = null;
    if (stoppedEntitlement) {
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
            <GoldButton
              label={isRestoringEntitlement ? "Retrying…" : "Retry"}
              icon="refresh-ccw"
              busy={isRestoringEntitlement}
              disabled={isRestoringEntitlement}
              onPress={onRestorePurchases}
              accessibilityLabel="Retry generating in your voice"
              style={{ flex: 1 }}
            />
          ) : stoppedAuth ? (
            <Pressable
              onPress={onSignInAgain}
              accessibilityRole="button"
              accessibilityLabel="Sign in again to continue generating"
              style={({ pressed }) => [
                styles.btnSecondary,
                {
                  flex: 1,
                  backgroundColor: "rgba(212,176,113,0.10)",
                  borderColor: "rgba(212,176,113,0.45)",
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
              accessibilityLabel={`Retry ${status.failed} failed meditation${
                status.failed === 1 ? "" : "s"
              }`}
              style={({ pressed }) => [
                styles.btnSecondary,
                {
                  flex: 1,
                  backgroundColor: "rgba(212,176,113,0.10)",
                  borderColor: "rgba(212,176,113,0.45)",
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

  // Idle — caller decides whether to show this. Defaults to a compact
  // gold "Complete Voice Library" CTA when consumed by the Your Voice
  // card; falls back to a generic label otherwise.
  return (
    <GoldButton
      label="Complete Voice Library"
      icon="zap"
      onPress={onStart}
      accessibilityLabel="Generate every meditation in your voice"
    />
  );
}

// ─── Subscription management rows ────────────────────────────────────
// Sit inside the Membership card and call into RevenueCat for the
// underlying actions. Restore is shown for everyone (a returning user
// with a prior purchase needs it before they're recognised as Premium);
// Manage is only meaningful when there's an active subscription with a
// store-provided management URL.

function RestorePurchasesRow({
  colors,
  isPremium,
  onError,
  onShowDiagnostics,
}: {
  colors: ReturnType<typeof useColors>;
  isPremium: boolean;
  onError?: (err: RevenueCatErrorClassification) => void;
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
        convergeServerTierInBackground(refresh);
        setNoticeTone("info");
        setNotice("Premium restored — enjoy!");
      } else {
        await refresh();
        setNoticeTone("info");
        setNotice("No active Premium subscription found on this account.");
      }
    } catch (err) {
      const classification = classifyRevenueCatError(err);
      onError?.(classification);
      if (isPremium && classification.kind === "credentials") {
        setNoticeTone("info");
        setNotice("You're already Premium — nothing to restore.");
        return;
      }
      setNoticeTone("error");
      setNotice(classification.friendlyMessage);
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
          styles.restoreRow,
          { opacity: pressed || busy ? 0.7 : 1 },
        ]}
        hitSlop={6}
      >
        {busy ? (
          <ActivityIndicator size="small" color={colors.gold} />
        ) : (
          <Feather name="refresh-ccw" size={13} color={colors.creamMuted} />
        )}
        <Text
          style={[
            styles.restoreRowText,
            { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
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
              color: noticeTone === "error" ? "#F2A6A6" : colors.creamMuted,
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

// ─── Membership benefit row ──────────────────────────────────────────
function MembershipBenefitRow({
  icon,
  text,
  unlocked,
  colors,
}: {
  icon: keyof typeof Feather.glyphMap;
  text: string;
  unlocked: boolean;
  colors: ReturnType<typeof useColors>;
}) {
  return (
    <View style={styles.benefitRow}>
      <View
        style={[
          styles.benefitIcon,
          unlocked
            ? { backgroundColor: colors.gold, borderColor: colors.gold }
            : {
                backgroundColor: "rgba(212,176,113,0.16)",
                borderColor: "rgba(212,176,113,0.40)",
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
          styles.benefitText,
          { color: colors.cream, fontFamily: "Inter_400Regular" },
        ]}
      >
        {text}
      </Text>
    </View>
  );
}

// ─── Default-voice segmented option ──────────────────────────────────
function DefaultVoiceCard({
  label,
  description,
  active,
  loading,
  onPress,
  colors,
}: {
  label: string;
  description: string;
  active: boolean;
  loading: boolean;
  onPress: () => void;
  colors: ReturnType<typeof useColors>;
}) {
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
            ? "rgba(212,176,113,0.55)"
            : "rgba(212,176,113,0.28)",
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

// ─── Section header ──────────────────────────────────────────────────
function SectionHeader({
  title,
  colors,
  hint,
}: {
  title: string;
  colors: ReturnType<typeof useColors>;
  hint?: string;
}) {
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
      {hint ? (
        <Text
          style={[
            styles.sectionSubtitle,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          {hint}
        </Text>
      ) : null}
    </View>
  );
}

// ─── Animated progress bar (Journey + Your Voice) ────────────────────
function AnimatedProgressBar({
  progress,
  colors,
  height = 6,
}: {
  /** 0..1 */
  progress: number;
  colors: ReturnType<typeof useColors>;
  height?: number;
}) {
  const pct = Math.max(0, Math.min(1, progress));
  const animated = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(animated, {
      toValue: pct,
      duration: 720,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    }).start();
  }, [pct, animated]);
  const widthInterpolated = animated.interpolate({
    inputRange: [0, 1],
    outputRange: ["0%", "100%"],
  });
  return (
    <View
      style={[
        styles.progressTrack,
        { backgroundColor: "rgba(255,255,255,0.08)", height },
      ]}
    >
      <Animated.View
        style={[
          styles.progressFill,
          {
            width: widthInterpolated,
            backgroundColor: colors.gold,
            height,
          },
        ]}
      />
    </View>
  );
}

// ─── Lifetime minutes formatter ──────────────────────────────────────
function formatLifetimeMinutes(totalMinutes: number): string {
  const mins = Math.max(0, Math.floor(totalMinutes));
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

// Pick the next unmet streak milestone — used by Journey card once the
// user has crossed the first-listen 10-minute mark.
function nextStreakMilestone(currentStreak: number): number | null {
  for (const m of STREAK_MILESTONES) {
    if (currentStreak < m) return m;
  }
  return null;
}

export default function ProfileScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user, token, signOut, deleteAccount, refresh, setUser } = useAuth();
  const { voicePreference, defaultNarrator, setVoicePreference } =
    useOnboarding();
  const {
    currentTrack,
    bulkGenStatus,
    startBulkGenerate,
    cancelBulkGenerate,
    retryFailedBulkGenerate,
  } = useMeditation();
  // Single source of truth for voice-library counts/CTA state. Every
  // surface (this Profile card, the post-upgrade Premium card, and any
  // other consumer) MUST read from this helper instead of doing its
  // own `total - available` math (task-592).
  const voiceLibrary = useVoiceLibraryStatus();
  const { restore, refreshCustomerInfo, customerInfo } = useSubscription();

  const [voiceBusy, setVoiceBusy] = useState<VoicePreference | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [nameSaving, setNameSaving] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [restoringEntitlement, setRestoringEntitlement] = useState(false);
  const [lastRestoreError, setLastRestoreError] =
    useState<RevenueCatErrorClassification | null>(null);

  // Streak + weekly listening data feeds the Journey card. Re-fetched
  // on tab focus and on streak events; both reads default to zeros so
  // the card never crashes on a missing substrate.
  const [progressStreak, setProgressStreak] = useState<StreakSummary>({
    currentStreak: 0,
    bestStreak: 0,
    totalListeningMinutes: 0,
    totalSessionsCompleted: 0,
  });
  const [, setProgressWeekly] = useState<WeeklyComparison>({
    thisWeekKey: null,
    thisWeekMinutes: 0,
    lastWeekKey: null,
    lastWeekMinutes: 0,
  });
  const { favoriteIds } = useFavorites();
  const favoritesCount = favoriteIds.length;

  // Owner Tools collapsible state — defaults to collapsed every time
  // the Profile tab gains focus so it always opens compact.
  const [ownerToolsExpanded, setOwnerToolsExpanded] = useState(false);
  useFocusEffect(
    useCallback(() => {
      setOwnerToolsExpanded(false);
    }, []),
  );
  const toggleOwnerTools = useCallback(() => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setOwnerToolsExpanded((prev) => !prev);
  }, []);

  // Mount fade + lift for the page content. Native-driver-only so it
  // never blocks the progress bar / generation indicators.
  const mountOpacity = useRef(new Animated.Value(0)).current;
  const mountTranslate = useRef(new Animated.Value(8)).current;
  useEffect(() => {
    Animated.parallel([
      Animated.timing(mountOpacity, {
        toValue: 1,
        duration: 460,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }),
      Animated.timing(mountTranslate, {
        toValue: 0,
        duration: 500,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
    ]).start();
  }, [mountOpacity, mountTranslate]);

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
        setProgressStreak(streak);
        setProgressWeekly(weekly);
      })
      .catch(() => {
        // Promise.all itself shouldn't throw given the per-promise
        // catches, but defend anyway — leave the data as-is.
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

  // ─── Deep-link entry: ?action=bulk-generate ───────────────────────
  const searchParams = useLocalSearchParams<{ action?: string }>();
  const bulkActionConsumedRef = React.useRef(false);

  const handleStartBulkGenerate = async (idsToGenerate?: string[]) => {
    try {
      await refreshCustomerInfo();
    } catch {
      // RevenueCat sync errors are non-fatal here — the context
      // action and the server still gate properly.
    }
    if (isPremiumUser(user)) {
      await awaitServerTierPremium(refresh);
    } else {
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
      await refresh({ force: true });
      convergeServerTierInBackground(refresh);
      retryFailedBulkGenerate();
    } catch (err) {
      const classification = classifyRevenueCatError(err);
      setLastRestoreError(classification);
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

  const topPad = Platform.OS === "web" ? 67 + 16 : insets.top + 16;
  const baseBotPad = Platform.OS === "web" ? 34 + 220 : insets.bottom + 220;
  const botPad = baseBotPad + (currentTrack ? MINI_PLAYER_HEIGHT + 16 : 0);

  const isPremium = isPremiumUser(user);
  const showYourVoiceSection = !!user;

  // ─── Per-cycle quota line ─────────────────────────────────────────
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
    if (!isPremium) {
      if (freeUsedForever) {
        return "You've used your free generation. Upgrade to Premium for more.";
      }
      return "1 free library generation available.";
    }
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
  // `?action=bulk-generate` deep link. Guarded by a ref so a re-focus
  // / re-render does not retrigger.
  useEffect(() => {
    if (bulkActionConsumedRef.current) return;
    if (searchParams.action !== "bulk-generate") return;
    if (!user || !user.customVoiceId) return;
    if (refreshTargetIds.length === 0) return;
    if (
      bulkGenStatus.state === "running" ||
      bulkGenStatus.state === "completed"
    ) {
      bulkActionConsumedRef.current = true;
      router.setParams({ action: undefined });
      return;
    }
    bulkActionConsumedRef.current = true;
    router.setParams({ action: undefined });
    void handleStartBulkGenerate(refreshTargetIds);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams.action, user, refreshTargetIds.length, bulkGenStatus.state]);

  /**
   * Long-press the Membership card to dump the active RC configuration
   * + the most recent Restore error into a system Alert. Mirrors the
   * paywall's error-card long-press so support can ask the user to
   * "long-press the subscription card and read what it says".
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

  // Default voice picker: 3-button (Female / Male / My Voice) when the
  // user has a recorded custom voice; 2-button otherwise.
  const showOriginalOption = !!user?.customVoiceId;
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

  // Premium voice-only entry point. Bypasses /upgrade for paid users
  // and routes straight into the calm intro screen in voice-only mode,
  // which then forwards through prepare → record (Task #598).
  const startVoiceRecord = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    router.push("/upgrade/intro?mode=voice-only");
  };

  const openPaywall = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    router.push("/paywall");
  };

  // ─── Daily reminders ──────────────────────────────────────────────
  const [remindersOn, setRemindersOn] = useState(false);
  const [remindersBusy, setRemindersBusy] = useState(false);
  const [promptVisible, setPromptVisible] = useState(false);
  const [reminderWindow, setReminderWindowState] =
    useState<ReminderWindow>("morning");
  const [windowBusy, setWindowBusy] = useState(false);
  // Custom-time state (Task #586). Stored as minutes-from-midnight so
  // we can format / persist it without juggling Date objects in
  // component state. Default 7:00am matches the default the
  // notifications service falls back to before the user picks once.
  const [customMinutes, setCustomMinutes] = useState<number>(7 * 60);
  // iOS shows an inline modal-style picker when this is true; on
  // Android we open the picker imperatively via
  // `DateTimePickerAndroid.open` so this state is only meaningful on
  // iOS. Web has no native picker — the chip is hidden alongside the
  // rest of the reminder UI on web.
  const [iosTimePickerOpen, setIosTimePickerOpen] = useState(false);
  const [pushStatus, setPushStatus] = useState<
    "granted" | "denied" | "undetermined"
  >("undetermined");
  const hasOwnVoice = Boolean(user?.customVoiceId);

  useEffect(() => {
    if (Platform.OS === "web") return;
    let cancelled = false;
    (async () => {
      const [pref, status, window, customTime] = await Promise.all([
        getPushRemindersPreference(),
        getNotificationPermissionStatus(),
        getPushReminderTime(),
        getPushReminderCustomTime(),
      ]);
      if (cancelled) return;
      const effectiveOn =
        (pref === "unset" || pref === "on") && status === "granted";
      setRemindersOn(effectiveOn);
      setReminderWindowState(window);
      setCustomMinutes(customTime);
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
      if (status !== "undetermined") return;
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

  // ─── Email consent ────────────────────────────────────────────────
  // Single "Email Updates" toggle (Task #575). Persists through both
  // the marketing and product consent endpoints so the existing
  // server-side columns stay in sync; flipping either off in the
  // backend will read as off here too.
  const initialEmailConsent =
    (user?.marketingEmailConsent ?? true) &&
    (user?.productEmailConsent ?? true);
  const [emailConsent, setEmailConsentState] =
    useState<boolean>(initialEmailConsent);
  const [consentBusy, setConsentBusy] = useState<boolean>(false);

  useEffect(() => {
    setEmailConsentState(
      (user?.marketingEmailConsent ?? true) &&
        (user?.productEmailConsent ?? true),
    );
  }, [user?.marketingEmailConsent, user?.productEmailConsent]);

  const handleToggleEmailConsent = useCallback(
    async (next: boolean) => {
      if (!token || consentBusy) return;
      Haptics.selectionAsync();
      const previous = emailConsent;
      setEmailConsentState(next);
      setConsentBusy(true);
      try {
        const updated = await setMarketingEmailConsent(token, next);
        const updated2 = await setProductEmailConsent(token, next);
        setUser(updated2 ?? updated);
      } catch (err) {
        setEmailConsentState(previous);
        Alert.alert(
          "Couldn't save",
          err instanceof Error
            ? err.message
            : "Please try again in a moment.",
        );
      } finally {
        setConsentBusy(false);
      }
    },
    [token, consentBusy, emailConsent, setUser],
  );

  // Persist a freshly-picked custom time (Task #586). Always flips
  // the active window to "custom" since the only way into this code
  // path is the user confirming a value in the time picker. Roll the
  // optimistic state back if the persistence call rejects so the
  // chip's label and the persisted value stay in sync.
  const persistCustomTime = useCallback(
    async (minutes: number) => {
      const previousMinutes = customMinutes;
      const previousWindow = reminderWindow;
      setCustomMinutes(minutes);
      setReminderWindowState("custom");
      setWindowBusy(true);
      try {
        await setPushReminderTime("custom", {
          hasOwnVoice,
          customTimeMinutes: minutes,
        });
      } catch {
        setCustomMinutes(previousMinutes);
        setReminderWindowState(previousWindow);
      } finally {
        setWindowBusy(false);
      }
    },
    [customMinutes, hasOwnVoice, reminderWindow],
  );

  // Open the OS time picker. iOS renders an inline modal-style
  // picker via `<DateTimePicker display="spinner">`; Android opens
  // its native dialog imperatively and reports the chosen value
  // back through `onChange`. On both platforms we treat "set"
  // events that supply a Date as a confirmation and persist; cancel
  // / dismiss leaves the previous value untouched.
  const openCustomTimePicker = useCallback(() => {
    if (Platform.OS === "web") return;
    Haptics.selectionAsync();
    const seed = new Date();
    seed.setHours(Math.floor(customMinutes / 60), customMinutes % 60, 0, 0);
    if (Platform.OS === "android") {
      DateTimePickerAndroid.open({
        value: seed,
        mode: "time",
        is24Hour: false,
        onChange: (event: DateTimePickerEvent, date?: Date) => {
          if (event.type !== "set" || !date) return;
          const minutes = date.getHours() * 60 + date.getMinutes();
          void persistCustomTime(minutes);
        },
      });
      return;
    }
    setIosTimePickerOpen(true);
  }, [customMinutes, persistCustomTime]);

  // iOS-only confirm handler. On iOS the spinner picker emits a
  // `set` event for every wheel change, so we don't persist on each
  // tick — the user taps the explicit "Done" row to commit the
  // current spinner value, and "Cancel" closes without saving.
  const [iosDraftMinutes, setIosDraftMinutes] = useState<number>(7 * 60);
  useEffect(() => {
    if (iosTimePickerOpen) {
      setIosDraftMinutes(customMinutes);
    }
  }, [iosTimePickerOpen, customMinutes]);

  const handleIosConfirm = useCallback(() => {
    setIosTimePickerOpen(false);
    void persistCustomTime(iosDraftMinutes);
  }, [iosDraftMinutes, persistCustomTime]);

  const handleIosCancel = useCallback(() => {
    setIosTimePickerOpen(false);
  }, []);

  const handleSelectWindow = useCallback(
    async (next: ReminderWindow) => {
      if (windowBusy) return;
      // Tapping the "Custom" chip — whether it's already active or
      // not — should always re-open the time picker so the user can
      // tweak the time without first switching windows.
      if (next === "custom") {
        openCustomTimePicker();
        return;
      }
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
    [hasOwnVoice, openCustomTimePicker, reminderWindow, windowBusy],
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
  const openSupportAdmin = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    router.push("/support-admin");
  };
  const openMarketingEmailsAdmin = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    router.push("/marketing-emails-admin");
  };

  const goToSignIn = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    router.push("/upgrade/auth?entry=profile");
  };

  const tryYourVoice = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (user) {
      router.push("/upgrade");
    } else {
      router.push("/upgrade/auth?entry=tryVoice");
    }
  };

  // Journey CTA — sends the user to Today so they can press play and
  // earn the day. Mirrors the existing tab nav route used elsewhere.
  const startTodaysRenewal = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    router.push("/(tabs)/today");
  };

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
          const msg =
            err instanceof Error ? err.message : "Could not delete voice";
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
      const msg =
        err instanceof Error ? err.message : "Could not save your name";
      setNameError(msg);
    } finally {
      setNameSaving(false);
    }
  };

  const handleContactSupport = () => {
    Haptics.selectionAsync().catch(() => {});
    router.push("/contact-support");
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

    const proceedToFinalConfirm = () => {
      confirmAnd(
        "Are you sure?",
        "This will sign you out and permanently remove your account. There's no way to recover it.",
        "Yes, delete",
        async () => {
          setDeletingAccount(true);
          try {
            await deleteAccount();
          } catch (err) {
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

    confirmAnd(
      "Delete account",
      message,
      "Delete account",
      proceedToFinalConfirm,
    );
  };

  // ─── Derived display values ───────────────────────────────────────
  const displayName = (user?.name ?? "").trim();
  const helloHeadline = displayName
    ? `Welcome back, ${displayName}`
    : user
      ? "Welcome back"
      : "Welcome to Romans 12:2";
  const eyebrowText = "PROFILE";

  // Journey progress numbers.
  const lifetimeMins = Math.max(
    0,
    Math.floor(progressStreak.totalListeningMinutes),
  );
  const inFirstListenPhase = lifetimeMins < FIRST_LISTEN_MILESTONE_MIN;
  const journeyProgress: number = inFirstListenPhase
    ? lifetimeMins / FIRST_LISTEN_MILESTONE_MIN
    : (() => {
        const next = nextStreakMilestone(progressStreak.currentStreak);
        if (next === null) return 1;
        const prev =
          [...STREAK_MILESTONES].reverse().find(
            (m) => m <= progressStreak.currentStreak,
          ) ?? 0;
        const span = Math.max(1, next - prev);
        return Math.max(
          0,
          Math.min(1, (progressStreak.currentStreak - prev) / span),
        );
      })();
  const journeyMilestoneText = inFirstListenPhase
    ? `${lifetimeMins} of ${FIRST_LISTEN_MILESTONE_MIN} min — first session milestone`
    : (() => {
        const next = nextStreakMilestone(progressStreak.currentStreak);
        if (next === null) {
          return `Legendary — ${progressStreak.currentStreak}-day streak.`;
        }
        const remaining = next - progressStreak.currentStreak;
        return `${remaining} more day${remaining === 1 ? "" : "s"} to a ${next}-day streak`;
      })();

  // Voice library progress numbers — read exclusively through the
  // shared helper. Never compute `total - available` inline here; that
  // is what produced the contradictory "X ready to personalize" /
  // "Y personalized" wording bug across screens (task-592).
  const voiceTotal = voiceLibrary.totalCount;
  const voiceAvailable = voiceLibrary.generatedCount;
  const voiceIsComplete = voiceLibrary.isComplete;
  const voiceProgress = voiceLibrary.percentComplete;

  // Voice card header state.
  const voiceRunIsRunning = bulkGenStatus.state === "running";
  const voiceStoppedNeutral =
    bulkGenStatus.state === "completed" &&
    (bulkGenStatus.stoppedReason === "auth" ||
      bulkGenStatus.stoppedReason === "entitlement");
  const voiceHeaderIcon = voiceRunIsRunning
    ? "loader"
    : voiceStoppedNeutral
      ? "mic"
      : voiceIsComplete
        ? "check-circle"
        : "mic";
  const voiceHeaderText = voiceRunIsRunning
    ? "Generating in your voice…"
    : voiceStoppedNeutral
      ? "Your voice library"
      : voiceIsComplete
        ? "Your voice library is complete"
        : "Your voice library";

  // Reminder window short label for the chip / status hint. For
  // "custom" we substitute the user's picked time so the chip reads
  // e.g. "Custom 7:15am" once selected (Task #586).
  const windowChipTitle =
    reminderWindow === "custom"
      ? `Custom ${formatReminderClock(customMinutes)}`
      : REMINDER_WINDOW_LABELS[reminderWindow]?.title ?? "";

  // Version string for the legal footer.
  const appVersion =
    (Constants.expoConfig?.version as string | undefined) ?? null;

  return (
    <View style={[styles.container, { backgroundColor: colors.deepNavy }]}>
      <PremiumBackground />

      <KeyboardAwareScrollViewCompat
        contentContainerStyle={[
          styles.scroll,
          { paddingTop: topPad, paddingBottom: botPad },
        ]}
        showsVerticalScrollIndicator={false}
        bottomOffset={24}
        keyboardShouldPersistTaps="handled"
      >
        <Animated.View
          style={{
            opacity: mountOpacity,
            transform: [{ translateY: mountTranslate }],
          }}
        >
          {/* ─── Hero header ──────────────────────────────────────── */}
          <View style={styles.hero}>
            <View style={styles.heroTextCol}>
              <Text
                style={[
                  styles.eyebrow,
                  { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {eyebrowText}
              </Text>
              <Text
                style={[
                  styles.heroTitle,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
                numberOfLines={2}
              >
                {helloHeadline}
              </Text>
              <Text
                style={[
                  styles.heroSubtitle,
                  { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
                ]}
              >
                {user
                  ? "Your renewal at a glance."
                  : "Sign in to keep your voice and progress in sync."}
              </Text>
              {isPremium ? (
                <View
                  style={[
                    styles.premiumBadge,
                    {
                      backgroundColor: "rgba(212,176,113,0.16)",
                      borderColor: colors.gold,
                    },
                  ]}
                >
                  <Feather name="star" size={11} color={colors.gold} />
                  <Text
                    style={[
                      styles.premiumBadgeText,
                      { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                    ]}
                  >
                    PREMIUM MEMBER
                  </Text>
                </View>
              ) : null}
            </View>
            <View
              style={[
                styles.heroAvatarOuter,
                {
                  backgroundColor: "rgba(212,176,113,0.10)",
                  borderColor: "rgba(212,176,113,0.30)",
                },
              ]}
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            >
              <View
                style={[
                  styles.heroAvatarInner,
                  {
                    backgroundColor: "rgba(212,176,113,0.18)",
                    borderColor: "rgba(212,176,113,0.45)",
                  },
                ]}
              >
                <Feather name="user" size={28} color={colors.gold} />
              </View>
            </View>
          </View>

          {user ? (
            <>
              {/* ─── Journey card ─────────────────────────────────── */}
              <SectionHeader title="Your Journey" colors={colors} />
              <View
                style={[
                  styles.card,
                  {
                    backgroundColor: "rgba(255,255,255,0.025)",
                    borderColor: "rgba(212,176,113,0.40)",
                    gap: 16,
                  },
                ]}
                accessibilityRole="summary"
                accessibilityLabel={`Streak ${progressStreak.currentStreak} days, ${progressStreak.totalSessionsCompleted} sessions, ${formatLifetimeMinutes(progressStreak.totalListeningMinutes)} listened.`}
              >
                <View style={styles.journeyHeroRow}>
                  <View style={styles.journeyStreakCol}>
                    <View style={styles.journeyStreakNumberRow}>
                      <Feather name="sun" size={22} color={colors.gold} />
                      <Text
                        style={[
                          styles.journeyStreakNumber,
                          { color: colors.gold, fontFamily: "Inter_700Bold" },
                        ]}
                      >
                        {progressStreak.currentStreak}
                      </Text>
                    </View>
                    <Text
                      style={[
                        styles.journeyStreakLabel,
                        {
                          color: colors.cream,
                          fontFamily: "Inter_600SemiBold",
                        },
                      ]}
                    >
                      Day streak
                    </Text>
                    {progressStreak.bestStreak > 0 ? (
                      <Text
                        style={[
                          styles.journeyStreakSecondary,
                          {
                            color: colors.creamMuted,
                            fontFamily: "Inter_500Medium",
                          },
                        ]}
                      >
                        Best: {progressStreak.bestStreak}{" "}
                        {progressStreak.bestStreak === 1 ? "day" : "days"}
                      </Text>
                    ) : null}
                  </View>
                  <View style={styles.journeyStatsCol}>
                    <View style={styles.journeyStatTile}>
                      <Text
                        style={[
                          styles.journeyStatValue,
                          { color: colors.cream, fontFamily: "Inter_700Bold" },
                        ]}
                      >
                        {progressStreak.totalSessionsCompleted}
                      </Text>
                      <Text
                        style={[
                          styles.journeyStatLabel,
                          {
                            color: colors.creamMuted,
                            fontFamily: "Inter_600SemiBold",
                          },
                        ]}
                      >
                        SESSIONS
                      </Text>
                    </View>
                    <View style={styles.journeyStatTile}>
                      <Text
                        style={[
                          styles.journeyStatValue,
                          { color: colors.cream, fontFamily: "Inter_700Bold" },
                        ]}
                      >
                        {formatLifetimeMinutes(
                          progressStreak.totalListeningMinutes,
                        )}
                      </Text>
                      <Text
                        style={[
                          styles.journeyStatLabel,
                          {
                            color: colors.creamMuted,
                            fontFamily: "Inter_600SemiBold",
                          },
                        ]}
                      >
                        MINUTES
                      </Text>
                    </View>
                  </View>
                </View>

                <View style={styles.journeyMilestoneBlock}>
                  <Text
                    style={[
                      styles.journeyMilestoneText,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_500Medium",
                      },
                    ]}
                  >
                    {journeyMilestoneText}
                  </Text>
                  <AnimatedProgressBar
                    progress={journeyProgress}
                    colors={colors}
                  />
                </View>

                <GoldButton
                  label="Start Today's Renewal"
                  icon="play"
                  onPress={startTodaysRenewal}
                  accessibilityLabel="Start today's renewal — open the Today tab"
                />
                {favoritesCount > 0 ? (
                  <Text
                    style={[
                      styles.journeyFavoritesFooter,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_400Regular",
                      },
                    ]}
                  >
                    {favoritesCount}{" "}
                    {favoritesCount === 1
                      ? "saved meditation"
                      : "saved meditations"}
                  </Text>
                ) : null}
              </View>

              {/* ─── Membership card ──────────────────────────────── */}
              <SectionHeader title="Membership" colors={colors} />
              <Pressable
                onLongPress={handlePlanCardDiagnostic}
                delayLongPress={600}
                style={[
                  styles.card,
                  {
                    backgroundColor: "rgba(255,255,255,0.025)",
                    borderColor: isPremium
                      ? "rgba(212,176,113,0.55)"
                      : "rgba(212,176,113,0.28)",
                  },
                ]}
                accessibilityRole="summary"
                accessibilityLabel={`Membership: ${isPremium ? "Premium Active" : "Free"}`}
              >
                <View style={styles.membershipHeader}>
                  <View
                    style={[
                      styles.statusPill,
                      {
                        backgroundColor: isPremium
                          ? colors.gold
                          : "rgba(255,255,255,0.06)",
                        borderColor: isPremium
                          ? colors.gold
                          : "rgba(212,176,113,0.40)",
                      },
                    ]}
                  >
                    <Feather
                      name={isPremium ? "star" : "user"}
                      size={12}
                      color={isPremium ? colors.deepNavy : colors.gold}
                    />
                    <Text
                      style={[
                        styles.statusPillText,
                        {
                          color: isPremium ? colors.deepNavy : colors.gold,
                          fontFamily: "Inter_600SemiBold",
                        },
                      ]}
                    >
                      {isPremium ? "PREMIUM ACTIVE" : "FREE"}
                    </Text>
                  </View>
                  <Text
                    style={[
                      styles.membershipSubtitle,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_400Regular",
                      },
                    ]}
                  >
                    {isPremium
                      ? "Every benefit below is included."
                      : "Unlock the full Romans 12:2 experience."}
                  </Text>
                </View>

                <View style={styles.benefitList}>
                  {PREMIUM_FEATURES.map((feature) => (
                    <MembershipBenefitRow
                      key={feature.text}
                      icon={feature.icon}
                      text={feature.text}
                      unlocked={isPremium}
                      colors={colors}
                    />
                  ))}
                </View>

                {isPremium ? (
                  <Pressable
                    onPress={() => {
                      void openManageSubscription();
                    }}
                    accessibilityRole="button"
                    accessibilityLabel="Manage membership"
                    style={({ pressed }) => [
                      styles.btnSecondary,
                      {
                        borderColor: "rgba(212,176,113,0.45)",
                        backgroundColor: "rgba(212,176,113,0.10)",
                        opacity: pressed ? 0.85 : 1,
                      },
                    ]}
                  >
                    <Feather
                      name="external-link"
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
                      Manage Membership
                    </Text>
                  </Pressable>
                ) : (
                  <GoldButton
                    label="Upgrade to Premium"
                    icon="arrow-up-circle"
                    onPress={openPaywall}
                    accessibilityLabel="Upgrade to Premium"
                  />
                )}

                <RestorePurchasesRow
                  colors={colors}
                  isPremium={isPremium}
                  onError={setLastRestoreError}
                  onShowDiagnostics={handlePlanCardDiagnostic}
                />
              </Pressable>

              {/* ─── Your Voice card ──────────────────────────────── */}
              {showYourVoiceSection ? (
                <>
                  <SectionHeader title="Your Voice" colors={colors} />
                  {!user.customVoiceId ? (
                    // Empty state — no recording yet.
                    <View
                      style={[
                        styles.card,
                        {
                          backgroundColor: "rgba(255,255,255,0.025)",
                          borderColor: "rgba(212,176,113,0.28)",
                        },
                      ]}
                    >
                      <View style={styles.voiceHeader}>
                        <View
                          style={[
                            styles.voiceHeaderIcon,
                            {
                              backgroundColor: "rgba(212,176,113,0.18)",
                            },
                          ]}
                        >
                          <Feather
                            name="mic"
                            size={18}
                            color={colors.gold}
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
                          Use your own voice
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
                      <GoldButton
                        label="Record my voice"
                        icon="mic"
                        onPress={isPremium ? startVoiceRecord : startUpgrade}
                        accessibilityLabel="Record my voice"
                      />
                    </View>
                  ) : (
                    // Voice on file — status, progress, primary CTA, refresh, delete.
                    <View
                      style={[
                        styles.card,
                        {
                          backgroundColor: "rgba(255,255,255,0.025)",
                          borderColor: "rgba(212,176,113,0.40)",
                        },
                      ]}
                    >
                      <View style={styles.voiceHeader}>
                        <View
                          style={[
                            styles.voiceHeaderIcon,
                            {
                              backgroundColor: voiceStoppedNeutral
                                ? "rgba(212,176,113,0.20)"
                                : colors.gold,
                            },
                          ]}
                        >
                          <Feather
                            name={voiceHeaderIcon}
                            size={18}
                            color={
                              voiceStoppedNeutral ? colors.gold : colors.deepNavy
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
                          {voiceHeaderText}
                        </Text>
                      </View>

                      <Text
                        style={[
                          styles.voicePersonalizedText,
                          {
                            color: colors.cream,
                            fontFamily: "Inter_500Medium",
                          },
                        ]}
                      >
                        {voiceTotal > 0
                          ? `${voiceAvailable} of ${voiceTotal} meditations personalized`
                          : "0 meditations personalized yet"}
                      </Text>

                      <AnimatedProgressBar
                        progress={voiceProgress}
                        colors={colors}
                      />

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
                      {voiceLibrary.lastRefreshError ? (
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
                          {voiceLibrary.lastRefreshError}
                        </Text>
                      ) : null}

                      {/* Primary action / live progress / completion summary.
                          Per task-592 the primary "Complete Voice Library"
                          CTA is hidden once the library is fully personalized;
                          the only affordance in the complete state is the
                          secondary "Refresh My Voice" link below. */}
                      {bulkGenStatus.state === "running" ||
                      bulkGenStatus.state === "completed" ? (
                        <BulkGenerateBlock
                          colors={colors}
                          status={bulkGenStatus}
                          onStart={() =>
                            handleStartBulkGenerate(refreshTargetIds)
                          }
                          onCancel={cancelBulkGenerate}
                          onRetry={retryFailedBulkGenerate}
                          onDismiss={cancelBulkGenerate}
                          onRestorePurchases={handleRestoreFromBulk}
                          onSignInAgain={handleSignInAgainFromBulk}
                          isRestoringEntitlement={restoringEntitlement}
                        />
                      ) : !isPremium && quotaRemaining === 0 ? (
                        <GoldButton
                          label="Upgrade to Premium for more"
                          icon="star"
                          onPress={openPaywall}
                          accessibilityLabel="Upgrade to Premium"
                        />
                      ) : !voiceIsComplete ? (
                        <GoldButton
                          label="Complete Voice Library"
                          icon="zap"
                          disabled={
                            voiceLibrary.isRefreshing ||
                            (!quotaUnlimited && quotaRemaining === 0)
                          }
                          onPress={() =>
                            handleStartBulkGenerate(refreshTargetIds)
                          }
                          accessibilityLabel="Complete voice library — generate every meditation in your voice"
                        />
                      ) : null}

                      {/* Subtle secondary "Refresh" link. Shown whenever the
                          user has at least one personalized track and a run
                          isn't in flight — including the fully-complete
                          state, where it is the ONLY affordance per
                          task-592 (the primary CTA is hidden above). */}
                      {voiceAvailable > 0 && bulkGenStatus.state === "idle" ? (
                        <Pressable
                          onPress={() =>
                            handleStartBulkGenerate(refreshTargetIds)
                          }
                          disabled={
                            voiceLibrary.isRefreshing ||
                            (!quotaUnlimited && quotaRemaining === 0)
                          }
                          accessibilityRole="button"
                          accessibilityLabel="Refresh my voice"
                          style={({ pressed }) => [
                            styles.voiceFooterLink,
                            { opacity: pressed ? 0.6 : 1 },
                          ]}
                        >
                          <Feather
                            name="refresh-cw"
                            size={13}
                            color={colors.creamMuted}
                          />
                          <Text
                            style={[
                              styles.voiceFooterLinkText,
                              {
                                color: colors.creamMuted,
                                fontFamily: "Inter_500Medium",
                              },
                            ]}
                          >
                            Refresh My Voice
                          </Text>
                        </Pressable>
                      ) : null}

                      {/* Small destructive text-link to delete voice data. */}
                      <View style={styles.voiceFooterActions}>
                        <Pressable
                          onPress={handleDeleteVoice}
                          disabled={deleting}
                          accessibilityRole="button"
                          accessibilityLabel="Delete voice data"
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
                            Delete Voice Data
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                  )}
                </>
              ) : null}

              {/* ─── Preferences ───────────────────────────────────── */}
              <SectionHeader title="Preferences" colors={colors} />
              <View
                style={[
                  styles.card,
                  {
                    backgroundColor: "rgba(255,255,255,0.025)",
                    borderColor: "rgba(212,176,113,0.28)",
                    gap: 14,
                  },
                ]}
              >
                {/* Daily reminder — hidden on web (no local notif support). */}
                {Platform.OS !== "web" ? (
                  <>
                    <View style={styles.prefRow}>
                      <View style={styles.prefRowText}>
                        <Text
                          style={[
                            styles.prefRowTitle,
                            {
                              color: colors.cream,
                              fontFamily: "Inter_600SemiBold",
                            },
                          ]}
                        >
                          Daily Reminder
                        </Text>
                        <Text
                          style={[
                            styles.prefRowHint,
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

                    {/* Time-of-day chips. Always reachable so a user can
                        change windows even if reminders are momentarily
                        off; selecting one persists immediately. The
                        fourth "Custom" chip (Task #586) opens the OS
                        time picker; once a time is chosen its label
                        updates to "Custom 7:15am". */}
                    {remindersOn ? (
                      <View style={styles.windowChips}>
                        {(
                          [
                            "morning",
                            "afternoon",
                            "night",
                            "custom",
                          ] as ReminderWindow[]
                        ).map((w) => {
                          const active = reminderWindow === w;
                          const isCustom = w === "custom";
                          const label = REMINDER_WINDOW_LABELS[w];
                          // Custom chip shows the picked clock time
                          // when active so users can see what they
                          // chose at a glance; falls back to the
                          // "Custom…" call-to-action otherwise.
                          const chipText = isCustom
                            ? active
                              ? `Custom ${formatReminderClock(customMinutes)}`
                              : "Custom…"
                            : label.title;
                          const a11yLabel = isCustom
                            ? active
                              ? `Change custom reminder time, currently ${formatReminderClock(customMinutes)}`
                              : "Pick a custom reminder time"
                            : `Set reminder time to ${label.title} ${label.range}`;
                          return (
                            <Pressable
                              key={w}
                              onPress={() => handleSelectWindow(w)}
                              disabled={windowBusy}
                              accessibilityRole="button"
                              accessibilityState={{ selected: active }}
                              accessibilityLabel={a11yLabel}
                              style={({ pressed }) => [
                                styles.windowChip,
                                {
                                  backgroundColor: active
                                    ? "rgba(212,176,113,0.18)"
                                    : "rgba(255,255,255,0.04)",
                                  borderColor: active
                                    ? colors.gold
                                    : "rgba(255,255,255,0.18)",
                                  opacity: pressed ? 0.85 : 1,
                                },
                              ]}
                            >
                              <Text
                                style={[
                                  styles.windowChipText,
                                  {
                                    color: active ? colors.gold : colors.cream,
                                    fontFamily: active
                                      ? "Inter_600SemiBold"
                                      : "Inter_500Medium",
                                  },
                                ]}
                              >
                                {chipText}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    ) : null}

                    {/* iOS inline time picker (Task #586). Rendered as
                        a small Cancel/Done strip + spinner directly
                        below the chips so the picker doesn't push the
                        rest of Preferences off-screen. Android uses
                        the imperative `DateTimePickerAndroid.open`
                        modal instead and never renders this block. */}
                    {Platform.OS === "ios" && iosTimePickerOpen ? (
                      <View
                        style={[
                          styles.iosPickerBlock,
                          {
                            backgroundColor: "rgba(255,255,255,0.04)",
                            borderColor: "rgba(212,176,113,0.40)",
                          },
                        ]}
                      >
                        <View style={styles.iosPickerActions}>
                          <Pressable
                            onPress={handleIosCancel}
                            accessibilityRole="button"
                            accessibilityLabel="Cancel custom reminder time"
                            hitSlop={8}
                            style={({ pressed }) => ({
                              opacity: pressed ? 0.6 : 1,
                            })}
                          >
                            <Text
                              style={[
                                styles.iosPickerActionText,
                                {
                                  color: colors.creamMuted,
                                  fontFamily: "Inter_500Medium",
                                },
                              ]}
                            >
                              Cancel
                            </Text>
                          </Pressable>
                          <Pressable
                            onPress={handleIosConfirm}
                            accessibilityRole="button"
                            accessibilityLabel="Save custom reminder time"
                            hitSlop={8}
                            style={({ pressed }) => ({
                              opacity: pressed ? 0.6 : 1,
                            })}
                          >
                            <Text
                              style={[
                                styles.iosPickerActionText,
                                {
                                  color: colors.gold,
                                  fontFamily: "Inter_600SemiBold",
                                },
                              ]}
                            >
                              Done
                            </Text>
                          </Pressable>
                        </View>
                        <DateTimePicker
                          value={(() => {
                            const d = new Date();
                            d.setHours(
                              Math.floor(iosDraftMinutes / 60),
                              iosDraftMinutes % 60,
                              0,
                              0,
                            );
                            return d;
                          })()}
                          mode="time"
                          display="spinner"
                          onChange={(
                            _event: DateTimePickerEvent,
                            date?: Date,
                          ) => {
                            if (!date) return;
                            setIosDraftMinutes(
                              date.getHours() * 60 + date.getMinutes(),
                            );
                          }}
                          themeVariant="dark"
                          style={styles.iosPicker}
                        />
                      </View>
                    ) : null}

                    {/* If the OS-level permission is denied, surface a
                        small note + "Open Settings" so the toggle isn't
                        a dead end. */}
                    {pushStatus === "denied" ? (
                      <Text
                        style={[
                          styles.prefRowHint,
                          {
                            color: colors.creamMuted,
                            fontFamily: "Inter_400Regular",
                          },
                        ]}
                      >
                        {PROFILE_REMINDERS_COPY.pushHelperNotAllowed}
                      </Text>
                    ) : null}
                    {pushStatus === "denied" ? (
                      <Pressable
                        onPress={() => {
                          Haptics.impactAsync(
                            Haptics.ImpactFeedbackStyle.Light,
                          );
                          Linking.openSettings().catch(() => {});
                        }}
                        accessibilityRole="button"
                        accessibilityLabel="Open notification settings"
                        style={({ pressed }) => [
                          styles.btnSecondary,
                          {
                            backgroundColor: "rgba(255,255,255,0.04)",
                            borderColor: "rgba(255,255,255,0.18)",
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

                    <View style={styles.prefDivider} />
                  </>
                ) : null}

                {/* Email Updates — single combined toggle (Task #575). */}
                <View style={styles.prefRow}>
                  <View style={styles.prefRowText}>
                    <Text
                      style={[
                        styles.prefRowTitle,
                        {
                          color: colors.cream,
                          fontFamily: "Inter_600SemiBold",
                        },
                      ]}
                    >
                      Email Updates
                    </Text>
                    <Text
                      style={[
                        styles.prefRowHint,
                        {
                          color: colors.creamMuted,
                          fontFamily: "Inter_400Regular",
                        },
                      ]}
                    >
                      Encouragement, account, and product updates by email.
                    </Text>
                  </View>
                  <Switch
                    value={emailConsent}
                    onValueChange={handleToggleEmailConsent}
                    disabled={consentBusy}
                    trackColor={{
                      false: "rgba(255,255,255,0.18)",
                      true: colors.gold,
                    }}
                    thumbColor={
                      Platform.OS === "android"
                        ? emailConsent
                          ? colors.deepNavy
                          : colors.cream
                        : undefined
                    }
                    accessibilityLabel="Toggle email updates"
                  />
                </View>

                <View style={styles.prefDivider} />

                {/* Default Playback Voice segmented control. */}
                <View style={styles.prefRowText}>
                  <Text
                    style={[
                      styles.prefRowTitle,
                      {
                        color: colors.cream,
                        fontFamily: "Inter_600SemiBold",
                      },
                    ]}
                  >
                    Default Playback Voice
                  </Text>
                  <Text
                    style={[
                      styles.prefRowHint,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_400Regular",
                      },
                    ]}
                  >
                    {showOriginalOption
                      ? "Switch or update your voice anytime."
                      : "Switch between available voices."}
                  </Text>
                </View>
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
                      label="My Voice"
                      description="Plays your own recording"
                      active={activeVoiceKey === "original"}
                      loading={voiceBusy === "original"}
                      onPress={() => pickVoicePreference("original")}
                      colors={colors}
                    />
                  ) : null}
                </View>

                {/* Tiny status hint for the reminder window (when on). */}
                {Platform.OS !== "web" && remindersOn && windowChipTitle ? (
                  <Text
                    style={[
                      styles.prefRowHint,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_400Regular",
                        marginTop: 2,
                      },
                    ]}
                  >
                    {reminderWindow === "custom"
                      ? `Reminders set for ${formatReminderClock(customMinutes)} each day.`
                      : `Reminders set for the ${windowChipTitle.toLowerCase()} window.`}
                  </Text>
                ) : null}
              </View>

              {/* ─── Account ──────────────────────────────────────── */}
              <SectionHeader title="Account" colors={colors} />
              <View
                style={[
                  styles.card,
                  {
                    backgroundColor: "rgba(255,255,255,0.025)",
                    borderColor: "rgba(212,176,113,0.28)",
                  },
                ]}
              >
                <View style={styles.accountRow}>
                  <View
                    style={[
                      styles.accountIcon,
                      {
                        backgroundColor: colors.highlightStrong,
                        borderColor: "rgba(212,176,113,0.40)",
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
                              borderColor: "rgba(212,176,113,0.40)",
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
                            borderColor: "rgba(212,176,113,0.40)",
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
                      <GoldButton
                        label="Save"
                        size="compact"
                        busy={nameSaving}
                        disabled={nameSaving}
                        onPress={handleSaveName}
                        accessibilityLabel="Save your name"
                        style={styles.accountNameActionBtn}
                      />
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
                      borderColor: "rgba(212,176,113,0.40)",
                      backgroundColor: "rgba(255,255,255,0.04)",
                      opacity: pressed ? 0.85 : 1,
                    },
                  ]}
                >
                  <Feather
                    name="log-out"
                    size={14}
                    color={colors.creamMuted}
                  />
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

                {/* Permanent account deletion — App Store Guideline
                    5.1.1(v). Small, low-emphasis red text-link so it
                    never competes with Sign out. */}
                <Pressable
                  onPress={handleDeleteAccount}
                  disabled={deletingAccount}
                  accessibilityRole="button"
                  accessibilityLabel="Delete account"
                  accessibilityHint="Permanently deletes your account and all data associated with it"
                  hitSlop={6}
                  style={({ pressed }) => [
                    styles.deleteAccountLink,
                    { opacity: deletingAccount ? 0.5 : pressed ? 0.6 : 1 },
                  ]}
                >
                  {deletingAccount ? (
                    <ActivityIndicator
                      size="small"
                      color={colors.destructive}
                    />
                  ) : null}
                  <Text
                    style={[
                      styles.deleteAccountLinkText,
                      {
                        color: colors.destructive,
                        fontFamily: "Inter_500Medium",
                      },
                    ]}
                  >
                    {deletingAccount ? "Deleting…" : "Delete Account"}
                  </Text>
                </Pressable>
              </View>
            </>
          ) : (
            // ─── Signed-out: voice-first then sign-in ────────────────
            <>
              <SectionHeader title="Your Voice" colors={colors} />
              <View
                style={[
                  styles.card,
                  {
                    backgroundColor: "rgba(255,255,255,0.025)",
                    borderColor: "rgba(212,176,113,0.40)",
                  },
                ]}
              >
                <Text
                  style={[
                    styles.cardBody,
                    { color: colors.cream, fontFamily: "Inter_400Regular" },
                  ]}
                >
                  What you repeatedly hear shapes your mind. When you hear
                  truth in your own voice, it goes deeper.
                </Text>
                <GoldButton
                  label="Try Your Voice"
                  icon="mic"
                  onPress={tryYourVoice}
                  accessibilityLabel="Try your voice — record a meditation in your own voice"
                />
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

              <SectionHeader title="Account" colors={colors} />
              <View
                style={[
                  styles.card,
                  {
                    backgroundColor: "rgba(255,255,255,0.025)",
                    borderColor: "rgba(212,176,113,0.28)",
                  },
                ]}
              >
                <Text
                  style={[
                    styles.cardTitle,
                    {
                      color: colors.cream,
                      fontFamily: "Inter_600SemiBold",
                    },
                  ]}
                >
                  Save your voice and progress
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
                  Sign in to access your voice and continue your journey.
                </Text>
                <Pressable
                  onPress={goToSignIn}
                  accessibilityRole="button"
                  accessibilityLabel="Sign in"
                  style={({ pressed }) => [
                    styles.btnSecondary,
                    {
                      borderColor: "rgba(212,176,113,0.40)",
                      backgroundColor: "rgba(255,255,255,0.04)",
                      opacity: pressed ? 0.85 : 1,
                    },
                  ]}
                >
                  <Feather name="log-in" size={14} color={colors.gold} />
                  <Text
                    style={[
                      styles.btnSecondaryText,
                      {
                        color: colors.gold,
                        fontFamily: "Inter_600SemiBold",
                      },
                    ]}
                  >
                    Sign in
                  </Text>
                </Pressable>
              </View>

              <SectionHeader title="Default Playback Voice" colors={colors} />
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

          {/* ─── Support ─────────────────────────────────────────── */}
          <SectionHeader title="Need Help?" colors={colors} />
          <Pressable
            onPress={handleContactSupport}
            accessibilityRole="button"
            accessibilityLabel="Contact support"
            accessibilityHint="Opens an in-app form to send us a message"
            style={({ pressed }) => [
              styles.supportRow,
              {
                backgroundColor: "rgba(255,255,255,0.025)",
                borderColor: "rgba(212,176,113,0.28)",
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <View
              style={[
                styles.supportIcon,
                {
                  backgroundColor: "rgba(212,176,113,0.16)",
                  borderColor: "rgba(212,176,113,0.40)",
                },
              ]}
            >
              <Feather
                name="message-circle"
                size={18}
                color={colors.gold}
              />
            </View>
            <View style={styles.supportText}>
              <Text
                style={[
                  styles.cardTitle,
                  {
                    color: colors.cream,
                    fontFamily: "Inter_600SemiBold",
                  },
                ]}
              >
                Contact Support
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
                Send us a message and we'll get back to you.
              </Text>
            </View>
            <Feather
              name="chevron-right"
              size={18}
              color={colors.creamMuted}
            />
          </Pressable>

          {/* ─── Owner Tools (collapsed disclosure) ─────────────── */}
          {isOwner ? (
            <View style={styles.ownerToolsWrap}>
              <Pressable
                onPress={toggleOwnerTools}
                accessibilityRole="button"
                accessibilityLabel="Owner tools"
                accessibilityState={{ expanded: ownerToolsExpanded }}
                accessibilityHint={
                  ownerToolsExpanded
                    ? "Tap to collapse owner tools"
                    : "Tap to expand owner tools"
                }
                hitSlop={6}
                style={({ pressed }) => [
                  styles.ownerToolsHeader,
                  { opacity: pressed ? 0.7 : 1 },
                ]}
              >
                <Feather
                  name="shield"
                  size={13}
                  color={colors.creamMuted}
                />
                <Text
                  style={[
                    styles.ownerToolsHeaderText,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_500Medium",
                    },
                  ]}
                >
                  Owner Tools
                </Text>
                <Feather
                  name={ownerToolsExpanded ? "chevron-up" : "chevron-down"}
                  size={16}
                  color={colors.creamMuted}
                />
              </Pressable>
              {ownerToolsExpanded ? (
                <View
                  style={[
                    styles.ownerToolsCard,
                    {
                      backgroundColor: "rgba(255,255,255,0.02)",
                      borderColor: "rgba(212,176,113,0.20)",
                    },
                  ]}
                >
                  <OwnerToolRow
                    icon="book-open"
                    label="Meditation Library"
                    hint="Add, edit, regenerate audio"
                    onPress={openMeditationsAdmin}
                    colors={colors}
                  />
                  <View
                    style={[
                      styles.ownerRowDivider,
                      { backgroundColor: "rgba(212,176,113,0.14)" },
                    ]}
                  />
                  <OwnerToolRow
                    icon="users"
                    label="Users"
                    hint="Look up users, reset quotas & passwords"
                    onPress={openUsersAdmin}
                    colors={colors}
                  />
                  <View
                    style={[
                      styles.ownerRowDivider,
                      { backgroundColor: "rgba(212,176,113,0.14)" },
                    ]}
                  />
                  <OwnerToolRow
                    icon="inbox"
                    label="Support Inbox"
                    hint="Read messages sent from Contact Support"
                    onPress={openSupportAdmin}
                    colors={colors}
                  />
                  <View
                    style={[
                      styles.ownerRowDivider,
                      { backgroundColor: "rgba(212,176,113,0.14)" },
                    ]}
                  />
                  <OwnerToolRow
                    icon="mail"
                    label="Marketing Emails"
                    hint="Compose & send encouragement and product updates"
                    onPress={openMarketingEmailsAdmin}
                    colors={colors}
                  />
                </View>
              ) : null}
            </View>
          ) : null}

          {/* ─── Legal footer ───────────────────────────────────── */}
          <View style={styles.legalFooter}>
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
                  Terms
                </Text>
              </Pressable>
              <Text
                style={[
                  styles.legalSeparator,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_400Regular",
                  },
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
                  Privacy
                </Text>
              </Pressable>
            </View>
            {appVersion ? (
              <Text
                style={[
                  styles.legalVersion,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_400Regular",
                  },
                ]}
              >
                Romans 12:2 · v{appVersion}
              </Text>
            ) : null}
          </View>
        </Animated.View>
      </KeyboardAwareScrollViewCompat>

      <ReminderPromptSheet
        visible={promptVisible}
        onEnable={handlePromptEnable}
        onLater={handlePromptLater}
      />
    </View>
  );
}

// ─── Owner-tool row ──────────────────────────────────────────────────
function OwnerToolRow({
  icon,
  label,
  hint,
  onPress,
  colors,
}: {
  icon: keyof typeof Feather.glyphMap;
  label: string;
  hint: string;
  onPress: () => void;
  colors: ReturnType<typeof useColors>;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [
        styles.ownerRow,
        { opacity: pressed ? 0.7 : 1 },
      ]}
    >
      <View
        style={[
          styles.ownerRowIcon,
          { backgroundColor: "rgba(212,176,113,0.10)" },
        ]}
      >
        <Feather name={icon} size={14} color={colors.gold} />
      </View>
      <View style={styles.ownerRowText}>
        <Text
          style={[
            styles.ownerRowLabel,
            { color: colors.cream, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          {label}
        </Text>
        <Text
          style={[
            styles.ownerRowHint,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          {hint}
        </Text>
      </View>
      <Feather
        name="chevron-right"
        size={16}
        color={colors.creamMuted}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scroll: { paddingHorizontal: 20 },

  // ─── Hero header ───────────────────────────────────────────────
  hero: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 16,
    marginBottom: 4,
  },
  heroTextCol: {
    flex: 1,
    gap: 6,
  },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 1.6,
    textTransform: "uppercase",
  },
  heroTitle: {
    fontSize: 28,
    lineHeight: 34,
    letterSpacing: -0.4,
    marginTop: 2,
  },
  heroSubtitle: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: 2,
  },
  premiumBadge: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    marginTop: 8,
  },
  premiumBadgeText: {
    fontSize: 10,
    letterSpacing: 1.4,
  },
  heroAvatarOuter: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    marginTop: 6,
  },
  heroAvatarInner: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },

  // ─── Section headers ───────────────────────────────────────────
  sectionHeader: {
    gap: 4,
    marginTop: 28,
    marginBottom: 12,
  },
  sectionTitle: {
    fontSize: 17,
    lineHeight: 22,
    letterSpacing: -0.2,
  },
  sectionSubtitle: { fontSize: 12, lineHeight: 16 },

  // ─── Card surface ──────────────────────────────────────────────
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

  // ─── Buttons ───────────────────────────────────────────────────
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
  btnHelperText: {
    fontSize: 12,
    lineHeight: 16,
    textAlign: "center",
    marginTop: 6,
  },

  // ─── Journey card ──────────────────────────────────────────────
  journeyHeroRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 18,
  },
  journeyStreakCol: {
    flex: 1,
    gap: 2,
  },
  journeyStreakNumberRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  journeyStreakNumber: {
    fontSize: 38,
    lineHeight: 42,
    letterSpacing: -1,
  },
  journeyStreakLabel: {
    fontSize: 14,
    lineHeight: 18,
    letterSpacing: -0.1,
  },
  journeyStreakSecondary: {
    fontSize: 11,
    lineHeight: 15,
    marginTop: 2,
  },
  journeyStatsCol: {
    gap: 10,
    minWidth: 88,
    alignItems: "flex-end",
  },
  journeyStatTile: {
    alignItems: "flex-end",
  },
  journeyStatValue: {
    fontSize: 18,
    lineHeight: 22,
    letterSpacing: -0.3,
  },
  journeyStatLabel: {
    fontSize: 9,
    lineHeight: 12,
    letterSpacing: 1.2,
    textTransform: "uppercase",
  },
  journeyMilestoneBlock: {
    gap: 8,
  },
  journeyMilestoneText: {
    fontSize: 12,
    lineHeight: 16,
  },
  journeyFavoritesFooter: {
    fontSize: 12,
    lineHeight: 16,
    textAlign: "center",
    marginTop: 2,
  },

  // ─── Membership card ──────────────────────────────────────────
  membershipHeader: {
    gap: 8,
  },
  statusPill: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: 999,
    borderWidth: 1,
  },
  statusPillText: {
    fontSize: 10,
    letterSpacing: 1.4,
  },
  membershipSubtitle: {
    fontSize: 13,
    lineHeight: 18,
  },
  benefitList: {
    gap: 10,
  },
  benefitRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  benefitIcon: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  benefitText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  subscriptionRowWrap: {
    gap: 6,
    alignItems: "center",
    marginTop: 2,
  },
  restoreRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 6,
    paddingHorizontal: 8,
  },
  restoreRowText: {
    fontSize: 12,
    letterSpacing: 0.2,
  },
  subscriptionNotice: {
    fontSize: 12,
    lineHeight: 16,
    textAlign: "center",
    paddingHorizontal: 8,
  },

  // ─── Your Voice card ──────────────────────────────────────────
  voiceHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  voiceHeaderIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  voicePersonalizedText: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: 2,
  },
  voiceFooterActions: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 14,
    marginTop: 4,
    paddingTop: 6,
  },
  voiceFooterLink: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 6,
    paddingHorizontal: 4,
    alignSelf: "center",
  },
  voiceFooterLinkText: {
    fontSize: 12.5,
    letterSpacing: 0.1,
  },

  // ─── Bulk-generate inline block ───────────────────────────────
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
  bulkGenActions: {
    flexDirection: "row",
    gap: 10,
  },

  // ─── Generic progress bar (Journey + Voice + Bulk) ────────────
  progressTrack: {
    height: 6,
    borderRadius: 999,
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    borderRadius: 999,
  },

  // ─── Preferences ──────────────────────────────────────────────
  prefRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
  },
  prefRowText: { flex: 1, gap: 4 },
  prefRowTitle: {
    fontSize: 14,
    lineHeight: 18,
    letterSpacing: -0.1,
  },
  prefRowHint: { fontSize: 12, lineHeight: 16 },
  prefDivider: {
    height: 1,
    backgroundColor: "rgba(255,255,255,0.08)",
    marginVertical: 4,
  },

  // Time-of-day chips for the daily reminder window selector.
  windowChips: {
    flexDirection: "row",
    gap: 8,
    flexWrap: "wrap",
  },
  windowChip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
  },
  windowChipText: {
    fontSize: 12,
    letterSpacing: 0.2,
  },

  // iOS inline custom-time picker. Wraps the spinner in a small
  // bordered card with a Cancel/Done action strip on top so the
  // picker visually belongs to the reminder section instead of
  // floating untethered. Android never renders this — it uses the
  // imperative `DateTimePickerAndroid` modal.
  iosPickerBlock: {
    marginTop: 12,
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: 0,
  },
  iosPickerActions: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 6,
  },
  iosPickerActionText: {
    fontSize: 14,
    letterSpacing: 0.2,
  },
  iosPicker: {
    alignSelf: "stretch",
  },

  // Default voice segmented control row.
  voiceRow: { flexDirection: "row", gap: 12 },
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

  // ─── Account ──────────────────────────────────────────────────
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
  deleteAccountLink: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 8,
    marginTop: 2,
    alignSelf: "center",
  },
  deleteAccountLinkText: {
    fontSize: 12.5,
    letterSpacing: 0.2,
  },

  // ─── Support row ──────────────────────────────────────────────
  supportRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    borderRadius: 20,
    borderWidth: 1,
    paddingHorizontal: 18,
    paddingVertical: 16,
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

  // ─── Owner Tools (collapsed disclosure) ───────────────────────
  ownerToolsWrap: {
    marginTop: 28,
    gap: 10,
  },
  ownerToolsHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 8,
    paddingHorizontal: 4,
  },
  ownerToolsHeaderText: {
    flex: 1,
    fontSize: 12,
    letterSpacing: 1.2,
    textTransform: "uppercase",
  },
  ownerToolsCard: {
    borderRadius: 16,
    borderWidth: 1,
    paddingVertical: 4,
    paddingHorizontal: 4,
  },
  ownerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderRadius: 12,
  },
  ownerRowIcon: {
    width: 32,
    height: 32,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  ownerRowText: { flex: 1, gap: 2 },
  ownerRowLabel: { fontSize: 13.5, lineHeight: 18, letterSpacing: -0.1 },
  ownerRowHint: { fontSize: 11.5, lineHeight: 15 },
  ownerRowDivider: { height: 1, marginHorizontal: 12 },

  // ─── Legal footer ─────────────────────────────────────────────
  legalFooter: {
    marginTop: 28,
    alignItems: "center",
    gap: 6,
  },
  legalRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    flexWrap: "wrap",
    columnGap: 10,
    rowGap: 4,
  },
  legalLinkPressable: {
    paddingVertical: 4,
  },
  legalLinkText: {
    fontSize: 12.5,
    lineHeight: 17,
    textDecorationLine: "underline",
  },
  legalSeparator: {
    fontSize: 12.5,
    lineHeight: 17,
  },
  legalVersion: {
    fontSize: 11.5,
    lineHeight: 16,
    letterSpacing: 0.4,
  },
});
