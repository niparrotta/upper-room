/**
 * Owner-only Support Inbox (Task #409).
 *
 * Reached from the "Support Inbox" row in Profile, which only renders
 * for the owner email. The screen itself re-checks owner status and
 * politely backs out for anyone else who somehow lands here, so this
 * never leaks even if a future deep link forgets to gate.
 *
 * Capabilities:
 *   - List the most recent contact-support submissions (server caps
 *     the page so this never has to paginate at our volume).
 *   - Each card shows name, reply email, message body, app version /
 *     platform context, and submission timestamp.
 *   - Pull-to-refresh to re-pull the list after replying outside the
 *     app.
 *
 * Visual style mirrors `users-admin.tsx` and `meditations-admin.tsx`
 * — same header chrome, same gold-on-navy card treatment — so the
 * three owner screens feel like one tool.
 */

import { Feather } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { PremiumBackground } from "@/components/ui/PremiumBackground";
import { useAuth } from "@/context/AuthContext";
import { useColors } from "@/hooks/useColors";
import { useSafeBack } from "@/hooks/useSafeBack";
import { isOwnerEmail } from "@/services/access";
import {
  apiAdminListSupport,
  type AdminSupportRequestView,
} from "@/services/api";

function formatTimestamp(iso: string): string {
  // The server returns full ISO strings; render in the device locale
  // with both date and time so the owner can quickly tell apart
  // multiple submissions from the same person.
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString();
  } catch {
    return iso;
  }
}

