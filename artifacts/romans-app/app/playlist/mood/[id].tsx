import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useMemo, useState } from "react";
import {
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AddToPlaylistSheet } from "@/components/AddToPlaylistSheet";
import { MeditationActionsMenu } from "@/components/MeditationActionsMenu";
import { MeditationRow } from "@/components/MeditationRow";
import {
  CATEGORY_LABEL,
  CATEGORY_META,
  MEDITATIONS,
  MeditationCategory,
  meditationIndexById,
  useMeditation,
} from "@/context/MeditationContext";
import { useColors } from "@/hooks/useColors";

const VALID_MOODS: MeditationCategory[] = [
  "Peace",
  "Anxiety",
  "Grief",
  "Confidence",
];

const MOOD_GRADIENTS: Record<MeditationCategory, [string, string]> = {
  Peace: ["rgba(82, 117, 168, 0.55)", "rgba(28, 42, 78, 0.85)"],
  Anxiety: ["rgba(108, 152, 168, 0.55)", "rgba(34, 56, 76, 0.85)"],
  Grief: ["rgba(122, 102, 168, 0.55)", "rgba(38, 32, 68, 0.85)"],
  Confidence: ["rgba(201, 169, 110, 0.50)", "rgba(98, 76, 42, 0.85)"],
};

export default function MoodPlaylistScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();

  // Validate the mood param — drop back to Library if it's bogus.
  const mood = useMemo<MeditationCategory | null>(() => {
    return VALID_MOODS.includes(id as MeditationCategory)
      ? (id as MeditationCategory)
      : null;
  }, [id]);

  const {
    isPlaying,
    loopMode,
    currentQueue,
    playCategory,
    loopCategory,
    stopPlayback,
  } = useMeditation();

  const [addingFor, setAddingFor] = useState<string | null>(null);
  const [moreFor, setMoreFor] = useState<string | null>(null);

  const items = useMemo(
    () => (mood ? MEDITATIONS.filter((m) => m.category === mood) : []),
    [mood],
  );

  const moodIndices = useMemo(
    () => items.map((m) => meditationIndexById(m.id)),
    [items],
  );

  const queuesMatch = (a: number[], b: number[]) =>
    a.length === b.length && a.every((v, i) => v === b[i]);

  const isCategoryActive =
    mood !== null &&
    isPlaying &&
    queuesMatch(currentQueue, moodIndices);
  const playMoodActive = isCategoryActive && loopMode !== "queue";
  const loopMoodActive = isCategoryActive && loopMode === "queue";

  const topPad = Platform.OS === "web" ? 67 + 16 : insets.top + 16;
  const botPad = Platform.OS === "web" ? 34 + 80 : insets.bottom + 80;

  if (!mood) {
    return (
      <View style={[styles.container, { backgroundColor: colors.deepNavy }]}>
        <Text
          style={{ color: colors.creamMuted, padding: 24, textAlign: "center" }}
        >
          Playlist not found.
        </Text>
      </View>
    );
  }

  const meta = CATEGORY_META[mood];
  const label = CATEGORY_LABEL[mood];
  const gradient = MOOD_GRADIENTS[mood];

  const handleBack = () => {
    Haptics.selectionAsync();
    if (router.canGoBack()) router.back();
    else router.replace("/(tabs)");
  };

  const handlePlay = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (playMoodActive) {
      stopPlayback();
    } else {
      playCategory(mood);
    }
  };

  const handleLoop = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (loopMoodActive) {
      stopPlayback();
    } else {
      loopCategory(mood);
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

      <ScrollView
        contentContainerStyle={[
          styles.scroll,
          { paddingTop: topPad, paddingBottom: botPad },
        ]}
        showsVerticalScrollIndicator={false}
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
        </View>

        <View
          style={[
            styles.heroCard,
            {
              borderColor: "rgba(212,175,55,0.30)",
            },
          ]}
        >
          <LinearGradient
            colors={gradient}
            style={StyleSheet.absoluteFillObject}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
          />
          <Text
            style={[
              styles.eyebrow,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            EMOTIONAL PLAYLIST
          </Text>
          <Text
            style={[
              styles.heroTitle,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            {label} Playlist
          </Text>
          <Text
            style={[
              styles.heroSubtitle,
              { color: colors.cream, fontFamily: "Inter_400Regular" },
            ]}
          >
            {meta.description}
          </Text>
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
            style={({ pressed }) => [
              styles.playBtn,
              {
                backgroundColor: colors.gold,
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Feather
              name={playMoodActive ? "pause" : "play"}
              size={15}
              color={colors.deepNavy}
            />
            <Text
              style={[
                styles.playBtnText,
                { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              {playMoodActive ? "Pause" : "Play Playlist"}
            </Text>
          </Pressable>

          <Pressable
            onPress={handleLoop}
            style={({ pressed }) => [
              styles.loopBtn,
              {
                backgroundColor: loopMoodActive
                  ? "rgba(212,175,55,0.20)"
                  : "rgba(255,255,255,0.04)",
                borderColor: loopMoodActive
                  ? "rgba(212,175,55,0.55)"
                  : "rgba(212,175,55,0.30)",
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Feather
              name="repeat"
              size={15}
              color={loopMoodActive ? colors.gold : colors.creamMuted}
            />
            <Text
              style={[
                styles.loopBtnText,
                {
                  color: loopMoodActive ? colors.gold : colors.creamMuted,
                  fontFamily: "Inter_600SemiBold",
                },
              ]}
            >
              {loopMoodActive ? "Looping" : "Loop Playlist"}
            </Text>
          </Pressable>
        </View>

        <View style={styles.list}>
          {items.map((meditation) => (
            <MeditationRow
              key={meditation.id}
              meditation={meditation}
              showMoodBadge={false}
              onAddToPlaylist={(mid) => setAddingFor(mid)}
              onMore={(mid) => setMoreFor(mid)}
            />
          ))}
        </View>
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
  heroCard: {
    borderRadius: 22,
    borderWidth: 1,
    paddingHorizontal: 20,
    paddingVertical: 24,
    overflow: "hidden",
    marginBottom: 18,
    gap: 6,
  },
  eyebrow: {
    fontSize: 10,
    letterSpacing: 1.6,
    textTransform: "uppercase",
    marginBottom: 4,
  },
  heroTitle: {
    fontSize: 26,
    lineHeight: 32,
    letterSpacing: -0.4,
  },
  heroSubtitle: {
    fontSize: 14,
    lineHeight: 20,
    marginTop: 4,
  },
  heroMeta: {
    fontSize: 12,
    letterSpacing: 0.3,
    marginTop: 6,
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
  list: {
    gap: 10,
  },
});
