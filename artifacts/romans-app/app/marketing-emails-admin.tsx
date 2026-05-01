/**
 * Owner-only Marketing & Product-update emails (Task #519).
 *
 * Reached from the "Marketing emails" row in Profile → Owner Tools,
 * which only renders for the owner email. The screen itself re-checks
 * owner status and politely backs out for anyone else who somehow
 * lands here, so this never leaks even if a future deep link forgets
 * to gate.
 *
 * Capabilities:
 *   - Pick the campaign type (marketing encouragement OR product
 *     update). Switching the type re-fetches the audience preview,
 *     since the two consent toggles are independent.
 *   - See the live recipient count for the selected type.
 *   - Compose subject / headline / body. Product updates also accept
 *     an optional CTA label + URL; marketing sends do not (the server
 *     rejects them, and we hide the inputs to match).
 *   - Toggle "Dry run" — when on, the server walks every recipient,
 *     renders the email, and writes a `skipped` row to the audit log
 *     with reason `dry_run`, but no real email leaves the server.
 *   - Send (or dry-run) with a confirmation dialog. The result panel
 *     surfaces delivered / skipped / failed counts.
 *   - Pull-to-refresh "Recent sends" log. The most recent rows are
 *     newest-first so the operator can audit what just went out.
 *
 * Visual style mirrors `support-admin.tsx` and `users-admin.tsx` so
 * the four owner screens read as one tool.
 */

import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  RefreshControl,
  StyleSheet,
  Switch,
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
  apiAdminMarketingLog,
  apiAdminMarketingRecipients,
  apiAdminMarketingSend,
  type MarketingEmailKind,
  type MarketingEmailType,
  type MarketingLogEntry,
  type MarketingLogStatus,
  type MarketingSendResponse,
} from "@/services/api";

// ─── Type-picker config ──────────────────────────────────────────────────

interface CampaignTypeOption {
  value: MarketingEmailType;
  label: string;
  hint: string;
}

const CAMPAIGN_TYPES: readonly CampaignTypeOption[] = [
  {
    value: "marketing",
    label: "Encouragement",
    hint: 'Sent to users who opted in to "Encouragement & updates".',
  },
  {
    value: "product",
    label: "Product update",
    hint: 'Sent to users who opted in to "Account & app updates".',
  },
] as const;

const SUBJECT_MAX = 200;
const HEADLINE_MAX = 200;
const BODY_MAX = 10_000;
const CTA_LABEL_MAX = 60;

function describeKind(kind: MarketingEmailKind): string {
  return kind === "marketing_encouragement"
    ? "Encouragement"
    : "Product update";
}

function formatTimestamp(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString();
  } catch {
    return iso;
  }
}

function statusTone(
  status: MarketingLogStatus,
): { color: string; label: string; icon: keyof typeof Feather.glyphMap } {
  switch (status) {
    case "delivered":
      return { color: "#7BD389", label: "Delivered", icon: "check-circle" };
    case "skipped":
      return { color: "#E8CC99", label: "Skipped", icon: "minus-circle" };
    case "failed":
      return { color: "#E08484", label: "Failed", icon: "alert-circle" };
  }
}

