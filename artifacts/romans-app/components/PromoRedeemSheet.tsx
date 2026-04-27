/**
 * PromoRedeemSheet (Task #304)
 * ────────────────────────────
 * Bottom-sheet modal that asks the signed-in user for a promo code,
 * normalises it to uppercase, posts it to `/api/promo-codes/redeem`,
 * and renders inline error / success states for each documented
 * failure case.
 *
 * On success: refreshes the auth user (so the server-stamped `tier`
 * flips to `premium`), shows a one-line celebratory confirmation, and
 * fires the optional `onRedeemed` callback so callers can dismiss the
 * paywall they were attached to.
 *
 * Design language matches `UpgradePromptSheet` so the prompt feels
 * native to the app.
 */

import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useAuth } from "@/context/AuthContext";
import { useColors } from "@/hooks/useColors";
import {
  apiRedeemPromoCode,
  isApiHttpError,
  type PromoRedeemResult,
} from "@/services/api";

type Props = {
  visible: boolean;
  /**
   * Called when the user dismisses the sheet (cancel / backdrop /
   * after a successful redemption confirmation). Callers should
   * unmount or hide the sheet here.
   */
  onClose: () => void;
  /**
   * Fired immediately after a successful redemption + auth refresh.
   * Lets a paywall caller dismiss itself so the user doesn't have to
   * tap "Done" twice. Optional: profile callers don't need it.
   */
  onRedeemed?: (result: PromoRedeemResult) => void;
};

