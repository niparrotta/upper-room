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

import { usePlaylists } from "@/context/PlaylistsContext";
import { useColors } from "@/hooks/useColors";

export default function NewPlaylistScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { createPlaylist } = usePlaylists();

  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  const topPad = Platform.OS === "web" ? 67 + 16 : insets.top + 16;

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

        <View
          style={[
            styles.card,
            {
              backgroundColor: "rgba(212,175,55,0.08)",
              borderColor: "rgba(212,175,55,0.40)",
            },
          ]}
        >
          <Text
            style={[
              styles.eyebrow,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            NEW PLAYLIST
          </Text>
          <Text
            style={[
              styles.title,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Name your playlist
          </Text>
          <Text
            style={[
              styles.subtitle,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Add meditations from the Library afterwards.
          </Text>

          <TextInput
            value={name}
            onChangeText={setName}
            placeholder="Morning calm"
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
    marginBottom: 24,
  },
  backBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  card: {
    borderRadius: 22,
    borderWidth: 1,
    paddingHorizontal: 20,
    paddingVertical: 24,
    gap: 8,
  },
  eyebrow: {
    fontSize: 10,
    letterSpacing: 1.6,
    textTransform: "uppercase",
  },
  title: {
    fontSize: 24,
    lineHeight: 30,
    letterSpacing: -0.4,
  },
  subtitle: {
    fontSize: 13,
    lineHeight: 18,
    marginBottom: 12,
  },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
  },
  actions: {
    flexDirection: "row",
    gap: 10,
    justifyContent: "flex-end",
    marginTop: 6,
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
