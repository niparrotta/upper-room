import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import React from "react";
import {
  Animated,
  Easing,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MINI_PLAYER_HEIGHT } from "@/components/MiniPlayer";
import { GlassCard } from "@/components/ui/GlassCard";
import { GoldButton } from "@/components/ui/GoldButton";
import { PremiumBackground } from "@/components/ui/PremiumBackground";
import { useAuth } from "@/context/AuthContext";
import { useMeditation } from "@/context/MeditationContext";
import { useColors } from "@/hooks/useColors";

const SCRIPTURE_PRELUDE = `"Do not conform to the pattern of this world, but be transformed by the `;
const SCRIPTURE_HIGHLIGHT = `renewing of your mind`;
const SCRIPTURE_TAIL = `. Then you will be able to test and approve what God's will is — his good, pleasing and perfect will."`;
const SCRIPTURE_REF = "Romans 12:2";

const WHY_PARAGRAPHS = [
  "Romans 12:2 isn't just another meditation app. It's built on a single belief — that what you repeatedly hear shapes what you become.",
  "Each meditation is crafted from scripture, designed to be heard daily. Through stillness and repetition, truth begins to take root — quieting anxious thoughts and renewing your mind from the inside out.",
  "And when you hear it in your own voice, something shifts. Belief stops being an idea. It becomes yours.",
];

const HOW_TO_USE: {
  icon: React.ComponentProps<typeof Feather>["name"];
  title: string;
  desc: string;
}[] = [
  {
    icon: "headphones",
    title: "Listen Daily",
    desc: "Press play once a day. Let all four meditations move through you — at your desk, on a walk, or as you wake.",
  },
  {
    icon: "mic",
    title: "Use Your Voice",
    desc: "Record a short sample and hear scripture spoken back in your own voice. This is where it becomes personal.",
  },
  {
    icon: "repeat",
    title: "Loop & Rest",
    desc: "Turn on loop and let the Word play softly as you work, pray, or fall asleep.",
  },
];

const TRUST_CHIPS: {
  icon: React.ComponentProps<typeof Feather>["name"];
  label: string;
}[] = [
  { icon: "clock", label: "10 minutes a day" },
  { icon: "trending-up", label: "Built for consistency" },
  { icon: "book-open", label: "Scripture centered" },
];

const BEGIN_FREE_LINES = [
  "All four meditations, free.",
  "Hear them in the default voice as often as you'd like.",
  "Try one meditation in your own voice — on us.",
];

