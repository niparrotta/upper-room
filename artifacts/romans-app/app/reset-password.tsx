/**
 * Reset-password landing screen (Task #292).
 *
 * Target of the deep link delivered in the password-reset email:
 *   romans-app://reset-password?token=<raw>
 *
 * Lives at the root (rather than under /upgrade) so it works whether
 * the user taps the email link from a cold start (no auth) or while
 * already signed in. On a successful reset we drop the returned
 * `{ token, user }` straight into AuthContext via `applySession`,
 * which mirrors what `signIn` does, then route the user to Profile.
 */

import { Feather } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useMemo, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { KeyboardAwareScrollViewCompat } from "@/components/KeyboardAwareScrollViewCompat";
import { useAuth } from "@/context/AuthContext";
import { useColors } from "@/hooks/useColors";
import { apiResetPassword, isApiHttpError } from "@/services/api";

export default function ResetPasswordScreen() {
  const colors = useColors();
  const router = useRouter();
  const params = useLocalSearchParams<{ token?: string | string[] }>();
  const { applySession } = useAuth();

  const token = useMemo(() => {
    const raw = params.token;
    if (Array.isArray(raw)) return raw[0] ?? "";
    return raw ?? "";
  }, [params.token]);

  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // `linkInvalid` is sticky — once the server has told us the link
  // is bad we replace the whole form with the error screen rather
  // than letting the user retry against the same dead token.
  const [linkInvalid, setLinkInvalid] = useState<string | null>(null);

  // Tokens shorter than the server's 32-byte minimum are guaranteed
  // to be tampered/truncated. Render the invalid-link screen up
  // front rather than waiting for a 400.
  const tokenObviouslyBad = !token || token.length < 32;

  const submit = async () => {
    if (busy) return;
    setError(null);
    if (password.length < 6) {
      setError("Password must be at least 6 characters.");
      return;
    }
    if (password !== confirm) {
      setError("Passwords don't match. Please re-enter to confirm.");
      return;
    }
    setBusy(true);
    try {
      const { token: sessionToken, user } = await apiResetPassword(
        token,
        password,
      );
      await applySession(sessionToken, user);
      // Land the user on the Profile tab — same destination as
      // `entry=profile` in the auth screen for consistency.
      router.replace("/(tabs)/profile");
    } catch (err) {
      if (isApiHttpError(err) && err.code === "invalid_token") {
        setLinkInvalid(err.message);
      } else {
        const msg = err instanceof Error ? err.message : "Something went wrong";
        setError(msg);
      }
    } finally {
      setBusy(false);
    }
  };

  const showInvalid = tokenObviouslyBad || linkInvalid != null;

  return (
    <View style={styles.host}>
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
      <SafeAreaView style={styles.safe}>
        <KeyboardAwareScrollViewCompat
          contentContainerStyle={styles.scroll}
          bottomOffset={24}
          keyboardShouldPersistTaps="handled"
        >
          {showInvalid ? (
            <View>
              <View
                style={[
                  styles.iconBubble,
                  {
                    backgroundColor: "rgba(220,80,60,0.10)",
                    borderColor: "rgba(220,80,60,0.40)",
                  },
                ]}
              >
                <Feather
                  name="alert-circle"
                  size={28}
                  color={colors.destructive}
                />
              </View>
              <Text
                style={[
                  styles.title,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                This reset link is no longer valid
              </Text>
              <Text
                style={[
                  styles.subtitle,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_400Regular",
                  },
                ]}
              >
                {linkInvalid ??
                  "The link may have expired, already been used, or been altered. Request a new one to continue."}
              </Text>
              <Pressable
                onPress={() => router.replace("/upgrade/forgot-password")}
                style={({ pressed }) => [
                  styles.cta,
                  {
                    backgroundColor: colors.gold,
                    opacity: pressed ? 0.85 : 1,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.ctaText,
                    {
                      color: colors.deepNavy,
                      fontFamily: "Inter_600SemiBold",
                    },
                  ]}
                >
                  Request a new link
                </Text>
              </Pressable>
              <Pressable
                onPress={() => router.replace("/(tabs)")}
                style={({ pressed }) => [
                  styles.linkRow,
                  { opacity: pressed ? 0.7 : 1 },
                ]}
              >
                <Text
                  style={[
                    styles.linkText,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_500Medium",
                    },
                  ]}
                >
                  Back to home
                </Text>
              </Pressable>
            </View>
          ) : (
            <View>
              <Text
                style={[
                  styles.title,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Choose a new password
              </Text>
              <Text
                style={[
                  styles.subtitle,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_400Regular",
                  },
                ]}
              >
                Enter a new password (at least 6 characters). You'll be
                signed in automatically once it's set.
              </Text>

              <View style={styles.formGroup}>
                <Text
                  style={[
                    styles.label,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_600SemiBold",
                    },
                  ]}
                >
                  New password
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
                      borderColor: "rgba(212,175,55,0.28)",
                      fontFamily: "Inter_500Medium",
                    },
                  ]}
                />
              </View>

              <View style={styles.formGroup}>
                <Text
                  style={[
                    styles.label,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_600SemiBold",
                    },
                  ]}
                >
                  Confirm password
                </Text>
                <TextInput
                  value={confirm}
                  onChangeText={setConfirm}
                  secureTextEntry
                  placeholder="Re-enter new password"
                  placeholderTextColor={colors.mutedForeground}
                  style={[
                    styles.input,
                    {
                      color: colors.cream,
                      backgroundColor: "rgba(255,255,255,0.04)",
                      borderColor: "rgba(212,175,55,0.28)",
                      fontFamily: "Inter_500Medium",
                    },
                  ]}
                />
              </View>

              {error ? (
                <Text
                  style={[
                    styles.error,
                    {
                      color: colors.destructive,
                      fontFamily: "Inter_400Regular",
                    },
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
                      {
                        color: colors.deepNavy,
                        fontFamily: "Inter_600SemiBold",
                      },
                    ]}
                  >
                    Set new password
                  </Text>
                )}
              </Pressable>
            </View>
          )}
        </KeyboardAwareScrollViewCompat>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  host: { flex: 1, backgroundColor: "#0A0E1A" },
  safe: { flex: 1, backgroundColor: "transparent" },
  // Note: previously this was a centered layout (`flexGrow: 1,
  // justifyContent: "center"`), but that fights keyboard-avoidance —
  // when the keyboard rises, the centered content can't scroll into
  // view. Top-aligned content lets the wrapper push the focused field
  // up cleanly on every form factor.
  scroll: { padding: 24, paddingBottom: 60 },
  iconBubble: {
    alignSelf: "flex-start",
    width: 56,
    height: 56,
    borderRadius: 28,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 16,
  },
  title: { fontSize: 28, lineHeight: 34, letterSpacing: -0.3, marginBottom: 12 },
  subtitle: { fontSize: 15, lineHeight: 22, marginBottom: 24 },
  formGroup: { marginBottom: 16 },
  label: { fontSize: 12, letterSpacing: 1.2, marginBottom: 8 },
  input: {
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: 16,
    fontSize: 16,
    borderWidth: 1,
  },
  error: { fontSize: 14, marginBottom: 12 },
  cta: {
    paddingVertical: 16,
    borderRadius: 14,
    alignItems: "center",
    marginTop: 12,
  },
  ctaText: { fontSize: 16, letterSpacing: 0.2 },
  linkRow: { paddingVertical: 16, alignItems: "center" },
  linkText: { fontSize: 14 },
});
