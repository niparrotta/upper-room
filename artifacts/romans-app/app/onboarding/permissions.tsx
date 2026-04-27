/**
 * First-launch permissions intro (Task #369).
 *
 * Why this screen exists:
 * The native iOS/Android permission prompts for microphone and
 * notifications can only fire once per install. If the very first
 * mic prompt happens *during* the recording flow (when the user
 * taps "Record" on the voice screen), the prompt interrupts the
 * recording state machine and the screen ends up in a broken,
 * needs-reload state. To avoid that, we ask for both permissions
 * up front on a calm intro screen so by the time the user reaches
 * the record screen the OS prompt has already been answered.
 *
 * Behavior:
 *   1. Shows once per install — gated on `firstLaunchPermissionsCompleted`
 *      in OnboardingContext (AsyncStorage-backed).
 *   2. Single "Continue" button. We request notifications first
 *      (lower stakes), then microphone. Both prompts happen
 *      sequentially; we proceed regardless of whether the user
 *      grants or denies each one.
 *   3. After both prompts have been answered, the flag is persisted
 *      and the user lands in the Library — same as if they were a
 *      returning user.
 *   4. Skipped on web entirely (browsers don't support pre-prompting,
 *      and the existing in-page getUserMedia flow is fine). The
 *      gating logic in `app/_layout.tsx` skips routing here on web.
 */

import { Feather } from "@expo/vector-icons";
import { Audio as ExpoAudio } from "expo-av";
import * as Haptics from "expo-haptics";
import * as Notifications from "expo-notifications";
import { useRouter } from "expo-router";
import React, { useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useOnboarding } from "@/context/OnboardingContext";
import { useColors } from "@/hooks/useColors";

export default function FirstLaunchPermissionsScreen() {
  const colors = useColors();
  const router = useRouter();
  const { markFirstLaunchPermissionsCompleted } = useOnboarding();
  const [busy, setBusy] = useState(false);

  const onContinue = async () => {
    if (busy) return;
    setBusy(true);
    try {
      try {
        await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      } catch {}

      // Notifications first — calmer ask, lower friction. We only
      // request when the OS hasn't already decided. On a true first
      // launch this triggers the native prompt; on a subsequent
      // launch where this screen somehow re-appears (e.g. after a
      // Profile reset) we silently skip the prompt.
      try {
        const existing = await Notifications.getPermissionsAsync();
        if (existing.status !== "granted" && existing.status !== "denied") {
          await Notifications.requestPermissionsAsync();
        }
      } catch (err) {
        console.warn("[FirstLaunchPermissions] notifications request failed:", err);
      }

      // Microphone — same pattern. Done second so the user has
      // already gotten through the calmer ask before the more
      // sensitive one. Whether they grant or deny, we proceed.
      try {
        const existing = await ExpoAudio.getPermissionsAsync();
        if (existing.status !== "granted" && existing.status !== "denied") {
          await ExpoAudio.requestPermissionsAsync();
        }
      } catch (err) {
        console.warn("[FirstLaunchPermissions] microphone request failed:", err);
      }

      await markFirstLaunchPermissionsCompleted();
      router.replace("/(tabs)");
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.header}>
          <Text
            style={[
              styles.eyebrow,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            ROMANS 12:2
          </Text>
          <Text
            style={[
              styles.title,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            A couple of permissions
          </Text>
          <Text
            style={[
              styles.subtitle,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            We&apos;ll ask for two things up front so the app feels calm
            instead of interrupting you later. You can change either one
            anytime in your device settings.
          </Text>
        </View>

        <View style={styles.cards}>
          <PermissionRow
            icon="mic"
            title="Microphone"
            description="Used only when you choose to record your own meditation voice."
            colors={colors}
          />
          <PermissionRow
            icon="bell"
            title="Notifications"
            description="Gentle reminders to take a moment with a meditation."
            colors={colors}
          />
        </View>

        <Pressable
          onPress={onContinue}
          disabled={busy}
          style={({ pressed }) => [
            styles.continueButton,
            {
              backgroundColor: pressed ? "rgba(212,175,55,0.92)" : colors.gold,
              opacity: busy ? 0.7 : 1,
            },
          ]}
        >
          {busy ? (
            <ActivityIndicator color="#0A0E1A" />
          ) : (
            <Text
              style={[
                styles.continueLabel,
                { color: "#0A0E1A", fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Continue
            </Text>
          )}
        </Pressable>

        <Text
          style={[
            styles.footnote,
            { color: colors.mutedForeground, fontFamily: "Inter_400Regular" },
          ]}
        >
          {Platform.OS === "ios"
            ? "iOS will show a system prompt for each permission."
            : "Your device will show a system prompt for each permission."}
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}

interface PermissionRowProps {
  icon: keyof typeof Feather.glyphMap;
  title: string;
  description: string;
  colors: ReturnType<typeof useColors>;
}

function PermissionRow({ icon, title, description, colors }: PermissionRowProps) {
  return (
    <View
      style={[
        styles.row,
        {
          backgroundColor: "rgba(255,255,255,0.025)",
          borderColor: "rgba(212,175,55,0.28)",
        },
      ]}
    >
      <View
        style={[
          styles.rowIcon,
          {
            backgroundColor: colors.highlightStrong,
            borderColor: "rgba(212,175,55,0.40)",
          },
        ]}
      >
        <Feather name={icon} size={24} color={colors.gold} />
      </View>
      <View style={styles.rowBody}>
        <Text
          style={[
            styles.rowTitle,
            { color: colors.cream, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          {title}
        </Text>
        <Text
          style={[
            styles.rowDesc,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          {description}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "transparent" },
  scroll: { flexGrow: 1, paddingHorizontal: 24, paddingVertical: 32 },
  header: { marginBottom: 32, marginTop: 12 },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 2,
    textTransform: "uppercase",
    marginBottom: 12,
  },
  title: { fontSize: 30, lineHeight: 36, letterSpacing: -0.3, marginBottom: 12 },
  subtitle: { fontSize: 16, lineHeight: 24 },
  cards: { gap: 14, marginBottom: 28 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    padding: 18,
    borderRadius: 18,
    borderWidth: 1,
    gap: 14,
  },
  rowIcon: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
  rowBody: { flex: 1 },
  rowTitle: { fontSize: 17, letterSpacing: -0.2, marginBottom: 4 },
  rowDesc: { fontSize: 13, lineHeight: 18 },
  continueButton: {
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 16,
  },
  continueLabel: { fontSize: 16, letterSpacing: 0.2 },
  footnote: { fontSize: 12, textAlign: "center" },
});
