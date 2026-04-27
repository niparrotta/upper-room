import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import React, { useEffect, useState } from "react";
import {
  Alert,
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

import { usePlaylists } from "@/context/PlaylistsContext";
import { useColors } from "@/hooks/useColors";

type Props = {
  visible: boolean;
  playlistId: string | null;
  onClose: () => void;
};

/**
 * PlaylistCardMenu
 * ────────────────
 * Bottom sheet opened from the "Edit" button on a My Playlists card on
 * the Library tab. Lets the user rename or delete a user playlist
 * without leaving the Library — Spotify-style quick management.
 */
export function PlaylistCardMenu({ visible, playlistId, onClose }: Props) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { playlists, renamePlaylist, deletePlaylist } = usePlaylists();

  const playlist = playlistId
    ? playlists.find((p) => p.id === playlistId) ?? null
    : null;

  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState("");

  useEffect(() => {
    if (visible) {
      setRenaming(false);
      setName(playlist?.name ?? "");
    }
  }, [visible, playlist?.id, playlist?.name]);

  const handleClose = () => {
    setRenaming(false);
    onClose();
  };

  const handleStartRename = () => {
    Haptics.selectionAsync();
    setName(playlist?.name ?? "");
    setRenaming(true);
  };

  const handleSubmitRename = async () => {
    if (!playlist) return;
    const trimmed = name.trim();
    if (!trimmed || trimmed === playlist.name) {
      handleClose();
      return;
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    await renamePlaylist(playlist.id, trimmed);
    handleClose();
  };

  const handleDelete = () => {
    if (!playlist) return;
    if (Platform.OS === "web") {
      // eslint-disable-next-line no-alert
      if (window.confirm(`Delete "${playlist.name}"?`)) {
        void runDelete();
      }
      return;
    }
    Alert.alert(
      "Delete playlist",
      `"${playlist.name}" will be removed permanently.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => void runDelete(),
        },
      ],
    );
  };

  const runDelete = async () => {
    if (!playlist) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    await deletePlaylist(playlist.id);
    handleClose();
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={handleClose}
    >
      {/* Wrap in KeyboardAvoidingView so the rename TextInput rises
          above the keyboard on iOS. Android resizes the window and
          web ignores the wrapper. */}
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

          {playlist ? (
            <View style={styles.header}>
              <Text
                style={[
                  styles.eyebrow,
                  { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                EDIT PLAYLIST
              </Text>
              <Text
                numberOfLines={1}
                style={[
                  styles.title,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {playlist.name}
              </Text>
            </View>
          ) : null}

          {renaming ? (
            <View
              style={[
                styles.renameWrap,
                {
                  backgroundColor: "rgba(212,175,55,0.10)",
                  borderColor: "rgba(212,175,55,0.45)",
                },
              ]}
            >
              <TextInput
                value={name}
                onChangeText={setName}
                autoFocus
                returnKeyType="done"
                onSubmitEditing={handleSubmitRename}
                maxLength={40}
                placeholder="Playlist name"
                placeholderTextColor={colors.creamMuted}
                style={[
                  styles.input,
                  {
                    color: colors.cream,
                    borderColor: colors.border,
                    backgroundColor: "rgba(255,255,255,0.04)",
                    fontFamily: "Inter_500Medium",
                  },
                ]}
              />
              <View style={styles.renameActions}>
                <Pressable
                  onPress={() => setRenaming(false)}
                  style={({ pressed }) => [
                    styles.cancelBtn,
                    {
                      borderColor: colors.border,
                      opacity: pressed ? 0.7 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.cancelText,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_500Medium",
                      },
                    ]}
                  >
                    Cancel
                  </Text>
                </Pressable>
                <Pressable
                  onPress={handleSubmitRename}
                  disabled={!name.trim()}
                  style={({ pressed }) => [
                    styles.saveBtn,
                    {
                      backgroundColor: colors.gold,
                      opacity: !name.trim() ? 0.5 : pressed ? 0.85 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.saveText,
                      {
                        color: colors.deepNavy,
                        fontFamily: "Inter_600SemiBold",
                      },
                    ]}
                  >
                    Save
                  </Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <>
              <ActionRow
                icon="edit-2"
                label="Rename playlist"
                onPress={handleStartRename}
                colors={colors}
              />
              <ActionRow
                icon="trash-2"
                label="Delete playlist"
                onPress={handleDelete}
                colors={colors}
                destructive
              />
            </>
          )}
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function ActionRow({
  icon,
  label,
  onPress,
  destructive,
  colors,
}: {
  icon: keyof typeof Feather.glyphMap;
  label: string;
  onPress: () => void;
  destructive?: boolean;
  colors: ReturnType<typeof useColors>;
}) {
  const tint = destructive ? colors.destructive : colors.cream;
  const iconBg = destructive
    ? "rgba(192,57,43,0.14)"
    : "rgba(212,175,55,0.14)";
  const iconBorder = destructive
    ? "rgba(192,57,43,0.30)"
    : "rgba(212,175,55,0.30)";
  const iconColor = destructive ? colors.destructive : colors.gold;

  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        styles.actionRow,
        {
          backgroundColor: pressed
            ? "rgba(212,175,55,0.10)"
            : "rgba(255,255,255,0.025)",
          borderColor: colors.border,
        },
      ]}
    >
      <View
        style={[
          styles.actionIcon,
          { backgroundColor: iconBg, borderColor: iconBorder },
        ]}
      >
        <Feather name={icon} size={16} color={iconColor} />
      </View>
      <Text
        style={[
          styles.actionLabel,
          { color: tint, fontFamily: "Inter_500Medium" },
        ]}
      >
        {label}
      </Text>
    </Pressable>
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
  renameWrap: {
    borderRadius: 14,
    borderWidth: 1,
    paddingVertical: 12,
    paddingHorizontal: 12,
    gap: 10,
  },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
  },
  renameActions: {
    flexDirection: "row",
    gap: 8,
    justifyContent: "flex-end",
  },
  cancelBtn: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
  },
  cancelText: { fontSize: 13 },
  saveBtn: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 10,
  },
  saveText: { fontSize: 13, letterSpacing: 0.2 },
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
});