export function PromoRedeemSheet({ visible, onClose, onRedeemed }: Props) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { token, refresh } = useAuth();

  const [code, setCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<PromoRedeemResult | null>(null);

  // Reset every time the sheet is opened so a previous error doesn't
  // greet the next visitor.
  useEffect(() => {
    if (visible) {
      setCode("");
      setError(null);
      setSuccess(null);
      setSubmitting(false);
    }
  }, [visible]);

  const handleSubmit = async () => {
    if (!token) {
      setError("Sign in first, then try your code.");
      return;
    }
    const trimmed = code.trim().toUpperCase();
    if (!trimmed) {
      setError("Enter your promo code.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const result = await apiRedeemPromoCode(token, trimmed);
      try {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      } catch {}
      // Refresh the auth/user so the rest of the app sees premium
      // immediately. Errors here don't block the success message —
      // the next /me round-trip will pick the new tier up.
      try {
        await refresh();
      } catch {}
      setSuccess(result);
      onRedeemed?.(result);
    } catch (err) {
      // Map the documented server codes to friendly inline messages.
      // Fallback to the generic message for anything we don't model.
      let msg = err instanceof Error ? err.message : "Could not redeem code.";
      if (isApiHttpError(err)) {
        switch (err.code) {
          case "code_not_found":
            msg = "We couldn't find that code. Double-check the spelling.";
            break;
          case "code_revoked":
            msg = "This code is no longer active.";
            break;
          case "code_fully_redeemed":
            msg = "This code has already been fully redeemed.";
            break;
          case "already_redeemed":
            msg = "You've already redeemed this code.";
            break;
          case "already_premium":
            msg = "You already have Premium from a promo code.";
            break;
          case "unauthorized":
            msg = "Sign in again, then try your code.";
            break;
        }
      }
      try {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      } catch {}
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleClose = () => {
    if (submitting) return;
    onClose();
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={handleClose}
    >
      {/* KeyboardAvoidingView wraps the backdrop+sheet so the bottom
          sheet rises above the keyboard on iOS (where soft-input
          resize doesn't apply to overlays) and stays anchored on
          Android. `pointerEvents="box-none"` keeps the backdrop
          tap-to-dismiss working through the wrapper. */}
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={styles.kavRoot}
        pointerEvents="box-none"
      >
        <Pressable style={styles.backdrop} onPress={handleClose}>
          <Pressable
            onPress={() => {}}
            style={[
              styles.sheet,
              {
                backgroundColor: colors.midNavy,
                borderColor: "rgba(212,175,55,0.40)",
                paddingBottom: Platform.OS === "web" ? 24 : insets.bottom + 16,
              },
            ]}
          >
          <View style={styles.handleWrap}>
            <View
              style={[styles.handle, { backgroundColor: colors.creamMuted }]}
            />
          </View>

          <View
            style={[
              styles.iconBadge,
              {
                backgroundColor: "rgba(212,175,55,0.18)",
                borderColor: "rgba(212,175,55,0.55)",
              },
            ]}
          >
            <Feather
              name={success ? "check" : "gift"}
              size={18}
              color={colors.gold}
            />
          </View>

          <Text
            style={[
              styles.eyebrow,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            PROMO CODE
          </Text>

          {success ? (
            <>
              <Text
                style={[
                  styles.title,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                You're in! Premium unlocked.
              </Text>
              <Text
                style={[
                  styles.body,
                  { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
                ]}
              >
                {success.durationKind === "lifetime"
                  ? "Enjoy lifetime access — every meditation is yours."
                  : `Your code unlocks Premium for ${success.durationLabel}. Enjoy every meditation.`}
              </Text>
              <Pressable
                onPress={onClose}
                accessibilityRole="button"
                accessibilityLabel="Done"
                style={({ pressed }) => [
                  styles.cta,
                  { backgroundColor: colors.gold, opacity: pressed ? 0.85 : 1 },
                ]}
              >
                <Feather name="check" size={16} color={colors.deepNavy} />
                <Text
                  style={[
                    styles.ctaText,
                    { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  Done
                </Text>
              </Pressable>
            </>
          ) : (
            <>
              <Text
                style={[
                  styles.title,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Have a promo code?
              </Text>
              <Text
                style={[
                  styles.body,
                  { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
                ]}
              >
                Enter the code your friend or pastor shared to unlock Premium.
              </Text>

              <TextInput
                value={code}
                onChangeText={(v) => {
                  setCode(v.toUpperCase());
                  if (error) setError(null);
                }}
                placeholder="ABCD1234"
                placeholderTextColor={colors.mutedForeground}
                autoCapitalize="characters"
                autoCorrect={false}
                editable={!submitting}
                onSubmitEditing={handleSubmit}
                returnKeyType="go"
                accessibilityLabel="Promo code"
                style={[
                  styles.input,
                  {
                    color: colors.cream,
                    backgroundColor: "rgba(255,255,255,0.04)",
                    borderColor: error
                      ? colors.destructive
                      : "rgba(212,175,55,0.40)",
                    fontFamily: "Inter_600SemiBold",
                  },
                ]}
              />

              {error ? (
                <Text
                  style={[
                    styles.error,
                    {
                      color: colors.destructive,
                      fontFamily: "Inter_500Medium",
                    },
                  ]}
                >
                  {error}
                </Text>
              ) : null}

              <Pressable
                onPress={handleSubmit}
                disabled={submitting}
                accessibilityRole="button"
                accessibilityLabel="Redeem promo code"
                style={({ pressed }) => [
                  styles.cta,
                  {
                    backgroundColor: colors.gold,
                    opacity: submitting ? 0.7 : pressed ? 0.85 : 1,
                  },
                ]}
              >
                {submitting ? (
                  <ActivityIndicator size="small" color={colors.deepNavy} />
                ) : (
                  <Feather name="gift" size={16} color={colors.deepNavy} />
                )}
                <Text
                  style={[
                    styles.ctaText,
                    { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  {submitting ? "Redeeming…" : "Redeem"}
                </Text>
              </Pressable>

              <Pressable
                onPress={handleClose}
                disabled={submitting}
                accessibilityRole="button"
                accessibilityLabel="Cancel"
                hitSlop={6}
                style={({ pressed }) => [
                  styles.dismiss,
                  { opacity: pressed ? 0.6 : 1 },
                ]}
              >
                <Text
                  style={[
                    styles.dismissText,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_500Medium",
                    },
                  ]}
                >
                  Cancel
                </Text>
              </Pressable>
            </>
          )}
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  kavRoot: {
    flex: 1,
  },
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.55)",
    justifyContent: "flex-end",
  },
  sheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    paddingHorizontal: 22,
    paddingTop: 8,
    gap: 10,
  },
  handleWrap: {
    alignItems: "center",
    paddingVertical: 8,
  },
  handle: {
    width: 38,
    height: 4,
    borderRadius: 2,
    opacity: 0.4,
  },
  iconBadge: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 1.6,
    textTransform: "uppercase",
  },
  title: {
    fontSize: 22,
    lineHeight: 28,
    letterSpacing: -0.3,
  },
  body: {
    fontSize: 14,
    lineHeight: 20,
    marginTop: 2,
    marginBottom: 8,
  },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    letterSpacing: 2,
    textAlign: "center",
  },
  error: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: -2,
  },
  cta: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 14,
    borderRadius: 14,
    marginTop: 8,
  },
  ctaText: {
    fontSize: 15,
    letterSpacing: 0.2,
  },
  dismiss: {
    alignSelf: "center",
    paddingVertical: 10,
    paddingHorizontal: 16,
    marginTop: 2,
  },
  dismissText: {
    fontSize: 13,
    letterSpacing: 0.2,
  },
});
