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
import React, { useState } from "react";
import {
  ActivityIndicator,
  Alert,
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
import { useAuth } from "@/context/AuthContext";
import { MEDITATIONS, useMeditation } from "@/context/MeditationContext";
import { useOnboarding } from "@/context/OnboardingContext";
import { useColors } from "@/hooks/useColors";
import { apiDeleteVoice, hasUsedFreeGeneration } from "@/services/api";
import type { DefaultVoice } from "@/services/bundledAudio";

export default function ProfileScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user, token, signOut, refresh } = useAuth();
  const { selectedDefaultVoice, setDefaultVoice } = useOnboarding();
  const { currentTrack } = useMeditation();

  const [voiceBusy, setVoiceBusy] = useState<DefaultVoice | null>(null);
  const [deleting, setDeleting] = useState(false);

  const topPad = Platform.OS === "web" ? 67 + 16 : insets.top + 16;
  const baseBotPad = Platform.OS === "web" ? 34 + 80 : insets.bottom + 80;
  // Reserve extra space at the bottom so the mini player never covers
  // the last row when audio is loaded.
  const botPad = baseBotPad + (currentTrack ? MINI_PLAYER_HEIGHT + 16 : 0);

  const chosenMeditation = user?.chosenMeditationId
    ? MEDITATIONS.find((m) => m.id === user.chosenMeditationId) ?? null
    : null;
  const isLocked = hasUsedFreeGeneration(user);

  const pickDefaultVoice = async (v: DefaultVoice) => {
    if (voiceBusy || selectedDefaultVoice === v) return;
    setVoiceBusy(v);
    try {
      await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    } catch {}
    await setDefaultVoice(v);
    setVoiceBusy(null);
  };

  const startUpgrade = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    router.push("/upgrade");
  };

  const goToSignIn = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    router.push("/upgrade/auth?entry=profile");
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

  return (
    <View style={[styles.container, { backgroundColor: colors.deepNavy }]}>
      <Image
        source={require("@/assets/images/meditation_bg.png")}
        style={StyleSheet.absoluteFillObject}
        resizeMode="cover"
      />
      <LinearGradient
        colors={[
          "rgba(10,14,26,0.78)",
          "rgba(10,14,26,0.92)",
          "rgba(10,14,26,0.98)",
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
        <View style={styles.header}>
          <Text
            style={[
              styles.title,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Profile
          </Text>
          <Text
            style={[
              styles.subtitle,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Manage your voice and account.
          </Text>
        </View>

        {/* Account section */}
        <Section label="Account" colors={colors}>
          {user ? (
            <View
              style={[
                styles.accountCard,
                {
                  backgroundColor: "rgba(255,255,255,0.025)",
                  borderColor: "rgba(212,175,55,0.28)",
                },
              ]}
            >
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
                <Text
                  numberOfLines={1}
                  style={[
                    styles.accountEmail,
                    { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  {user.email}
                </Text>
                <Text
                  style={[
                    styles.accountMeta,
                    { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
                  ]}
                >
                  Signed in
                </Text>
              </View>
              <Pressable
                onPress={handleSignOut}
                style={({ pressed }) => [
                  styles.signOutBtn,
                  {
                    borderColor: "rgba(212,175,55,0.28)",
                    opacity: pressed ? 0.7 : 1,
                  },
                ]}
              >
                <Text style={[styles.signOutText, { color: colors.creamMuted }]}>
                  Sign out
                </Text>
              </Pressable>
            </View>
          ) : (
            <Pressable
              onPress={goToSignIn}
              style={({ pressed }) => [
                styles.signInCta,
                {
                  backgroundColor: "rgba(255,255,255,0.025)",
                  borderColor: "rgba(212,175,55,0.28)",
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              <Feather name="log-in" size={18} color={colors.gold} />
              <View style={styles.signInTextWrap}>
                <Text
                  style={[
                    styles.signInTitle,
                    { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  Sign in or create an account
                </Text>
                <Text
                  style={[
                    styles.signInSub,
                    { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
                  ]}
                >
                  Required to record your own voice
                </Text>
              </View>
              <Feather name="chevron-right" size={20} color={colors.creamMuted} />
            </Pressable>
          )}
        </Section>

        {/* Default voice section */}
        <Section
          label="Default voice"
          hint="Used for every meditation that isn't in your own voice."
          colors={colors}
        >
          <View style={styles.voiceRow}>
            <DefaultVoiceCard
              label="Female"
              description="Warm, gentle"
              active={selectedDefaultVoice === "female"}
              loading={voiceBusy === "female"}
              onPress={() => pickDefaultVoice("female")}
              colors={colors}
            />
            <DefaultVoiceCard
              label="Male"
              description="Steady, grounded"
              active={selectedDefaultVoice === "male"}
              loading={voiceBusy === "male"}
              onPress={() => pickDefaultVoice("male")}
              colors={colors}
            />
          </View>
        </Section>

        {/* Your voice section */}
        <Section label="Your voice" colors={colors}>
          {user?.customVoiceId && chosenMeditation ? (
            <View
              style={[
                styles.voiceStatus,
                {
                  backgroundColor: "rgba(255,255,255,0.025)",
                  borderColor: "rgba(212,175,55,0.40)",
                },
              ]}
            >
              <View
                style={[
                  styles.voiceStatusIcon,
                  { backgroundColor: colors.gold },
                ]}
              >
                <Feather name="check" size={20} color={colors.deepNavy} />
              </View>
              <Text
                style={[
                  styles.voiceStatusTitle,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Your voice is ready
              </Text>
              <Text
                style={[
                  styles.voiceStatusBody,
                  { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
                ]}
              >
                "{chosenMeditation.title}" plays in your own voice and appears
                first when you press Loop All. The other three meditations play
                in your default voice.
              </Text>
              {isLocked ? (
                <View
                  style={[
                    styles.lockedBanner,
                    {
                      backgroundColor: colors.highlight,
                      borderColor: colors.gold,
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
              <View style={styles.voiceStatusActions}>
                {isLocked ? null : (
                  <Pressable
                    onPress={startUpgrade}
                    style={({ pressed }) => [
                      styles.secondaryBtn,
                      {
                        backgroundColor: colors.highlight,
                        borderColor: colors.gold,
                        opacity: pressed ? 0.85 : 1,
                      },
                    ]}
                  >
                    <Feather name="refresh-ccw" size={14} color={colors.gold} />
                    <Text
                      style={[
                        styles.secondaryBtnText,
                        { color: colors.gold, fontFamily: "Inter_500Medium" },
                      ]}
                    >
                      Re-record
                    </Text>
                  </Pressable>
                )}
                <Pressable
                  onPress={handleDeleteVoice}
                  disabled={deleting}
                  style={({ pressed }) => [
                    styles.secondaryBtn,
                    {
                      backgroundColor: "transparent",
                      borderColor: colors.destructive,
                      opacity: deleting ? 0.5 : pressed ? 0.85 : 1,
                    },
                  ]}
                >
                  {deleting ? (
                    <ActivityIndicator size="small" color={colors.destructive} />
                  ) : (
                    <Feather
                      name="trash-2"
                      size={14}
                      color={colors.destructive}
                    />
                  )}
                  <Text
                    style={[
                      styles.secondaryBtnText,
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
          ) : (
            <Pressable
              onPress={startUpgrade}
              style={({ pressed }) => [
                styles.upgradeCta,
                {
                  backgroundColor: colors.gold,
                  opacity: pressed ? 0.9 : 1,
                },
              ]}
            >
              <Feather name="mic" size={18} color={colors.deepNavy} />
              <Text
                style={[
                  styles.upgradeCtaText,
                  { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Record your voice — free
              </Text>
            </Pressable>
          )}
        </Section>
      </ScrollView>
    </View>
  );
}

interface SectionProps {
  label: string;
  hint?: string;
  children: React.ReactNode;
  colors: ReturnType<typeof useColors>;
}

function Section({ label, hint, children, colors }: SectionProps) {
  return (
    <View style={styles.section}>
      <Text
        style={[
          styles.sectionLabel,
          { color: colors.gold, fontFamily: "Inter_600SemiBold" },
        ]}
      >
        {label.toUpperCase()}
      </Text>
      {hint ? (
        <Text
          style={[
            styles.sectionHint,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          {hint}
        </Text>
      ) : null}
      {children}
    </View>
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
  header: { marginBottom: 24 },
  title: { fontSize: 30, letterSpacing: 0.5, marginBottom: 4 },
  subtitle: { fontSize: 14, lineHeight: 22 },
  section: { marginBottom: 28 },
  sectionLabel: {
    fontSize: 11,
    letterSpacing: 2,
    marginBottom: 6,
  },
  sectionHint: { fontSize: 12, lineHeight: 17, marginBottom: 12 },
  accountCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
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
  signOutBtn: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
  },
  signOutText: { fontSize: 12, fontFamily: "Inter_500Medium" },
  signInCta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 16,
    borderRadius: 14,
    borderWidth: 1,
  },
  signInTextWrap: { flex: 1 },
  signInTitle: { fontSize: 14, marginBottom: 2 },
  signInSub: { fontSize: 12 },
  voiceRow: { flexDirection: "row", gap: 12 },
  voiceCard: {
    flex: 1,
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    gap: 6,
    minHeight: 100,
  },
  voiceCardLabel: { fontSize: 14 },
  voiceCardDesc: { fontSize: 11, lineHeight: 15 },
  voiceCardSpinner: { position: "absolute", top: 12, right: 12 },
  voiceStatus: {
    padding: 18,
    borderRadius: 14,
    borderWidth: 1,
    gap: 12,
  },
  voiceStatusIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  voiceStatusTitle: { fontSize: 16 },
  voiceStatusBody: { fontSize: 13, lineHeight: 19 },
  voiceStatusActions: { flexDirection: "row", gap: 10, marginTop: 4 },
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
  secondaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
  },
  secondaryBtnText: { fontSize: 13 },
  upgradeCta: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingVertical: 16,
    borderRadius: 14,
  },
  upgradeCtaText: { fontSize: 15 },
});
