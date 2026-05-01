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
          // Smooth modern slide + subtle fade between the 3 screens.
          // expo-router routes through React Navigation's native-stack,
          // which supports `slide_from_right` with built-in opacity
          // crossfade for a premium feel that matches the dark / gold
          // language without competing with the screen content.
          animation: "slide_from_right",
          animationDuration: 320,
          gestureEnabled: true,
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  host: { flex: 1, backgroundColor: "#070B16" },
});
