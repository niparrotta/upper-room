/**
 * Forgot-password request screen (Task #292).
 *
 * Reached from the "Forgot password?" link on the sign-in tab of
 * `app/upgrade/auth.tsx`. Collects the user's email, calls
 * `/api/auth/forgot-password`, and shows the deliberately neutral
 * confirmation message — the server replies 200 regardless of
 * whether the email is registered, so we never imply one way or the
 * other in the UI.
 */

import { Feather } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import React, { useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { KeyboardAwareScrollViewCompat } from "@/components/KeyboardAwareScrollViewCompat";
import { useColors } from "@/hooks/useColors";
import { apiForgotPassword } from "@/services/api";

export default function ForgotPasswordScreen() {
  const colors = useColors();
  const router = useRouter();

  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);

  const submit = async () => {
    if (busy) return;
    setError(null);
    if (!email.trim()) {
      setError("Please enter the email address you signed up with.");
      return;
    }
    setBusy(true);
    try {
      await apiForgotPassword(email.trim());
      setSubmitted(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Something went wrong";
      setError(msg);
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
          onPress={() => router.back()}
          hitSlop={12}
          style={styles.backRow}
        >
          <Feather name="chevron-left" size={22} color={colors.creamMuted} />
          <Text
            style={[
              styles.backText,
              { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
            ]}
          >
            Back
          </Text>
        </Pressable>

        <Text
          style={[
            styles.title,
            { color: colors.cream, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          {submitted ? "Check your inbox" : "Forgot your password?"}
        </Text>
        <Text
          style={[
            styles.subtitle,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          {submitted
            ? "If an account exists for that email, we've sent a reset link. The link expires in an hour."
            : "Enter the email you signed up with and we'll send you a link to choose a new password."}
        </Text>

        {submitted ? (
          <Pressable
            onPress={() => router.back()}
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
                { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Back to sign in
            </Text>
          </Pressable>
        ) : (
          <>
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
                  Send reset link
                </Text>
              )}
            </Pressable>
          </>
        )}
      </KeyboardAwareScrollViewCompat>
    </SafeAreaView>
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
});
