import { Stack } from "expo-router";
import React from "react";

import { UpgradeProvider } from "@/context/UpgradeContext";

export default function UpgradeLayout() {
  return (
    <UpgradeProvider>
      <Stack
        screenOptions={{
          headerShown: false,
          animation: "slide_from_right",
        }}
      />
    </UpgradeProvider>
  );
}