export default function AboutScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { currentTrack } = useMeditation();
  const { user } = useAuth();

  // Hide the "Hear it in your own voice" CTA once the signed-in user
  // already has a saved custom voice (Task #443). Mirrors the same
  // `customVoiceId` check used by Profile / PostUpgradeVoiceCard / the
  // Library screen so the surfaces stay consistent. Signed-out users
  // (no `user`) and signed-in users without a voice still see the card.
  const hasOwnVoice = Boolean(user?.customVoiceId);

  const handleContactSupport = () => {
    Haptics.selectionAsync().catch(() => {});
    router.push("/contact-support");
  };

  const handleTryYourVoice = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    // Mirrors the Profile tab's "Try Your Voice" routing: signed-in
    // users go straight into the voice flow (upgrade picker), signed-out
    // users go to auth with entry=tryVoice so post-sign-in routing
    // continues into the voice flow instead of dropping them on Profile.
    if (user) {
      router.push("/upgrade");
    } else {
      router.push("/upgrade/auth?entry=tryVoice");
    }
  };

  const handleExploreLibrary = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    router.push("/(tabs)/library");
  };

  const topPad = Platform.OS === "web" ? 67 + 16 : insets.top + 16;
  const baseBotPad = Platform.OS === "web" ? 34 + 220 : insets.bottom + 220;
  // Reserve extra space at the bottom so the mini player never covers
  // the last row when audio is loaded.
  const botPad = baseBotPad + (currentTrack ? MINI_PLAYER_HEIGHT + 16 : 0);

  return (
    <View style={[styles.container, { backgroundColor: colors.deepNavy }]}>
      <PremiumBackground glowStrength="strong" />
      {/* Extra atmospheric layers — a hero-anchored gold radial and a
          quiet lower-page navy deepen so the whole page reads more
          cinematic than the default backdrop. Painted underneath the
          ScrollView so they don't intercept any taps. */}
      <View pointerEvents="none" style={StyleSheet.absoluteFillObject}>
        <LinearGradient
          colors={["rgba(212,176,113,0.16)", "rgba(212,176,113,0)"]}
          start={{ x: 0.5, y: 0.05 }}
          end={{ x: 0.5, y: 0.5 }}
          style={styles.heroGlow}
        />
        <LinearGradient
          colors={["rgba(7,11,22,0)", "rgba(7,11,22,0.55)"]}
          start={{ x: 0.5, y: 0.6 }}
          end={{ x: 0.5, y: 1 }}
          style={StyleSheet.absoluteFillObject}
        />
      </View>

      <ScrollView
        contentContainerStyle={[
          styles.scroll,
          { paddingTop: topPad, paddingBottom: botPad },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* Hero */}
        <FadeInUp delay={0}>
          <View style={styles.hero}>
            {/* Soft gold ambient halo behind the headline */}
            <View pointerEvents="none" style={styles.heroHalo}>
              <LinearGradient
                colors={["rgba(212,176,113,0.22)", "rgba(212,176,113,0)"]}
                start={{ x: 0.5, y: 0 }}
                end={{ x: 0.5, y: 1 }}
                style={StyleSheet.absoluteFillObject}
              />
            </View>
            <Text
              style={[
                styles.eyebrow,
                { color: colors.gold, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              ABOUT
            </Text>
            <Text
              style={[
                styles.heroTitle,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Renew your mind{"\n"}daily.
            </Text>
            <Text
              style={[
                styles.heroSubtitle,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              Scripture-based meditations to help you quiet your mind,
              steady your spirit, and live anchored in truth.
            </Text>
            <ShimmerPill label="Romans 12:2" colors={colors} />
          </View>
        </FadeInUp>

        {/* Foundation Verse — centerpiece */}
        <FadeInUp delay={80}>
          <GlassCard
            emphasis
            lifted
            borderColor="rgba(212,176,113,0.55)"
            style={styles.scriptureCard}
          >
            {/* Inner soft glow */}
            <LinearGradient
              colors={[
                "rgba(212,176,113,0.18)",
                "rgba(212,176,113,0.04)",
                "transparent",
              ]}
              locations={[0, 0.5, 1]}
              style={StyleSheet.absoluteFillObject}
              start={{ x: 0.5, y: 0 }}
              end={{ x: 0.5, y: 1 }}
            />
            {/* Gold edge shimmer along the top of the card */}
            <ShimmerEdge />
            <Text
              style={[
                styles.foundationLabel,
                { color: colors.gold, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              FOUNDATION VERSE
            </Text>
            <Text
              style={[
                styles.scriptureText,
                { color: colors.cream, fontFamily: "Inter_400Regular" },
              ]}
            >
              {SCRIPTURE_PRELUDE}
              <Text
                style={[
                  styles.scriptureHighlight,
                  { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {SCRIPTURE_HIGHLIGHT}
              </Text>
              {SCRIPTURE_TAIL}
            </Text>
            <View style={styles.scriptureFooterRow}>
              <View
                style={[
                  styles.scriptureRule,
                  { backgroundColor: "rgba(212,176,113,0.55)" },
                ]}
              />
              <Text
                style={[
                  styles.scriptureRef,
                  { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {SCRIPTURE_REF}
              </Text>
            </View>
          </GlassCard>
        </FadeInUp>

        {/* Why This Exists */}
        <FadeInUp delay={140}>
          <SectionHeader
            title="Why This Exists"
            subtitle="Truth repeated becomes belief."
            colors={colors}
          />
          <GlassCard padded style={styles.card}>
            {WHY_PARAGRAPHS.map((p, i) => (
              <Text
                key={i}
                style={[
                  styles.body,
                  { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
                ]}
              >
                {p}
              </Text>
            ))}
          </GlassCard>
        </FadeInUp>

        {/* How To Use Daily */}
        <FadeInUp delay={200}>
          <SectionHeader
            title="How To Use Daily"
            subtitle="Three simple habits that create renewal."
            colors={colors}
          />
          <View style={styles.howList}>
            {HOW_TO_USE.map((item, i) => (
              <FadeInUp key={item.title} delay={240 + i * 60}>
                <PressableScale>
                  <GlassCard lifted style={styles.howCard}>
                    <View style={styles.howIconHaloWrap}>
                      <View
                        style={[
                          styles.howIconHalo,
                          { backgroundColor: "rgba(212,176,113,0.10)" },
                        ]}
                      />
                      <View
                        style={[
                          styles.howIcon,
                          {
                            backgroundColor: "rgba(212,176,113,0.18)",
                            borderColor: "rgba(212,176,113,0.45)",
                          },
                        ]}
                      >
                        <Feather
                          name={item.icon}
                          size={20}
                          color={colors.gold}
                        />
                      </View>
                    </View>
                    <View style={styles.howText}>
                      <Text
                        style={[
                          styles.howTitle,
                          {
                            color: colors.cream,
                            fontFamily: "Inter_600SemiBold",
                          },
                        ]}
                      >
                        {item.title}
                      </Text>
                      <Text
                        style={[
                          styles.howDesc,
                          {
                            color: colors.creamMuted,
                            fontFamily: "Inter_400Regular",
                          },
                        ]}
                      >
                        {item.desc}
                      </Text>
                    </View>
                  </GlassCard>
                </PressableScale>
              </FadeInUp>
            ))}
          </View>
        </FadeInUp>

        {/* Why people stay — trust chips */}
        <FadeInUp delay={420}>
          <SectionHeader
            title="Why people stay"
            subtitle="The small reasons it earns a place in your day."
            colors={colors}
          />
          <View style={styles.chipRow}>
            {TRUST_CHIPS.map((chip) => (
              <View
                key={chip.label}
                style={[
                  styles.chip,
                  {
                    backgroundColor: "rgba(212,176,113,0.10)",
                    borderColor: "rgba(212,176,113,0.42)",
                  },
                ]}
              >
                <Feather name={chip.icon} size={11} color={colors.gold} />
                <Text
                  style={[
                    styles.chipText,
                    {
                      color: colors.cream,
                      fontFamily: "Inter_500Medium",
                    },
                  ]}
                >
                  {chip.label}
                </Text>
              </View>
            ))}
          </View>
        </FadeInUp>

        {/* Begin Free — conversion card */}
        <FadeInUp delay={500}>
          <SectionHeader
            title="Begin Free"
            subtitle="Experience renewal before upgrading."
            colors={colors}
          />
          <GlassCard
            emphasis
            lifted
            padded
            borderColor="rgba(212,176,113,0.42)"
            style={styles.beginCard}
          >
            <View style={styles.beginLines}>
              {BEGIN_FREE_LINES.map((line, i) => (
                <View key={i} style={styles.beginLineRow}>
                  <View
                    style={[
                      styles.beginBullet,
                      { backgroundColor: colors.gold },
                    ]}
                  />
                  <Text
                    style={[
                      styles.beginLineText,
                      {
                        color: colors.cream,
                        fontFamily: "Inter_500Medium",
                      },
                    ]}
                  >
                    {line}
                  </Text>
                </View>
              ))}
            </View>
            <GoldButton
              label="Explore Library"
              icon="play"
              onPress={handleExploreLibrary}
              accessibilityHint="Opens the Library tab to browse all meditations"
              style={styles.beginCta}
            />
            <Text
              style={[
                styles.beginSecondary,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              Premium unlocks the full voice experience.
            </Text>
          </GlassCard>
        </FadeInUp>

        {/* Support cluster */}
        <FadeInUp delay={580}>
          <SectionHeader
            title="Need Help?"
            subtitle="We're here for questions, feedback, or support."
            colors={colors}
          />

          {/* Try your voice CTA — drives users into the voice flow.
              Hidden once the signed-in user already has a saved custom
              voice (Task #443) so the page stops prompting them to do
              something they've already done. The card reappears
              automatically if the voice is later deleted because
              `user.customVoiceId` flips back to null. */}
          {!hasOwnVoice && (
            <GlassCard padded lifted style={styles.tryVoiceCard}>
              <View style={styles.tryVoiceTop}>
                <View
                  style={[
                    styles.howIcon,
                    {
                      backgroundColor: "rgba(212,176,113,0.18)",
                      borderColor: "rgba(212,176,113,0.45)",
                    },
                  ]}
                >
                  <Feather name="mic" size={18} color={colors.gold} />
                </View>
                <View style={styles.tryVoiceText}>
                  <Text
                    style={[
                      styles.cardTitle,
                      { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                    ]}
                  >
                    Hear it in your own voice
                  </Text>
                  <Text
                    style={[
                      styles.body,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_400Regular",
                      },
                    ]}
                  >
                    Record a short sample and hear scripture spoken back to
                    you in your own voice.
                  </Text>
                </View>
              </View>
              <GoldButton
                label="Try your voice"
                icon="mic"
                onPress={handleTryYourVoice}
                accessibilityHint="Opens the voice recording flow"
                style={{ marginTop: 14 }}
              />
            </GlassCard>
          )}

          <PressableScale>
            <Pressable
              onPress={handleContactSupport}
              accessibilityRole="button"
              accessibilityLabel="Contact support"
              accessibilityHint="Opens an in-app form to send us a message"
              style={({ pressed }) => [
                styles.supportRow,
                {
                  backgroundColor: "rgba(255,255,255,0.025)",
                  borderColor: "rgba(212,176,113,0.32)",
                  opacity: pressed ? 0.88 : 1,
                },
              ]}
            >
              <View
                style={[
                  styles.supportIcon,
                  {
                    backgroundColor: "rgba(212,176,113,0.16)",
                    borderColor: "rgba(212,176,113,0.42)",
                  },
                ]}
              >
                <Feather
                  name="message-circle"
                  size={18}
                  color={colors.gold}
                />
              </View>
              <View style={styles.supportText}>
                <Text
                  style={[
                    styles.cardTitle,
                    { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  Contact Support
                </Text>
                <Text
                  style={[
                    styles.body,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_400Regular",
                    },
                  ]}
                >
                  Send us a message and we'll get back to you.
                </Text>
              </View>
              <Feather
                name="chevron-right"
                size={16}
                color={colors.creamMuted}
              />
            </Pressable>
          </PressableScale>
        </FadeInUp>
      </ScrollView>
    </View>
  );
}

// ── Internal building blocks ────────────────────────────────────────

interface SectionHeaderProps {
  title: string;
  subtitle: string;
  colors: ReturnType<typeof useColors>;
}

function SectionHeader({ title, subtitle, colors }: SectionHeaderProps) {
  return (
    <View style={styles.sectionHeader}>
      <Text
        style={[
          styles.sectionTitle,
          { color: colors.cream, fontFamily: "Inter_600SemiBold" },
        ]}
      >
        {title}
      </Text>
      <Text
        style={[
          styles.sectionSubtitle,
          { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
        ]}
      >
        {subtitle}
      </Text>
    </View>
  );
}

/**
 * FadeInUp
 * ────────
 * Lightweight on-mount entrance animation: cards fade in while
 * sliding up by 12px. Honors a configurable delay so a chain of
 * cards can stagger naturally. No external animation library — uses
 * the same Animated API the rest of the app already relies on.
 */
function FadeInUp({
  delay = 0,
  children,
}: {
  delay?: number;
  children: React.ReactNode;
}) {
  const opacity = React.useRef(new Animated.Value(0)).current;
  const translateY = React.useRef(new Animated.Value(12)).current;

  React.useEffect(() => {
    Animated.parallel([
      Animated.timing(opacity, {
        toValue: 1,
        duration: 520,
        delay,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(translateY, {
        toValue: 0,
        duration: 520,
        delay,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
    ]).start();
  }, [opacity, translateY, delay]);

  return (
    <Animated.View style={{ opacity, transform: [{ translateY }] }}>
      {children}
    </Animated.View>
  );
}

/**
 * PressableScale
 * ──────────────
 * Wraps an arbitrary child in a press-scale lift so cards feel
 * tactile when tapped. When `onPress` is omitted the wrapper just
 * adds the scale feedback without intercepting taps — so children
 * with their own Pressables (e.g. the Support row) keep working.
 */
function PressableScale({
  children,
  onPress,
  hapticless = false,
}: {
  children: React.ReactNode;
  onPress?: () => void;
  hapticless?: boolean;
}) {
  const scale = React.useRef(new Animated.Value(1)).current;

  const animateTo = (target: number) => {
    Animated.timing(scale, {
      toValue: target,
      duration: 120,
      easing: Easing.out(Easing.quad),
      useNativeDriver: true,
    }).start();
  };

  const handlePressIn = () => {
    if (!hapticless) Haptics.selectionAsync().catch(() => {});
    animateTo(0.985);
  };
  const handlePressOut = () => animateTo(1);

  if (!onPress) {
    // Decorative wrapper — children own their own taps. We listen to
    // touch events on a transparent overlay so the scale still
    // animates when the user presses anywhere on the card.
    return (
      <Animated.View
        style={{ transform: [{ scale }] }}
        onTouchStart={() => animateTo(0.985)}
        onTouchEnd={() => animateTo(1)}
        onTouchCancel={() => animateTo(1)}
      >
        {children}
      </Animated.View>
    );
  }

  return (
    <Animated.View style={{ transform: [{ scale }] }}>
      <Pressable
        onPress={onPress}
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
      >
        {children}
      </Pressable>
    </Animated.View>
  );
}

/**
 * ShimmerPill
 * ───────────
 * Small floating "Romans 12:2" badge that sits below the hero
 * headline. The pill itself is static; a slow horizontal sheen
 * sweeps across it every few seconds to lend the gold accent a
 * subtle alive quality.
 */
function ShimmerPill({
  label,
  colors,
}: {
  label: string;
  colors: ReturnType<typeof useColors>;
}) {
  const shimmer = React.useRef(new Animated.Value(0)).current;

  React.useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(shimmer, {
          toValue: 1,
          duration: 2200,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.delay(2400),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [shimmer]);

  const translateX = shimmer.interpolate({
    inputRange: [0, 1],
    outputRange: [-60, 120],
  });

  return (
    <View
      style={[
        styles.heroBadge,
        {
          backgroundColor: "rgba(212,176,113,0.10)",
          borderColor: "rgba(212,176,113,0.45)",
        },
      ]}
    >
      <Feather name="book-open" size={11} color={colors.gold} />
      <Text
        style={[
          styles.heroBadgeText,
          { color: colors.gold, fontFamily: "Inter_600SemiBold" },
        ]}
      >
        {label}
      </Text>
      <Animated.View
        pointerEvents="none"
        style={[
          styles.heroBadgeShimmer,
          { transform: [{ translateX }, { rotate: "16deg" }] },
        ]}
      >
        <LinearGradient
          colors={[
            "rgba(255,255,255,0)",
            "rgba(255,255,255,0.35)",
            "rgba(255,255,255,0)",
          ]}
          start={{ x: 0, y: 0.5 }}
          end={{ x: 1, y: 0.5 }}
          style={StyleSheet.absoluteFillObject}
        />
      </Animated.View>
    </View>
  );
}

/**
 * ShimmerEdge
 * ───────────
 * Slow horizontal gold sheen that drifts along the top edge of the
 * Foundation Verse card so the gold border feels alive without
 * being distracting.
 */
function ShimmerEdge() {
  const shimmer = React.useRef(new Animated.Value(0)).current;

  React.useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(shimmer, {
          toValue: 1,
          duration: 3000,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.delay(2800),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [shimmer]);

  const translateX = shimmer.interpolate({
    inputRange: [0, 1],
    outputRange: [-160, 320],
  });

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.scriptureShimmer,
        { transform: [{ translateX }, { rotate: "12deg" }] },
      ]}
    >
      <LinearGradient
        colors={[
          "rgba(212,176,113,0)",
          "rgba(212,176,113,0.42)",
          "rgba(212,176,113,0)",
        ]}
        start={{ x: 0, y: 0.5 }}
        end={{ x: 1, y: 0.5 }}
        style={StyleSheet.absoluteFillObject}
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scroll: { paddingHorizontal: 20 },

  // Page-level atmospheric glow underneath the hero
  heroGlow: {
    position: "absolute",
    top: 0,
    left: -40,
    right: -40,
    height: 360,
  },

  // Hero
  hero: {
    paddingTop: 8,
    paddingBottom: 6,
    gap: 12,
  },
  heroHalo: {
    position: "absolute",
    top: -16,
    left: -32,
    right: -32,
    height: 200,
    borderRadius: 200,
    overflow: "hidden",
  },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 1.8,
    textTransform: "uppercase",
  },
  heroTitle: {
    fontSize: 34,
    lineHeight: 40,
    letterSpacing: -0.8,
  },
  heroSubtitle: {
    fontSize: 14,
    lineHeight: 22,
    maxWidth: 540,
    marginTop: 2,
  },
  heroBadge: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderRadius: 999,
    borderWidth: 1,
    marginTop: 6,
    overflow: "hidden",
  },
  heroBadgeText: {
    fontSize: 10,
    letterSpacing: 1.4,
  },
  heroBadgeShimmer: {
    position: "absolute",
    top: -6,
    bottom: -6,
    width: 36,
  },

  // Foundation Verse — centerpiece
  scriptureCard: {
    borderRadius: 24,
    borderWidth: 1,
    paddingVertical: 28,
    paddingHorizontal: 24,
    marginTop: 28,
    overflow: "hidden",
    gap: 16,
    shadowColor: "#C9A96E",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.22,
    shadowRadius: 22,
    elevation: 8,
  },
  scriptureShimmer: {
    position: "absolute",
    top: -8,
    height: 16,
    width: 110,
    left: 0,
  },
  foundationLabel: {
    fontSize: 10,
    letterSpacing: 2.2,
    textTransform: "uppercase",
  },
  scriptureText: {
    fontSize: 17,
    lineHeight: 28,
    fontStyle: "italic",
    letterSpacing: 0.1,
  },
  scriptureHighlight: {
    fontStyle: "normal",
    letterSpacing: 0.2,
  },
  scriptureFooterRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 4,
  },
  scriptureRule: {
    width: 22,
    height: 1,
  },
  scriptureRef: {
    fontSize: 12,
    letterSpacing: 1.2,
    textTransform: "uppercase",
  },

  // Section headers
  sectionHeader: {
    gap: 4,
    marginTop: 40,
    marginBottom: 16,
  },
  sectionTitle: {
    fontSize: 20,
    lineHeight: 26,
    letterSpacing: -0.3,
  },
  sectionSubtitle: {
    fontSize: 13,
    lineHeight: 18,
  },

  // Generic body card
  card: {
    borderRadius: 20,
    borderWidth: 1,
    paddingHorizontal: 20,
    paddingVertical: 20,
    gap: 14,
  },
  cardTitle: {
    fontSize: 16,
    lineHeight: 22,
    letterSpacing: -0.2,
  },
  body: {
    fontSize: 14,
    lineHeight: 22,
    maxWidth: 540,
  },

  // How To Use Daily
  howList: { gap: 14 },
  howCard: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 18,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 16,
  },
  howIconHaloWrap: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 2,
  },
  howIconHalo: {
    position: "absolute",
    width: 56,
    height: 56,
    borderRadius: 28,
  },
  howIcon: {
    width: 44,
    height: 44,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  howText: { flex: 1, gap: 6 },
  howTitle: {
    fontSize: 16,
    lineHeight: 22,
    letterSpacing: -0.2,
  },
  howDesc: {
    fontSize: 13,
    lineHeight: 20,
    maxWidth: 520,
  },

  // Trust chips
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 7,
    paddingHorizontal: 11,
    borderRadius: 999,
    borderWidth: 1,
  },
  chipText: {
    fontSize: 12,
    letterSpacing: 0.3,
  },

  // Begin Free
  beginCard: {
    borderRadius: 22,
    borderWidth: 1,
    paddingHorizontal: 22,
    paddingVertical: 22,
    gap: 16,
  },
  beginLines: { gap: 8 },
  beginLineRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  beginBullet: {
    width: 5,
    height: 5,
    borderRadius: 5,
  },
  beginLineText: {
    fontSize: 14,
    lineHeight: 20,
    letterSpacing: 0.1,
  },
  beginCta: {
    marginTop: 4,
  },
  beginSecondary: {
    fontSize: 12,
    lineHeight: 16,
    textAlign: "center",
    marginTop: -4,
  },

  // Try-your-voice card (kept inside the Support cluster)
  tryVoiceCard: {
    borderRadius: 20,
    borderWidth: 1,
    paddingHorizontal: 18,
    paddingVertical: 18,
    gap: 12,
    marginBottom: 14,
  },
  tryVoiceTop: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 14,
  },
  tryVoiceText: { flex: 1, gap: 6 },

  // Support row
  supportRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    borderRadius: 20,
    borderWidth: 1,
    paddingHorizontal: 18,
    paddingVertical: 18,
  },
  supportIcon: {
    width: 42,
    height: 42,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  supportText: { flex: 1, gap: 4 },
});
