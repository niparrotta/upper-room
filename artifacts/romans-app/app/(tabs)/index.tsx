import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import React from "react";
import {
  ActivityIndicator,
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { NowPlayingCard } from "@/components/NowPlayingCard";
import { useAuth } from "@/context/AuthContext";
import {
  CATEGORY_META,
  MEDITATIONS,
  MeditationCategory,
  useMeditation,
} from "@/context/MeditationContext";
import { useColors } from "@/hooks/useColors";
import { isUnlimitedEmail } from "@/services/access";
import {
  generateAndSaveCustomAudio,
  getCustomVoiceUri,
} from "@/services/audioGenerationService";

const CATEGORIES: MeditationCategory[] = ["Peace", "Anxiety", "Grief", "Confidence"];

function queuesMatch(a: number[], b: number[]) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function categoryIndices(category: MeditationCategory): number[] {
  return MEDITATIONS.map((m, i) => (m.category === category ? i : -1)).filter(
    (i) => i !== -1
  );
}

type OwnerGenStatus = {
  current: number;
  total: number;
  title: string;
};

type OwnerGenResult = {
  generated: string[];
  skipped: string[];
  failed: { title: string; message: string }[];
};

export default function LibraryScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user, token } = useAuth();
  const {
    currentMeditationIndex,
    isPlaying,
    loopMode,
    currentQueue,
    isPreparing,
    preparingTitle,
    playAll,
    loopAll,
    playCategory,
    loopCategory,
    playMeditation,
    loopMeditation,
    addToQueue,
    stopPlayback,
    voiceForMeditation,
  } = useMeditation();

  const hasCustomVoice = Boolean(user?.customVoiceId);
  // Owner-only affordance gate: must be the unlimited-email account AND
  // already have a custom voice on file. The server will also reject
  // generation if either condition fails — this is purely UI-gating.
  const isOwner = isUnlimitedEmail(user?.email);
  const showOwnerGenerateAll = isOwner && hasCustomVoice;

  const [ownerGenStatus, setOwnerGenStatus] =
    React.useState<OwnerGenStatus | null>(null);
  const [ownerGenResult, setOwnerGenResult] =
    React.useState<OwnerGenResult | null>(null);
  const ownerGenRunningRef = React.useRef(false);

  const handleOwnerGenerateAll = React.useCallback(async () => {
    if (ownerGenRunningRef.current) return;
    if (!token || !user?.customVoiceId) return;
    ownerGenRunningRef.current = true;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);

    const customVoiceId = user.customVoiceId;
    const total = MEDITATIONS.length;
    const generated: string[] = [];
    const skipped: string[] = [];
    const failed: { title: string; message: string }[] = [];

    setOwnerGenResult(null);

    for (let i = 0; i < MEDITATIONS.length; i++) {
      const meditation = MEDITATIONS[i];
      setOwnerGenStatus({
        current: i + 1,
        total,
        title: meditation.title,
      });

      // Skip-if-cached: don't burn ElevenLabs credits on meditations the
      // owner has already generated for the current voice.
      try {
        const existing = await getCustomVoiceUri(
          meditation.id,
          customVoiceId,
          meditation.textVersion,
        );
        if (existing) {
          skipped.push(meditation.title);
          continue;
        }
      } catch {
        // Treat as not-cached and try to generate.
      }

      try {
        await generateAndSaveCustomAudio(
          meditation.id,
          customVoiceId,
          meditation.textVersion,
          token,
        );
        generated.push(meditation.title);
      } catch (err) {
        const message = err instanceof Error ? err.message : "Unknown error";
        console.warn(
          `[OwnerGenerateAll] "${meditation.title}" failed:`,
          message,
        );
        failed.push({ title: meditation.title, message });
        // Continue with the rest — one failure must not abort the loop.
      }
    }

    setOwnerGenStatus(null);
    setOwnerGenResult({ generated, skipped, failed });
    ownerGenRunningRef.current = false;
  }, [token, user?.customVoiceId]);

  const topPad = Platform.OS === "web" ? 67 + 16 : insets.top + 16;
  // Tab bar is ~84pt; leave breathing room so nothing hides behind it.
  const botPad = Platform.OS === "web" ? 34 + 110 : insets.bottom + 110;

  const allIndices = MEDITATIONS.map((_, i) => i);
  const isPlayAllActive =
    isPlaying && queuesMatch(currentQueue, allIndices) && loopMode !== "queue";
  const isLoopAllActive =
    isPlaying && queuesMatch(currentQueue, allIndices) && loopMode === "queue";

  const handlePlayAll = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (isPlayAllActive) {
      stopPlayback();
      return;
    }
    playAll();
  };

  const handleLoopAll = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (isLoopAllActive) {
      stopPlayback();
      return;
    }
    loopAll();
  };

  const handlePlayCategory = (category: MeditationCategory) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const indices = categoryIndices(category);
    const isActive =
      isPlaying && queuesMatch(currentQueue, indices) && loopMode !== "queue";
    if (isActive) {
      stopPlayback();
      return;
    }
    playCategory(category);
  };

  const handleLoopCategory = (category: MeditationCategory) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const indices = categoryIndices(category);
    const isActive =
      isPlaying && queuesMatch(currentQueue, indices) && loopMode === "queue";
    if (isActive) {
      stopPlayback();
      return;
    }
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

  return (
    <View style={[styles.container, { backgroundColor: colors.deepNavy }]}>
      <Image
        source={require("@/assets/images/meditation_bg.png")}
        style={StyleSheet.absoluteFillObject}
        resizeMode="cover"
      />
      <LinearGradient
        colors={[
          "rgba(10,14,26,0.7)",
          "rgba(10,14,26,0.85)",
          "rgba(10,14,26,0.97)",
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
        {/* Header */}
        <View style={styles.header}>
          <Text
            style={[
              styles.title,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Library
          </Text>
          <Text
            style={[
              styles.subtitle,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Play what you need right now.
          </Text>
        </View>

        {/* Owner-only "Generate all in my voice" affordance.
            Hidden for every other account. Marked clearly as an owner/dev
            tool so it's obvious it isn't a normal user feature. */}
        {showOwnerGenerateAll && (
          <View
            style={[
              styles.ownerCard,
              {
                backgroundColor: colors.highlight,
                borderColor: colors.gold,
              },
            ]}
          >
            <View style={styles.ownerHeaderRow}>
              <View
                style={[
                  styles.ownerBadge,
                  { backgroundColor: colors.gold },
                ]}
              >
                <Text
                  style={[
                    styles.ownerBadgeText,
                    { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  OWNER
                </Text>
              </View>
              <Text
                style={[
                  styles.ownerCardTitle,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Generate all in my voice
              </Text>
            </View>

            <Text
              style={[
                styles.ownerCardSubtitle,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              Generates every meditation in your custom voice. Already-generated
              tracks are skipped automatically.
            </Text>

            <Pressable
              onPress={handleOwnerGenerateAll}
              disabled={ownerGenStatus !== null}
              style={({ pressed }) => [
                styles.ownerBtn,
                {
                  backgroundColor:
                    ownerGenStatus !== null ? colors.highlightStrong : colors.gold,
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              {ownerGenStatus !== null ? (
                <>
                  <ActivityIndicator color={colors.gold} size="small" />
                  <Text
                    style={[
                      styles.ownerBtnText,
                      { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                    ]}
                  >
                    Generating {ownerGenStatus.current} of {ownerGenStatus.total}
                    …
                  </Text>
                </>
              ) : (
                <>
                  <Feather name="zap" size={15} color={colors.deepNavy} />
                  <Text
                    style={[
                      styles.ownerBtnText,
                      {
                        color: colors.deepNavy,
                        fontFamily: "Inter_600SemiBold",
                      },
                    ]}
                  >
                    {ownerGenResult && ownerGenResult.failed.length > 0
                      ? "Retry generation"
                      : "Generate all 4 in my voice"}
                  </Text>
                </>
              )}
            </Pressable>

            {ownerGenStatus !== null && (
              <Text
                style={[
                  styles.ownerProgressDetail,
                  { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
                ]}
              >
                Working on “{ownerGenStatus.title}”…
              </Text>
            )}

            {ownerGenStatus === null && ownerGenResult && (
              <View style={styles.ownerSummary}>
                <Text
                  style={[
                    styles.ownerSummaryLine,
                    { color: colors.cream, fontFamily: "Inter_500Medium" },
                  ]}
                >
                  Done — {ownerGenResult.generated.length} generated,{" "}
                  {ownerGenResult.skipped.length} already cached,{" "}
                  {ownerGenResult.failed.length} failed
                </Text>
                {ownerGenResult.failed.map((f) => (
                  <Text
                    key={f.title}
                    style={[
                      styles.ownerSummaryFailure,
                      {
                        color: colors.destructive,
                        fontFamily: "Inter_400Regular",
                      },
                    ]}
                  >
                    • {f.title}: {f.message}
                  </Text>
                ))}
              </View>
            )}
          </View>
        )}

        {/* Preparing status */}
        {isPreparing && (
          <View
            style={[
              styles.statusBar,
              {
                backgroundColor: colors.highlight,
                borderColor: colors.border,
              },
            ]}
          >
            <Feather name="loader" size={14} color={colors.gold} />
            <Text
              style={[
                styles.statusText,
                { color: colors.gold, fontFamily: "Inter_400Regular" },
              ]}
            >
              {preparingTitle ? `Preparing "${preparingTitle}"…` : "Preparing audio…"}
            </Text>
          </View>
        )}

        {/* Upgrade CTA — only when user hasn't recorded their voice yet */}
        {!hasCustomVoice && (
          <Pressable
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
              router.push("/upgrade");
            }}
            style={({ pressed }) => [
              styles.upgradeCard,
              {
                backgroundColor: colors.highlightStrong,
                borderColor: colors.gold,
                opacity: pressed ? 0.9 : 1,
              },
            ]}
          >
            <View
              style={[
                styles.upgradeIcon,
                { backgroundColor: colors.gold },
              ]}
            >
              <Feather name="mic" size={18} color={colors.deepNavy} />
            </View>
            <View style={styles.upgradeText}>
              <Text
                style={[
                  styles.upgradeTitle,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Hear one in your own voice — free
              </Text>
              <Text
                style={[
                  styles.upgradeSubtitle,
                  { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
                ]}
              >
                Record once, choose a meditation, hear yourself meditate.
              </Text>
            </View>
            <Feather name="chevron-right" size={20} color={colors.gold} />
          </Pressable>
        )}

        {/* Now Playing card — sits above the global controls */}
        <NowPlayingCard />

        {/* Global controls */}
        <View style={styles.globalControls}>
          <Pressable
            onPress={handlePlayAll}
            style={({ pressed }) => [
              styles.controlBtn,
              {
                backgroundColor: isPlayAllActive
                  ? colors.gold
                  : colors.highlight,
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
                backgroundColor: isLoopAllActive
                  ? colors.gold
                  : colors.highlight,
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
          const meditationsInCategory = indices.map((i) => ({
            index: i,
            meditation: MEDITATIONS[i],
          }));
          const isPlayCatActive =
            isPlaying &&
            queuesMatch(currentQueue, indices) &&
            loopMode !== "queue";
          const isLoopCatActive =
            isPlaying &&
            queuesMatch(currentQueue, indices) &&
            loopMode === "queue";

          return (
            <View key={category} style={styles.categorySection}>
              {/* Category header */}
              <View style={styles.categoryHeader}>
                <View style={styles.categoryHeaderText}>
                  <Text
                    style={[
                      styles.categoryName,
                      { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                    ]}
                  >
                    {category}
                  </Text>
                  <Text
                    style={[
                      styles.categorySubtitle,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_400Regular",
                      },
                    ]}
                  >
                    {meta.subtitle}
                  </Text>
                </View>
                <View style={styles.categoryControls}>
                  <Pressable
                    onPress={() => handlePlayCategory(category)}
                    style={({ pressed }) => [
                      styles.categoryBtn,
                      {
                        backgroundColor: isPlayCatActive
                          ? colors.gold
                          : colors.highlight,
                        borderColor: isPlayCatActive
                          ? colors.gold
                          : colors.border,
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
                          color: isPlayCatActive
                            ? colors.deepNavy
                            : colors.gold,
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
                        backgroundColor: isLoopCatActive
                          ? colors.gold
                          : colors.highlight,
                        borderColor: isLoopCatActive
                          ? colors.gold
                          : colors.border,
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
                          color: isLoopCatActive
                            ? colors.deepNavy
                            : colors.gold,
                          fontFamily: "Inter_500Medium",
                        },
                      ]}
                    >
                      {isLoopCatActive ? "Stop" : "Loop"}
                    </Text>
                  </Pressable>
                </View>
              </View>

              {/* Meditations */}
              <View style={styles.cards}>
                {meditationsInCategory.map(({ index, meditation }) => {
                  const isActive =
                    currentMeditationIndex === index && isPlaying;
                  const voice = voiceForMeditation(meditation.id);

                  return (
                    <Pressable
                      key={meditation.id}
                      onPress={() => handleMeditationPress(index)}
                      style={({ pressed }) => [
                        styles.card,
                        {
                          backgroundColor: isActive
                            ? colors.highlightStrong
                            : colors.card,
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
                          <View style={styles.cardTitleRow}>
                            {isActive && (
                              <View
                                style={[
                                  styles.activePill,
                                  { backgroundColor: colors.gold },
                                ]}
                              >
                                <Feather
                                  name="volume-2"
                                  size={9}
                                  color={colors.deepNavy}
                                />
                                <Text
                                  style={[
                                    styles.activePillText,
                                    {
                                      color: colors.deepNavy,
                                      fontFamily: "Inter_600SemiBold",
                                    },
                                  ]}
                                >
                                  Playing
                                </Text>
                              </View>
                            )}
                            <Text
                              style={[
                                styles.cardTitle,
                                {
                                  color: colors.cream,
                                  fontFamily: "Inter_600SemiBold",
                                },
                              ]}
                            >
                              {meditation.title}
                            </Text>
                          </View>
                          <Text
                            style={[
                              styles.cardScripture,
                              {
                                color: colors.gold,
                                fontFamily: "Inter_400Regular",
                              },
                            ]}
                          >
                            {meditation.scripture}
                          </Text>
                        </View>

                        <View style={styles.cardActions}>
                          {/* Voice tag — show "Your voice" when applicable */}
                          {voice === "custom" && (
                            <View
                              style={[
                                styles.voiceTag,
                                {
                                  backgroundColor: "rgba(212,175,55,0.18)",
                                  borderColor: colors.gold,
                                },
                              ]}
                            >
                              <Feather
                                name="mic"
                                size={10}
                                color={colors.gold}
                              />
                              <Text
                                style={[
                                  styles.voiceTagText,
                                  { color: colors.gold },
                                ]}
                              >
                                Your voice
                              </Text>
                            </View>
                          )}

                          {/* Add to queue */}
                          <Pressable
                            onPress={(e) => {
                              e.stopPropagation();
                              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                              addToQueue(index);
                            }}
                            style={({ pressed }) => [
                              styles.cardQueueBtn,
                              {
                                backgroundColor: colors.highlight,
                                borderColor: colors.border,
                                opacity: pressed ? 0.7 : 1,
                              },
                            ]}
                            hitSlop={8}
                          >
                            <Feather
                              name="list"
                              size={13}
                              color={colors.creamMuted}
                            />
                          </Pressable>

                          {/* Loop this meditation (loop-one mode) */}
                          <Pressable
                            onPress={(e) => {
                              e.stopPropagation();
                              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                              loopMeditation(index);
                            }}
                            style={({ pressed }) => [
                              styles.cardQueueBtn,
                              {
                                backgroundColor:
                                  isActive && loopMode === "one"
                                    ? "rgba(212,175,55,0.18)"
                                    : colors.highlight,
                                borderColor:
                                  isActive && loopMode === "one"
                                    ? colors.gold
                                    : colors.border,
                                opacity: pressed ? 0.7 : 1,
                              },
                            ]}
                            hitSlop={8}
                          >
                            <Feather
                              name="repeat"
                              size={13}
                              color={
                                isActive && loopMode === "one"
                                  ? colors.gold
                                  : colors.creamMuted
                              }
                            />
                          </Pressable>

                          <View
                            style={[
                              styles.cardPlayIcon,
                              {
                                backgroundColor: isActive
                                  ? colors.gold
                                  : colors.highlight,
                                borderColor: isActive
                                  ? colors.gold
                                  : colors.border,
                              },
                            ]}
                          >
                            <Feather
                              name={isActive ? "pause" : "play"}
                              size={15}
                              color={isActive ? colors.deepNavy : colors.gold}
                            />
                          </View>
                        </View>
                      </View>

                      <Text
                        numberOfLines={2}
                        style={[
                          styles.cardText,
                          {
                            color: colors.creamMuted,
                            fontFamily: "Inter_400Regular",
                          },
                        ]}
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
    flex: 1,
  },
  upgradeCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
    marginBottom: 20,
  },
  upgradeIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  upgradeText: { flex: 1 },
  upgradeTitle: { fontSize: 14, marginBottom: 3 },
  upgradeSubtitle: { fontSize: 12, lineHeight: 16 },
  ownerCard: {
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
    borderStyle: "dashed",
    marginBottom: 16,
    gap: 10,
  },
  ownerHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  ownerBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  ownerBadgeText: {
    fontSize: 9,
    letterSpacing: 0.8,
  },
  ownerCardTitle: {
    fontSize: 14,
    flex: 1,
  },
  ownerCardSubtitle: {
    fontSize: 12,
    lineHeight: 17,
  },
  ownerBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
    borderRadius: 10,
  },
  ownerBtnText: {
    fontSize: 14,
  },
  ownerProgressDetail: {
    fontSize: 12,
    lineHeight: 17,
    fontStyle: "italic",
  },
  ownerSummary: {
    gap: 4,
  },
  ownerSummaryLine: {
    fontSize: 12,
    lineHeight: 17,
  },
  ownerSummaryFailure: {
    fontSize: 11,
    lineHeight: 16,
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
    gap: 12,
  },
  categoryHeaderText: {
    flex: 1,
    minWidth: 0,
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
  cardTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
    marginBottom: 3,
  },
  cardTitle: {
    fontSize: 15,
    flexShrink: 1,
  },
  cardScripture: {
    fontSize: 12,
    letterSpacing: 0.4,
  },
  activePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  activePillText: {
    fontSize: 9,
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  cardActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  voiceTag: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
  },
  voiceTagText: {
    fontSize: 10,
    fontFamily: "Inter_500Medium",
  },
  cardQueueBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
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
