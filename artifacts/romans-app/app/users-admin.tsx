/**
 * Owner-only Users Admin (Task #370).
 *
 * Reached from the "Manage users" row in Profile, which only renders
 * for the owner email. The screen itself re-checks owner status and
 * politely backs out for anyone else who somehow lands here, so this
 * never leaks even if a future deep link forgets to gate.
 *
 * Capabilities:
 *   - Look up a user by exact email (case-insensitive on the server).
 *     Result card shows email, name, tier, free/paid generation
 *     counters, and the current month key.
 *   - Reset that user's generation quotas (free + paid). Confirmation
 *     dialog before the destructive write. Refreshes the visible
 *     counters from the server's response.
 *   - Reset that user's password to a value the owner types. Requires
 *     a "confirm password" field, plus a confirmation dialog. After
 *     success the server has already revoked every prior session for
 *     that user, so any device they had signed in is bounced back to
 *     the sign-in screen on its next request.
 *
 * Visual style mirrors `meditations-admin.tsx` — same header chrome,
 * same gold-on-navy card treatment, same eyebrow / title / body
 * pattern — so the two owner screens feel like one tool.
 */

import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { PremiumBackground } from "@/components/ui/PremiumBackground";
import { useAuth } from "@/context/AuthContext";
import { useColors } from "@/hooks/useColors";
import { useSafeBack } from "@/hooks/useSafeBack";
import { isOwnerEmail } from "@/services/access";
import {
  apiAdminAnalyticsSummary,
  apiAdminListUsers,
  apiAdminLookupUser,
  apiAdminResetUserGenerations,
  apiAdminSetUserPassword,
  type AdminAnalyticsSummary,
  type AdminUserListItem,
  type AdminUserView,
} from "@/services/api";

