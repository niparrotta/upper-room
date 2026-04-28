import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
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

import { MINI_PLAYER_HEIGHT } from "@/components/MiniPlayer";
import { useAuth } from "@/context/AuthContext";
import { useMeditation } from "@/context/MeditationContext";
import { useColors } from "@/hooks/useColors";

const SCRIPTURE_BODY = `"Do not conform to the pattern of this world, but be transformed by the renewing of your mind. Then you will be able to test and approve what God's will is — his good, pleasing and perfect will."`;
const SCRIPTURE_REF = "— Romans 12:2";

const HOW_TO_USE: {
  icon: React.ComponentProps<typeof Feather>["name"];
  title: string;
  desc: string;
}[] = [
  {
    icon: "headphones",
    title: "Daily Listening",
    desc: "Listen to all four meditations each day. Use loop and let them play in the background or while your phone is locked.",
  },
  {
    icon: "mic",
    title: "Your Own Voice",
    desc: "Record a short sample and hear a meditation in your voice. This is where it becomes personal.",
  },
  {
    icon: "repeat",
    title: "Loop & Rest",
    desc: "Enable looping and let the Word play as you rest or fall asleep.",
  },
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

  const topPad = Platform.OS === "web" ? 67 + 16 : insets.top + 16;
  const baseBotPad = Platform.OS === "web" ? 34 + 220 : insets.bottom + 220;
  // Reserve extra space at the bottom so the mini player never covers
  // the last row when audio is loaded.
  const botPad = baseBotPad + (currentTrack ? MINI_PLAYER_HEIGHT + 16 : 0);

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
        {/* Hero header — mirrors Library */}
        <View style={styles.header}>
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
              styles.title,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Built on the Word
          </Text>
          <Text
            style={[
              styles.headerSubtitle,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            How this app helps renew your mind
          </Text>
        </View>

        {/* Featured scripture card — the centerpiece */}
        <View
          style={[
            styles.scriptureCard,
            {
              backgroundColor: "rgba(255,255,255,0.025)",
              borderColor: "rgba(212,175,55,0.55)",
            },
          ]}
        >
          <LinearGradient
            colors={[colors.highlightStrong, "transparent"]}
            style={StyleSheet.absoluteFillObject}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
          />
          <View
            style={[
              styles.scriptureBadge,
              {
                backgroundColor: "rgba(212,175,55,0.16)",
                borderColor: "rgba(212,175,55,0.45)",
              },
            ]}
          >
            <Feather name="book-open" size={16} color={colors.gold} />
          </View>
          <Text
            style={[
              styles.scriptureText,
              { color: colors.cream, fontFamily: "Inter_400Regular" },
            ]}
          >
            {SCRIPTURE_BODY}
          </Text>
          <Text
            style={[
              styles.scriptureRef,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            {SCRIPTURE_REF}
          </Text>
        </View>

        {/* Try your voice CTA — drives users into the voice flow.
            Hidden once the signed-in user already has a saved custom
            voice (Task #443) so the page stops prompting them to do
            something they've already done. The card reappears
            automatically if the voice is later deleted because
            `user.customVoiceId` flips back to null. */}
        {!hasOwnVoice && (
          <View
            style={[
              styles.ctaCard,
              {
                backgroundColor: "rgba(255,255,255,0.025)",
                borderColor: "rgba(212,175,55,0.28)",
              },
            ]}
          >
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
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              Record a short sample and hear a meditation in your own voice.
              What you repeatedly hear becomes what you believe.
            </Text>
            <Pressable
              onPress={handleTryYourVoice}
              accessibilityRole="button"
              accessibilityLabel="Try your voice"
              accessibilityHint="Opens the voice recording flow"
              style={({ pressed }) => [
                styles.ctaButton,
                {
                  backgroundColor: colors.gold,
                  opacity: pressed ? 0.85 : 1,
                  transform: [{ scale: pressed ? 0.98 : 1 }],
                },
              ]}
            >
              <Feather name="mic" size={16} color={colors.deepNavy} />
              <Text
                style={[
                  styles.ctaButtonText,
                  { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Try your voice
              </Text>
            </Pressable>
          </View>
        )}

        {/* About This App section */}
        <SectionHeader
          title="About This App"
          subtitle="Why these meditations exist"
          colors={colors}
        />
        <View
          style={[
            styles.card,
            {
              backgroundColor: "rgba(255,255,255,0.025)",
              borderColor: "rgba(212,175,55,0.28)",
            },
          ]}
        >
          <Text
            style={[
              styles.body,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Romans 12:2 is a meditation app built on the Word of God. Each
            meditation is crafted from scripture to help renew your mind
            through repetition, stillness, and belief.
          </Text>
          <Text
            style={[
              styles.body,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            What you repeatedly hear shapes your thinking. Hearing truth in
            your own voice helps it go deeper.
          </Text>
          <Text
            style={[
              styles.body,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            These meditations are designed to calm your mind and strengthen
            your belief daily.
          </Text>
        </View>

        {/* How to Use section */}
        <SectionHeader
          title="How to Use"
          subtitle="Three simple ways to make this a daily practice"
          colors={colors}
        />
        <View style={styles.howList}>
          {HOW_TO_USE.map((item) => (
            <View
              key={item.title}
              style={[
                styles.howCard,
                {
                  backgroundColor: "rgba(255,255,255,0.025)",
                  borderColor: "rgba(212,175,55,0.28)",
                },
              ]}
            >
              <View
                style={[
                  styles.howIcon,
                  {
                    backgroundColor: "rgba(212,175,55,0.16)",
                    borderColor: "rgba(212,175,55,0.40)",
                  },
                ]}
              >
                <Feather name={item.icon} size={20} color={colors.gold} />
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
            </View>
          ))}
        </View>

        {/* Free Forever section */}
        <SectionHeader
          title="Start Free"
          subtitle="Try the core experience free"
          colors={colors}
        />
        <View
          style={[
            styles.card,
            {
              backgroundColor: "rgba(255,255,255,0.025)",
              borderColor: "rgba(212,175,55,0.28)",
            },
          ]}
        >
          <Text
            style={[
              styles.cardTitle,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Start free, upgrade when you're ready.
          </Text>
          <Text
            style={[
              styles.body,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            All four meditations are available in the default voice. You can
            also try one meditation in your own voice.
          </Text>
        </View>

        {/* Support section — opens the in-app contact form (Task #409).
            Available without sign-in so anyone who can reach this
            screen can reach support. */}
        <SectionHeader
          title="Support"
          subtitle="Questions, feedback, or trouble? We'd love to hear from you."
          colors={colors}
        />
        <Pressable
          onPress={handleContactSupport}
          accessibilityRole="button"
          accessibilityLabel="Contact support"
          accessibilityHint="Opens an in-app form to send us a message"
          style={({ pressed }) => [
            styles.card,
            styles.supportCard,
            {
              backgroundColor: "rgba(255,255,255,0.025)",
              borderColor: "rgba(212,175,55,0.28)",
              opacity: pressed ? 0.85 : 1,
            },
          ]}
        >
          <View
            style={[
              styles.supportIcon,
              {
                backgroundColor: "rgba(212,175,55,0.16)",
                borderColor: "rgba(212,175,55,0.40)",
              },
            ]}
          >
            <Feather name="message-circle" size={18} color={colors.gold} />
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
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              Send us a message and we'll get back to you.
            </Text>
          </View>
          <Feather
            name="chevron-right"
            size={18}
            color={colors.creamMuted}
          />
        </Pressable>
      </ScrollView>
    </View>
  );
}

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

const styles = StyleSheet.create({
  container: { flex: 1 },
  scroll: { paddingHorizontal: 20 },

  // Hero header — matches Library
  header: { marginBottom: 20, gap: 6 },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 1.6,
    textTransform: "uppercase",
  },
  title: {
    fontSize: 26,
    lineHeight: 32,
    letterSpacing: -0.4,
  },
  headerSubtitle: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: 2,
  },

  // Featured scripture card — bigger padding, stronger gold edge, glow
  scriptureCard: {
    borderRadius: 20,
    borderWidth: 1,
    paddingVertical: 24,
    paddingHorizontal: 22,
    marginTop: 14,
    overflow: "hidden",
    gap: 14,
    shadowColor: "#C9A96E",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.18,
    shadowRadius: 16,
    elevation: 6,
  },
  scriptureBadge: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  scriptureText: {
    fontSize: 16,
    lineHeight: 26,
    fontStyle: "italic",
  },
  scriptureRef: {
    fontSize: 12,
    letterSpacing: 0.6,
  },

  // Section headers — matches Library
  sectionHeader: {
    gap: 4,
    marginTop: 32,
    marginBottom: 16,
  },
  sectionTitle: {
    fontSize: 18,
    lineHeight: 24,
    letterSpacing: -0.2,
  },
  sectionSubtitle: { fontSize: 12, lineHeight: 16 },

  // Card surface — matches Library
  card: {
    borderRadius: 20,
    borderWidth: 1,
    paddingHorizontal: 18,
    paddingVertical: 18,
    gap: 12,
  },
  cardTitle: {
    fontSize: 16,
    lineHeight: 22,
    letterSpacing: -0.2,
  },
  body: {
    fontSize: 13,
    lineHeight: 20,
    maxWidth: 520,
    paddingRight: 8,
  },

  // Compact CTA card — same surface treatment as the other cards on
  // this screen, just a touch tighter.
  ctaCard: {
    borderRadius: 20,
    borderWidth: 1,
    paddingHorizontal: 18,
    paddingVertical: 18,
    marginTop: 14,
    gap: 12,
  },
  ctaButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
    paddingHorizontal: 18,
    borderRadius: 12,
    marginTop: 2,
  },
  ctaButtonText: {
    fontSize: 14,
    letterSpacing: 0.2,
  },

  // How to Use cards — match Library mood/playlist row treatment
  howList: { gap: 12 },
  howCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 14,
  },
  howIcon: {
    width: 44,
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 2,
  },
  howText: { flex: 1 },
  howTitle: {
    fontSize: 15,
    marginBottom: 4,
  },
  howDesc: {
    fontSize: 13,
    lineHeight: 19,
    maxWidth: 520,
    paddingRight: 8,
  },

  // Support row — laid out horizontally inside the standard card surface
  // so it reads as a tappable, navigable row.
  supportCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
  },
  supportIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  supportText: { flex: 1, gap: 2 },
});
