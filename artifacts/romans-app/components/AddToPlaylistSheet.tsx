import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import React, { useMemo, useState } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MEDITATIONS } from "@/context/MeditationContext";
import { usePlaylists } from "@/context/PlaylistsContext";
import { useColors } from "@/hooks/useColors";

type Props = {
  visible: boolean;
  meditationId: string | null;
  onClose: () => void;
};

/**
 * AddToPlaylistSheet
 * ──────────────────
 * Opens from any meditation row's "Add to Playlist" affordance. Lists
 * existing user playlists (with a check when the meditation is already
 * inside) and exposes a "New Playlist" inline create flow.
 *
 * Tapping a playlist toggles the meditation in/out — Spotify-style.
 */
export function AddToPlaylistSheet({ visible, meditationId, onClose }: Props) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const {
    playlists,
    createPlaylist,
    addMeditationToPlaylist,
    removeMeditationFromPlaylist,
  } = usePlaylists();

  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");

  const meditation = useMemo(
    () =>
      meditationId
        ? MEDITATIONS.find((m) => m.id === meditationId) ?? null
        : null,
    [meditationId],
  );

  // Reset transient UI state every time the sheet opens for a different
  // meditation (or re-opens) so prior input doesn't leak.
  React.useEffect(() => {
    if (!visible) {
      setCreating(false);
      setNewName("");
    }
  }, [visible]);

  const handleClose = () => {
    setCreating(false);
    setNewName("");
    onClose();
  };

  const handleToggle = async (playlistId: string) => {
    if (!meditationId) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const playlist = playlists.find((p) => p.id === playlistId);
    if (!playlist) return;
    if (playlist.meditationIds.includes(meditationId)) {
      await removeMeditationFromPlaylist(playlistId, meditationId);
    } else {
      await addMeditationToPlaylist(playlistId, meditationId);
    }
  };

  const handleCreate = async () => {
    const name = newName.trim();
    if (!name || !meditationId) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    await createPlaylist(name, [meditationId]);
    handleClose();
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={handleClose}
    >
      {/* Wrap in KeyboardAvoidingView so the inline "Name your playlist"
          input rises above the keyboard on iOS — Android handles soft
          input via window resize, and web ignores the wrapper entirely. */}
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
                paddingBottom: Platform.OS === "web" ? 24 : insets.bottom + 16,
              },
            ]}
          >
          <View style={styles.handleWrap}>
            <View
              style={[styles.handle, { backgroundColor: colors.creamMuted }]}
            />
          </View>

          <View style={styles.headerRow}>
            <View style={styles.headerText}>
              <Text
                style={[
                  styles.eyebrow,
                  { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                ADD TO PLAYLIST
              </Text>
              <Text
                numberOfLines={1}
                style={[
                  styles.title,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {meditation?.title ?? "Meditation"}
              </Text>
            </View>
            <Pressable
              onPress={handleClose}
              hitSlop={10}
              style={({ pressed }) => [
                styles.closeBtn,
                {
                  backgroundColor: "rgba(255,255,255,0.05)",
                  borderColor: colors.border,
                  opacity: pressed ? 0.7 : 1,
                },
              ]}
            >
              <Feather name="x" size={16} color={colors.cream} />
            </Pressable>
          </View>

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {creating ? (
              <View
                style={[
                  styles.createCard,
                  {
                    backgroundColor: "rgba(212,175,55,0.10)",
                    borderColor: "rgba(212,175,55,0.45)",
                  },
                ]}
              >
                <Text
                  style={[
                    styles.createLabel,
                    { color: colors.cream, fontFamily: "Inter_500Medium" },
                  ]}
                >
                  Name your playlist
                </Text>
                <TextInput
                  value={newName}
                  onChangeText={setNewName}
                  placeholder="My playlist"
                  placeholderTextColor={colors.creamMuted}
                  autoFocus
                  returnKeyType="done"
                  onSubmitEditing={handleCreate}
                  maxLength={40}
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
                <View style={styles.createActions}>
                  <Pressable
                    onPress={() => {
                      setCreating(false);
                      setNewName("");
                    }}
                    style={({ pressed }) => [
                      styles.actionBtnSecondary,
                      {
                        borderColor: colors.border,
                        opacity: pressed ? 0.7 : 1,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.actionBtnSecondaryText,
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
                    onPress={handleCreate}
                    disabled={!newName.trim()}
                    style={({ pressed }) => [
                      styles.actionBtnPrimary,
                      {
                        backgroundColor: colors.gold,
                        opacity: !newName.trim() ? 0.5 : pressed ? 0.85 : 1,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.actionBtnPrimaryText,
                        {
                          color: colors.deepNavy,
                          fontFamily: "Inter_600SemiBold",
                        },
                      ]}
                    >
                      Create
                    </Text>
                  </Pressable>
                </View>
              </View>
            ) : (
              <Pressable
                onPress={() => {
                  Haptics.selectionAsync();
                  setCreating(true);
                }}
                style={({ pressed }) => [
                  styles.newRow,
                  {
                    backgroundColor: "rgba(212,175,55,0.08)",
                    borderColor: "rgba(212,175,55,0.45)",
                    opacity: pressed ? 0.85 : 1,
                  },
                ]}
              >
                <View
                  style={[
                    styles.newIcon,
                    {
                      backgroundColor: colors.gold,
                    },
                  ]}
                >
                  <Feather name="plus" size={16} color={colors.deepNavy} />
                </View>
                <Text
                  style={[
                    styles.newLabel,
                    { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  New Playlist
                </Text>
              </Pressable>
            )}

            {playlists.length > 0 && (
              <Text
                style={[
                  styles.sectionLabel,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_600SemiBold",
                  },
                ]}
              >
                YOUR PLAYLISTS
              </Text>
            )}

            {playlists.map((playlist) => {
              const inside =
                meditationId && playlist.meditationIds.includes(meditationId);
              return (
                <Pressable
                  key={playlist.id}
                  onPress={() => handleToggle(playlist.id)}
                  style={({ pressed }) => [
                    styles.row,
                    {
                      backgroundColor: inside
                        ? "rgba(212,175,55,0.10)"
                        : "rgba(255,255,255,0.025)",
                      borderColor: inside
                        ? "rgba(212,175,55,0.45)"
                        : colors.border,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.rowIcon,
                      {
                        backgroundColor: inside
                          ? colors.gold
                          : "rgba(255,255,255,0.04)",
                        borderColor: "rgba(212,175,55,0.30)",
                      },
                    ]}
                  >
                    <Feather
                      name={inside ? "check" : "list"}
                      size={14}
                      color={inside ? colors.deepNavy : colors.creamMuted}
                    />
                  </View>
                  <View style={styles.rowText}>
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.rowTitle,
                        {
                          color: colors.cream,
                          fontFamily: "Inter_500Medium",
                        },
                      ]}
                    >
                      {playlist.name}
                    </Text>
                    <Text
                      style={[
                        styles.rowMeta,
                        {
                          color: colors.creamMuted,
                          fontFamily: "Inter_400Regular",
                        },
                      ]}
                    >
                      {playlist.meditationIds.length}{" "}
                      {playlist.meditationIds.length === 1
                        ? "meditation"
                        : "meditations"}
                    </Text>
                  </View>
                </Pressable>
              );
            })}

            {!creating && playlists.length === 0 && (
              <Text
                style={[
                  styles.emptyHint,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_400Regular",
                  },
                ]}
              >
                You don't have any playlists yet. Tap "New Playlist" above to
                create one.
              </Text>
            )}
          </ScrollView>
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
    paddingHorizontal: 18,
    paddingTop: 8,
    maxHeight: "85%",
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
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 16,
    marginTop: 4,
  },
  headerText: {
    flex: 1,
    gap: 4,
    paddingRight: 12,
  },
  eyebrow: {
    fontSize: 10,
    letterSpacing: 1.6,
    textTransform: "uppercase",
  },
  title: {
    fontSize: 18,
    lineHeight: 24,
    letterSpacing: -0.2,
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  scroll: {
    flexShrink: 1,
  },
  scrollContent: {
    paddingBottom: 8,
    gap: 10,
  },
  newRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 14,
    paddingHorizontal: 12,
    borderRadius: 14,
    borderWidth: 1,
  },
  newIcon: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  newLabel: {
    fontSize: 14,
    flex: 1,
  },
  createCard: {
    paddingVertical: 14,
    paddingHorizontal: 14,
    borderRadius: 14,
    borderWidth: 1,
    gap: 10,
  },
  createLabel: {
    fontSize: 13,
  },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
  },
  createActions: {
    flexDirection: "row",
    gap: 8,
    justifyContent: "flex-end",
  },
  actionBtnSecondary: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
  },
  actionBtnSecondaryText: {
    fontSize: 13,
  },
  actionBtnPrimary: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 10,
  },
  actionBtnPrimaryText: {
    fontSize: 13,
  },
  sectionLabel: {
    fontSize: 10,
    letterSpacing: 1.4,
    textTransform: "uppercase",
    marginTop: 8,
    paddingHorizontal: 4,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderRadius: 14,
    borderWidth: 1,
  },
  rowIcon: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  rowText: {
    flex: 1,
    gap: 2,
  },
  rowTitle: {
    fontSize: 14,
    lineHeight: 18,
  },
  rowMeta: {
    fontSize: 11,
    lineHeight: 14,
  },
  emptyHint: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
    paddingHorizontal: 12,
    paddingVertical: 16,
  },
});
