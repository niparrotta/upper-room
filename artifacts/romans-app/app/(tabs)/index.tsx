import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import React, { useEffect, useRef } from "react";
import {
  Animated,
  Dimensions,
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useMeditation, MEDITATIONS } from "@/context/MeditationContext";
import { useColors } from "@/hooks/useColors";

const { width: SCREEN_W } = Dimensions.get("window");

export default function HomeScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const {
    currentMeditationIndex,
    isPlaying,
    isLooping,
    setIsLooping,
    isGenerating,
    generationProgress,
    playAll,
    stopPlayback,
    playMeditation,
    audioCache,
  } = useMeditation();

  const pulseAnim = useRef(new Animated.Value(1)).current;
  const glowAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (isPlaying) {
      Animated.loop(
        Animated.sequence([
          Animated.timing(pulseAnim, { toValue: 1.08, duration: 1200, useNativeDriver: true }),
          Animated.timing(pulseAnim, { toValue: 1, duration: 1200, useNativeDriver: true }),
        ])
      ).start();
      Animated.loop(
        Animated.sequence([
          Animated.timing(glowAnim, { toValue: 1, duration: 1800, useNativeDriver: false }),
          Animated.timing(glowAnim, { toValue: 0, duration: 1800, useNativeDriver: false }),
        ])
      ).start();
    } else {
      pulseAnim.stopAnimation();
      glowAnim.stopAnimation();
      pulseAnim.setValue(1);
      glowAnim.setValue(0);
    }
  }, [isPlaying]);

  const handlePlayAll = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    playAll();
  };

  const handleMeditationPress = (index: number) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (currentMeditationIndex === index && isPlaying) {
      stopPlayback();
    } else {
      playMeditation(index);
    }
  };

  const handleLoopToggle = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setIsLooping(!isLooping);
  };

  const topPad = Platform.OS === "web" ? 67 + 16 : insets.top + 16;
  const botPad = Platform.OS === "web" ? 34 + 100 : insets.bottom + 100;

  return (
    <View style={[styles.container, { backgroundColor: colors.deepNavy }]}>
      {/* Background image */}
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
          <Text style={[styles.verse, { color: colors.gold, fontFamily: "Inter_400Regular" }]}>
            Romans 12:2
          </Text>
          <Text style={[styles.tagline, { color: colors.cream, fontFamily: "Inter_600SemiBold" }]}>
            Renew Your Mind
          </Text>
          <Text style={[styles.subtitle, { color: colors.creamMuted, fontFamily: "Inter_400Regular" }]}>
            Be transformed by the renewing of your mind
          </Text>
        </View>

        {/* Main Play Button */}
        <View style={styles.playSection}>
          <Animated.View style={{ transform: [{ scale: pulseAnim }] }}>
            <Pressable
              onPress={handlePlayAll}
              style={({ pressed }) => [
                styles.playButton,
                { borderColor: colors.gold, backgroundColor: pressed ? colors.highlightStrong : colors.highlight },
              ]}
            >
              <LinearGradient
                colors={isPlaying ? [colors.gold, colors.goldDark] : ["transparent", "transparent"]}
                style={styles.playButtonGradient}
              >
                <Feather
                  name={isPlaying ? "square" : "play"}
                  size={36}
                  color={isPlaying ? colors.deepNavy : colors.gold}
                />
              </LinearGradient>
            </Pressable>
          </Animated.View>

          <Text style={[styles.playLabel, { color: colors.creamMuted, fontFamily: "Inter_400Regular" }]}>
            {isGenerating
              ? generationProgress || "Generating voice..."
              : isPlaying
              ? "Playing all meditations"
              : "Play all meditations"}
          </Text>

          {/* Loop toggle */}
          <Pressable onPress={handleLoopToggle} style={styles.loopBtn}>
            <Feather
              name="repeat"
              size={18}
              color={isLooping ? colors.gold : colors.mutedForeground}
            />
            <Text
              style={[
                styles.loopLabel,
                {
                  color: isLooping ? colors.gold : colors.mutedForeground,
                  fontFamily: "Inter_400Regular",
                },
              ]}
            >
              Loop
            </Text>
          </Pressable>
        </View>

        {/* Meditation Cards */}
        <View style={styles.cards}>
          {MEDITATIONS.map((meditation, index) => {
            const isActive = currentMeditationIndex === index && isPlaying;
            const isCached = !!audioCache[meditation.id];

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
                  <View style={styles.cardMeta}>
                    <Text style={[styles.cardNumber, { color: colors.gold, fontFamily: "Inter_500Medium" }]}>
                      {String(index + 1).padStart(2, "0")}
                    </Text>
                    <View style={styles.cardInfo}>
                      <Text style={[styles.cardTitle, { color: colors.cream, fontFamily: "Inter_600SemiBold" }]}>
                        {meditation.title}
                      </Text>
                      <Text style={[styles.cardScripture, { color: colors.gold, fontFamily: "Inter_400Regular" }]}>
                        {meditation.scripture}
                      </Text>
                    </View>
                  </View>

                  <View style={styles.cardActions}>
                    {isCached && (
                      <View style={[styles.cachedDot, { backgroundColor: colors.gold }]} />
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
                        size={16}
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
    alignItems: "center",
    marginBottom: 36,
  },
  verse: {
    fontSize: 13,
    letterSpacing: 3,
    textTransform: "uppercase",
    marginBottom: 8,
  },
  tagline: {
    fontSize: 34,
    letterSpacing: 1,
    marginBottom: 8,
    textAlign: "center",
  },
  subtitle: {
    fontSize: 14,
    textAlign: "center",
    lineHeight: 22,
    paddingHorizontal: 20,
  },
  playSection: {
    alignItems: "center",
    marginBottom: 36,
    gap: 14,
  },
  playButton: {
    width: 88,
    height: 88,
    borderRadius: 44,
    borderWidth: 1.5,
    overflow: "hidden",
  },
  playButtonGradient: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  playLabel: {
    fontSize: 13,
    letterSpacing: 0.5,
  },
  loopBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  loopLabel: {
    fontSize: 13,
  },
  cards: {
    gap: 14,
  },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 18,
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
    marginBottom: 12,
  },
  cardMeta: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    flex: 1,
  },
  cardNumber: {
    fontSize: 22,
    marginTop: 2,
    letterSpacing: 1,
  },
  cardInfo: {
    flex: 1,
  },
  cardTitle: {
    fontSize: 16,
    marginBottom: 3,
  },
  cardScripture: {
    fontSize: 12,
    letterSpacing: 0.5,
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
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  cardText: {
    fontSize: 13,
    lineHeight: 20,
  },
});
