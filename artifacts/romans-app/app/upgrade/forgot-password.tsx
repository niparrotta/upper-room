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
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { KeyboardAwareScrollViewCompat } from "@/components/KeyboardAwareScrollViewCompat";
import { FormField } from "@/components/ui/FormField";
import { GlassCard } from "@/components/ui/GlassCard";
import { GoldButton } from "@/components/ui/GoldButton";
import { useColors } from "@/hooks/useColors";
import { apiForgotPassword } from "@/services/api";

export default function ForgotPasswordScreen() {
  const colors = useColors();
  const router = useRouter();

  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);

  // Both "Back" affordances (the header chevron and the post-submit
  // "Back to sign in" button) route through this so the same safe
  // pattern is applied. When this screen is opened cold (deep link,
  // password-reset email tap) the modal stack is empty, so fall back
  // to the Library tab instead of leaving the user stuck.
  const handleBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/");
  };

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
          onPress={handleBack}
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
          <View style={styles.ctaWrap}>
            <GoldButton label="Back to sign in" onPress={handleBack} />
          </View>
        ) : (
          <GlassCard padded lifted>
            <FormField
              label="Email"
              value={email}
              onChangeText={setEmail}
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="you@example.com"
            />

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

            <GoldButton
              label="Send reset link"
              onPress={submit}
              busy={busy}
              disabled={busy}
              style={{ marginTop: 4 }}
            />
          </GlassCard>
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
  error: { fontSize: 14, marginBottom: 12 },
  ctaWrap: { marginTop: 12 },
});
