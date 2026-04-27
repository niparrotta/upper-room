/**
 * Owner-only Promo Codes admin screen (Task #304).
 *
 * Reached from the "Promo Codes" row in Profile, which only renders
 * for the owner email. The screen itself re-checks owner status and
 * politely backs out for anyone else who somehow lands here, so this
 * never leaks even if a future deep link forgets to gate.
 *
 * Capabilities:
 *   - List every code the owner has ever minted, newest first, with
 *     duration, label, redemption count, and live status badge.
 *   - Mint a new code by picking a duration (1mo / 6mo / 1yr /
 *     lifetime), an optional label, and an optional redemption cap.
 *   - Share a code via the system share sheet (so the owner can drop
 *     it into iMessage, email, etc. without needing a clipboard dep).
 *   - Revoke an active code with a confirmation step.
 *
 * Pull-to-refresh and inline error states keep the screen self-healing
 * if the API hiccups; loading indicators live inline so the screen
 * never blanks while the owner is mid-task.
 */

import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  RefreshControl,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { KeyboardAwareScrollViewCompat } from "@/components/KeyboardAwareScrollViewCompat";
import { useAuth } from "@/context/AuthContext";
import { useColors } from "@/hooks/useColors";
import { isOwnerEmail } from "@/services/access";
import {
  apiCreatePromoCode,
  apiListPromoCodes,
  apiRevokePromoCode,
  type PromoCodeView,
  type PromoDurationKind,
} from "@/services/api";

const DURATION_OPTIONS: Array<{
  kind: PromoDurationKind;
  label: string;
  short: string;
}> = [
  { kind: "month_1", label: "1 month", short: "1 mo" },
  { kind: "month_6", label: "6 months", short: "6 mo" },
  { kind: "year_1", label: "1 year", short: "1 yr" },
  { kind: "lifetime", label: "Lifetime", short: "Forever" },
];

function statusMeta(
  status: PromoCodeView["status"],
  colors: ReturnType<typeof useColors>,
): { label: string; color: string; bg: string } {
  switch (status) {
    case "active":
      return {
        label: "Active",
        color: colors.gold,
        bg: "rgba(212,175,55,0.18)",
      };
    case "fully_redeemed":
      return {
        label: "Fully redeemed",
        color: colors.creamMuted,
        bg: "rgba(184,168,152,0.18)",
      };
    case "revoked":
      return {
        label: "Revoked",
        color: colors.destructive,
        bg: "rgba(192,57,43,0.18)",
      };
    case "expired":
      return {
        label: "Expired",
        color: colors.creamMuted,
        bg: "rgba(184,168,152,0.18)",
      };
  }
}

function formatDate(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  } catch {
    return iso;
  }
}

