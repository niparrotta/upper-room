import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import React, { useState } from "react";
import {
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { CUSTOM_PLAYLIST_GRADIENTS } from "@/constants/moods";
import { usePlaylists } from "@/context/PlaylistsContext";
import { useColors } from "@/hooks/useColors";

export default function NewPlaylistScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { playlists, createPlaylist } = usePlaylists();

  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  const topPad = Platform.OS === "web" ? 67 + 16 : insets.top + 16;

  // Preview the gradient the new playlist will land on once created.
  // The Library tile cycles CUSTOM_PLAYLIST_GRADIENTS by index, so the
  // next slot is `playlists.length % len`. Keeps the create surface
  // visually in sync with the eventual tile + detail hero (task-300).
  const previewGradient =
    CUSTOM_PLAYLIST_GRADIENTS[
      playlists.length % CUSTOM_PLAYLIST_GRADIENTS.length
    ];

  const handleBack = () => {
    Haptics.selectionAsync();
    if (router.canGoBack()) router.back();
    else router.replace("/(tabs)");
  };

  const handleCreate = async () => {
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    try {
      const playlist = await createPlaylist(trimmed);
      router.replace(`/playlist/user/${playlist.id}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.deepNavy }]}>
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

      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={[styles.scroll, { paddingTop: topPad }]}
      >
        <View style={styles.headerRow}>
          <Pressable
            onPress={handleBack}
            hitSlop={10}
            style={({ pressed }) => [
              styles.backBtn,
              {
                backgroundColor: "rgba(255,255,255,0.06)",
                borderColor: colors.border,
                opacity: pressed ? 0.7 : 1,
              },
            ]}
          >
            <Feather name="chevron-left" size={20} color={colors.cream} />
          </Pressable>
        </View>

        {/* Hero card — same premium card pattern as the user-playlist
            detail hero (task-300/303): cycled gradient + soft icon chip
            top-left + large low-opacity "list" watermark bottom-right +
            gold uppercase meta line. The name input lives where the
            title goes on the detail hero, so the create surface
            previews the look the new playlist will have. */}
        <View
          style={[
            styles.heroCard,
            { borderColor: "rgba(212,175,55,0.30)" },
          ]}
        >
          <LinearGradient
            colors={previewGradient}
            style={StyleSheet.absoluteFillObject}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
          />
          {/* Watermark — large low-opacity "list" icon in the
              bottom-right. Pointer events disabled so the hero stays
              tap-inert and never blocks the name input. */}
          <View
            pointerEvents="none"
            style={styles.heroWatermark}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
          >
            <Feather name="list" size={120} color={colors.cream} />
          </View>
          {/* Soft icon chip — same recipe as the Library tile's
              user-playlist chip + detail hero, scaled to 40px. */}
          <View style={styles.heroIconChip}>
            <Feather name="list" size={18} color={colors.cream} />
          </View>
          <View style={styles.heroBody}>
            <TextInput
              value={name}
              onChangeText={setName}
              placeholder="Name your playlist"
              placeholderTextColor="rgba(245,234,209,0.55)"
              autoFocus
              returnKeyType="done"
              onSubmitEditing={handleCreate}
              maxLength={40}
              style={[
                styles.nameInput,
                {
                  color: colors.cream,
                  fontFamily: "Inter_600SemiBold",
                },
              ]}
            />
            <Text
              style={[
                styles.heroMeta,
                { color: colors.gold, fontFamily: "Inter_500Medium" },
              ]}
            >
              NEW PLAYLIST
            </Text>
          </View>
        </View>

        <View style={styles.actions}>
          <Pressable
            onPress={handleBack}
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
            onPress={handleCreate}
            disabled={!name.trim() || busy}
            style={({ pressed }) => [
              styles.createBtn,
              {
                backgroundColor: colors.gold,
                opacity: !name.trim() || busy ? 0.5 : pressed ? 0.85 : 1,
              },
            ]}
          >
            <Text
              style={[
                styles.createText,
                {
                  color: colors.deepNavy,
                  fontFamily: "Inter_600SemiBold",
                },
              ]}
            >
              {busy ? "Creating…" : "Create Playlist"}
            </Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scroll: { flex: 1, paddingHorizontal: 20 },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 10,
  },
  backBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  // Hero card mirrors the user-playlist detail hero so the visual
  // language carries through: same radius/border, soft icon chip,
  // large watermark, gold meta line, consistent minHeight footprint.
  heroCard: {
    borderRadius: 18,
    borderWidth: 1,
    paddingHorizontal: 18,
    paddingTop: 16,
    paddingBottom: 18,
    overflow: "hidden",
    marginBottom: 16,
    minHeight: 158,
    gap: 14,
  },
  heroIconChip: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "rgba(255,255,255,0.10)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.18)",
    alignItems: "center",
    justifyContent: "center",
  },
  heroWatermark: {
    position: "absolute",
    right: -14,
    bottom: -22,
    opacity: 0.10,
  },
  heroBody: {
    gap: 4,
  },
  // Name input sits where the title goes on the detail hero — same
  // type scale and weight as `heroTitle`, but rendered as a TextInput
  // with no border so it reads as inline editable text rather than a
  // form field. The placeholder doubles as the screen's prompt.
  nameInput: {
    fontSize: 22,
    lineHeight: 28,
    letterSpacing: -0.4,
    paddingVertical: 0,
    paddingHorizontal: 0,
  },
  // Gold accent meta line — matches the detail hero's `heroMeta`
  // exactly so the create surface and the eventual playlist hero
  // share the same lockstep look.
  heroMeta: {
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.3,
    textTransform: "uppercase",
    marginTop: 2,
  },
  actions: {
    flexDirection: "row",
    gap: 10,
    justifyContent: "flex-end",
  },
  cancelBtn: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  cancelText: { fontSize: 14 },
  createBtn: {
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 12,
  },
  createText: { fontSize: 14, letterSpacing: 0.2 },
});
