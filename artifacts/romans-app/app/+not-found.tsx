import { Link, Stack } from "expo-router";
import { StyleSheet, Text, View } from "react-native";

import { GlassCard } from "@/components/ui/GlassCard";
import { PremiumBackground } from "@/components/ui/PremiumBackground";
import { useColors } from "@/hooks/useColors";

export default function NotFoundScreen() {
  const colors = useColors();

  return (
    <>
      <Stack.Screen options={{ title: "Oops!" }} />
      <View style={[styles.container, { backgroundColor: colors.deepNavy }]}>
        <PremiumBackground />
        <View style={styles.contentWrap}>
          <GlassCard emphasis padded lifted style={styles.card}>
            <Text
              style={[
                styles.eyebrow,
                { color: colors.gold, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              404
            </Text>
            <Text
              style={[
                styles.title,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              This screen doesn&apos;t exist.
            </Text>
            <Link href="/" style={styles.link}>
              <Text
                style={[
                  styles.linkText,
                  { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Go to home screen!
              </Text>
            </Link>
          </GlassCard>
        </View>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  contentWrap: {
    width: "100%",
    maxWidth: 480,
  },
  card: {
    alignItems: "stretch",
    gap: 8,
  },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 1.6,
    textTransform: "uppercase",
  },
  title: {
    fontSize: 24,
    lineHeight: 30,
    letterSpacing: -0.3,
  },
  link: {
    marginTop: 16,
    paddingVertical: 6,
  },
  linkText: {
    fontSize: 14,
    letterSpacing: 0.2,
  },
});
