import { LinearGradient } from "expo-linear-gradient";
import { Stack } from "expo-router";
import React from "react";
import { Image, StyleSheet, View } from "react-native";

import { UpgradeProvider } from "@/context/UpgradeContext";

export default function UpgradeLayout() {
  return (
    <UpgradeProvider>
      <View style={styles.host}>
        <Image
          source={require("@/assets/images/meditation_bg.png")}
          style={StyleSheet.absoluteFillObject}
          resizeMode="cover"
        />
        <LinearGradient
          colors={[
            "rgba(10,14,26,0.78)",
            "rgba(10,14,26,0.92)",
            "rgba(10,14,26,0.98)",
          ]}
          style={StyleSheet.absoluteFillObject}
        />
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
  host: { flex: 1, backgroundColor: "#0A0E1A" },
});
