import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import React from "react";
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

import {
  CATEGORY_META,
  MEDITATIONS,
  MeditationCategory,
  useMeditation,
} from "@/context/MeditationContext";
import { useColors } from "@/hooks/useColors";

const CATEGORIES: MeditationCategory[] = ["Peace", "Anxiety", "Grief", "Confidence"];

function queuesMatch(a: number[], b: number[]) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function categoryIndices(category: MeditationCategory): number[] {
  return MEDITATIONS.map((m, i) => (m.category === category ? i : -1)).filter((i) => i !== -1);
}

export default function LibraryScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const {
    currentMeditationIndex,
    isPlaying,
    isLoopingQueue,
    currentQueue,
    isGenerating,
    generationProgress,
    playAll,
    loopAll,
    playCategory,
    loopCategory,
    playMeditation,
    stopPlayback,
    audioCache,
    selectedVoiceType,
    customVoice,
  } = useMeditation();

  const topPad = Platform.OS === "web" ? 67 + 16 : insets.top + 16;
  const botPad = Platform.OS === "web" ? 34 + 100 : insets.bottom + 100;

  const allIndices = MEDITATIONS.map((_, i) => i);
  const isPlayAllActive = isPlaying && queuesMatch(currentQueue, allIndices) && !isLoopingQueue;
  const isLoopAllActive = isPlaying && queuesMatch(currentQueue, allIndices) && isLoopingQueue;

  const handlePlayAll = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (isPlayAllActive) { stopPlayback(); return; }
    playAll();
  };

  const handleLoopAll = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (isLoopAllActive) { stopPlayback(); return; }
    loopAll();
  };

  const handlePlayCategory = (category: MeditationCategory) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const indices = categoryIndices(category);
    const isActive = isPlaying && queuesMatch(currentQueue, indices) && !isLoopingQueue;
    if (isActive) { stopPlayback(); return; }
    playCategory(category);
  };

  const handleLoopCategory = (category: MeditationCategory) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const indices = categoryIndices(category);
    const isActive = isPlaying && queuesMatch(currentQueue, indices) && isLoopingQueue;
    if (isActive) { stopPlayback(); return; }
    loopCategory(category);
  };

  const handleMeditationPress = (index: number) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (currentMeditationIndex === index && isPlaying) {
      stopPlayback();
    } else {
      playMeditation(index);
    }
  };

  const getCacheStatus = (meditationId: string) => {
    const vt = selectedVoiceType;
    const cv = customVoice;
    const customKey = vt === "custom" && cv ? `${meditationId}_${cv.voiceId}` : null;
    const defaultKey = `${meditationId}_female`;
    if (customKey && audioCache[customKey]) return "custom";
    if (audioCache[defaultKey]) return "default";
    return "none";
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.deepNavy }]}>
      <Image
        source={require("@/assets/images/meditation_bg.png")}
        style={StyleSheet.absoluteFillObject}
        resizeMode="cover"
      />
      <LinearGradient
        colors={["rgba(10,14,26,0.7)", "rgba(10,14,26,0.85)", "rgba(10,14,26,0.97)"]}
        style={StyleSheet.absoluteFillObject}
      />

      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingTop: topPad, paddingBottom: botPad }]}
        showsVerticalScrollIndicator={false}
      >
        {/* Header */}
        <View style={styles.header}>
          <Text style={[styles.title, { color: colors.cream, fontFamily: "Inter_600SemiBold" }]}>
            Library
          </Text>
          <Text style={[styles.subtitle, { color: colors.creamMuted, fontFamily: "Inter_400Regular" }]}>
            Play what you need right now.
          </Text>
        </View>

        {/* Generation status */}
        {isGenerating && (
          <View style={[styles.statusBar, { backgroundColor: colors.highlight, borderColor: colors.border }]}>
            <Feather name="loader" size={14} color={colors.gold} />
            <Text style={[styles.statusText, { color: colors.gold, fontFamily: "Inter_400Regular" }]}>
              {generationProgress || "Preparing audio..."}
            </Text>
          </View>
        )}

        {/* Global controls */}
        <View style={styles.globalControls}>
          <Pressable
            onPress={handlePlayAll}
            style={({ pressed }) => [
              styles.controlBtn,
              {
                backgroundColor: isPlayAllActive ? colors.gold : colors.highlight,
                borderColor: isPlayAllActive ? colors.gold : colors.border,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            <Feather
              name={isPlayAllActive ? "square" : "play"}
              size={16}
              color={isPlayAllActive ? colors.deepNavy : colors.gold}
            />
            <Text
              style={[
                styles.controlBtnText,
                {
                  color: isPlayAllActive ? colors.deepNavy : colors.gold,
                  fontFamily: "Inter_600SemiBold",
                },
              ]}
            >
              {isPlayAllActive ? "Stop" : "Play All"}
            </Text>
          </Pressable>

          <Pressable
            onPress={handleLoopAll}
            style={({ pressed }) => [
              styles.controlBtn,
              {
                backgroundColor: isLoopAllActive ? colors.gold : colors.highlight,
                borderColor: isLoopAllActive ? colors.gold : colors.border,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            <Feather
              name={isLoopAllActive ? "square" : "repeat"}
              size={16}
              color={isLoopAllActive ? colors.deepNavy : colors.gold}
            />
            <Text
              style={[
                styles.controlBtnText,
                {
                  color: isLoopAllActive ? colors.deepNavy : colors.gold,
                  fontFamily: "Inter_600SemiBold",
                },
              ]}
            >
              {isLoopAllActive ? "Stop" : "Loop All"}
            </Text>
          </Pressable>
        </View>

        {/* Category sections */}
        {CATEGORIES.map((category) => {
          const meta = CATEGORY_META[category];
          const indices = categoryIndices(category);
          const meditationsInCategory = indices.map((i) => ({ index: i, meditation: MEDITATIONS[i] }));
          const isPlayCatActive = isPlaying && queuesMatch(currentQueue, indices) && !isLoopingQueue;
          const isLoopCatActive = isPlaying && queuesMatch(currentQueue, indices) && isLoopingQueue;

          return (
            <View key={category} style={styles.categorySection}>
              {/* Category header */}
              <View style={styles.categoryHeader}>
                <View>
                  <Text style={[styles.categoryName, { color: colors.cream, fontFamily: "Inter_600SemiBold" }]}>
                    {category}
                  </Text>
                  <Text style={[styles.categorySubtitle, { color: colors.creamMuted, fontFamily: "Inter_400Regular" }]}>
                    {meta.subtitle}
                  </Text>
                </View>
                <View style={styles.categoryControls}>
                  <Pressable
                    onPress={() => handlePlayCategory(category)}
                    style={({ pressed }) => [
                      styles.categoryBtn,
                      {
                        backgroundColor: isPlayCatActive ? colors.gold : colors.highlight,
                        borderColor: isPlayCatActive ? colors.gold : colors.border,
                        opacity: pressed ? 0.8 : 1,
                      },
                    ]}
                  >
                    <Feather
                      name={isPlayCatActive ? "square" : "play"}
                      size={13}
                      color={isPlayCatActive ? colors.deepNavy : colors.gold}
                    />
                    <Text
                      style={[
                        styles.categoryBtnText,
                        {
                          color: isPlayCatActive ? colors.deepNavy : colors.gold,
                          fontFamily: "Inter_500Medium",
                        },
                      ]}
                    >
                      {isPlayCatActive ? "Stop" : "Play"}
                    </Text>
                  </Pressable>

                  <Pressable
                    onPress={() => handleLoopCategory(category)}
                    style={({ pressed }) => [
                      styles.categoryBtn,
                      {
                        backgroundColor: isLoopCatActive ? colors.gold : colors.highlight,
                        borderColor: isLoopCatActive ? colors.gold : colors.border,
                        opacity: pressed ? 0.8 : 1,
                      },
                    ]}
                  >
                    <Feather
                      name={isLoopCatActive ? "square" : "repeat"}
                      size={13}
                      color={isLoopCatActive ? colors.deepNavy : colors.gold}
                    />
                    <Text
                      style={[
                        styles.categoryBtnText,
                        {
                          color: isLoopCatActive ? colors.deepNavy : colors.gold,
                          fontFamily: "Inter_500Medium",
                        },
                      ]}
                    >
                      {isLoopCatActive ? "Stop" : "Loop"}
                    </Text>
                  </Pressable>
                </View>
              </View>

              {/* Meditations in this category */}
              <View style={styles.cards}>
                {meditationsInCategory.map(({ index, meditation }) => {
                  const isActive = currentMeditationIndex === index && isPlaying;
                  const cacheStatus = getCacheStatus(meditation.id);

                  return (
                    <Pressable
                      key={meditation.id}
                      onPress={() => handleMeditationPress(index)}
                      style={({ pressed }) => [
                        styles.card,
                        {
                          backgroundColor: isActive ? colors.highlightStrong : colors.card,
                          borderColor: isActive ? colors.gold : colors.border,
                          opacity: pressed ? 0.85 : 1,
                        },
                      ]}
                    >
                      {isActive && (
                        <LinearGradient
                          colors={[colors.highlightStrong, "transparent"]}
                          style={styles.cardGlow}
                          start={{ x: 0, y: 0 }}
                          end={{ x: 1, y: 1 }}
                        />
                      )}

                      <View style={styles.cardTop}>
                        <View style={styles.cardInfo}>
                          <Text style={[styles.cardTitle, { color: colors.cream, fontFamily: "Inter_600SemiBold" }]}>
                            {meditation.title}
                          </Text>
                          <Text style={[styles.cardScripture, { color: colors.gold, fontFamily: "Inter_400Regular" }]}>
                            {meditation.scripture}
                          </Text>
                        </View>

                        <View style={styles.cardActions}>
                          {cacheStatus !== "none" && (
                            <View
                              style={[
                                styles.cachedDot,
                                { backgroundColor: cacheStatus === "custom" ? colors.gold : colors.mutedForeground },
                              ]}
                            />
                          )}
                          <View
                            style={[
                              styles.cardPlayIcon,
                              {
                                backgroundColor: isActive ? colors.gold : colors.highlight,
                                borderColor: isActive ? colors.gold : colors.border,
                              },
                            ]}
                          >
                            <Feather
                              name={isActive ? "volume-2" : "play"}
                              size={15}
                              color={isActive ? colors.deepNavy : colors.gold}
                            />
                          </View>
                        </View>
                      </View>

                      <Text
                        numberOfLines={2}
                        style={[styles.cardText, { color: colors.creamMuted, fontFamily: "Inter_400Regular" }]}
                      >
                        {meditation.text}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  scroll: {
    paddingHorizontal: 20,
  },
  header: {
    marginBottom: 20,
  },
  title: {
    fontSize: 30,
    letterSpacing: 0.5,
    marginBottom: 4,
  },
  subtitle: {
    fontSize: 14,
    lineHeight: 22,
  },
  statusBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    marginBottom: 16,
  },
  statusText: {
    fontSize: 13,
  },
  globalControls: {
    flexDirection: "row",
    gap: 12,
    marginBottom: 28,
  },
  controlBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 14,
    borderRadius: 12,
    borderWidth: 1,
  },
  controlBtnText: {
    fontSize: 15,
  },
  categorySection: {
    marginBottom: 28,
  },
  categoryHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 12,
  },
  categoryName: {
    fontSize: 18,
    marginBottom: 2,
  },
  categorySubtitle: {
    fontSize: 12,
  },
  categoryControls: {
    flexDirection: "row",
    gap: 8,
  },
  categoryBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
  },
  categoryBtnText: {
    fontSize: 13,
  },
  cards: {
    gap: 10,
  },
  card: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 16,
    overflow: "hidden",
  },
  cardGlow: {
    ...StyleSheet.absoluteFillObject,
    opacity: 0.4,
  },
  cardTop: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    marginBottom: 8,
  },
  cardInfo: {
    flex: 1,
    marginRight: 12,
  },
  cardTitle: {
    fontSize: 15,
    marginBottom: 3,
  },
  cardScripture: {
    fontSize: 12,
    letterSpacing: 0.4,
  },
  cardActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  cachedDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  cardPlayIcon: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  cardText: {
    fontSize: 13,
    lineHeight: 19,
  },
});