export default function PromoCodesScreen() {
  const colors = useColors();
  const router = useRouter();
  const { token, user, ready } = useAuth();

  const [codes, setCodes] = useState<PromoCodeView[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [duration, setDuration] = useState<PromoDurationKind>("month_1");
  const [label, setLabel] = useState("");
  const [maxRedemptionsRaw, setMaxRedemptionsRaw] = useState("1");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [revokingId, setRevokingId] = useState<string | null>(null);

  const isOwner = isOwnerEmail(user?.email);

  // If a non-owner somehow lands here (stale deep link, copy/paste of
  // the route), bounce them back to Profile rather than render the
  // admin chrome.
  useEffect(() => {
    if (!ready) return;
    if (!isOwner) {
      router.replace("/(tabs)/profile");
    }
  }, [ready, isOwner, router]);

  const load = useCallback(async () => {
    if (!token) return;
    setLoadError(null);
    try {
      const list = await apiListPromoCodes(token);
      setCodes(list);
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : "Could not load promo codes.",
      );
    }
  }, [token]);

  useEffect(() => {
    if (!ready || !isOwner || !token) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      await load();
      if (!cancelled) setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, isOwner, token, load]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  const handleCreate = async () => {
    if (!token || creating) return;
    setCreateError(null);
    const trimmedLabel = label.trim();
    let maxRedemptions: number | undefined;
    if (maxRedemptionsRaw.trim()) {
      const parsed = Number.parseInt(maxRedemptionsRaw.trim(), 10);
      if (!Number.isFinite(parsed) || parsed < 1) {
        setCreateError("Max redemptions must be a whole number ≥ 1.");
        return;
      }
      if (parsed > 1000) {
        setCreateError("Max redemptions can't exceed 1000.");
        return;
      }
      maxRedemptions = parsed;
    }

    setCreating(true);
    try {
      const created = await apiCreatePromoCode(token, {
        durationKind: duration,
        maxRedemptions,
        label: trimmedLabel || undefined,
      });
      try {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      } catch {}
      setCodes((prev) => [created, ...prev]);
      // Reset form to friendly defaults so the owner can mint another
      // without re-typing everything.
      setLabel("");
      setMaxRedemptionsRaw("1");
    } catch (err) {
      try {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      } catch {}
      setCreateError(
        err instanceof Error ? err.message : "Could not create promo code.",
      );
    } finally {
      setCreating(false);
    }
  };

  const handleShare = async (code: PromoCodeView) => {
    try {
      await Share.share({
        message: `Here's your Romans 12:2 promo code: ${code.code} (${code.durationLabel} of Premium).`,
      });
    } catch {
      // System sheet was dismissed or unavailable — silent.
    }
  };

  const handleRevoke = (code: PromoCodeView) => {
    if (revokingId) return;
    Alert.alert(
      "Revoke this code?",
      `Code ${code.code} will stop working immediately. Existing redemptions are not affected.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Revoke",
          style: "destructive",
          onPress: async () => {
            if (!token) return;
            setRevokingId(code.id);
            try {
              const updated = await apiRevokePromoCode(token, code.id);
              setCodes((prev) =>
                prev.map((c) => (c.id === updated.id ? updated : c)),
              );
              try {
                Haptics.notificationAsync(
                  Haptics.NotificationFeedbackType.Success,
                );
              } catch {}
            } catch (err) {
              Alert.alert(
                "Couldn't revoke",
                err instanceof Error
                  ? err.message
                  : "Something went wrong while revoking that code.",
              );
            } finally {
              setRevokingId(null);
            }
          },
        },
      ],
    );
  };

  const sortedCodes = useMemo(() => codes, [codes]);

  if (!ready || !isOwner) {
    return (
      <SafeAreaView
        style={[styles.container, { backgroundColor: colors.deepNavy }]}
      >
        <ActivityIndicator color={colors.gold} style={{ marginTop: 32 }} />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView
      style={[styles.container, { backgroundColor: colors.deepNavy }]}
      edges={["top", "left", "right"]}
    >
      <View style={styles.header}>
        <Pressable
          onPress={() => router.back()}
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
        <Text
          style={[
            styles.headerTitle,
            { color: colors.cream, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          Promo Codes
        </Text>
        <View style={styles.headerBtn} />
      </View>

      <KeyboardAwareScrollViewCompat
        contentContainerStyle={styles.scroll}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={colors.gold}
          />
        }
        bottomOffset={24}
        keyboardShouldPersistTaps="handled"
      >
        {/* ── Mint a new code ──────────────────────────────────────── */}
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
            MINT A CODE
          </Text>
          <Text
            style={[
              styles.cardTitle,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Gift Premium access
          </Text>
          <Text
            style={[
              styles.cardBody,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Pick how long the code unlocks Premium for, then share it from the
            list below.
          </Text>

          <Text
            style={[
              styles.fieldLabel,
              { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
            ]}
          >
            Duration
          </Text>
          <View style={styles.durationRow}>
            {DURATION_OPTIONS.map((opt) => {
              const selected = opt.kind === duration;
              return (
                <Pressable
                  key={opt.kind}
                  onPress={() => {
                    Haptics.selectionAsync().catch(() => {});
                    setDuration(opt.kind);
                  }}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  accessibilityLabel={opt.label}
                  style={({ pressed }) => [
                    styles.durationChip,
                    {
                      borderColor: selected
                        ? colors.gold
                        : "rgba(212,175,55,0.30)",
                      backgroundColor: selected
                        ? "rgba(212,175,55,0.18)"
                        : "transparent",
                      opacity: pressed ? 0.75 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.durationChipText,
                      {
                        color: selected ? colors.gold : colors.cream,
                        fontFamily: selected
                          ? "Inter_600SemiBold"
                          : "Inter_500Medium",
                      },
                    ]}
                  >
                    {opt.short}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Text
            style={[
              styles.fieldLabel,
              { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
            ]}
          >
            Label (optional)
          </Text>
          <TextInput
            value={label}
            onChangeText={setLabel}
            placeholder="e.g. Pastor John, March launch"
            placeholderTextColor={colors.mutedForeground}
            editable={!creating}
            style={[
              styles.input,
              {
                color: colors.cream,
                backgroundColor: "rgba(255,255,255,0.04)",
                borderColor: "rgba(212,175,55,0.30)",
                fontFamily: "Inter_500Medium",
              },
            ]}
            maxLength={80}
          />

          <Text
            style={[
              styles.fieldLabel,
              { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
            ]}
          >
            Max redemptions
          </Text>
          <TextInput
            value={maxRedemptionsRaw}
            onChangeText={(v) => setMaxRedemptionsRaw(v.replace(/[^0-9]/g, ""))}
            placeholder="1"
            placeholderTextColor={colors.mutedForeground}
            keyboardType="number-pad"
            editable={!creating}
            style={[
              styles.input,
              styles.inputNumber,
              {
                color: colors.cream,
                backgroundColor: "rgba(255,255,255,0.04)",
                borderColor: "rgba(212,175,55,0.30)",
                fontFamily: "Inter_600SemiBold",
              },
            ]}
            maxLength={4}
          />

          {createError ? (
            <Text
              style={[
                styles.errorText,
                {
                  color: colors.destructive,
                  fontFamily: "Inter_500Medium",
                },
              ]}
            >
              {createError}
            </Text>
          ) : null}

          <Pressable
            onPress={handleCreate}
            disabled={creating}
            accessibilityRole="button"
            accessibilityLabel="Create promo code"
            style={({ pressed }) => [
              styles.cta,
              {
                backgroundColor: colors.gold,
                opacity: creating ? 0.7 : pressed ? 0.85 : 1,
              },
            ]}
          >
            {creating ? (
              <ActivityIndicator size="small" color={colors.deepNavy} />
            ) : (
              <Feather name="plus" size={16} color={colors.deepNavy} />
            )}
            <Text
              style={[
                styles.ctaText,
                { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              {creating ? "Creating…" : "Create code"}
            </Text>
          </Pressable>
        </View>

        {/* ── Existing codes ──────────────────────────────────────── */}
        <View style={styles.listHeader}>
          <Text
            style={[
              styles.eyebrow,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            ALL CODES
          </Text>
          <Text
            style={[
              styles.listCount,
              { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
            ]}
          >
            {loading ? "Loading…" : `${sortedCodes.length} total`}
          </Text>
        </View>

        {loadError ? (
          <View
            style={[
              styles.card,
              {
                backgroundColor: colors.midNavy,
                borderColor: colors.destructive,
              },
            ]}
          >
            <Text
              style={[
                styles.errorText,
                {
                  color: colors.destructive,
                  fontFamily: "Inter_500Medium",
                },
              ]}
            >
              {loadError}
            </Text>
            <Pressable
              onPress={load}
              accessibilityRole="button"
              accessibilityLabel="Retry"
              style={({ pressed }) => [
                styles.retryBtn,
                { opacity: pressed ? 0.6 : 1 },
              ]}
            >
              <Feather name="refresh-ccw" size={14} color={colors.gold} />
              <Text
                style={[
                  styles.retryText,
                  { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Retry
              </Text>
            </Pressable>
          </View>
        ) : null}

        {loading && sortedCodes.length === 0 && !loadError ? (
          <ActivityIndicator
            color={colors.gold}
            style={{ marginTop: 24 }}
          />
        ) : null}

        {!loading && sortedCodes.length === 0 && !loadError ? (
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
                styles.cardBody,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              No codes yet. Mint your first one above.
            </Text>
          </View>
        ) : null}

        {sortedCodes.map((code) => {
          const meta = statusMeta(code.status, colors);
          const isRevoking = revokingId === code.id;
          const canRevoke = code.status === "active";
          return (
            <View
              key={code.id}
              style={[
                styles.codeCard,
                {
                  backgroundColor: colors.midNavy,
                  borderColor: "rgba(212,175,55,0.20)",
                },
              ]}
            >
              <View style={styles.codeRowTop}>
                <Text
                  style={[
                    styles.codeText,
                    { color: colors.cream, fontFamily: "Inter_700Bold" },
                  ]}
                  selectable
                >
                  {code.code}
                </Text>
                <View
                  style={[
                    styles.statusBadge,
                    { backgroundColor: meta.bg, borderColor: meta.color },
                  ]}
                >
                  <Text
                    style={[
                      styles.statusBadgeText,
                      { color: meta.color, fontFamily: "Inter_600SemiBold" },
                    ]}
                  >
                    {meta.label}
                  </Text>
                </View>
              </View>

              {code.label ? (
                <Text
                  style={[
                    styles.codeLabel,
                    { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
                  ]}
                >
                  {code.label}
                </Text>
              ) : null}

              <View style={styles.metaRow}>
                <View style={styles.metaItem}>
                  <Feather name="clock" size={12} color={colors.creamMuted} />
                  <Text
                    style={[
                      styles.metaText,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_500Medium",
                      },
                    ]}
                  >
                    {code.durationLabel}
                  </Text>
                </View>
                <View style={styles.metaItem}>
                  <Feather name="users" size={12} color={colors.creamMuted} />
                  <Text
                    style={[
                      styles.metaText,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_500Medium",
                      },
                    ]}
                  >
                    {code.redemptionCount}/{code.maxRedemptions} redeemed
                  </Text>
                </View>
                <View style={styles.metaItem}>
                  <Feather
                    name="calendar"
                    size={12}
                    color={colors.creamMuted}
                  />
                  <Text
                    style={[
                      styles.metaText,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_500Medium",
                      },
                    ]}
                  >
                    {formatDate(code.createdAt)}
                  </Text>
                </View>
              </View>

              {code.redemptions.length > 0 ? (
                <View
                  style={[
                    styles.redemptionsBlock,
                    { borderColor: "rgba(212,175,55,0.18)" },
                  ]}
                >
                  {code.redemptions.map((r) => (
                    <View key={r.id} style={styles.redemptionRow}>
                      <Feather
                        name="check"
                        size={12}
                        color={colors.gold}
                        style={{ marginTop: 3 }}
                      />
                      <View style={{ flex: 1 }}>
                        <Text
                          style={[
                            styles.redemptionEmail,
                            {
                              color: colors.cream,
                              fontFamily: "Inter_500Medium",
                            },
                          ]}
                          numberOfLines={1}
                        >
                          {r.email ?? "Unknown user"}
                        </Text>
                        <Text
                          style={[
                            styles.redemptionMeta,
                            {
                              color: colors.creamMuted,
                              fontFamily: "Inter_400Regular",
                            },
                          ]}
                        >
                          Redeemed {formatDate(r.redeemedAt)}
                        </Text>
                      </View>
                    </View>
                  ))}
                </View>
              ) : null}

              <View style={styles.actionRow}>
                <Pressable
                  onPress={() => handleShare(code)}
                  accessibilityRole="button"
                  accessibilityLabel={`Share code ${code.code}`}
                  style={({ pressed }) => [
                    styles.actionBtn,
                    {
                      borderColor: "rgba(212,175,55,0.40)",
                      opacity: pressed ? 0.7 : 1,
                    },
                  ]}
                >
                  <Feather name="share-2" size={14} color={colors.gold} />
                  <Text
                    style={[
                      styles.actionBtnText,
                      {
                        color: colors.gold,
                        fontFamily: "Inter_600SemiBold",
                      },
                    ]}
                  >
                    Share
                  </Text>
                </Pressable>

                {canRevoke ? (
                  <Pressable
                    onPress={() => handleRevoke(code)}
                    disabled={isRevoking}
                    accessibilityRole="button"
                    accessibilityLabel={`Revoke code ${code.code}`}
                    style={({ pressed }) => [
                      styles.actionBtn,
                      {
                        borderColor: colors.destructive,
                        opacity: isRevoking ? 0.6 : pressed ? 0.7 : 1,
                      },
                    ]}
                  >
                    {isRevoking ? (
                      <ActivityIndicator
                        size="small"
                        color={colors.destructive}
                      />
                    ) : (
                      <Feather
                        name="slash"
                        size={14}
                        color={colors.destructive}
                      />
                    )}
                    <Text
                      style={[
                        styles.actionBtnText,
                        {
                          color: colors.destructive,
                          fontFamily: "Inter_600SemiBold",
                        },
                      ]}
                    >
                      {isRevoking ? "Revoking…" : "Revoke"}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            </View>
          );
        })}

        <View style={{ height: 32 }} />
      </KeyboardAwareScrollViewCompat>
    </SafeAreaView>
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
  headerTitle: {
    fontSize: 17,
    letterSpacing: 0.2,
  },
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
  cardTitle: {
    fontSize: 18,
    lineHeight: 24,
    marginTop: 2,
  },
  cardBody: {
    fontSize: 13,
    lineHeight: 19,
    marginBottom: 8,
  },
  fieldLabel: {
    fontSize: 12,
    letterSpacing: 0.4,
    textTransform: "uppercase",
    marginTop: 8,
    marginBottom: 6,
  },
  durationRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  durationChip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
  },
  durationChipText: {
    fontSize: 13,
    letterSpacing: 0.2,
  },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
  },
  inputNumber: {
    width: 100,
    textAlign: "center",
    letterSpacing: 1.2,
  },
  errorText: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: 4,
  },
  cta: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 14,
    borderRadius: 14,
    marginTop: 14,
  },
  ctaText: {
    fontSize: 15,
    letterSpacing: 0.2,
  },
  listHeader: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    marginTop: 4,
    marginBottom: -6,
  },
  listCount: {
    fontSize: 12,
    letterSpacing: 0.4,
  },
  retryBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    alignSelf: "flex-start",
    marginTop: 8,
  },
  retryText: {
    fontSize: 13,
    letterSpacing: 0.2,
  },
  codeCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    gap: 8,
  },
  codeRowTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  codeText: {
    fontSize: 22,
    letterSpacing: 3,
  },
  statusBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
  },
  statusBadgeText: {
    fontSize: 11,
    letterSpacing: 0.4,
    textTransform: "uppercase",
  },
  codeLabel: {
    fontSize: 13,
    lineHeight: 18,
  },
  metaRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
    marginTop: 2,
  },
  metaItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  metaText: {
    fontSize: 12,
    letterSpacing: 0.2,
  },
  redemptionsBlock: {
    marginTop: 8,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  redemptionRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  redemptionEmail: {
    fontSize: 13,
    lineHeight: 18,
  },
  redemptionMeta: {
    fontSize: 11,
    lineHeight: 14,
    letterSpacing: 0.2,
    marginTop: 1,
  },
  actionRow: {
    flexDirection: "row",
    gap: 8,
    marginTop: 8,
  },
  actionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
  },
  actionBtnText: {
    fontSize: 13,
    letterSpacing: 0.2,
  },
});
