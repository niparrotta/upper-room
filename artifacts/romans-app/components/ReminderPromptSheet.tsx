/**
 * ReminderPromptSheet
 * ───────────────────
 * Calm, opt-in modal that asks the user whether they'd like a gentle
 * daily reminder to come back and meditate. Shown at most once — the
 * caller is responsible for tracking the "shown" flag in
 * AsyncStorage (via `markReminderPromptShown`) once this resolves.
 *
 * Visual style intentionally mirrors `AddToPlaylistSheet`'s slide-up
 * sheet (same backdrop, handle bar, eyebrow + title typography) so it
 * blends with the rest of the app's modal language. No iconography or
 * exclamation points — the copy is the centerpiece.
 *
 * The component is presentational only. It does not call into the
 * notifications service; it just emits `onEnable` / `onLater` so the
 * Profile screen / first-listen hook can decide what to do next
 * (request OS permission, schedule, persist toggle, etc.).
 */

import React from "react";
import {
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useColors } from "@/hooks/useColors";
import { PROMPT_COPY } from "@/services/notificationsCopy";

type Props = {
  visible: boolean;
  onEnable: () => void;
  onLater: () => void;
};

export function ReminderPromptSheet({ visible, onEnable, onLater }: Props) {
  const colors = useColors();
  const insets = useSafeAreaInsets();

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onLater}
    >
      <Pressable style={styles.backdrop} onPress={onLater}>
        <Pressable
          onPress={() => {}}
          style={[
            styles.sheet,
            {
              backgroundColor: colors.midNavy,
              borderColor: "rgba(212,175,55,0.28)",
              paddingBottom: Platform.OS === "web" ? 24 : insets.bottom + 16,
            },
          ]}
        >
          <View style={styles.handleWrap}>
            <View
              style={[styles.handle, { backgroundColor: colors.creamMuted }]}
            />
          </View>

          <Text
            style={[
              styles.eyebrow,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            DAILY REMINDERS
          </Text>

          <Text
            style={[
              styles.title,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            {PROMPT_COPY.title}
          </Text>

          <Text
            style={[
              styles.body,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            {PROMPT_COPY.body}
          </Text>

          <Pressable
            onPress={onEnable}
            accessibilityRole="button"
            accessibilityLabel={PROMPT_COPY.enable}
            style={({ pressed }) => [
              styles.btnPrimary,
              {
                backgroundColor: colors.gold,
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Text
              style={[
                styles.btnPrimaryText,
                { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              {PROMPT_COPY.enable}
            </Text>
          </Pressable>

          <Pressable
            onPress={onLater}
            accessibilityRole="button"
            accessibilityLabel={PROMPT_COPY.later}
            style={({ pressed }) => [
              styles.btnSecondary,
              {
                borderColor: "rgba(212,175,55,0.40)",
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Text
              style={[
                styles.btnSecondaryText,
                { color: colors.cream, fontFamily: "Inter_500Medium" },
              ]}
            >
              {PROMPT_COPY.later}
            </Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.55)",
    justifyContent: "flex-end",
  },
  sheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderWidth: 1,
    paddingHorizontal: 22,
    paddingTop: 8,
    gap: 14,
  },
  handleWrap: { alignItems: "center", paddingVertical: 6 },
  handle: { width: 40, height: 4, borderRadius: 2, opacity: 0.5 },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 1.6,
    textTransform: "uppercase",
  },
  title: {
    fontSize: 20,
    lineHeight: 26,
    letterSpacing: -0.3,
  },
  body: {
    fontSize: 14,
    lineHeight: 20,
    marginBottom: 6,
  },
  btnPrimary: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 14,
    borderRadius: 12,
  },
  btnPrimaryText: { fontSize: 14, letterSpacing: 0.2 },
  btnSecondary: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 12,
    borderRadius: 10,
    borderWidth: 1,
  },
  btnSecondaryText: { fontSize: 13, letterSpacing: 0.2 },
});
