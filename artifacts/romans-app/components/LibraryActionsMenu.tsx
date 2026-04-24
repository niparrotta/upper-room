import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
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

export type LibraryAction = {
  icon: keyof typeof Feather.glyphMap;
  label: string;
  onPress?: () => void;
  active?: boolean;
  disabled?: boolean;
  badge?: string;
};

type Props = {
  visible: boolean;
  eyebrow?: string;
  title?: string;
  actions: LibraryAction[];
  onClose: () => void;
};

/**
 * LibraryActionsMenu
 * ──────────────────
 * Bottom-sheet style overflow menu used as the secondary surface for
 * Library-level actions. Hosts the relocated Loop All control (global
 * overflow next to Play All / Queue) and the per-mood Loop Mood control
 * (overflow on each mood header).
 *
 * Visually consistent with `MeditationActionsMenu` so users see one
 * pattern across every Library overflow.
 */
export function LibraryActionsMenu({
  visible,
  eyebrow,
  title,
  actions,
  onClose,
}: Props) {
  const colors = useColors();
  const insets = useSafeAreaInsets();

  const handlePress = (action: LibraryAction) => {
    if (action.disabled || !action.onPress) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    action.onPress();
    onClose();
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable
          onPress={() => {}}
          style={[
            styles.sheet,
            {
              backgroundColor: colors.midNavy,
              borderColor: "rgba(212,175,55,0.28)",
              paddingBottom: Platform.OS === "web" ? 16 : insets.bottom + 12,
            },
          ]}
        >
          <View style={styles.handleWrap}>
            <View
              style={[styles.handle, { backgroundColor: colors.creamMuted }]}
            />
          </View>

          {(eyebrow || title) && (
            <View style={styles.header}>
              {eyebrow ? (
                <Text
                  style={[
                    styles.eyebrow,
                    { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  {eyebrow}
                </Text>
              ) : null}
              {title ? (
                <Text
                  numberOfLines={1}
                  style={[
                    styles.title,
                    { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  {title}
                </Text>
              ) : null}
            </View>
          )}

          {actions.map((action) => (
            <Pressable
              key={action.label}
              onPress={() => handlePress(action)}
              disabled={action.disabled}
              style={({ pressed }) => [
                styles.actionRow,
                {
                  backgroundColor: action.active
                    ? "rgba(212,175,55,0.14)"
                    : pressed
                      ? "rgba(212,175,55,0.10)"
                      : "rgba(255,255,255,0.025)",
                  borderColor: action.active
                    ? "rgba(212,175,55,0.55)"
                    : colors.border,
                  opacity: action.disabled ? 0.5 : 1,
                },
              ]}
            >
              <View
                style={[
                  styles.actionIcon,
                  {
                    backgroundColor: action.active
                      ? "rgba(212,175,55,0.28)"
                      : "rgba(212,175,55,0.14)",
                    borderColor: "rgba(212,175,55,0.30)",
                  },
                ]}
              >
                <Feather name={action.icon} size={16} color={colors.gold} />
              </View>
              <Text
                style={[
                  styles.actionLabel,
                  { color: colors.cream, fontFamily: "Inter_500Medium" },
                ]}
              >
                {action.label}
              </Text>
              {action.active ? (
                <View
                  style={[
                    styles.badge,
                    { backgroundColor: "rgba(212,175,55,0.20)" },
                  ]}
                >
                  <Text
                    style={[
                      styles.badgeText,
                      {
                        color: colors.gold,
                        fontFamily: "Inter_600SemiBold",
                      },
                    ]}
                  >
                    On
                  </Text>
                </View>
              ) : action.badge ? (
                <View
                  style={[
                    styles.badge,
                    { backgroundColor: "rgba(255,255,255,0.06)" },
                  ]}
                >
                  <Text
                    style={[
                      styles.badgeText,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_600SemiBold",
                      },
                    ]}
                  >
                    {action.badge}
                  </Text>
                </View>
              ) : null}
            </Pressable>
          ))}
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
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    paddingHorizontal: 18,
    paddingTop: 8,
    gap: 8,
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
  header: {
    paddingHorizontal: 4,
    paddingBottom: 14,
    gap: 4,
  },
  eyebrow: {
    fontSize: 10,
    letterSpacing: 1.6,
    textTransform: "uppercase",
  },
  title: {
    fontSize: 17,
    lineHeight: 23,
    letterSpacing: -0.1,
  },
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderRadius: 14,
    borderWidth: 1,
  },
  actionIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  actionLabel: {
    flex: 1,
    fontSize: 14,
    lineHeight: 18,
  },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 10,
  },
  badgeText: {
    fontSize: 9,
    letterSpacing: 1,
    textTransform: "uppercase",
  },
});
