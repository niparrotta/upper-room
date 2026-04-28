/**
 * In-app Contact Support form (Task #409).
 * ──────────────────────────────────────────
 *
 * Replaces the old "open the user's mail app" flow with a real
 * server-backed intake. Reachable from both Profile and About via
 * `/contact-support`.
 *
 * Behaviour:
 *   - Pre-fills the name + reply email from the signed-in user (still
 *     editable so the user can route the response to a different
 *     inbox if they want).
 *   - Validates inputs inline: name and message can't be empty, email
 *     must look like a real email.
 *   - On submit, posts to /api/support, shows a calm confirmation
 *     state, and clears the form so a follow-up message is one tap
 *     away.
 *   - On failure, surfaces the error inline with a Retry button — no
 *     mid-flow alert dialog, no half-submitted state.
 *   - The owner's personal email address is intentionally NOT shown
 *     anywhere on this screen — the whole point of the redesign is
 *     to keep that off the client.
 *
 * Visual style mirrors the Reset Password screen so the two
 * "form-on-a-card" surfaces feel consistent (same card chrome,
 * gold-on-navy palette, KeyboardAware scroll for the message
 * field).
 */

import { Feather } from "@expo/vector-icons";
import Constants from "expo-constants";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import React, { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Image,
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
import { useColors } from "@/hooks/useColors";
import { apiSubmitSupport, isApiHttpError } from "@/services/api";

// Conservative ceiling that mirrors the server's zod cap; the field
// renders a "X / MAX" counter once the user is within striking
// distance of it.
const MAX_MESSAGE_LENGTH = 4_000;

// Same email shape used by the auth screens — kept local so this file
// has no dependency on auth's internal validators.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function getPlatformLabel(): string {
  if (Platform.OS === "ios") return "iOS";
  if (Platform.OS === "android") return "Android";
  if (Platform.OS === "web") return "Web";
  return Platform.OS;
}

function getAppVersion(): string {
  // `expoConfig.version` matches `app.json` → `expo.version`. Falls
  // back through the legacy `manifest.version` and finally a literal
  // empty string so the server stores "" rather than "undefined".
  const fromExpoConfig = Constants.expoConfig?.version;
  if (fromExpoConfig) return fromExpoConfig;
  const legacy = (Constants as { manifest?: { version?: string } }).manifest
    ?.version;
  if (legacy) return legacy;
  return "";
}