export default function SupportAdminScreen() {
  const colors = useColors();
  const router = useRouter();
  const { goBack } = useSafeBack();
  const { token, user, ready } = useAuth();

  const isOwner = isOwnerEmail(user?.email);

  const [requests, setRequests] = useState<AdminSupportRequestView[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Bounce non-owners as a defence-in-depth measure. The Profile
  // surface already gates the entry row but a deep link could land
  // someone here directly.
  useEffect(() => {
    if (!ready) return;
    if (!isOwner) router.replace("/(tabs)/profile");
  }, [ready, isOwner, router]);

  const load = useCallback(
    async (mode: "initial" | "refresh") => {
      if (!token) return;
      if (mode === "initial") setLoading(true);
      else setRefreshing(true);
      setError(null);
      try {
        const rows = await apiAdminListSupport(token);
        setRequests(rows);
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : "Could not load the support inbox.",
        );
      } finally {
        if (mode === "initial") setLoading(false);
        else setRefreshing(false);
      }
    },
    [token],
  );

  useEffect(() => {
    if (!ready) return;
    if (!isOwner) return;
    void load("initial");
  }, [ready, isOwner, load]);

  // Safe close: when this screen is opened cold (deep link, fresh
  // launch) there's nothing on the back stack, so the shared
  // `goBack` helper falls back to the Library tab.
  const close = () => {
    goBack();
  };

  // Suppress the protected body until we're sure the viewer is the
  // owner. Without this, a non-owner who deep-links here would briefly
  // see the empty Support Inbox shell ("No messages yet") before the
  // redirect effect above kicks them back to Profile. We render a
  // calm placeholder instead so the bounce is silent.
  if (!ready || !isOwner) {
    return (
      <View style={[styles.host, { backgroundColor: colors.deepNavy }]}>
        <PremiumBackground showPhoto={false} glowStrength="calm" />
        <SafeAreaView style={styles.safe} edges={["top", "left", "right"]}>
          <View style={styles.loadingWrap}>
            <ActivityIndicator size="large" color={colors.gold} />
          </View>
        </SafeAreaView>
      </View>
    );
  }

  return (
    <View style={[styles.host, { backgroundColor: colors.deepNavy }]}>
      <PremiumBackground showPhoto={false} glowStrength="calm" />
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
              Support Inbox
            </Text>
            <Text
              style={[
                styles.headerSubtitle,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              Messages from Contact Support
            </Text>
          </View>
          <View style={styles.headerBtn} />
        </View>

        <ScrollView
          contentContainerStyle={styles.scroll}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void load("refresh")}
              tintColor={colors.gold}
            />
          }
        >
          {loading ? (
            <View style={styles.loadingWrap}>
              <ActivityIndicator size="large" color={colors.gold} />
            </View>
          ) : error ? (
            <View
              style={[
                styles.card,
                {
                  backgroundColor: "rgba(220,80,80,0.08)",
                  borderColor: colors.destructive,
                },
              ]}
            >
              <View style={styles.errorRow}>
                <Feather
                  name="alert-circle"
                  size={16}
                  color={colors.destructive}
                />
                <Text
                  style={[
                    styles.errorText,
                    { color: colors.cream, fontFamily: "Inter_500Medium" },
                  ]}
                >
                  {error}
                </Text>
              </View>
              <Pressable
                onPress={() => void load("initial")}
                accessibilityRole="button"
                accessibilityLabel="Retry"
                style={({ pressed }) => [
                  styles.retry,
                  {
                    backgroundColor: "rgba(212,175,55,0.16)",
                    borderColor: colors.gold,
                    opacity: pressed ? 0.85 : 1,
                  },
                ]}
              >
                <Feather name="refresh-cw" size={14} color={colors.gold} />
                <Text
                  style={[
                    styles.retryText,
                    { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  Try again
                </Text>
              </Pressable>
            </View>
          ) : requests.length === 0 ? (
            <View
              style={[
                styles.card,
                {
                  backgroundColor: "rgba(255,255,255,0.04)",
                  borderColor: "rgba(212,175,55,0.30)",
                  alignItems: "center",
                },
              ]}
            >
              <View
                style={[
                  styles.emptyIcon,
                  {
                    backgroundColor: "rgba(212,175,55,0.12)",
                    borderColor: "rgba(212,175,55,0.40)",
                  },
                ]}
              >
                <Feather name="inbox" size={20} color={colors.gold} />
              </View>
              <Text
                style={[
                  styles.emptyTitle,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                No messages yet
              </Text>
              <Text
                style={[
                  styles.emptyBody,
                  { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
                ]}
              >
                Messages sent from Contact Support will appear here, newest
                first.
              </Text>
            </View>
          ) : (
            requests.map((r) => (
              <View
                key={r.id}
                style={[
                  styles.card,
                  {
                    backgroundColor: "rgba(255,255,255,0.04)",
                    borderColor: "rgba(212,175,55,0.30)",
                  },
                ]}
              >
                <View style={styles.cardHeader}>
                  <View style={styles.cardHeaderText}>
                    <Text
                      style={[
                        styles.cardTitle,
                        {
                          color: colors.cream,
                          fontFamily: "Inter_600SemiBold",
                        },
                      ]}
                      numberOfLines={1}
                    >
                      {r.name || "(no name)"}
                    </Text>
                    <Text
                      style={[
                        styles.cardEmail,
                        {
                          color: colors.gold,
                          fontFamily: "Inter_500Medium",
                        },
                      ]}
                      numberOfLines={1}
                    >
                      {r.replyEmail}
                    </Text>
                  </View>
                  {r.userId ? (
                    <View
                      style={[
                        styles.badge,
                        {
                          backgroundColor: "rgba(212,175,55,0.16)",
                          borderColor: "rgba(212,175,55,0.40)",
                        },
                      ]}
                    >
                      <Feather name="user" size={10} color={colors.gold} />
                      <Text
                        style={[
                          styles.badgeText,
                          {
                            color: colors.gold,
                            fontFamily: "Inter_600SemiBold",
                          },
                        ]}
                      >
                        signed-in
                      </Text>
                    </View>
                  ) : null}
                </View>

                <Text
                  style={[
                    styles.message,
                    { color: colors.cream, fontFamily: "Inter_400Regular" },
                  ]}
                >
                  {r.message}
                </Text>

                <View style={styles.metaRow}>
                  <Feather name="clock" size={11} color={colors.creamMuted} />
                  <Text
                    style={[
                      styles.metaText,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_500Medium",
                      },
                    ]}
                  >
                    {formatTimestamp(r.createdAt)}
                  </Text>
                  {r.platform ? (
                    <>
                      <Text
                        style={[
                          styles.metaSep,
                          { color: colors.creamMuted },
                        ]}
                      >
                        ·
                      </Text>
                      <Text
                        style={[
                          styles.metaText,
                          {
                            color: colors.creamMuted,
                            fontFamily: "Inter_500Medium",
                          },
                        ]}
                      >
                        {r.platform}
                        {r.appVersion ? ` ${r.appVersion}` : ""}
                      </Text>
                    </>
                  ) : null}
                </View>
              </View>
            ))
          )}
        </ScrollView>
      </SafeAreaView>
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
    gap: 12,
  },
  loadingWrap: {
    paddingVertical: 64,
    alignItems: "center",
  },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
    gap: 10,
  },
  cardHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 8,
  },
  cardHeaderText: { flex: 1, gap: 2 },
  cardTitle: { fontSize: 15, lineHeight: 20 },
  cardEmail: { fontSize: 13, lineHeight: 18 },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
  },
  badgeText: { fontSize: 10, letterSpacing: 0.4 },
  message: {
    fontSize: 14,
    lineHeight: 20,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexWrap: "wrap",
  },
  metaText: { fontSize: 11, letterSpacing: 0.2 },
  metaSep: { fontSize: 11 },
  errorRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  errorText: { flex: 1, fontSize: 13, lineHeight: 18 },
  retry: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    marginTop: 6,
  },
  retryText: { fontSize: 13, letterSpacing: 0.2 },
  emptyIcon: {
    width: 48,
    height: 48,
    borderRadius: 24,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 8,
  },
  emptyTitle: {
    fontSize: 16,
    lineHeight: 22,
    textAlign: "center",
  },
  emptyBody: {
    fontSize: 13,
    lineHeight: 18,
    textAlign: "center",
    marginTop: 4,
  },
});
