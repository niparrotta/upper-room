import { Feather } from "@expo/vector-icons";
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { KeyboardAwareScrollViewCompat } from "@/components/KeyboardAwareScrollViewCompat";
import { useAuth } from "@/context/AuthContext";
import { useOnboarding } from "@/context/OnboardingContext";
import { useUpgrade } from "@/context/UpgradeContext";
import { useColors } from "@/hooks/useColors";
import { isPremiumUser } from "@/services/access";
import {
  hasUsedFreeGeneration,
  isDeviceLimitError,
  type DeviceInfo,
  type PublicUser,
} from "@/services/api";

export default function UpgradeAuthScreen() {
  const colors = useColors();
  const router = useRouter();
  const { signUp, signIn, completePendingSignIn } = useAuth();
  const { hasStoredPreference, ensureVoicePreference } = useOnboarding();
  const { reset: resetUpgrade } = useUpgrade();
  const params = useLocalSearchParams<{ entry?: string }>();
  // Two entry points launch this screen as the only step on the modal
  // stack (i.e. NOT as step 2 of the upgrade picker → auth → record →
  // generate flow):
  //   • entry=profile   — Account "Sign in" card on Profile. On success
  //                       we dismiss back to Profile (today's behavior).
  //   • entry=tryVoice  — "Try Your Voice" primary CTA on the signed-out
  //                       Profile (Task #223). On success we continue
  //                       directly into the upgrade picker so the user
  //                       lands in the voice flow rather than bouncing
  //                       back to Profile.
  // Both share the same back/close affordance and the same need to wipe
  // any leftover upgrade state so a future real upgrade attempt starts
  // clean.
  const fromProfile = params.entry === "profile";
  const fromTryVoice = params.entry === "tryVoice";
  const launchedStandalone = fromProfile || fromTryVoice;

  useEffect(() => {
    if (launchedStandalone) resetUpgrade();
  }, [launchedStandalone, resetUpgrade]);

  const [mode, setMode] = useState<"signup" | "signin">("signup");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Device-cap picker state (Task #427). When the server replies with
  // `device_limit_reached`, we stash the existing devices here and the
  // form swaps for an inline picker. Cleared on successful retry or
  // when the user cancels back to the form.
  const [pendingDevices, setPendingDevices] = useState<DeviceInfo[] | null>(
    null,
  );
  const [pendingMessage, setPendingMessage] = useState<string | null>(null);

  const switchMode = (next: "signup" | "signin") => {
    setMode(next);
    setError(null);
    setPendingDevices(null);
    setPendingMessage(null);
    if (next === "signin") setConfirmPassword("");
  };

  /**
   * Post-sign-in routing. Extracted so both the regular sign-in path
   * and the device-cap retry path (`completePendingSignIn`) end up in
   * exactly the same place. See the inline comments below for why each
   * destination exists.
   */
  const routePostSignIn = async (signedInUser: PublicUser): Promise<void> => {
    const next: "dismiss" | "upgrade" | "record" = fromProfile
      ? "dismiss"
      : fromTryVoice
        ? "upgrade"
        : "record";

    const hasExistingVoice = Boolean(signedInUser.customVoiceId);
    if (hasExistingVoice) {
      await ensureVoicePreference("original");
      if (next === "dismiss") {
        if (router.canDismiss()) {
          router.dismissAll();
        } else {
          router.back();
        }
      } else if (next === "upgrade") {
        router.replace("/upgrade");
      } else {
        const locked =
          !isPremiumUser(signedInUser) && hasUsedFreeGeneration(signedInUser);
        router.replace(locked ? "/upgrade" : "/upgrade/generate");
      }
      return;
    }

    if (!hasStoredPreference) {
      router.replace(`/upgrade/voice?next=${next}`);
    } else if (next === "dismiss") {
      if (router.canDismiss()) {
        router.dismissAll();
      } else {
        router.back();
      }
    } else if (next === "upgrade") {
      router.replace("/upgrade");
    } else {
      // Task #459: front the recording flow with the quiet-place
      // prepare warning so users never drop straight onto the mic
      // screen.
      router.replace("/upgrade/prepare");
    }
  };

  /**
   * Retry the sign-in by revoking the chosen device. Errors that come
   * back are surfaced inline; another `device_limit_reached` (e.g.
   * because some other device signed in while the user was choosing)
   * just refreshes the picker with the latest list.
   */
  const handleRevokeAndRetry = async (revokeDeviceId: string): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const signedInUser = await completePendingSignIn({
        email: email.trim(),
        password,
        revokeDeviceId,
      });
      setPendingDevices(null);
      setPendingMessage(null);
      await routePostSignIn(signedInUser);
    } catch (err) {
      if (isDeviceLimitError(err)) {
        setPendingDevices(err.devices);
        setPendingMessage(err.message);
        return;
      }
      const msg = err instanceof Error ? err.message : "Something went wrong";
      setError(msg);
      if (Platform.OS !== "web") Alert.alert("Sign-in error", msg);
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (busy) return;
    setError(null);
    if (mode === "signup" && !name.trim()) {
      setError("Please enter your name so we can greet you on the profile card.");
      return;
    }
    if (!email.trim() || !password) {
      setError("Email and password are required.");
      return;
    }
    if (mode === "signup") {
      if (password.length < 6) {
        setError("Password must be at least 6 characters.");
        return;
      }
      if (password !== confirmPassword) {
        setError("Passwords don't match. Please re-enter to confirm.");
        return;
      }
    }
    setBusy(true);
    try {
      // Each entry point has its own post-auth destination — see
      // `routePostSignIn` for the full breakdown. The device-cap path
      // (Task #427) catches `DeviceLimitError` BEFORE we route, swaps
      // the form for the picker, and lets `handleRevokeAndRetry`
      // re-enter `routePostSignIn` once the retry succeeds.
      const signedInUser =
        mode === "signup"
          ? await signUp(email.trim(), password, name.trim())
          : await signIn(email.trim(), password);
      await routePostSignIn(signedInUser);
    } catch (err) {
      if (isDeviceLimitError(err)) {
        setPendingDevices(err.devices);
        setPendingMessage(err.message);
        return;
      }
      const msg = err instanceof Error ? err.message : "Something went wrong";
      setError(msg);
      if (Platform.OS !== "web") Alert.alert("Sign-in error", msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <KeyboardAwareScrollViewCompat
        contentContainerStyle={styles.scroll}
        bottomOffset={24}
        keyboardShouldPersistTaps="handled"
      >
        <Pressable
          onPress={() => {
            // From Profile (entry=profile or entry=tryVoice): auth is the
            // only screen on the modal stack, so we dismiss the whole
            // modal back to Profile.
            // From the upgrade flow: just go back one step to the picker.
            if (launchedStandalone) {
              if (router.canDismiss()) {
                router.dismissAll();
              } else {
                router.back();
              }
            } else {
              router.back();
            }
          }}
          hitSlop={12}
          style={styles.backRow}
        >
          <Feather
            name={launchedStandalone ? "x" : "chevron-left"}
            size={22}
            color={colors.creamMuted}
          />
          <Text
            style={[
              styles.backText,
              { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
            ]}
          >
            {launchedStandalone ? "Close" : "Back"}
          </Text>
        </Pressable>

        {launchedStandalone ? null : (
          <Text
            style={[
              styles.eyebrow,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            STEP 2 OF 4
          </Text>
        )}
        <Text
          style={[
            styles.title,
            { color: colors.cream, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          {fromTryVoice
            ? "You're one step away"
            : mode === "signup"
              ? "Create your account"
              : "Welcome back"}
        </Text>
        <Text
          style={[
            styles.subtitle,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            // When arriving from "Try My Voice" we render an extra small
            // hint line right below this subtitle, so drop the bottom
            // margin here and let the hint own the spacing instead.
            fromTryVoice ? { marginBottom: 8 } : null,
          ]}
        >
          {fromTryVoice
            ? "Sign in to hear this in your own voice"
            : "We use your email so your custom-voice meditation stays linked to you across devices."}
        </Text>
        {fromTryVoice ? (
          <Text
            style={[
              styles.subtitleHint,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Takes less than 10 seconds
          </Text>
        ) : null}

        {pendingDevices ? (
          <DevicePicker
            devices={pendingDevices}
            message={pendingMessage}
            busy={busy}
            colors={colors}
            onCancel={() => {
              setPendingDevices(null);
              setPendingMessage(null);
            }}
            onPick={handleRevokeAndRetry}
          />
        ) : (
          <View style={styles.tabsRow}>
            <ModeTab
              label="Sign up"
              active={mode === "signup"}
              onPress={() => switchMode("signup")}
              colors={colors}
            />
            <ModeTab
              label="Sign in"
              active={mode === "signin"}
              onPress={() => switchMode("signin")}
              colors={colors}
            />
          </View>
        )}

        {pendingDevices ? null : (
          <>
        {/* Sign-in / sign-up form below — only shown when not picking a device. */}

        {mode === "signup" ? (
          <View style={styles.formGroup}>
            <Text
              style={[
                styles.label,
                { color: colors.creamMuted, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Name
            </Text>
            <TextInput
              value={name}
              onChangeText={setName}
              autoCapitalize="words"
              autoCorrect={false}
              placeholder="What should we call you?"
              placeholderTextColor={colors.mutedForeground}
              style={[
                styles.input,
                {
                  color: colors.cream,
                  backgroundColor: "rgba(255,255,255,0.04)",
                  borderColor: "rgba(212,176,113,0.28)",
                  fontFamily: "Inter_500Medium",
                },
              ]}
            />
          </View>
        ) : null}

        <View style={styles.formGroup}>
          <Text
            style={[
              styles.label,
              { color: colors.creamMuted, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Email
          </Text>
          <TextInput
            value={email}
            onChangeText={setEmail}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="you@example.com"
            placeholderTextColor={colors.mutedForeground}
            style={[
              styles.input,
              {
                color: colors.cream,
                backgroundColor: "rgba(255,255,255,0.04)",
                borderColor: "rgba(212,176,113,0.28)",
                fontFamily: "Inter_500Medium",
              },
            ]}
          />
        </View>

        <View style={styles.formGroup}>
          <Text
            style={[
              styles.label,
              { color: colors.creamMuted, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Password
          </Text>
          <TextInput
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            placeholder="At least 6 characters"
            placeholderTextColor={colors.mutedForeground}
            style={[
              styles.input,
              {
                color: colors.cream,
                backgroundColor: "rgba(255,255,255,0.04)",
                borderColor: "rgba(212,176,113,0.28)",
                fontFamily: "Inter_500Medium",
              },
            ]}
          />
        </View>

        {mode === "signup" ? (
          <View style={styles.formGroup}>
            <Text
              style={[
                styles.label,
                { color: colors.creamMuted, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Confirm password
            </Text>
            <TextInput
              value={confirmPassword}
              onChangeText={setConfirmPassword}
              secureTextEntry
              placeholder="Re-enter password"
              placeholderTextColor={colors.mutedForeground}
              style={[
                styles.input,
                {
                  color: colors.cream,
                  backgroundColor: "rgba(255,255,255,0.04)",
                  borderColor: "rgba(212,176,113,0.28)",
                  fontFamily: "Inter_500Medium",
                },
              ]}
            />
          </View>
        ) : (
          // Forgot-password is only meaningful on the sign-in tab — a
          // user partway through sign-up doesn't have an account
          // whose password we could reset (Task #292).
          <Pressable
            onPress={() => router.push("/upgrade/forgot-password")}
            hitSlop={8}
            style={({ pressed }) => [
              styles.forgotRow,
              { opacity: pressed ? 0.7 : 1 },
            ]}
          >
            <Text
              style={[
                styles.forgotText,
                { color: colors.gold, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Forgot password?
            </Text>
          </Pressable>
        )}

        {error ? (
          <Text
            style={[
              styles.error,
              { color: colors.destructive, fontFamily: "Inter_400Regular" },
            ]}
          >
            {error}
          </Text>
        ) : null}

        <Pressable
          onPress={submit}
          disabled={busy}
          style={({ pressed }) => [
            styles.cta,
            {
              backgroundColor: colors.gold,
              opacity: busy ? 0.6 : pressed ? 0.85 : 1,
            },
          ]}
        >
          {busy ? (
            <ActivityIndicator color={colors.deepNavy} />
          ) : (
            <Text
              style={[
                styles.ctaText,
                { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              {mode === "signup" ? "Create account" : "Sign in"}
            </Text>
          )}
        </Pressable>
          </>
        )}
      </KeyboardAwareScrollViewCompat>
    </SafeAreaView>
  );
}

interface DevicePickerProps {
  devices: DeviceInfo[];
  message: string | null;
  busy: boolean;
  colors: ReturnType<typeof useColors>;
  onPick: (deviceId: string) => void;
  onCancel: () => void;
}

/**
 * Inline picker shown when sign-in is rejected because the account is
 * at the device cap (Task #427). The user picks one device to sign out
 * before the new sign-in can complete. Sorted most-recently-used first
 * so the user sees their long-lived devices at the bottom of the list.
 */
function DevicePicker({
  devices,
  message,
  busy,
  colors,
  onPick,
  onCancel,
}: DevicePickerProps) {
  const sorted = [...devices].sort((a, b) =>
    b.lastUsedAt.localeCompare(a.lastUsedAt),
  );
  return (
    <View style={styles.pickerContainer}>
      <Text
        style={[
          styles.pickerHeading,
          { color: colors.cream, fontFamily: "Inter_600SemiBold" },
        ]}
      >
        You're at the device limit
      </Text>
      <Text
        style={[
          styles.pickerSubtitle,
          { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
        ]}
      >
        {message ??
          "Pick a device to sign out so you can sign in on this one."}
      </Text>
      {sorted.map((device) => {
        const lastUsed = formatRelativeDate(device.lastUsedAt);
        return (
          <Pressable
            key={device.deviceId}
            onPress={() => onPick(device.deviceId)}
            disabled={busy}
            style={({ pressed }) => [
              styles.pickerRow,
              {
                borderColor: "rgba(212,176,113,0.28)",
                backgroundColor: pressed
                  ? "rgba(212,176,113,0.10)"
                  : "rgba(255,255,255,0.04)",
                opacity: busy ? 0.5 : 1,
              },
            ]}
          >
            <View style={{ flex: 1 }}>
              <Text
                style={[
                  styles.pickerRowLabel,
                  { color: colors.cream, fontFamily: "Inter_500Medium" },
                ]}
                numberOfLines={1}
              >
                {device.label}
              </Text>
              <Text
                style={[
                  styles.pickerRowMeta,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_400Regular",
                  },
                ]}
              >
                Last used {lastUsed}
              </Text>
            </View>
            <Feather name="log-out" size={18} color={colors.creamMuted} />
          </Pressable>
        );
      })}
      <Pressable
        onPress={onCancel}
        disabled={busy}
        style={({ pressed }) => [
          styles.pickerCancel,
          { opacity: busy ? 0.5 : pressed ? 0.7 : 1 },
        ]}
      >
        <Text
          style={[
            styles.pickerCancelText,
            { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
          ]}
        >
          Cancel
        </Text>
      </Pressable>
    </View>
  );
}

/**
 * Compact, locale-agnostic relative-time formatter for device rows
 * ("just now", "2h ago", "yesterday", "Mar 4"). Kept inline because
 * it's only used in two places and pulling in a date lib for this
 * would be overkill.
 */
function formatRelativeDate(iso: string): string {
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

interface ModeTabProps {
  label: string;
  active: boolean;
  onPress: () => void;
  colors: ReturnType<typeof useColors>;
}

function ModeTab({ label, active, onPress, colors }: ModeTabProps) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        styles.tab,
        {
          backgroundColor: active ? colors.gold : "rgba(255,255,255,0.025)",
          borderColor: active
            ? colors.gold
            : "rgba(212,176,113,0.28)",
          opacity: pressed ? 0.85 : 1,
        },
      ]}
    >
      <Text
        style={[
          styles.tabText,
          {
            color: active ? colors.deepNavy : colors.creamMuted,
            fontFamily: "Inter_600SemiBold",
          },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "transparent" },
  scroll: { padding: 24, paddingBottom: 60 },
  backRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginBottom: 16,
  },
  backText: { fontSize: 14 },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 2,
    textTransform: "uppercase",
    marginBottom: 12,
  },
  title: { fontSize: 28, lineHeight: 34, letterSpacing: -0.3, marginBottom: 12 },
  subtitle: { fontSize: 15, lineHeight: 22, marginBottom: 24 },
  subtitleHint: { fontSize: 12, lineHeight: 18, marginBottom: 24, opacity: 0.75 },
  tabsRow: { flexDirection: "row", gap: 12, marginBottom: 24 },
  tab: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
  },
  tabText: { fontSize: 14 },
  formGroup: { marginBottom: 16 },
  label: { fontSize: 12, letterSpacing: 1.2, marginBottom: 8 },
  input: {
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: 16,
    fontSize: 16,
    borderWidth: 1,
  },
  forgotRow: {
    alignSelf: "flex-start",
    paddingVertical: 4,
    marginTop: -4,
    marginBottom: 12,
  },
  forgotText: { fontSize: 13, letterSpacing: 0.2 },
  error: { fontSize: 14, marginBottom: 12 },
  cta: {
    paddingVertical: 16,
    borderRadius: 14,
    alignItems: "center",
    marginTop: 12,
  },
  ctaText: { fontSize: 16, letterSpacing: 0.2 },
  pickerContainer: { gap: 10, marginTop: 4 },
  pickerHeading: { fontSize: 18, lineHeight: 24, marginBottom: 4 },
  pickerSubtitle: { fontSize: 14, lineHeight: 20, marginBottom: 8 },
  pickerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderRadius: 12,
    borderWidth: 1,
  },
  pickerRowLabel: { fontSize: 15 },
  pickerRowMeta: { fontSize: 12, marginTop: 2 },
  pickerCancel: { alignSelf: "center", paddingVertical: 12, marginTop: 4 },
  pickerCancelText: { fontSize: 14 },
});
