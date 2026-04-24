import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useMemo, useState } from "react";
import {
  Alert,
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AddToPlaylistSheet } from "@/components/AddToPlaylistSheet";
import { MeditationActionsMenu } from "@/components/MeditationActionsMenu";
import {
  CATEGORY_LABEL,
  MEDITATIONS,
  meditationIndexById,
  meditationIndicesByIds,
  useMeditation,
} from "@/context/MeditationContext";
import { usePlaylists } from "@/context/PlaylistsContext";
import { useColors } from "@/hooks/useColors";

function queuesMatch(a: number[], b: number[]) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export default function UserPlaylistScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();

  const {
    playlists,
    renamePlaylist,
    deletePlaylist,
    removeMeditationFromPlaylist,
    reorderMeditationInPlaylist,
  } = usePlaylists();
  const {
    isPlaying,
    loopMode,
    currentQueue,
    currentMeditationIndex,
    isPaused,
    playMeditation,
    pause,
    resume,
    voiceForMeditation,
    playMeditationsByIds,
    loopMeditationsByIds,
    stopPlayback,
  } = useMeditation();

  const playlist = useMemo(
    () => playlists.find((p) => p.id === id) ?? null,
    [playlists, id],
  );

  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(playlist?.name ?? "");
  const [addingFor, setAddingFor] = useState<string | null>(null);
  const [moreFor, setMoreFor] = useState<string | null>(null);

  React.useEffect(() => {
    if (playlist) setName(playlist.name);
  }, [playlist?.id]);

  const topPad = Platform.OS === "web" ? 67 + 16 : insets.top + 16;
  const botPad = Platform.OS === "web" ? 34 + 80 : insets.bottom + 80;

  if (!playlist) {
    return (
      <View
        style={[
          styles.container,
          { backgroundColor: colors.deepNavy, paddingTop: topPad },
        ]}
      >
        <View style={[styles.emptyWrap, { paddingHorizontal: 24 }]}>
          <Text
            style={[
              styles.emptyTitle,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Playlist not found
          </Text>
          <Text
            style={[
              styles.emptyHint,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            It may have been deleted.
          </Text>
          <Pressable
            onPress={() => router.replace("/(tabs)")}
            style={({ pressed }) => [
              styles.backToLibBtn,
              {
                backgroundColor: colors.gold,
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Text
              style={[
                styles.backToLibText,
                { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Back to Library
            </Text>
          </Pressable>
        </View>
      </View>
    );
  }

  const items = playlist.meditationIds
    .map((mid) => MEDITATIONS.find((m) => m.id === mid))
    .filter((m): m is (typeof MEDITATIONS)[number] => Boolean(m));

  const playlistIndices = meditationIndicesByIds(playlist.meditationIds);
  const isThisPlaying =
    isPlaying &&
    playlistIndices.length > 0 &&
    queuesMatch(currentQueue, playlistIndices);
  const playActive = isThisPlaying && loopMode !== "queue";
  const loopActive = isThisPlaying && loopMode === "queue";

  const handleBack = () => {
    Haptics.selectionAsync();
    if (router.canGoBack()) router.back();
    else router.replace("/(tabs)");
  };

  const handlePlay = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (playActive) {
      stopPlayback();
    } else {
      playMeditationsByIds(playlist.meditationIds);
    }
  };

  const handleLoop = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (loopActive) {
      stopPlayback();
    } else {
      loopMeditationsByIds(playlist.meditationIds);
    }
  };

  const handleSaveName = async () => {
    const trimmed = name.trim();
    if (!trimmed || trimmed === playlist.name) {
      setName(playlist.name);
      setEditing(false);
      return;
    }
    await renamePlaylist(playlist.id, trimmed);
    setEditing(false);
  };

  const confirmDelete = () => {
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
    await deletePlaylist(playlist.id);
    if (router.canGoBack()) router.back();
    else router.replace("/(tabs)");
  };

  const handleRowPlay = (mid: string) => {
    const myIndex = meditationIndexById(mid);
    if (myIndex < 0) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (currentMeditationIndex === myIndex && isPlaying && !isPaused) {
      pause();
    } else if (currentMeditationIndex === myIndex && isPlaying && isPaused) {
      resume();
    } else {
      playMeditation(myIndex);
    }
  };

  const handleMoveUp = async (idx: number) => {
    if (idx <= 0) return;
    Haptics.selectionAsync();
    await reorderMeditationInPlaylist(playlist.id, idx, idx - 1);
  };

  const handleMoveDown = async (idx: number) => {
    if (idx >= playlist.meditationIds.length - 1) return;
    Haptics.selectionAsync();
    await reorderMeditationInPlaylist(playlist.id, idx, idx + 1);
  };

  const handleRemove = async (mid: string) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    await removeMeditationFromPlaylist(playlist.id, mid);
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

      <ScrollView
        contentContainerStyle={[
          styles.scroll,
          { paddingTop: topPad, paddingBottom: botPad },
        ]}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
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
          <View style={styles.headerSpacer} />
          <Pressable
            onPress={confirmDelete}
            hitSlop={10}
            style={({ pressed }) => [
              styles.deleteBtn,
              {
                borderColor: colors.destructive,
                backgroundColor: "rgba(192,57,43,0.10)",
                opacity: pressed ? 0.7 : 1,
              },
            ]}
          >
            <Feather name="trash-2" size={14} color={colors.destructive} />
            <Text
              style={[
                styles.deleteBtnText,
                {
                  color: colors.destructive,
                  fontFamily: "Inter_600SemiBold",
                },
              ]}
            >
              Delete
            </Text>
          </Pressable>
        </View>

        <View
          style={[
            styles.heroCard,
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
            YOUR PLAYLIST
          </Text>
          {editing ? (
            <View style={styles.nameEditWrap}>
              <TextInput
                value={name}
                onChangeText={setName}
                autoFocus
                returnKeyType="done"
                onSubmitEditing={handleSaveName}
                onBlur={handleSaveName}
                maxLength={40}
                placeholderTextColor={colors.creamMuted}
                style={[
                  styles.nameInput,
                  {
                    color: colors.cream,
                    borderColor: colors.border,
                    backgroundColor: "rgba(255,255,255,0.04)",
                    fontFamily: "Inter_600SemiBold",
                  },
                ]}
              />
              <Pressable
                onPress={handleSaveName}
                hitSlop={8}
                style={({ pressed }) => [
                  styles.saveNameBtn,
                  {
                    backgroundColor: colors.gold,
                    opacity: pressed ? 0.85 : 1,
                  },
                ]}
              >
                <Feather name="check" size={14} color={colors.deepNavy} />
              </Pressable>
            </View>
          ) : (
            <Pressable
              onPress={() => {
                Haptics.selectionAsync();
                setEditing(true);
              }}
              style={styles.nameDisplay}
              hitSlop={4}
            >
              <Text
                numberOfLines={2}
                style={[
                  styles.heroTitle,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {playlist.name}
              </Text>
              <Feather name="edit-2" size={14} color={colors.creamMuted} />
            </Pressable>
          )}
          <Text
            style={[
              styles.heroMeta,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            {items.length}{" "}
            {items.length === 1 ? "meditation" : "meditations"}
          </Text>
        </View>

        <View style={styles.playRow}>
          <Pressable
            onPress={handlePlay}
            disabled={items.length === 0}
            style={({ pressed }) => [
              styles.playBtn,
              {
                backgroundColor: colors.gold,
                opacity: items.length === 0 ? 0.4 : pressed ? 0.85 : 1,
              },
            ]}
          >
            <Feather
              name={playActive ? "pause" : "play"}
              size={15}
              color={colors.deepNavy}
            />
            <Text
              style={[
                styles.playBtnText,
                { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              {playActive ? "Pause" : "Play Playlist"}
            </Text>
          </Pressable>

          <Pressable
            onPress={handleLoop}
            disabled={items.length === 0}
            style={({ pressed }) => [
              styles.loopBtn,
              {
                backgroundColor: loopActive
                  ? "rgba(212,175,55,0.20)"
                  : "rgba(255,255,255,0.04)",
                borderColor: loopActive
                  ? "rgba(212,175,55,0.55)"
                  : "rgba(212,175,55,0.30)",
                opacity: items.length === 0 ? 0.4 : pressed ? 0.85 : 1,
              },
            ]}
          >
            <Feather
              name="repeat"
              size={15}
              color={loopActive ? colors.gold : colors.creamMuted}
            />
            <Text
              style={[
                styles.loopBtnText,
                {
                  color: loopActive ? colors.gold : colors.creamMuted,
                  fontFamily: "Inter_600SemiBold",
                },
              ]}
            >
              {loopActive ? "Looping" : "Loop Playlist"}
            </Text>
          </Pressable>
        </View>

        {items.length === 0 ? (
          <View
            style={[
              styles.emptyList,
              {
                backgroundColor: "rgba(255,255,255,0.025)",
                borderColor: colors.border,
              },
            ]}
          >
            <Feather name="music" size={28} color={colors.creamMuted} />
            <Text
              style={[
                styles.emptyTitle,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              No meditations yet
            </Text>
            <Text
              style={[
                styles.emptyHint,
                {
                  color: colors.creamMuted,
                  fontFamily: "Inter_400Regular",
                },
              ]}
            >
              Add meditations from the Library to start building your playlist.
            </Text>
            <Pressable
              onPress={handleBack}
              style={({ pressed }) => [
                styles.backToLibBtn,
                {
                  backgroundColor: colors.gold,
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              <Text
                style={[
                  styles.backToLibText,
                  { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Browse Library
              </Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.list}>
            {items.map((meditation, idx) => {
              const myIndex = meditationIndexById(meditation.id);
              const isActive =
                myIndex >= 0 &&
                currentMeditationIndex === myIndex &&
                isPlaying;
              const showingPaused = isActive && isPaused;
              const voice = voiceForMeditation(meditation.id);

              return (
                <View
                  key={meditation.id}
                  style={[
                    styles.row,
                    {
                      backgroundColor: isActive
                        ? "rgba(212,175,55,0.10)"
                        : colors.card,
                      borderColor: isActive
                        ? "rgba(212,175,55,0.45)"
                        : "rgba(255,255,255,0.10)",
                    },
                  ]}
                >
                  <View style={styles.reorderCol}>
                    <Pressable
                      onPress={() => handleMoveUp(idx)}
                      disabled={idx === 0}
                      hitSlop={4}
                      style={({ pressed }) => [
                        styles.reorderBtn,
                        {
                          opacity: idx === 0 ? 0.25 : pressed ? 0.5 : 1,
                        },
                      ]}
                    >
                      <Feather
                        name="chevron-up"
                        size={16}
                        color={colors.creamMuted}
                      />
                    </Pressable>
                    <Pressable
                      onPress={() => handleMoveDown(idx)}
                      disabled={idx === items.length - 1}
                      hitSlop={4}
                      style={({ pressed }) => [
                        styles.reorderBtn,
                        {
                          opacity:
                            idx === items.length - 1 ? 0.25 : pressed ? 0.5 : 1,
                        },
                      ]}
                    >
                      <Feather
                        name="chevron-down"
                        size={16}
                        color={colors.creamMuted}
                      />
                    </Pressable>
                  </View>

                  <Pressable
                    onPress={() => handleRowPlay(meditation.id)}
                    hitSlop={6}
                    style={({ pressed }) => [
                      styles.rowPlayBtn,
                      {
                        backgroundColor: isActive
                          ? colors.gold
                          : "rgba(212,175,55,0.14)",
                        borderColor: "rgba(212,175,55,0.45)",
                        opacity: pressed ? 0.85 : 1,
                      },
                    ]}
                  >
                    <Feather
                      name={isActive && !showingPaused ? "pause" : "play"}
                      size={16}
                      color={isActive ? colors.deepNavy : colors.gold}
                    />
                  </Pressable>

                  <View style={styles.rowInfo}>
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.rowTitle,
                        {
                          color: colors.cream,
                          fontFamily: "Inter_600SemiBold",
                        },
                      ]}
                    >
                      {meditation.title}
                    </Text>
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.rowScripture,
                        {
                          color: colors.gold,
                          fontFamily: "Inter_400Regular",
                        },
                      ]}
                    >
                      {meditation.scripture}
                    </Text>
                    <View style={styles.rowMetaRow}>
                      <View
                        style={[
                          styles.moodBadge,
                          { backgroundColor: "rgba(212,175,55,0.14)" },
                        ]}
                      >
                        <Text
                          style={[
                            styles.moodBadgeText,
                            {
                              color: colors.gold,
                              fontFamily: "Inter_600SemiBold",
                            },
                          ]}
                        >
                          {CATEGORY_LABEL[meditation.category]}
                        </Text>
                      </View>
                      {voice === "custom" && (
                        <View style={styles.voiceTag}>
                          <Feather name="mic" size={9} color={colors.gold} />
                          <Text
                            style={[
                              styles.voiceTagText,
                              {
                                color: colors.gold,
                                fontFamily: "Inter_500Medium",
                              },
                            ]}
                          >
                            Your voice
                          </Text>
                        </View>
                      )}
                    </View>
                  </View>

                  <Pressable
                    onPress={() => handleRemove(meditation.id)}
                    hitSlop={8}
                    style={({ pressed }) => [
                      styles.removeBtn,
                      { opacity: pressed ? 0.5 : 1 },
                    ]}
                  >
                    <Feather
                      name="minus-circle"
                      size={20}
                      color={colors.creamMuted}
                    />
                  </Pressable>
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>

      <AddToPlaylistSheet
        visible={addingFor !== null}
        meditationId={addingFor}
        onClose={() => setAddingFor(null)}
      />

      <MeditationActionsMenu
        visible={moreFor !== null}
        meditationIndex={moreFor !== null ? meditationIndexById(moreFor) : null}
        onClose={() => setMoreFor(null)}
        onAddToPlaylist={(mid) => setAddingFor(mid)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scroll: { paddingHorizontal: 20 },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 16,
  },
  backBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  headerSpacer: { flex: 1 },
  deleteBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
  },
  deleteBtnText: { fontSize: 12 },
  heroCard: {
    borderRadius: 22,
    borderWidth: 1,
    paddingHorizontal: 20,
    paddingVertical: 22,
    marginBottom: 18,
    gap: 6,
  },
  eyebrow: {
    fontSize: 10,
    letterSpacing: 1.6,
    textTransform: "uppercase",
    marginBottom: 4,
  },
  nameDisplay: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  heroTitle: {
    fontSize: 26,
    lineHeight: 32,
    letterSpacing: -0.4,
    flex: 1,
  },
  nameEditWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  nameInput: {
    flex: 1,
    fontSize: 22,
    lineHeight: 28,
    letterSpacing: -0.3,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderWidth: 1,
    borderRadius: 10,
  },
  saveNameBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  heroMeta: {
    fontSize: 12,
    letterSpacing: 0.3,
    marginTop: 4,
  },
  playRow: {
    flexDirection: "row",
    gap: 10,
    marginBottom: 24,
  },
  playBtn: {
    flex: 1.2,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 14,
    borderRadius: 14,
  },
  playBtnText: { fontSize: 14, letterSpacing: 0.2 },
  loopBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 14,
    borderRadius: 14,
    borderWidth: 1,
  },
  loopBtnText: { fontSize: 13, letterSpacing: 0.2 },
  emptyList: {
    paddingVertical: 32,
    paddingHorizontal: 20,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: "center",
    gap: 10,
  },
  emptyWrap: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 14,
  },
  emptyTitle: {
    fontSize: 16,
    lineHeight: 22,
    textAlign: "center",
  },
  emptyHint: {
    fontSize: 13,
    lineHeight: 18,
    textAlign: "center",
    paddingHorizontal: 8,
  },
  backToLibBtn: {
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderRadius: 10,
    marginTop: 6,
  },
  backToLibText: { fontSize: 13, letterSpacing: 0.2 },
  list: { gap: 10 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderRadius: 14,
    borderWidth: 1,
  },
  reorderCol: {
    alignItems: "center",
    justifyContent: "center",
  },
  reorderBtn: {
    width: 24,
    height: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  rowPlayBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  rowInfo: { flex: 1, gap: 2 },
  rowTitle: { fontSize: 14, lineHeight: 18, letterSpacing: -0.1 },
  rowScripture: { fontSize: 11, lineHeight: 14, letterSpacing: 0.2 },
  rowMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 4,
    flexWrap: "wrap",
  },
  moodBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  moodBadgeText: {
    fontSize: 9,
    letterSpacing: 1,
    textTransform: "uppercase",
  },
  voiceTag: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: "rgba(212,175,55,0.10)",
  },
  voiceTagText: { fontSize: 9, letterSpacing: 0.5 },
  removeBtn: {
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
  },
});