export default function ContactSupportScreen() {
  const colors = useColors();
  const router = useRouter();
  const { user, token } = useAuth();

  // Pre-fill from the signed-in user when possible. Both fields stay
  // editable — someone reporting a problem with their account might
  // legitimately want a reply to come to a different mailbox (their
  // primary email, a parent's email, a support distribution list).
  const initialName = user?.name?.trim() ?? "";
  const initialEmail = user?.email ?? "";

  const [name, setName] = useState(initialName);
  const [email, setEmail] = useState(initialEmail);
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  // Inline per-field errors only surface AFTER the user attempts to
  // submit — pre-validating empty fields the moment they open the
  // screen would feel hostile.
  const [nameError, setNameError] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [messageError, setMessageError] = useState<string | null>(null);
  // Server / network failure that's worth retrying. Cleared on the
  // next submit attempt so the Retry button lives next to the
  // up-to-date message.
  const [submitError, setSubmitError] = useState<string | null>(null);

  // When the auth state is still loading on first render, the user may
  // appear as null — re-sync the prefills once they hydrate so a
  // signed-in user lands with their name/email already filled in.
  // Only do this while the form is still pristine; never clobber what
  // the user has typed.
  useEffect(() => {
    if (submitted) return;
    if (!user) return;
    setName((curr) => (curr.length === 0 ? (user.name?.trim() ?? "") : curr));
    setEmail((curr) => (curr.length === 0 ? user.email : curr));
    // We deliberately don't include `submitted` in the dep array — the
    // hook only needs to react to user identity changes, not to the
    // post-submit reset.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  const messageRemaining = MAX_MESSAGE_LENGTH - message.length;
  const showCounter = messageRemaining < 200;
  const counterColor =
    messageRemaining < 0 ? colors.destructive : colors.creamMuted;

  const validate = (): boolean => {
    let ok = true;
    const trimmedName = name.trim();
    const trimmedEmail = email.trim();
    const trimmedMessage = message.trim();

    if (trimmedName.length === 0) {
      setNameError("Please tell us your name.");
      ok = false;
    } else {
      setNameError(null);
    }
    if (trimmedEmail.length === 0) {
      setEmailError("We need an email so we can reply.");
      ok = false;
    } else if (!EMAIL_RE.test(trimmedEmail)) {
      setEmailError("Enter a valid email.");
      ok = false;
    } else {
      setEmailError(null);
    }
    if (trimmedMessage.length === 0) {
      setMessageError("Please tell us what's going on.");
      ok = false;
    } else if (trimmedMessage.length > MAX_MESSAGE_LENGTH) {
      setMessageError(
        `Message is too long — please keep it under ${MAX_MESSAGE_LENGTH.toLocaleString()} characters.`,
      );
      ok = false;
    } else {
      setMessageError(null);
    }
    return ok;
  };

  const handleSubmit = async () => {
    if (submitting) return;
    setSubmitError(null);
    if (!validate()) return;
    setSubmitting(true);
    try {
      await apiSubmitSupport(
        {
          name: name.trim(),
          email: email.trim(),
          message: message.trim(),
          appVersion: getAppVersion(),
          platform: getPlatformLabel(),
        },
        token ?? null,
      );
      setSubmitted(true);
      setMessage("");
    } catch (err) {
      // Server's standard `{ error, message }` body is unwrapped by
      // apiSubmitSupport into an Error / ApiHttpError. Validation
      // errors from the server map to the message field in practice,
      // but they should be rare given the client-side validate() pass.
      let msg = "Something went wrong. Please try again.";
      if (isApiHttpError(err)) {
        msg = err.message;
      } else if (err instanceof Error) {
        msg = err.message;
      }
      setSubmitError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSendAnother = () => {
    setSubmitted(false);
    setSubmitError(null);
    setMessageError(null);
  };

  const close = () => router.back();

  // Pre-computed whether the form has any visible content — used to
  // disable the submit button while the user hasn't typed anything
  // yet and to keep the post-submit "send another" state obvious.
  const hasContent = useMemo(() => {
    return (
      name.trim().length > 0 ||
      email.trim().length > 0 ||
      message.trim().length > 0
    );
  }, [name, email, message]);

  return (
    <View style={styles.host}>
      <Image
        source={require("@/assets/images/meditation_bg.png")}
        style={StyleSheet.absoluteFillObject}
        resizeMode="cover"
      />
      <LinearGradient
        colors={["rgba(11,17,32,0.55)", "rgba(11,17,32,0.92)"]}
        style={StyleSheet.absoluteFillObject}
      />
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
              Contact Support
            </Text>
            <Text
              style={[
                styles.headerSubtitle,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              We read every message
            </Text>
          </View>
          <View style={styles.headerBtn} />
        </View>

        <KeyboardAwareScrollViewCompat
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
        >
          {submitted ? (
            <View
              style={[
                styles.card,
                {
                  backgroundColor: "rgba(255,255,255,0.04)",
                  borderColor: "rgba(212,175,55,0.40)",
                },
              ]}
            >
              <View
                style={[
                  styles.successIcon,
                  {
                    backgroundColor: "rgba(212,175,55,0.16)",
                    borderColor: colors.gold,
                  },
                ]}
              >
                <Feather name="check" size={22} color={colors.gold} />
              </View>
              <Text
                style={[
                  styles.successTitle,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Thanks — we'll get back to you soon
              </Text>
              <Text
                style={[
                  styles.successBody,
                  { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
                ]}
              >
                Your message has been delivered. We typically reply within a
                couple of days at the email you provided.
              </Text>
              <Pressable
                onPress={handleSendAnother}
                accessibilityRole="button"
                accessibilityLabel="Send another message"
                style={({ pressed }) => [
                  styles.cta,
                  {
                    backgroundColor: "rgba(212,175,55,0.16)",
                    borderColor: colors.gold,
                    opacity: pressed ? 0.85 : 1,
                  },
                ]}
              >
                <Feather name="edit-3" size={16} color={colors.gold} />
                <Text
                  style={[
                    styles.ctaText,
                    { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  Send another message
                </Text>
              </Pressable>
              <Pressable
                onPress={close}
                accessibilityRole="button"
                accessibilityLabel="Done"
                style={({ pressed }) => [
                  styles.secondaryCta,
                  { opacity: pressed ? 0.6 : 1 },
                ]}
              >
                <Text
                  style={[
                    styles.secondaryCtaText,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_500Medium",
                    },
                  ]}
                >
                  Done
                </Text>
              </Pressable>
            </View>
          ) : (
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
                  styles.cardTitle,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Tell us what's going on
              </Text>
              <Text
                style={[
                  styles.cardBody,
                  { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
                ]}
              >
                Questions, feedback, bugs — anything at all. We'll reply at
                the email you leave below.
              </Text>

              <Text
                style={[
                  styles.fieldLabel,
                  { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
                ]}
              >
                Your name
              </Text>
              <TextInput
                value={name}
                onChangeText={(v) => {
                  setName(v);
                  if (nameError) setNameError(null);
                }}
                placeholder="What should we call you?"
                placeholderTextColor={colors.mutedForeground}
                editable={!submitting}
                autoCapitalize="words"
                autoCorrect={false}
                maxLength={120}
                style={[
                  styles.input,
                  {
                    color: colors.cream,
                    backgroundColor: "rgba(255,255,255,0.04)",
                    borderColor: nameError
                      ? colors.destructive
                      : "rgba(212,175,55,0.30)",
                    fontFamily: "Inter_500Medium",
                  },
                ]}
              />
              {nameError ? (
                <Text
                  style={[
                    styles.errorText,
                    { color: colors.destructive, fontFamily: "Inter_500Medium" },
                  ]}
                >
                  {nameError}
                </Text>
              ) : null}

              <Text
                style={[
                  styles.fieldLabel,
                  { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
                ]}
              >
                Reply email
              </Text>
              <TextInput
                value={email}
                onChangeText={(v) => {
                  setEmail(v);
                  if (emailError) setEmailError(null);
                }}
                placeholder="you@example.com"
                placeholderTextColor={colors.mutedForeground}
                editable={!submitting}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
                maxLength={254}
                style={[
                  styles.input,
                  {
                    color: colors.cream,
                    backgroundColor: "rgba(255,255,255,0.04)",
                    borderColor: emailError
                      ? colors.destructive
                      : "rgba(212,175,55,0.30)",
                    fontFamily: "Inter_500Medium",
                  },
                ]}
              />
              {emailError ? (
                <Text
                  style={[
                    styles.errorText,
                    { color: colors.destructive, fontFamily: "Inter_500Medium" },
                  ]}
                >
                  {emailError}
                </Text>
              ) : null}

              <Text
                style={[
                  styles.fieldLabel,
                  { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
                ]}
              >
                Your message
              </Text>
              <TextInput
                value={message}
                onChangeText={(v) => {
                  setMessage(v);
                  if (messageError) setMessageError(null);
                }}
                placeholder="What would you like us to know?"
                placeholderTextColor={colors.mutedForeground}
                editable={!submitting}
                multiline
                textAlignVertical="top"
                maxLength={MAX_MESSAGE_LENGTH}
                style={[
                  styles.input,
                  styles.messageInput,
                  {
                    color: colors.cream,
                    backgroundColor: "rgba(255,255,255,0.04)",
                    borderColor: messageError
                      ? colors.destructive
                      : "rgba(212,175,55,0.30)",
                    fontFamily: "Inter_400Regular",
                  },
                ]}
              />
              {showCounter ? (
                <Text
                  style={[
                    styles.counter,
                    { color: counterColor, fontFamily: "Inter_500Medium" },
                  ]}
                >
                  {messageRemaining.toLocaleString()} characters left
                </Text>
              ) : null}
              {messageError ? (
                <Text
                  style={[
                    styles.errorText,
                    { color: colors.destructive, fontFamily: "Inter_500Medium" },
                  ]}
                >
                  {messageError}
                </Text>
              ) : null}

              {submitError ? (
                <View
                  style={[
                    styles.errorBox,
                    {
                      borderColor: colors.destructive,
                      backgroundColor: "rgba(220,80,80,0.12)",
                    },
                  ]}
                >
                  <Feather
                    name="alert-circle"
                    size={14}
                    color={colors.destructive}
                  />
                  <Text
                    style={[
                      styles.errorBoxText,
                      { color: colors.cream, fontFamily: "Inter_500Medium" },
                    ]}
                  >
                    {submitError}
                  </Text>
                </View>
              ) : null}

              <Pressable
                onPress={handleSubmit}
                disabled={submitting || !hasContent}
                accessibilityRole="button"
                accessibilityLabel={
                  submitError ? "Retry sending message" : "Send message"
                }
                style={({ pressed }) => [
                  styles.cta,
                  {
                    backgroundColor: "rgba(212,175,55,0.18)",
                    borderColor: colors.gold,
                    opacity:
                      submitting || !hasContent
                        ? 0.5
                        : pressed
                          ? 0.85
                          : 1,
                    marginTop: 16,
                  },
                ]}
              >
                {submitting ? (
                  <ActivityIndicator size="small" color={colors.gold} />
                ) : (
                  <Feather
                    name={submitError ? "refresh-cw" : "send"}
                    size={16}
                    color={colors.gold}
                  />
                )}
                <Text
                  style={[
                    styles.ctaText,
                    { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  {submitting
                    ? "Sending…"
                    : submitError
                      ? "Try again"
                      : "Send message"}
                </Text>
              </Pressable>
            </View>
          )}
        </KeyboardAwareScrollViewCompat>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  host: { flex: 1, backgroundColor: "#0B1120" },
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
    borderRadius: 18,
    borderWidth: 1,
    padding: 18,
    gap: 6,
  },
  cardTitle: { fontSize: 19, lineHeight: 25 },
  cardBody: { fontSize: 14, lineHeight: 20, marginBottom: 4 },
  fieldLabel: {
    fontSize: 12,
    letterSpacing: 0.4,
    textTransform: "uppercase",
    marginTop: 12,
    marginBottom: 6,
  },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
  },
  messageInput: {
    minHeight: 140,
    paddingTop: 12,
  },
  counter: { fontSize: 11, marginTop: 6, alignSelf: "flex-end" },
  errorText: { fontSize: 13, lineHeight: 18, marginTop: 6 },
  errorBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    padding: 10,
    borderRadius: 12,
    borderWidth: 1,
    marginTop: 12,
  },
  errorBoxText: { fontSize: 13, lineHeight: 18, flex: 1 },
  cta: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 14,
    borderRadius: 14,
    borderWidth: 1,
  },
  ctaText: { fontSize: 15, letterSpacing: 0.2 },
  secondaryCta: {
    paddingVertical: 12,
    alignItems: "center",
    marginTop: 4,
  },
  secondaryCtaText: { fontSize: 14, letterSpacing: 0.2 },
  successIcon: {
    width: 56,
    height: 56,
    borderRadius: 28,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "center",
    marginBottom: 6,
  },
  successTitle: {
    fontSize: 19,
    lineHeight: 25,
    textAlign: "center",
    marginTop: 6,
  },
  successBody: {
    fontSize: 14,
    lineHeight: 20,
    textAlign: "center",
    marginTop: 4,
    marginBottom: 12,
  },
});
