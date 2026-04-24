import { Feather } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import React from "react";
import {
  Image,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MINI_PLAYER_HEIGHT } from "@/components/MiniPlayer";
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
    desc: "Listen to all four meditations each day. Enable loop and let them play from your locked phone.",
  },
  {
    icon: "mic",
    title: "Your Own Voice",
    desc: "Research shows affirmations are more powerful in your own voice. Record a short sample to hear one meditation in your own voice — free.",
  },
  {
    icon: "repeat",
    title: "Loop & Rest",
    desc: "Enable looping and fall asleep to the Word. Let it wash over your mind as you rest.",
  },
];

export default function AboutScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { currentTrack } = useMeditation();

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
            meditation is crafted from scripture and designed to renew your
            mind through repetition, stillness, and belief.
          </Text>
          <Text
            style={[
              styles.body,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Science and scripture agree: what we repeatedly hear and believe
            shapes who we become. These meditations are meant to be listened
            to daily — in the morning, before sleep, or in moments of anxiety.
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
          title="Free Forever"
          subtitle="Everything you need, no paywall"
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
            All four meditations, always free
          </Text>
          <Text
            style={[
              styles.body,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Peace, Anxiety, Healing, and Identity are completely free in our
            default voice. Record a short sample to hear one of them in your
            own voice, also free, and loop them endlessly to renew your mind.
          </Text>
        </View>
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
  },
});
