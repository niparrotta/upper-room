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
import { getMeditationArtwork } from "@/services/meditationArtwork";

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
    playMeditation,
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
  // Tab bar is ~84pt; leave generous breathing room so the last
  // meditation card never hides behind it on any device.
  const botPad = Platform.OS === "web" ? 34 + 140 : insets.bottom + 140;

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
              styles.eyebrow,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            LIBRARY
          </Text>
          <Text
            style={[
              styles.title,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            What do you need right now?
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
                backgroundColor: "rgba(255,255,255,0.025)",
                borderColor: "rgba(212,175,55,0.28)",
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
                    ownerGenStatus !== null
                      ? "rgba(255,255,255,0.04)"
                      : "rgba(212,175,55,0.16)",
                  borderColor: "rgba(212,175,55,0.40)",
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
                  <Feather name="zap" size={14} color={colors.gold} />
                  <Text
                    style={[
                      styles.ownerBtnText,
                      {
                        color: colors.gold,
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
                backgroundColor: colors.highlight,
                borderColor: "rgba(212,175,55,0.45)",
                opacity: pressed ? 0.92 : 1,
              },
            ]}
          >
            <View
              style={[
                styles.upgradeIcon,
                { backgroundColor: "rgba(212,175,55,0.18)", borderColor: colors.gold },
              ]}
            >
              <Feather name="mic" size={16} color={colors.gold} />
            </View>
            <View style={styles.upgradeText}>
              <Text
                style={[
                  styles.upgradeEyebrow,
                  { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                FREE · ONE-TIME
              </Text>
              <Text
                style={[
                  styles.upgradeTitle,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Hear one in your own voice
              </Text>
              <Text
                style={[
                  styles.upgradeSubtitle,
                  { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
                ]}
              >
                Record once, pick a meditation, hear yourself meditate.
              </Text>
            </View>
            <Feather name="chevron-right" size={18} color={colors.gold} />
          </Pressable>
        )}

        {/* Now Playing card — sits above the global controls */}
        <NowPlayingCard />

        {/* Top-level actions — always visible per the premium-pass spec
            ("keep exactly two top-level actions in their current row").
            Labels and icons stay constant; only the underlying handlers
            decide whether the action toggles the queue on or off. The
            visual treatment is intentionally static so the row reads as
            two clean primary actions rather than mode switches. */}
        <View style={styles.globalControls}>
          <Pressable
            onPress={handlePlayAll}
            style={({ pressed }) => [
              styles.controlBtn,
              {
                backgroundColor: colors.gold,
                borderColor: colors.gold,
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Feather name="play" size={15} color={colors.deepNavy} />
            <Text
              style={[
                styles.controlBtnText,
                {
                  color: colors.deepNavy,
                  fontFamily: "Inter_600SemiBold",
                },
              ]}
            >
              Play All
            </Text>
          </Pressable>

          <Pressable
            onPress={handleLoopAll}
            style={({ pressed }) => [
              styles.controlBtn,
              {
                backgroundColor: "rgba(255,255,255,0.04)",
                borderColor: "rgba(212,175,55,0.30)",
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Feather name="repeat" size={15} color={colors.gold} />
            <Text
              style={[
                styles.controlBtnText,
                {
                  color: colors.gold,
                  fontFamily: "Inter_600SemiBold",
                },
              ]}
            >
              Loop All
            </Text>
          </Pressable>
        </View>

        {/* Category sections.
            Per-category Play / Stop button has been removed from the
            visible header per the premium-pass spec. The
            `playCategory` / `loopCategory` helpers in MeditationContext
            remain untouched and can be surfaced elsewhere later. */}
        {CATEGORIES.map((category) => {
          const meta = CATEGORY_META[category];
          const indices = categoryIndices(category);
          const meditationsInCategory = indices.map((i) => ({
            index: i,
            meditation: MEDITATIONS[i],
          }));
          return (
            <View key={category} style={styles.categorySection}>
              <View style={styles.categoryHeader}>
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

              {/* Meditations */}
              <View style={styles.cards}>
                {meditationsInCategory.map(({ index, meditation }) => {
                  const isActive =
                    currentMeditationIndex === index && isPlaying;
                  const voice = voiceForMeditation(meditation.id);
                  const artwork = getMeditationArtwork(meditation.scripture);

                  return (
                    <Pressable
                      key={meditation.id}
                      onPress={() => handleMeditationPress(index)}
                      style={({ pressed }) => [
                        styles.card,
                        {
                          backgroundColor: isActive
                            ? "rgba(212,175,55,0.10)"
                            : colors.card,
                          borderColor: isActive
                            ? "rgba(212,175,55,0.45)"
                            : "rgba(255,255,255,0.12)",
                          opacity: pressed ? 0.88 : 1,
                        },
                      ]}
                    >
                      <View style={styles.cardRow}>
                        {/* Artwork slot. Resolution order:
                            1. Scripture-driven lookup so any meditation
                               whose book has bundled artwork registered
                               (e.g. Psalms, 1 John, Philippians)
                               automatically picks it up with no
                               per-meditation wiring.
                            2. The original gradient placeholder so
                               untouched meditations don't regress. */}
                        <View
                          style={[
                            styles.cardThumb,
                            {
                              backgroundColor: "rgba(255,255,255,0.04)",
                              borderColor: isActive
                                ? "rgba(212,175,55,0.35)"
                                : "rgba(255,255,255,0.10)",
                            },
                          ]}
                        >
                          {artwork ? (
                            <Image
                              source={artwork}
                              style={StyleSheet.absoluteFillObject}
                              resizeMode="cover"
                            />
                          ) : (
                            <LinearGradient
                              colors={[
                                "rgba(30,42,64,0.55)",
                                "rgba(10,14,26,0.55)",
                              ]}
                              style={StyleSheet.absoluteFillObject}
                              start={{ x: 0, y: 0 }}
                              end={{ x: 1, y: 1 }}
                            />
                          )}
                          {/* Soft inner highlight: a faint top-left glow
                              fading into a darker bottom-right gives the
                              tile gentle interior depth so it reads as a
                              premium artwork chip rather than a flat
                              thumbnail. Sits on top of both the Image
                              and the gradient placeholder. */}
                          <LinearGradient
                            colors={[
                              "rgba(255,255,255,0.18)",
                              "rgba(255,255,255,0.00)",
                              "rgba(0,0,0,0.18)",
                            ]}
                            locations={[0, 0.55, 1]}
                            style={[
                              StyleSheet.absoluteFillObject,
                              { pointerEvents: "none" },
                            ]}
                            start={{ x: 0, y: 0 }}
                            end={{ x: 1, y: 1 }}
                          />
                        </View>

                        {/* Title / scripture / preview */}
                        <View style={styles.cardInfo}>
                          <Text
                            numberOfLines={1}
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
                          <Text
                            numberOfLines={1}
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
                          <View style={styles.cardMetaRow}>
                            <Text
                              numberOfLines={1}
                              style={[
                                styles.cardPreview,
                                {
                                  color: colors.creamMuted,
                                  fontFamily: "Inter_400Regular",
                                },
                              ]}
                            >
                              {meditation.text}
                            </Text>
                            {voice === "custom" && (
                              <View style={styles.voiceTag}>
                                <Feather
                                  name="mic"
                                  size={9}
                                  color={colors.gold}
                                />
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

                        {/* Single play / pause action */}
                        <View
                          style={[
                            styles.cardPlayIcon,
                            {
                              backgroundColor: isActive
                                ? colors.gold
                                : "rgba(212,175,55,0.10)",
                              borderColor: isActive
                                ? colors.gold
                                : "rgba(212,175,55,0.30)",
                            },
                          ]}
                        >
                          <Feather
                            name={isActive ? "pause" : "play"}
                            size={16}
                            color={isActive ? colors.deepNavy : colors.gold}
                          />
                        </View>
                      </View>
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
    marginBottom: 24,
    gap: 6,
  },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 2,
    textTransform: "uppercase",
  },
  title: {
    fontSize: 24,
    lineHeight: 31,
    letterSpacing: -0.2,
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
    gap: 14,
    paddingVertical: 14,
    paddingHorizontal: 14,
    borderRadius: 16,
    borderWidth: 1,
    marginBottom: 20,
  },
  upgradeIcon: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  upgradeText: { flex: 1, gap: 2 },
  upgradeEyebrow: {
    fontSize: 10,
    letterSpacing: 1.4,
    textTransform: "uppercase",
    marginBottom: 2,
  },
  upgradeTitle: { fontSize: 15, lineHeight: 20 },
  upgradeSubtitle: { fontSize: 12, lineHeight: 17 },
  ownerCard: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 14,
    borderWidth: 1,
    borderStyle: "dashed",
    marginBottom: 18,
    gap: 6,
    opacity: 0.7,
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
    fontSize: 13,
    flex: 1,
  },
  ownerCardSubtitle: {
    fontSize: 11,
    lineHeight: 16,
  },
  ownerBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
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
    marginBottom: 32,
  },
  controlBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 14,
    borderRadius: 16,
    borderWidth: 1,
  },
  controlBtnText: {
    fontSize: 14,
  },
  categorySection: {
    marginBottom: 56,
  },
  categoryHeader: {
    marginTop: 12,
    marginBottom: 6,
    gap: 3,
  },
  categoryName: {
    fontSize: 17,
  },
  categorySubtitle: {
    fontSize: 12,
    letterSpacing: 0.2,
  },
  cards: {
    gap: 12,
  },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 12,
    overflow: "hidden",
    // Soft, premium elevation — barely there but lifts the card off the
    // navy background. Combined with a faint light edge (borderColor on
    // each card instance) this reads as a calm, intentional surface.
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.36,
    shadowRadius: 16,
    elevation: 6,
  },
  cardRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
  },
  cardThumb: {
    width: 56,
    height: 56,
    borderRadius: 14,
    borderWidth: 1,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  cardInfo: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  cardTitle: {
    fontSize: 15,
    lineHeight: 19,
  },
  cardScripture: {
    fontSize: 11,
    letterSpacing: 0.4,
    lineHeight: 15,
  },
  cardMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 2,
  },
  cardPreview: {
    flex: 1,
    fontSize: 12,
    lineHeight: 16,
  },
  voiceTag: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: "rgba(212,175,55,0.12)",
  },
  voiceTagText: {
    fontSize: 9,
    letterSpacing: 0.4,
    textTransform: "uppercase",
  },
  cardPlayIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
});
