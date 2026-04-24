import { Feather } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import React from "react";
import {
  Image,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MINI_PLAYER_HEIGHT } from "@/components/MiniPlayer";
import { useMeditation } from "@/context/MeditationContext";
import { useColors } from "@/hooks/useColors";

const SCRIPTURE = `"Do not conform to the pattern of this world, but be transformed by the renewing of your mind. Then you will be able to test and approve what God's will is — his good, pleasing and perfect will."\n\n— Romans 12:2`;

export default function AboutScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { currentTrack } = useMeditation();

  const topPad = Platform.OS === "web" ? 67 + 20 : insets.top + 20;
  const baseBotPad = Platform.OS === "web" ? 34 + 100 : insets.bottom + 100;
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
        contentContainerStyle={[styles.scroll, { paddingTop: topPad, paddingBottom: botPad }]}
        showsVerticalScrollIndicator={false}
      >
        {/* Scripture card */}
        <View
          style={[
            styles.scriptureCard,
            {
              backgroundColor: "rgba(255,255,255,0.025)",
              borderColor: "rgba(212,175,55,0.40)",
            },
          ]}
        >
          <LinearGradient
            colors={[colors.highlightStrong, "transparent"]}
            style={StyleSheet.absoluteFillObject}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
          />
          <Text style={[styles.scriptureText, { color: colors.cream, fontFamily: "Inter_400Regular" }]}>
            {SCRIPTURE}
          </Text>
        </View>

        {/* About */}
        <Text style={[styles.sectionTitle, { color: colors.gold, fontFamily: "Inter_600SemiBold" }]}>
          About This App
        </Text>
        <Text style={[styles.body, { color: colors.creamMuted, fontFamily: "Inter_400Regular" }]}>
          Romans 12:2 is a meditation app built on the Word of God. Each meditation is crafted from scripture and designed to renew your mind through repetition, stillness, and belief.
        </Text>
        <Text style={[styles.body, { color: colors.creamMuted, fontFamily: "Inter_400Regular" }]}>
          Science and scripture agree: what we repeatedly hear and believe shapes who we become. These meditations are meant to be listened to daily — in the morning, before sleep, or in moments of anxiety.
        </Text>

        {/* How it works */}
        <Text style={[styles.sectionTitle, { color: colors.gold, fontFamily: "Inter_600SemiBold" }]}>
          How to Use
        </Text>

        {[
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
        ].map((item, i) => (
          <View
            key={i}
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
                  backgroundColor: colors.highlight,
                  borderColor: "rgba(212,175,55,0.40)",
                },
              ]}
            >
              <Feather name={item.icon as any} size={20} color={colors.gold} />
            </View>
            <View style={styles.howText}>
              <Text style={[styles.howTitle, { color: colors.cream, fontFamily: "Inter_600SemiBold" }]}>
                {item.title}
              </Text>
              <Text style={[styles.howDesc, { color: colors.creamMuted, fontFamily: "Inter_400Regular" }]}>
                {item.desc}
              </Text>
            </View>
          </View>
        ))}

        {/* Free meditations */}
        <View
          style={[
            styles.freeSection,
            {
              backgroundColor: "rgba(255,255,255,0.025)",
              borderColor: "rgba(212,175,55,0.28)",
            },
          ]}
        >
          <Text style={[styles.freeTitle, { color: colors.cream, fontFamily: "Inter_600SemiBold" }]}>
            Free Forever
          </Text>
          <Text style={[styles.freeDesc, { color: colors.creamMuted, fontFamily: "Inter_400Regular" }]}>
            All four meditations — Peace, Anxiety, Healing, and Identity — are completely free in our default voice. Record a short sample to hear one of them in your own voice, also free, and loop them endlessly to renew your mind.
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scroll: { paddingHorizontal: 20 },
  scriptureCard: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 20,
    marginBottom: 32,
    overflow: "hidden",
  },
  scriptureText: {
    fontSize: 15,
    lineHeight: 26,
    fontStyle: "italic",
  },
  sectionTitle: {
    fontSize: 12,
    letterSpacing: 2,
    textTransform: "uppercase",
    marginBottom: 12,
  },
  body: {
    fontSize: 14,
    lineHeight: 24,
    marginBottom: 14,
  },
  howCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 14,
    marginBottom: 10,
  },
  howIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 2,
  },
  howText: {
    flex: 1,
  },
  howTitle: {
    fontSize: 15,
    marginBottom: 4,
  },
  howDesc: {
    fontSize: 13,
    lineHeight: 20,
  },
  freeSection: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 20,
    marginTop: 14,
    gap: 10,
  },
  freeTitle: {
    fontSize: 18,
  },
  freeDesc: {
    fontSize: 14,
    lineHeight: 22,
  },
});