export default function MarketingEmailsAdminScreen() {
  const colors = useColors();
  const router = useRouter();
  const { token, user, ready } = useAuth();
  const isOwner = isOwnerEmail(user?.email);

  // ─── Composer state ──────────────────────────────────────────────
  const [type, setType] = useState<MarketingEmailType>("marketing");
  const [subject, setSubject] = useState("");
  const [headline, setHeadline] = useState("");
  const [body, setBody] = useState("");
  const [ctaLabel, setCtaLabel] = useState("");
  const [ctaUrl, setCtaUrl] = useState("");
  const [dryRun, setDryRun] = useState(true);

  // ─── Recipient preview state ─────────────────────────────────────
  const [recipientsTotal, setRecipientsTotal] = useState<number | null>(null);
  const [recipientsLoading, setRecipientsLoading] = useState(false);
  const [recipientsError, setRecipientsError] = useState<string | null>(null);

  // ─── Send state ──────────────────────────────────────────────────
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<MarketingSendResponse | null>(
    null,
  );

  // ─── Log state ───────────────────────────────────────────────────
  const [logEntries, setLogEntries] = useState<MarketingLogEntry[]>([]);
  const [logLoading, setLogLoading] = useState(false);
  const [logRefreshing, setLogRefreshing] = useState(false);
  const [logError, setLogError] = useState<string | null>(null);

  // Bounce non-owners as a defence-in-depth measure. The Profile entry
  // row already gates owner-only, but a deep link could land someone
  // here directly.
  useEffect(() => {
    if (!ready) return;
    if (!isOwner) router.replace("/(tabs)/profile");
  }, [ready, isOwner, router]);

  // ─── Recipient preview ───────────────────────────────────────────
  const loadRecipients = useCallback(
    async (nextType: MarketingEmailType) => {
      if (!token) return;
      setRecipientsLoading(true);
      setRecipientsError(null);
      try {
        const res = await apiAdminMarketingRecipients(token, nextType);
        setRecipientsTotal(res.total);
      } catch (err) {
        setRecipientsTotal(null);
        setRecipientsError(
          err instanceof Error
            ? err.message
            : "Could not load recipient count.",
        );
      } finally {
        setRecipientsLoading(false);
      }
    },
    [token],
  );

  // ─── Recent sends log ────────────────────────────────────────────
  const loadLog = useCallback(
    async (mode: "initial" | "refresh") => {
      if (!token) return;
      if (mode === "initial") setLogLoading(true);
      else setLogRefreshing(true);
      setLogError(null);
      try {
        const rows = await apiAdminMarketingLog(token, 50);
        setLogEntries(rows);
      } catch (err) {
        setLogError(
          err instanceof Error
            ? err.message
            : "Could not load recent sends.",
        );
      } finally {
        if (mode === "initial") setLogLoading(false);
        else setLogRefreshing(false);
      }
    },
    [token],
  );

  // Initial fetch + refetch whenever the type chip changes.
  useEffect(() => {
    if (!ready || !isOwner) return;
    void loadRecipients(type);
  }, [ready, isOwner, type, loadRecipients]);

  useEffect(() => {
    if (!ready || !isOwner) return;
    void loadLog("initial");
  }, [ready, isOwner, loadLog]);

  // ─── Validation ──────────────────────────────────────────────────
  const trimmedSubject = subject.trim();
  const trimmedHeadline = headline.trim();
  const trimmedBody = body.trim();
  const trimmedCtaLabel = ctaLabel.trim();
  const trimmedCtaUrl = ctaUrl.trim();
  const isProduct = type === "product";

  const validationError: string | null = useMemo(() => {
    if (!trimmedSubject) return "Add a subject line.";
    if (trimmedSubject.length > SUBJECT_MAX)
      return `Subject must be ${SUBJECT_MAX} characters or fewer.`;
    if (!trimmedHeadline) return "Add a headline.";
    if (trimmedHeadline.length > HEADLINE_MAX)
      return `Headline must be ${HEADLINE_MAX} characters or fewer.`;
    if (!trimmedBody) return "Write the email body.";
    if (trimmedBody.length > BODY_MAX)
      return `Body must be ${BODY_MAX} characters or fewer.`;
    if (isProduct) {
      // CTA is optional but if either field is present the other
      // becomes required — the server's URL validation would 400
      // otherwise.
      if (trimmedCtaLabel && !trimmedCtaUrl)
        return "Add a CTA URL or remove the CTA label.";
      if (trimmedCtaUrl && !trimmedCtaLabel)
        return "Add a CTA label or remove the CTA URL.";
      if (trimmedCtaLabel.length > CTA_LABEL_MAX)
        return `CTA label must be ${CTA_LABEL_MAX} characters or fewer.`;
      if (trimmedCtaUrl) {
        try {
          // Use URL constructor as a cheap mirror of the server's
          // `z.string().url()` check so the user gets feedback before
          // the round-trip fails.
          // eslint-disable-next-line no-new
          new URL(trimmedCtaUrl);
        } catch {
          return "CTA URL must be a valid URL (https://…).";
        }
      }
    }
    return null;
  }, [
    trimmedSubject,
    trimmedHeadline,
    trimmedBody,
    isProduct,
    trimmedCtaLabel,
    trimmedCtaUrl,
  ]);

  const canSend =
    !sending && !validationError && (recipientsTotal ?? 0) > 0;

  // ─── Type switch ─────────────────────────────────────────────────
  // Clear the result panel + any CTA fields that wouldn't apply to
  // the new type. Composer text is left intact so the operator can
  // re-use copy across types if they want.
  const handleSelectType = (next: MarketingEmailType) => {
    if (next === type) return;
    Haptics.selectionAsync().catch(() => {});
    setType(next);
    setLastResult(null);
    setSendError(null);
    if (next === "marketing") {
      setCtaLabel("");
      setCtaUrl("");
    }
  };

  // ─── Send ────────────────────────────────────────────────────────
  const performSend = useCallback(async () => {
    if (!token) return;
    setSending(true);
    setSendError(null);
    try {
      const res = await apiAdminMarketingSend(token, {
        type,
        subject: trimmedSubject,
        headline: trimmedHeadline,
        body: trimmedBody,
        ctaLabel: isProduct && trimmedCtaLabel ? trimmedCtaLabel : undefined,
        ctaUrl: isProduct && trimmedCtaUrl ? trimmedCtaUrl : undefined,
        dryRun,
      });
      setLastResult(res);
      // Refresh the audit log so the freshly-written rows appear at
      // the top without the operator having to pull-to-refresh.
      void loadLog("refresh");
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(
        () => {},
      );
    } catch (err) {
      setSendError(
        err instanceof Error ? err.message : "Could not send the campaign.",
      );
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(
        () => {},
      );
    } finally {
      setSending(false);
    }
  }, [
    token,
    type,
    trimmedSubject,
    trimmedHeadline,
    trimmedBody,
    isProduct,
    trimmedCtaLabel,
    trimmedCtaUrl,
    dryRun,
    loadLog,
  ]);

  const handleSendPressed = () => {
    if (!canSend) return;
    const audience = recipientsTotal ?? 0;
    const audienceWord = audience === 1 ? "user" : "users";
    const title = dryRun ? "Run dry send?" : "Send the campaign?";
    const confirmBody = dryRun
      ? `We'll render the email for ${audience} ${audienceWord} and write a "skipped" row to the audit log — no real email will be sent.`
      : `This will send a real email to ${audience} opted-in ${audienceWord}. This cannot be undone.`;
    const confirmLabel = dryRun ? "Run dry send" : "Send for real";

    if (Platform.OS === "web") {
      // eslint-disable-next-line no-alert
      if (window.confirm(`${title}\n\n${confirmBody}`)) void performSend();
      return;
    }
    Alert.alert(title, confirmBody, [
      { text: "Cancel", style: "cancel" },
      {
        text: confirmLabel,
        style: dryRun ? "default" : "destructive",
        onPress: () => void performSend(),
      },
    ]);
  };

  const close = () => router.back();

  // ─── Render ──────────────────────────────────────────────────────
  return (
    <View style={[styles.host, { backgroundColor: colors.deepNavy }]}>
      <SafeAreaView style={styles.safe} edges={["top", "left", "right"]}>
        <View style={styles.header}>
          <Pressable
            onPress={close}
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
              Marketing emails
            </Text>
            <Text
              style={[
                styles.headerSubtitle,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              Compose, dry-run, and send to opted-in users
            </Text>
          </View>
          <View style={styles.headerBtn} />
        </View>

        <KeyboardAwareScrollViewCompat
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={logRefreshing}
              onRefresh={() => {
                void loadRecipients(type);
                void loadLog("refresh");
              }}
              tintColor={colors.gold}
            />
          }
        >
          {/* ── Type picker + audience preview ─────────────────── */}
          <View
            style={[
              styles.card,
              {
                backgroundColor: "rgba(255,255,255,0.04)",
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
              CAMPAIGN TYPE
            </Text>
            <View style={styles.chipRow}>
              {CAMPAIGN_TYPES.map((opt) => {
                const selected = opt.value === type;
                return (
                  <Pressable
                    key={opt.value}
                    onPress={() => handleSelectType(opt.value)}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    style={({ pressed }) => [
                      styles.chip,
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
                        styles.chipText,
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
            <Text
              style={[
                styles.cardBody,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              {CAMPAIGN_TYPES.find((c) => c.value === type)?.hint}
            </Text>

            <View
              style={[
                styles.audienceRow,
                {
                  backgroundColor: "rgba(212,175,55,0.08)",
                  borderColor: "rgba(212,175,55,0.30)",
                },
              ]}
            >
              <Feather name="users" size={16} color={colors.gold} />
              <View style={{ flex: 1 }}>
                {recipientsLoading ? (
                  <Text
                    style={[
                      styles.audienceText,
                      { color: colors.cream, fontFamily: "Inter_500Medium" },
                    ]}
                  >
                    Loading recipients…
                  </Text>
                ) : recipientsError ? (
                  <Text
                    style={[
                      styles.audienceText,
                      {
                        color: colors.destructive,
                        fontFamily: "Inter_500Medium",
                      },
                    ]}
                  >
                    {recipientsError}
                  </Text>
                ) : (
                  <Text
                    style={[
                      styles.audienceText,
                      { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                    ]}
                  >
                    {recipientsTotal ?? 0} opted-in{" "}
                    {(recipientsTotal ?? 0) === 1 ? "recipient" : "recipients"}
                  </Text>
                )}
              </View>
              <Pressable
                onPress={() => void loadRecipients(type)}
                accessibilityRole="button"
                accessibilityLabel="Refresh recipient count"
                hitSlop={8}
                style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
              >
                <Feather name="refresh-cw" size={14} color={colors.gold} />
              </Pressable>
            </View>
          </View>

          {/* ── Composer ───────────────────────────────────────── */}
          <View
            style={[
              styles.card,
              {
                backgroundColor: "rgba(255,255,255,0.04)",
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
              COMPOSE
            </Text>

            <Text
              style={[
                styles.fieldLabel,
                { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
              ]}
            >
              Subject
            </Text>
            <TextInput
              value={subject}
              onChangeText={setSubject}
              placeholder={
                isProduct
                  ? "Romans 12:2: what's new"
                  : "A note from Romans 12:2"
              }
              placeholderTextColor={colors.mutedForeground}
              editable={!sending}
              style={[
                styles.input,
                {
                  color: colors.cream,
                  backgroundColor: "rgba(255,255,255,0.04)",
                  borderColor: "rgba(212,175,55,0.30)",
                  fontFamily: "Inter_500Medium",
                },
              ]}
              maxLength={SUBJECT_MAX}
            />

            <Text
              style={[
                styles.fieldLabel,
                { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
              ]}
            >
              Headline
            </Text>
            <TextInput
              value={headline}
              onChangeText={setHeadline}
              placeholder={isProduct ? "What's new" : "Thinking of you"}
              placeholderTextColor={colors.mutedForeground}
              editable={!sending}
              style={[
                styles.input,
                {
                  color: colors.cream,
                  backgroundColor: "rgba(255,255,255,0.04)",
                  borderColor: "rgba(212,175,55,0.30)",
                  fontFamily: "Inter_500Medium",
                },
              ]}
              maxLength={HEADLINE_MAX}
            />

            <Text
              style={[
                styles.fieldLabel,
                { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
              ]}
            >
              Body
            </Text>
            <TextInput
              value={body}
              onChangeText={setBody}
              placeholder="Write the email body. Blank lines become paragraphs."
              placeholderTextColor={colors.mutedForeground}
              editable={!sending}
              multiline
              style={[
                styles.input,
                styles.inputMultiline,
                {
                  color: colors.cream,
                  backgroundColor: "rgba(255,255,255,0.04)",
                  borderColor: "rgba(212,175,55,0.30)",
                  fontFamily: "Inter_400Regular",
                },
              ]}
              maxLength={BODY_MAX}
            />
            <Text
              style={[
                styles.charCount,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              {trimmedBody.length} / {BODY_MAX}
            </Text>

            {isProduct ? (
              <>
                <Text
                  style={[
                    styles.subEyebrow,
                    { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  CALL TO ACTION (OPTIONAL)
                </Text>
                <Text
                  style={[
                    styles.fieldLabel,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_500Medium",
                    },
                  ]}
                >
                  Button label
                </Text>
                <TextInput
                  value={ctaLabel}
                  onChangeText={setCtaLabel}
                  placeholder="Open the app"
                  placeholderTextColor={colors.mutedForeground}
                  editable={!sending}
                  style={[
                    styles.input,
                    {
                      color: colors.cream,
                      backgroundColor: "rgba(255,255,255,0.04)",
                      borderColor: "rgba(212,175,55,0.30)",
                      fontFamily: "Inter_500Medium",
                    },
                  ]}
                  maxLength={CTA_LABEL_MAX}
                />
                <Text
                  style={[
                    styles.fieldLabel,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_500Medium",
                    },
                  ]}
                >
                  Button URL
                </Text>
                <TextInput
                  value={ctaUrl}
                  onChangeText={setCtaUrl}
                  placeholder="https://example.com"
                  placeholderTextColor={colors.mutedForeground}
                  editable={!sending}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                  style={[
                    styles.input,
                    {
                      color: colors.cream,
                      backgroundColor: "rgba(255,255,255,0.04)",
                      borderColor: "rgba(212,175,55,0.30)",
                      fontFamily: "Inter_500Medium",
                    },
                  ]}
                />
              </>
            ) : null}

            <View style={styles.toggleRow}>
              <View style={{ flex: 1 }}>
                <Text
                  style={[
                    styles.toggleLabel,
                    { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  Dry run
                </Text>
                <Text
                  style={[
                    styles.toggleHint,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_400Regular",
                    },
                  ]}
                >
                  Walks every recipient + writes audit rows, but no real
                  email is sent.
                </Text>
              </View>
              <Switch
                value={dryRun}
                onValueChange={setDryRun}
                disabled={sending}
                trackColor={{
                  false: "rgba(184,168,152,0.25)",
                  true: colors.gold,
                }}
                thumbColor={colors.cream}
              />
            </View>

            {validationError ? (
              <Text
                style={[
                  styles.errorText,
                  {
                    color: colors.destructive,
                    fontFamily: "Inter_500Medium",
                  },
                ]}
              >
                {validationError}
              </Text>
            ) : null}

            <Pressable
              onPress={handleSendPressed}
              disabled={!canSend}
              accessibilityRole="button"
              accessibilityLabel={
                dryRun ? "Run dry send" : "Send campaign for real"
              }
              style={({ pressed }) => [
                styles.cta,
                {
                  backgroundColor: canSend
                    ? colors.gold
                    : "rgba(212,175,55,0.25)",
                  opacity: pressed && canSend ? 0.85 : 1,
                },
              ]}
            >
              {sending ? (
                <ActivityIndicator size="small" color={colors.deepNavy} />
              ) : (
                <Feather
                  name={dryRun ? "play" : "send"}
                  size={15}
                  color={colors.deepNavy}
                />
              )}
              <Text
                style={[
                  styles.ctaText,
                  { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {sending
                  ? dryRun
                    ? "Running dry send…"
                    : "Sending…"
                  : dryRun
                    ? "Run dry send"
                    : "Send for real"}
              </Text>
            </Pressable>

            {sendError ? (
              <Text
                style={[
                  styles.errorText,
                  {
                    color: colors.destructive,
                    fontFamily: "Inter_500Medium",
                  },
                ]}
              >
                {sendError}
              </Text>
            ) : null}

            {lastResult ? (
              <View
                style={[
                  styles.resultBlock,
                  {
                    backgroundColor: lastResult.dryRun
                      ? "rgba(232,204,153,0.10)"
                      : "rgba(123,211,137,0.10)",
                    borderColor: lastResult.dryRun
                      ? "rgba(232,204,153,0.40)"
                      : "rgba(123,211,137,0.40)",
                  },
                ]}
              >
                <View style={styles.resultHeader}>
                  <Feather
                    name={lastResult.dryRun ? "play-circle" : "check-circle"}
                    size={16}
                    color={lastResult.dryRun ? "#E8CC99" : "#7BD389"}
                  />
                  <Text
                    style={[
                      styles.resultTitle,
                      {
                        color: colors.cream,
                        fontFamily: "Inter_600SemiBold",
                      },
                    ]}
                  >
                    {lastResult.dryRun
                      ? "Dry run complete"
                      : "Campaign sent"}
                  </Text>
                </View>
                <View style={styles.resultStats}>
                  <ResultStat
                    label="Total"
                    value={lastResult.total}
                    colors={colors}
                  />
                  <ResultStat
                    label="Delivered"
                    value={lastResult.delivered}
                    colors={colors}
                    accent="#7BD389"
                  />
                  <ResultStat
                    label="Skipped"
                    value={lastResult.skipped}
                    colors={colors}
                    accent="#E8CC99"
                  />
                  <ResultStat
                    label="Failed"
                    value={lastResult.failed}
                    colors={colors}
                    accent={
                      lastResult.failed > 0 ? colors.destructive : undefined
                    }
                  />
                </View>
              </View>
            ) : null}
          </View>

          {/* ── Recent sends ───────────────────────────────────── */}
          <View
            style={[
              styles.card,
              {
                backgroundColor: "rgba(255,255,255,0.04)",
                borderColor: "rgba(212,175,55,0.30)",
              },
            ]}
          >
            <View style={styles.recentHeader}>
              <View style={{ flex: 1 }}>
                <Text
                  style={[
                    styles.eyebrow,
                    {
                      color: colors.gold,
                      fontFamily: "Inter_600SemiBold",
                    },
                  ]}
                >
                  RECENT SENDS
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
                  Newest first — pull to refresh.
                </Text>
              </View>
              <Pressable
                onPress={() => void loadLog("refresh")}
                accessibilityRole="button"
                accessibilityLabel="Refresh recent sends"
                hitSlop={8}
                style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
              >
                <Feather name="refresh-cw" size={14} color={colors.gold} />
              </Pressable>
            </View>

            {logLoading ? (
              <View style={styles.loadingWrap}>
                <ActivityIndicator size="small" color={colors.gold} />
              </View>
            ) : logError ? (
              <Text
                style={[
                  styles.errorText,
                  {
                    color: colors.destructive,
                    fontFamily: "Inter_500Medium",
                  },
                ]}
              >
                {logError}
              </Text>
            ) : logEntries.length === 0 ? (
              <Text
                style={[
                  styles.emptyText,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_400Regular",
                  },
                ]}
              >
                No campaigns yet — your first send will appear here.
              </Text>
            ) : (
              <View style={{ gap: 8 }}>
                {logEntries.map((entry) => {
                  const tone = statusTone(entry.status);
                  return (
                    <View
                      key={entry.id}
                      style={[
                        styles.logRow,
                        {
                          backgroundColor: "rgba(255,255,255,0.03)",
                          borderColor: "rgba(212,175,55,0.18)",
                        },
                      ]}
                    >
                      <View style={styles.logRowTopLine}>
                        <Feather
                          name={tone.icon}
                          size={12}
                          color={tone.color}
                        />
                        <Text
                          style={[
                            styles.logStatusText,
                            {
                              color: tone.color,
                              fontFamily: "Inter_600SemiBold",
                            },
                          ]}
                        >
                          {tone.label}
                          {entry.reason ? ` · ${entry.reason}` : ""}
                        </Text>
                        <Text
                          style={[
                            styles.logKindBadge,
                            {
                              color: colors.creamMuted,
                              fontFamily: "Inter_500Medium",
                            },
                          ]}
                        >
                          {describeKind(entry.kind)}
                        </Text>
                      </View>
                      <Text
                        style={[
                          styles.logEmail,
                          { color: colors.cream, fontFamily: "Inter_500Medium" },
                        ]}
                        numberOfLines={1}
                      >
                        {entry.email}
                      </Text>
                      <Text
                        style={[
                          styles.logSubject,
                          {
                            color: colors.creamMuted,
                            fontFamily: "Inter_400Regular",
                          },
                        ]}
                        numberOfLines={2}
                      >
                        {entry.subject}
                      </Text>
                      <Text
                        style={[
                          styles.logTimestamp,
                          {
                            color: colors.creamMuted,
                            fontFamily: "Inter_400Regular",
                          },
                        ]}
                      >
                        {formatTimestamp(entry.sentAt)}
                      </Text>
                    </View>
                  );
                })}
              </View>
            )}
          </View>
        </KeyboardAwareScrollViewCompat>
      </SafeAreaView>
    </View>
  );
}

// ─── Result stat sub-component ───────────────────────────────────────────
// Tiny presentational helper used by the post-send summary panel. Lives
// in this file because it has no other consumers.

function ResultStat({
  label,
  value,
  colors,
  accent,
}: {
  label: string;
  value: number;
  colors: ReturnType<typeof useColors>;
  accent?: string;
}) {
  return (
    <View style={styles.resultStat}>
      <Text
        style={[
          styles.resultStatValue,
          {
            color: accent ?? colors.cream,
            fontFamily: "Inter_600SemiBold",
          },
        ]}
      >
        {value}
      </Text>
      <Text
        style={[
          styles.resultStatLabel,
          { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
        ]}
      >
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  host: { flex: 1 },
  safe: { flex: 1 },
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
    paddingBottom: 48,
    paddingTop: 4,
    gap: 16,
  },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
    gap: 8,
  },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 1.6,
    textTransform: "uppercase",
  },
  subEyebrow: {
    fontSize: 10,
    letterSpacing: 1.4,
    textTransform: "uppercase",
    marginTop: 14,
    marginBottom: 2,
    opacity: 0.85,
  },
  cardBody: { fontSize: 13, lineHeight: 19 },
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
  inputMultiline: {
    minHeight: 140,
    textAlignVertical: "top",
  },
  charCount: {
    fontSize: 11,
    marginTop: 2,
    textAlign: "right",
  },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
  },
  chipText: { fontSize: 13, letterSpacing: 0.2 },
  audienceRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
    marginTop: 10,
  },
  audienceText: { fontSize: 13, lineHeight: 18 },
  toggleRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 10,
    gap: 12,
    marginTop: 8,
  },
  toggleLabel: { fontSize: 14 },
  toggleHint: { fontSize: 12, marginTop: 2, lineHeight: 17 },
  errorText: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: 6,
  },
  cta: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 14,
    borderRadius: 14,
    marginTop: 12,
  },
  ctaText: { fontSize: 15, letterSpacing: 0.2 },
  resultBlock: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
    gap: 10,
    marginTop: 12,
  },
  resultHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  resultTitle: { fontSize: 14, letterSpacing: 0.2 },
  resultStats: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
  },
  resultStat: {
    minWidth: 70,
    alignItems: "flex-start",
    gap: 2,
  },
  resultStatValue: { fontSize: 18, lineHeight: 22 },
  resultStatLabel: {
    fontSize: 10,
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  recentHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
  },
  loadingWrap: {
    paddingVertical: 28,
    alignItems: "center",
  },
  emptyText: {
    fontSize: 13,
    lineHeight: 18,
    paddingVertical: 8,
  },
  logRow: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 12,
    gap: 4,
  },
  logRowTopLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  logStatusText: {
    fontSize: 11,
    letterSpacing: 0.4,
    textTransform: "uppercase",
  },
  logKindBadge: {
    fontSize: 10,
    letterSpacing: 0.4,
    textTransform: "uppercase",
    marginLeft: "auto",
  },
  logEmail: { fontSize: 13, lineHeight: 18 },
  logSubject: { fontSize: 12, lineHeight: 17 },
  logTimestamp: { fontSize: 11, letterSpacing: 0.2, marginTop: 2 },
});