export default function UsersAdminScreen() {
  const colors = useColors();
  const router = useRouter();
  const { goBack } = useSafeBack();
  const { token, user, ready } = useAuth();

  const isOwner = isOwnerEmail(user?.email);

  // Safe close: when this screen is opened cold (deep link, fresh
  // launch, OAuth redirect) there's nothing to go back to, so the
  // shared `goBack` helper lands us on the Library tab.
  const handleClose = () => {
    goBack();
  };

  // ─── Lookup state ────────────────────────────────────────────────
  const [lookupEmail, setLookupEmail] = useState("");
  const [looking, setLooking] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [target, setTarget] = useState<AdminUserView | null>(null);

  // ─── Quota reset state ───────────────────────────────────────────
  const [resettingQuotas, setResettingQuotas] = useState(false);
  const [quotaError, setQuotaError] = useState<string | null>(null);
  const [quotaSuccess, setQuotaSuccess] = useState<string | null>(null);

  // ─── Password reset state ────────────────────────────────────────
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [resettingPassword, setResettingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordSuccess, setPasswordSuccess] = useState<string | null>(null);

  // ─── All-users list state ────────────────────────────────────────
  // Paginated, owner-only browse list (50 per page). Independent of
  // the lookup / actions cards above — fetched on mount, extended via
  // a "Load more" button when the server reports `hasMore`.
  const [usersList, setUsersList] = useState<AdminUserListItem[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  // Per-row reset spinner — tracks which email is mid-reset so we can
  // show a busy indicator on that row's button without globally
  // disabling the rest of the list.
  const [resettingRowEmail, setResettingRowEmail] = useState<string | null>(
    null,
  );

  // Used to bring the result + actions cards into view when the owner
  // taps a row in the list (which is rendered below them).
  const scrollViewRef = useRef<ScrollView | null>(null);

  // ─── Analytics summary state ─────────────────────────────────────
  // Headline counters loaded from `/api/admin/analytics/summary`.
  // Independent of every other card on this screen — failure here
  // leaves the rest of the admin tools fully usable.
  const [analytics, setAnalytics] = useState<AdminAnalyticsSummary | null>(
    null,
  );
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [analyticsError, setAnalyticsError] = useState<string | null>(null);

  // Bounce non-owners.
  useEffect(() => {
    if (!ready) return;
    if (!isOwner) router.replace("/(tabs)/profile");
  }, [ready, isOwner, router]);

  const loadUsers = useCallback(
    async (offset: number) => {
      if (!token) return;
      setLoadingList(true);
      setListError(null);
      try {
        const page = await apiAdminListUsers(token, offset);
        setUsersList((prev) =>
          offset === 0 ? page.users : [...prev, ...page.users],
        );
        setHasMore(page.hasMore);
        setNextOffset(page.nextOffset);
      } catch (err) {
        setListError(
          err instanceof Error ? err.message : "Could not load users.",
        );
      } finally {
        setLoadingList(false);
      }
    },
    [token],
  );

  // First page on mount, once auth is ready and we know we're the owner.
  useEffect(() => {
    if (!ready || !isOwner || !token) return;
    loadUsers(0);
  }, [ready, isOwner, token, loadUsers]);

  // Headline analytics counters. Loaded once on mount, alongside the
  // user list. Independent failure path so a flaky analytics query
  // can't take down the rest of the admin screen.
  const loadAnalytics = useCallback(async () => {
    if (!token) return;
    setAnalyticsLoading(true);
    setAnalyticsError(null);
    try {
      const summary = await apiAdminAnalyticsSummary(token);
      setAnalytics(summary);
    } catch (err) {
      setAnalyticsError(
        err instanceof Error ? err.message : "Could not load analytics.",
      );
    } finally {
      setAnalyticsLoading(false);
    }
  }, [token]);

  useEffect(() => {
    if (!ready || !isOwner || !token) return;
    loadAnalytics();
  }, [ready, isOwner, token, loadAnalytics]);

  const clearActionState = useCallback(() => {
    setQuotaError(null);
    setQuotaSuccess(null);
    setPasswordError(null);
    setPasswordSuccess(null);
    setNewPassword("");
    setConfirmPassword("");
  }, []);

  // Shared lookup body — used both by the typed-in lookup form and by
  // the row-tap handler in the all-users list. External behavior is
  // identical to the original `handleLookup` (same endpoint, same
  // state writes, same haptics, same error shape).
  const runLookup = useCallback(
    async (email: string) => {
      if (!token || looking) return;
      const trimmed = email.trim();
      if (!trimmed) {
        setLookupError("Type the user's email first.");
        return;
      }
      setLooking(true);
      setLookupError(null);
      clearActionState();
      try {
        const found = await apiAdminLookupUser(token, trimmed);
        setTarget(found);
        try {
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        } catch {}
      } catch (err) {
        setTarget(null);
        try {
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        } catch {}
        setLookupError(
          err instanceof Error
            ? err.message
            : "Could not look that user up.",
        );
      } finally {
        setLooking(false);
      }
    },
    [token, looking, clearActionState],
  );

  // Original entry point — kept as a thin wrapper so the existing
  // typed-in lookup form's onPress / onSubmitEditing contract is
  // preserved exactly.
  const handleLookup = () => runLookup(lookupEmail);

  // Tapping a row in the all-users list opens that user in the
  // existing Result + Actions cards above (reuses the lookup endpoint
  // and all of its downstream UI). Also scrolls the cards into view
  // and mirrors the email into the lookup field so it's clear which
  // user is now selected.
  const handleOpenRow = useCallback(
    (email: string) => {
      setLookupEmail(email);
      runLookup(email);
      try {
        scrollViewRef.current?.scrollTo({ y: 0, animated: true });
      } catch {}
    },
    [runLookup],
  );

  // Inline per-row reset. Reuses the same backend endpoint as the
  // Actions card's "Reset quotas" button (`apiAdminResetUserGenerations`).
  // Updates the row's local usage counters in place so the list
  // reflects the new totals without a refetch, and — if the same user
  // is currently looked up above — refreshes the result card too.
  const handleResetRowGenerations = useCallback(
    (email: string) => {
      if (resettingRowEmail) return;
      Alert.alert(
        "Reset generation quotas?",
        `Zero ${email}'s lifetime free counter and this-month paid counter. This can't be undone.`,
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Reset",
            style: "destructive",
            onPress: async () => {
              if (!token) return;
              setResettingRowEmail(email);
              try {
                const result = await apiAdminResetUserGenerations(
                  token,
                  email,
                );
                const fresh = result.user;
                const sameEmail = (a: string, b: string) =>
                  a.toLowerCase() === b.toLowerCase();
                setUsersList((prev) =>
                  prev.map((u) =>
                    sameEmail(u.email, email)
                      ? {
                          ...u,
                          usage: {
                            freeGenerationsUsed: fresh.freeGenerationsUsed,
                            paidGenerationsCount: fresh.paidGenerationsCount,
                            paidGenerationsMonthKey:
                              fresh.paidGenerationsMonthKey,
                          },
                        }
                      : u,
                  ),
                );
                setTarget((prev) =>
                  prev && sameEmail(prev.email, email)
                    ? {
                        ...prev,
                        freeGenerationsUsed: fresh.freeGenerationsUsed,
                        paidGenerationsCount: fresh.paidGenerationsCount,
                        paidGenerationsMonthKey:
                          fresh.paidGenerationsMonthKey,
                      }
                    : prev,
                );
                try {
                  Haptics.notificationAsync(
                    Haptics.NotificationFeedbackType.Success,
                  );
                } catch {}
              } catch (err) {
                try {
                  Haptics.notificationAsync(
                    Haptics.NotificationFeedbackType.Error,
                  );
                } catch {}
                Alert.alert(
                  "Reset failed",
                  err instanceof Error
                    ? err.message
                    : "Could not reset that user's quotas.",
                );
              } finally {
                setResettingRowEmail(null);
              }
            },
          },
        ],
      );
    },
    [token, resettingRowEmail],
  );

  const handleResetQuotas = () => {
    if (!target || resettingQuotas) return;
    Alert.alert(
      "Reset generation quotas?",
      `This zeros ${target.email}'s lifetime free counter and this-month paid counter. They'll be able to render fresh audio immediately. This can't be undone.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Reset quotas",
          style: "destructive",
          onPress: async () => {
            if (!token || !target) return;
            setResettingQuotas(true);
            setQuotaError(null);
            setQuotaSuccess(null);
            try {
              const result = await apiAdminResetUserGenerations(
                token,
                target.email,
              );
              setTarget((prev) =>
                prev
                  ? {
                      ...prev,
                      freeGenerationsUsed: result.user.freeGenerationsUsed,
                      paidGenerationsCount: result.user.paidGenerationsCount,
                      paidGenerationsMonthKey:
                        result.user.paidGenerationsMonthKey,
                    }
                  : prev,
              );
              setQuotaSuccess(
                `Quotas reset — ${result.user.email} now has 0 free / 0 paid this month.`,
              );
              try {
                Haptics.notificationAsync(
                  Haptics.NotificationFeedbackType.Success,
                );
              } catch {}
            } catch (err) {
              try {
                Haptics.notificationAsync(
                  Haptics.NotificationFeedbackType.Error,
                );
              } catch {}
              setQuotaError(
                err instanceof Error
                  ? err.message
                  : "Could not reset quotas for that user.",
              );
            } finally {
              setResettingQuotas(false);
            }
          },
        },
      ],
    );
  };

  const handleResetPassword = () => {
    if (!target || resettingPassword) return;
    setPasswordError(null);
    setPasswordSuccess(null);
    if (newPassword.length < 6) {
      setPasswordError("Password must be at least 6 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("The two passwords don't match.");
      return;
    }
    Alert.alert(
      "Reset this user's password?",
      `Sets a new password for ${target.email} and signs them out of every device. They'll need the new password to sign in again. This can't be undone.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Reset password",
          style: "destructive",
          onPress: async () => {
            if (!token || !target) return;
            setResettingPassword(true);
            setPasswordError(null);
            setPasswordSuccess(null);
            try {
              const updated = await apiAdminSetUserPassword(
                token,
                target.email,
                newPassword,
              );
              setTarget(updated);
              setNewPassword("");
              setConfirmPassword("");
              setPasswordSuccess(
                `Password reset — ${updated.email} has been signed out of every device.`,
              );
              try {
                Haptics.notificationAsync(
                  Haptics.NotificationFeedbackType.Success,
                );
              } catch {}
            } catch (err) {
              try {
                Haptics.notificationAsync(
                  Haptics.NotificationFeedbackType.Error,
                );
              } catch {}
              setPasswordError(
                err instanceof Error
                  ? err.message
                  : "Could not reset the password.",
              );
            } finally {
              setResettingPassword(false);
            }
          },
        },
      ],
    );
  };

  if (!ready || !isOwner) {
    return (
      <SafeAreaView
        style={[styles.container, { backgroundColor: colors.deepNavy }]}
      >
        <PremiumBackground showPhoto={false} glowStrength="calm" />
        <ActivityIndicator color={colors.gold} style={{ marginTop: 32 }} />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView
      style={[styles.container, { backgroundColor: colors.deepNavy }]}
      edges={["top", "left", "right"]}
    >
      <PremiumBackground showPhoto={false} glowStrength="calm" />
      <View style={styles.header}>
        <Pressable
          onPress={handleClose}
          accessibilityRole="button"
          accessibilityLabel="Close"
          hitSlop={12}
          style={({ pressed }) => [
            styles.headerBtn,
            { opacity: pressed ? 0.6 : 1 },
          ]}
        >
          <Feather name="x" size={20} color={colors.cream} />
        </Pressable>
        <View style={styles.headerTitleWrap}>
          <Text
            style={[
              styles.headerTitle,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Manage Users
          </Text>
          <Text
            style={[
              styles.headerSubtitle,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Look up users, reset quotas & passwords
          </Text>
        </View>
        <View style={styles.headerBtn} />
      </View>

      <ScrollView
        ref={scrollViewRef}
        contentContainerStyle={styles.scroll}
        keyboardShouldPersistTaps="handled"
      >
        {/* ── Analytics summary card ──────────────────────────── */}
        {/* Headline counters from /api/admin/analytics/summary.
            Read-only, fire-on-mount, completely independent of every
            other card on this screen — a failure here surfaces as an
            inline error string and leaves the rest fully usable. */}
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.midNavy,
              borderColor: "rgba(212,175,55,0.30)",
            },
          ]}
        >
          <Text
            style={[
              styles.eyebrow,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            ANALYTICS
          </Text>
          <Text
            style={[
              styles.cardTitle,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Summary
          </Text>
          <Text
            style={[
              styles.cardBody,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            All-time totals across every user.
          </Text>

          {analyticsLoading && !analytics ? (
            <View style={{ paddingVertical: 12 }}>
              <ActivityIndicator color={colors.gold} />
            </View>
          ) : analyticsError ? (
            <Text
              style={[
                styles.errorText,
                {
                  color: colors.destructive,
                  fontFamily: "Inter_500Medium",
                },
              ]}
            >
              {analyticsError}
            </Text>
          ) : analytics ? (
            <View style={{ marginTop: 8, gap: 8 }}>
              <AnalyticsRow
                label="Total users"
                value={analytics.totalUsers.toLocaleString()}
                colors={colors}
              />
              <AnalyticsRow
                label="Active users (24h)"
                value={analytics.activeUsers24h.toLocaleString()}
                colors={colors}
              />
              <AnalyticsRow
                label="Active users (7d)"
                value={analytics.activeUsers7d.toLocaleString()}
                colors={colors}
              />
              <AnalyticsRow
                label="Meditations started"
                value={analytics.totalMeditationsStarted.toLocaleString()}
                colors={colors}
              />
              <AnalyticsRow
                label="Meditations completed"
                value={analytics.totalMeditationsCompleted.toLocaleString()}
                colors={colors}
              />
              <AnalyticsRow
                label="Completion rate"
                value={`${(analytics.completionRate * 100).toFixed(1)}%`}
                colors={colors}
              />
              <AnalyticsRow
                label="Subscriptions started"
                value={analytics.totalSubscriptionsStarted.toLocaleString()}
                colors={colors}
              />
            </View>
          ) : null}
        </View>

        {/* ── Lookup card ─────────────────────────────────────── */}
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.midNavy,
              borderColor: "rgba(212,175,55,0.30)",
            },
          ]}
        >
          <Text
            style={[
              styles.eyebrow,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            LOOK UP A USER
          </Text>
          <Text
            style={[
              styles.cardTitle,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Find someone by email
          </Text>
          <Text
            style={[
              styles.cardBody,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Type the exact email address. Lookup is case-insensitive but
            must otherwise match.
          </Text>

          <Text
            style={[
              styles.fieldLabel,
              { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
            ]}
          >
            User email
          </Text>
          <TextInput
            value={lookupEmail}
            onChangeText={setLookupEmail}
            placeholder="user@example.com"
            placeholderTextColor={colors.mutedForeground}
            editable={!looking}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="email-address"
            style={[
              styles.input,
              {
                color: colors.cream,
                backgroundColor: "rgba(255,255,255,0.04)",
                borderColor: "rgba(212,175,55,0.30)",
                fontFamily: "Inter_500Medium",
              },
            ]}
            maxLength={254}
            onSubmitEditing={handleLookup}
            returnKeyType="search"
          />

          {lookupError ? (
            <Text
              style={[
                styles.errorText,
                {
                  color: colors.destructive,
                  fontFamily: "Inter_500Medium",
                },
              ]}
            >
              {lookupError}
            </Text>
          ) : null}

          <Pressable
            onPress={handleLookup}
            disabled={looking}
            accessibilityRole="button"
            accessibilityLabel="Look up user"
            style={({ pressed }) => [
              styles.cta,
              {
                backgroundColor: "rgba(212,175,55,0.18)",
                borderWidth: 1,
                borderColor: colors.gold,
                opacity: looking ? 0.5 : pressed ? 0.85 : 1,
                marginTop: 12,
              },
            ]}
          >
            {looking ? (
              <ActivityIndicator size="small" color={colors.gold} />
            ) : (
              <Feather name="search" size={16} color={colors.gold} />
            )}
            <Text
              style={[
                styles.ctaText,
                { color: colors.gold, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              {looking ? "Looking…" : "Look up"}
            </Text>
          </Pressable>
        </View>

        {/* ── Result card ─────────────────────────────────────── */}
        {target ? (
          <View
            style={[
              styles.card,
              {
                backgroundColor: colors.midNavy,
                borderColor: "rgba(212,175,55,0.40)",
              },
            ]}
          >
            <Text
              style={[
                styles.eyebrow,
                { color: colors.gold, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              MATCHED USER
            </Text>
            <Text
              style={[
                styles.cardTitle,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              {target.name?.trim() || "(no name)"}
            </Text>
            <Text
              style={[
                styles.itemSubtitle,
                {
                  color: colors.creamMuted,
                  fontFamily: "Inter_400Regular",
                },
              ]}
            >
              {target.email}
            </Text>

            <View style={styles.detailRow}>
              <DetailPill
                label="Tier"
                value={target.tier === "premium" ? "Premium" : "Free"}
                accent={target.tier === "premium" ? colors.gold : colors.creamMuted}
                colors={colors}
              />
              <DetailPill
                label="Free used"
                value={String(target.freeGenerationsUsed)}
                accent={colors.creamMuted}
                colors={colors}
              />
              <DetailPill
                label="Paid this month"
                value={String(target.paidGenerationsCount)}
                accent={colors.creamMuted}
                colors={colors}
              />
              <DetailPill
                label="Month key"
                value={target.paidGenerationsMonthKey ?? "—"}
                accent={colors.creamMuted}
                colors={colors}
              />
            </View>

            <Text
              style={[
                styles.itemId,
                {
                  color: colors.mutedForeground,
                  fontFamily: "Inter_400Regular",
                },
              ]}
            >
              id: {target.id}
            </Text>
          </View>
        ) : null}

        {/* ── Actions ─────────────────────────────────────────── */}
        {/* Both reset actions live inside one "Actions" card so they
            read as two sub-sections of the same area instead of two
            visually identical free-standing cards. Confirmation
            dialogs and behavior are unchanged. */}
        {target ? (
          <View
            style={[
              styles.card,
              {
                backgroundColor: colors.midNavy,
                borderColor: "rgba(212,175,55,0.20)",
              },
            ]}
          >
            <Text
              style={[
                styles.eyebrow,
                { color: colors.gold, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              ACTIONS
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
              Things you can do for {target.email}.
            </Text>

            {/* — Sub-section: Reset quotas — */}
            <Text
              style={[
                styles.subEyebrow,
                { color: colors.gold, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              RESET QUOTAS
            </Text>
            <Text
              style={[
                styles.cardTitle,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Give them more generations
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
              Zeros the lifetime free counter and the current-month paid
              counter. Useful when someone's hit a cap and you want to
              gift them more.
            </Text>

            {quotaError ? (
              <Text
                style={[
                  styles.errorText,
                  {
                    color: colors.destructive,
                    fontFamily: "Inter_500Medium",
                  },
                ]}
              >
                {quotaError}
              </Text>
            ) : null}
            {quotaSuccess ? (
              <View
                style={[
                  styles.successBox,
                  {
                    borderColor: colors.gold,
                    backgroundColor: "rgba(212,175,55,0.10)",
                  },
                ]}
              >
                <Feather name="check-circle" size={14} color={colors.gold} />
                <Text
                  style={[
                    styles.successText,
                    { color: colors.cream, fontFamily: "Inter_500Medium" },
                  ]}
                >
                  {quotaSuccess}
                </Text>
              </View>
            ) : null}

            <Pressable
              onPress={handleResetQuotas}
              disabled={resettingQuotas}
              accessibilityRole="button"
              accessibilityLabel="Reset generation quotas"
              style={({ pressed }) => [
                styles.cta,
                {
                  backgroundColor: "rgba(212,175,55,0.18)",
                  borderWidth: 1,
                  borderColor: colors.gold,
                  opacity: resettingQuotas ? 0.5 : pressed ? 0.85 : 1,
                  marginTop: 12,
                },
              ]}
            >
              {resettingQuotas ? (
                <ActivityIndicator size="small" color={colors.gold} />
              ) : (
                <Feather name="rotate-ccw" size={16} color={colors.gold} />
              )}
              <Text
                style={[
                  styles.ctaText,
                  { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {resettingQuotas ? "Resetting…" : "Reset quotas"}
              </Text>
            </Pressable>

            {/* Hairline divider between the two sub-sections so the
                "Actions" card reads as two grouped items, not one
                long blob. */}
            <View
              style={[
                styles.subDivider,
                { backgroundColor: "rgba(212,175,55,0.20)" },
              ]}
            />

            {/* — Sub-section: Reset password — */}
            <Text
              style={[
                styles.subEyebrow,
                { color: colors.gold, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              RESET PASSWORD
            </Text>
            <Text
              style={[
                styles.cardTitle,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Set a new password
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
              Replaces the user's password with what you type below and
              signs them out of every device. Tell them the new password
              securely — we don't email it.
            </Text>

            <Text
              style={[
                styles.fieldLabel,
                { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
              ]}
            >
              New password (6+ characters)
            </Text>
            <TextInput
              value={newPassword}
              onChangeText={setNewPassword}
              placeholder="••••••••"
              placeholderTextColor={colors.mutedForeground}
              editable={!resettingPassword}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              style={[
                styles.input,
                {
                  color: colors.cream,
                  backgroundColor: "rgba(255,255,255,0.04)",
                  borderColor: "rgba(212,175,55,0.30)",
                  fontFamily: "Inter_500Medium",
                },
              ]}
              maxLength={128}
            />

            <Text
              style={[
                styles.fieldLabel,
                { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
              ]}
            >
              Confirm new password
            </Text>
            <TextInput
              value={confirmPassword}
              onChangeText={setConfirmPassword}
              placeholder="••••••••"
              placeholderTextColor={colors.mutedForeground}
              editable={!resettingPassword}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              style={[
                styles.input,
                {
                  color: colors.cream,
                  backgroundColor: "rgba(255,255,255,0.04)",
                  borderColor: "rgba(212,175,55,0.30)",
                  fontFamily: "Inter_500Medium",
                },
              ]}
              maxLength={128}
            />

            {passwordError ? (
              <Text
                style={[
                  styles.errorText,
                  {
                    color: colors.destructive,
                    fontFamily: "Inter_500Medium",
                  },
                ]}
              >
                {passwordError}
              </Text>
            ) : null}
            {passwordSuccess ? (
              <View
                style={[
                  styles.successBox,
                  {
                    borderColor: colors.gold,
                    backgroundColor: "rgba(212,175,55,0.10)",
                  },
                ]}
              >
                <Feather name="check-circle" size={14} color={colors.gold} />
                <Text
                  style={[
                    styles.successText,
                    { color: colors.cream, fontFamily: "Inter_500Medium" },
                  ]}
                >
                  {passwordSuccess}
                </Text>
              </View>
            ) : null}

            <Pressable
              onPress={handleResetPassword}
              disabled={resettingPassword}
              accessibilityRole="button"
              accessibilityLabel="Reset password"
              style={({ pressed }) => [
                styles.cta,
                {
                  backgroundColor: "rgba(212,175,55,0.18)",
                  borderWidth: 1,
                  borderColor: colors.gold,
                  opacity: resettingPassword ? 0.5 : pressed ? 0.85 : 1,
                  marginTop: 12,
                },
              ]}
            >
              {resettingPassword ? (
                <ActivityIndicator size="small" color={colors.gold} />
              ) : (
                <Feather name="key" size={16} color={colors.gold} />
              )}
              <Text
                style={[
                  styles.ctaText,
                  { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {resettingPassword ? "Resetting…" : "Reset password"}
              </Text>
            </Pressable>
          </View>
        ) : null}

        {/* ── All users (paginated browse list) ───────────────── */}
        {/* Owner-only list of all users, newest first, 50 per page.
            Independent of the lookup flow above — purely a browse
            view. "Load more" appears when the server reports
            hasMore. */}
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.midNavy,
              borderColor: "rgba(212,175,55,0.20)",
            },
          ]}
        >
          <Text
            style={[
              styles.eyebrow,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            ALL USERS
          </Text>
          <Text
            style={[
              styles.cardTitle,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Recent sign-ups
          </Text>
          <Text
            style={[
              styles.cardBody,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Newest first. {usersList.length} loaded
            {hasMore ? " · more available" : ""}.
          </Text>

          {listError ? (
            <Text
              style={[
                styles.errorText,
                {
                  color: colors.destructive,
                  fontFamily: "Inter_500Medium",
                },
              ]}
            >
              {listError}
            </Text>
          ) : null}

          {usersList.map((u) => {
            const isResettingThis = resettingRowEmail === u.email;
            return (
              <Pressable
                key={u.id}
                onPress={() => handleOpenRow(u.email)}
                accessibilityRole="button"
                accessibilityLabel={`Open details for ${u.email}`}
                style={({ pressed }) => [
                  styles.userRow,
                  {
                    borderColor: "rgba(212,175,55,0.15)",
                    backgroundColor: pressed
                      ? "rgba(212,175,55,0.06)"
                      : "transparent",
                  },
                ]}
              >
                <View style={styles.userRowMain}>
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.userRowEmail,
                      { color: colors.cream, fontFamily: "Inter_500Medium" },
                    ]}
                  >
                    {u.email}
                  </Text>
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.userRowMeta,
                      {
                        color: colors.mutedForeground,
                        fontFamily: "Inter_400Regular",
                      },
                    ]}
                  >
                    joined {formatJoinedDate(u.createdAt)} ·{" "}
                    {u.usage.freeGenerationsUsed} free /{" "}
                    {u.usage.paidGenerationsCount} paid
                  </Text>
                </View>
                <View
                  style={[
                    styles.tierTag,
                    {
                      borderColor:
                        u.tier === "premium"
                          ? colors.gold
                          : "rgba(212,175,55,0.30)",
                      backgroundColor:
                        u.tier === "premium"
                          ? "rgba(212,175,55,0.18)"
                          : "rgba(255,255,255,0.04)",
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.tierTagText,
                      {
                        color:
                          u.tier === "premium"
                            ? colors.gold
                            : colors.creamMuted,
                        fontFamily: "Inter_600SemiBold",
                      },
                    ]}
                  >
                    {u.tier === "premium" ? "Premium" : "Free"}
                  </Text>
                </View>
                {/* Inline reset — own Pressable so the touch responder
                    fires this handler instead of the row's open-detail
                    handler. */}
                <Pressable
                  onPress={() => handleResetRowGenerations(u.email)}
                  disabled={isResettingThis || resettingRowEmail !== null}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={`Reset generations for ${u.email}`}
                  style={({ pressed }) => [
                    styles.rowIconBtn,
                    {
                      borderColor: "rgba(212,175,55,0.30)",
                      backgroundColor: pressed
                        ? "rgba(212,175,55,0.18)"
                        : "rgba(255,255,255,0.04)",
                      opacity:
                        resettingRowEmail !== null && !isResettingThis
                          ? 0.4
                          : 1,
                    },
                  ]}
                >
                  {isResettingThis ? (
                    <ActivityIndicator size="small" color={colors.gold} />
                  ) : (
                    <Feather
                      name="rotate-ccw"
                      size={14}
                      color={colors.gold}
                    />
                  )}
                </Pressable>
              </Pressable>
            );
          })}

          {loadingList && usersList.length === 0 ? (
            <ActivityIndicator
              color={colors.gold}
              style={{ marginTop: 12 }}
            />
          ) : null}

          {!loadingList && usersList.length === 0 && !listError ? (
            <Text
              style={[
                styles.cardBody,
                {
                  color: colors.mutedForeground,
                  fontFamily: "Inter_400Regular",
                  marginTop: 8,
                },
              ]}
            >
              No users yet.
            </Text>
          ) : null}

          {hasMore && nextOffset !== null ? (
            <Pressable
              onPress={() => loadUsers(nextOffset)}
              disabled={loadingList}
              accessibilityRole="button"
              accessibilityLabel="Load more users"
              style={({ pressed }) => [
                styles.cta,
                {
                  backgroundColor: "rgba(255,255,255,0.04)",
                  borderWidth: 1,
                  borderColor: "rgba(212,175,55,0.30)",
                  opacity: loadingList ? 0.5 : pressed ? 0.85 : 1,
                  marginTop: 12,
                },
              ]}
            >
              {loadingList ? (
                <ActivityIndicator size="small" color={colors.gold} />
              ) : (
                <Feather name="chevron-down" size={16} color={colors.gold} />
              )}
              <Text
                style={[
                  styles.ctaText,
                  { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {loadingList ? "Loading…" : "Load more"}
              </Text>
            </Pressable>
          ) : null}
        </View>

        <View style={{ height: 32 }} />
      </ScrollView>
    </SafeAreaView>
  );
}

// Compact "Apr 30, 2026" style date for the user-list rows. We
// deliberately don't bring in a date library — `toLocaleDateString`
// works on RN's Hermes / JSC and the format is fine for an admin tool.
function formatJoinedDate(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "—";
    return d.toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  } catch {
    return "—";
  }
}

function DetailPill({
  label,
  value,
  accent,
  colors,
}: {
  label: string;
  value: string;
  accent: string;
  colors: ReturnType<typeof useColors>;
}) {
  return (
    <View
      style={[
        styles.pill,
        {
          backgroundColor: "rgba(255,255,255,0.04)",
          borderColor: "rgba(212,175,55,0.20)",
        },
      ]}
    >
      <Text
        style={[
          styles.pillLabel,
          { color: colors.mutedForeground, fontFamily: "Inter_500Medium" },
        ]}
      >
        {label}
      </Text>
      <Text
        style={[
          styles.pillValue,
          { color: accent, fontFamily: "Inter_600SemiBold" },
        ]}
      >
        {value}
      </Text>
    </View>
  );
}

// Single label/value row used inside the analytics summary card.
// Kept deliberately lighter than `DetailPill` (no border, no
// background) so the five rows read as a clean ledger rather than
// five separate pills competing for attention.
function AnalyticsRow({
  label,
  value,
  colors,
}: {
  label: string;
  value: string;
  colors: ReturnType<typeof useColors>;
}) {
  return (
    <View
      style={{
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "baseline",
      }}
    >
      <Text
        style={{
          fontSize: 13,
          color: colors.creamMuted,
          fontFamily: "Inter_500Medium",
        }}
      >
        {label}
      </Text>
      <Text
        style={{
          fontSize: 16,
          color: colors.cream,
          fontFamily: "Inter_600SemiBold",
        }}
      >
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  headerBtn: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitleWrap: { flex: 1, alignItems: "center", gap: 2 },
  headerTitle: { fontSize: 17, letterSpacing: 0.2 },
  headerSubtitle: { fontSize: 11, letterSpacing: 0.2 },
  scroll: {
    paddingHorizontal: 16,
    paddingBottom: 24,
    gap: 16,
  },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
    gap: 6,
  },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 1.6,
    textTransform: "uppercase",
  },
  // Smaller-tracked sub-eyebrow for the two sub-sections inside the
  // grouped "Actions" card (Reset Quotas / Reset Password). Same
  // gold colour as the parent eyebrow but de-emphasised so the
  // hierarchy reads parent → child.
  subEyebrow: {
    fontSize: 10,
    letterSpacing: 1.4,
    textTransform: "uppercase",
    marginTop: 12,
    marginBottom: 2,
    opacity: 0.85,
  },
  subDivider: {
    height: 1,
    marginVertical: 10,
  },
  cardTitle: { fontSize: 18, lineHeight: 24, marginTop: 2 },
  cardBody: { fontSize: 13, lineHeight: 19, marginBottom: 4 },
  fieldLabel: {
    fontSize: 12,
    letterSpacing: 0.4,
    textTransform: "uppercase",
    marginTop: 8,
    marginBottom: 6,
  },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
  },
  errorText: { fontSize: 13, lineHeight: 18, marginTop: 8 },
  cta: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 14,
    borderRadius: 14,
  },
  ctaText: { fontSize: 15, letterSpacing: 0.2 },
  itemSubtitle: { fontSize: 13, marginTop: 2 },
  itemId: { fontSize: 11, marginTop: 6 },
  detailRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 10,
  },
  pill: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    minWidth: 96,
  },
  pillLabel: {
    fontSize: 10,
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  pillValue: { fontSize: 14, marginTop: 2 },
  successBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    padding: 10,
    borderRadius: 12,
    borderWidth: 1,
    marginTop: 10,
  },
  successText: { fontSize: 12, lineHeight: 17, flex: 1 },
  userRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  userRowMain: { flex: 1, minWidth: 0 },
  userRowEmail: { fontSize: 14 },
  userRowMeta: { fontSize: 11, marginTop: 2, letterSpacing: 0.2 },
  tierTag: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
  },
  tierTagText: {
    fontSize: 11,
    letterSpacing: 0.4,
    textTransform: "uppercase",
  },
  rowIconBtn: {
    width: 32,
    height: 32,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
});
