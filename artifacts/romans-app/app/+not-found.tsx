import { Stack, useRouter } from "expo-router";
import { StyleSheet, Text, View } from "react-native";

import { GlassCard } from "@/components/ui/GlassCard";
import { GoldButton } from "@/components/ui/GoldButton";
import { PremiumBackground } from "@/components/ui/PremiumBackground";
import { useColors } from "@/hooks/useColors";

export default function NotFoundScreen() {
  const colors = useColors();
  const router = useRouter();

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
            <Text
              style={[
                styles.subtitle,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              The page you&apos;re looking for moved or never existed. Head
              back home to continue.
            </Text>
            <GoldButton
              label="Go to home screen"
              onPress={() => router.replace("/")}
              icon="home"
              style={styles.cta}
            />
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
  subtitle: {
    fontSize: 14,
    lineHeight: 20,
    marginTop: 4,
  },
  cta: {
    marginTop: 16,
  },
});
