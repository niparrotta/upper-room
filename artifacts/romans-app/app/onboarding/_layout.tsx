import { Stack } from "expo-router";
import React from "react";
import { StyleSheet, View } from "react-native";

import { PremiumBackground } from "@/components/ui/PremiumBackground";

export default function OnboardingLayout() {
  return (
    <View style={styles.host}>
      <PremiumBackground glowStrength="strong" />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: "transparent" },
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  host: { flex: 1, backgroundColor: "#070B16" },
});
