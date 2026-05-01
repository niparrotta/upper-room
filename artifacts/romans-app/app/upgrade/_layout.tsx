import { Stack } from "expo-router";
import React from "react";
import { StyleSheet, View } from "react-native";

import { PremiumBackground } from "@/components/ui/PremiumBackground";
import { UpgradeProvider } from "@/context/UpgradeContext";

export default function UpgradeLayout() {
  return (
    <UpgradeProvider>
      <View style={styles.host}>
        <PremiumBackground glowStrength="strong" />
        <Stack
          screenOptions={{
            headerShown: false,
            animation: "slide_from_right",
            contentStyle: { backgroundColor: "transparent" },
          }}
        />
      </View>
    </UpgradeProvider>
  );
}

const styles = StyleSheet.create({
  host: { flex: 1, backgroundColor: "#070B16" },
});
