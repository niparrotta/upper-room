import { BlurView } from "expo-blur";
import { isLiquidGlassAvailable } from "expo-glass-effect";
import { LinearGradient } from "expo-linear-gradient";
import { Tabs } from "expo-router";
import { Icon, Label, NativeTabs } from "expo-router/unstable-native-tabs";
import { SymbolView } from "expo-symbols";
import { Feather } from "@expo/vector-icons";
import React from "react";
import { Platform, StyleSheet, View, useColorScheme } from "react-native";

import { MiniPlayer } from "@/components/MiniPlayer";
import { useColors } from "@/hooks/useColors";

function NativeTabLayout() {
  return (
    <NativeTabs>
      <NativeTabs.Trigger name="today">
        <Icon sf={{ default: "sun.max", selected: "sun.max.fill" }} />
        <Label>Today</Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="library">
        <Icon sf={{ default: "books.vertical", selected: "books.vertical.fill" }} />
        <Label>Library</Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="about">
        <Icon sf={{ default: "book", selected: "book.fill" }} />
        <Label>About</Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="profile">
        <Icon sf={{ default: "person", selected: "person.fill" }} />
        <Label>Profile</Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}

function ClassicTabLayout() {
  const colors = useColors();
  const colorScheme = useColorScheme();
  const isDark = colorScheme === "dark";
  const isIOS = Platform.OS === "ios";
  const isWeb = Platform.OS === "web";

  return (
    <Tabs
      initialRouteName="today"
      screenOptions={{
        tabBarActiveTintColor: colors.gold,
        tabBarInactiveTintColor: colors.creamMuted,
        headerShown: false,
        // task-571 — refined typography + spacing for the tab labels
        // so they breathe under the icon and read like a calm, premium
        // bottom bar rather than a stock tab bar.
        tabBarLabelStyle: {
          fontSize: 10.5,
          letterSpacing: 0.6,
          fontFamily: "Inter_600SemiBold",
          marginTop: 4,
        },
        tabBarItemStyle: {
          paddingTop: 8,
          paddingBottom: 2,
        },
        tabBarStyle: {
          position: "absolute",
          backgroundColor: isIOS ? "transparent" : "rgba(5,9,18,0.94)",
          borderTopWidth: StyleSheet.hairlineWidth,
          borderTopColor: "rgba(212,176,113,0.20)",
          elevation: 0,
          ...(isWeb ? { height: 88 } : {}),
        },
        tabBarBackground: () =>
          isIOS ? (
            <View style={StyleSheet.absoluteFillObject}>
              {/* task-571 — stronger frosted glass for a true Apple
                  Liquid-glass feel on the classic bar (Android tab
                  bar gets the rich navy fallback below). */}
              <BlurView
                intensity={110}
                tint="dark"
                style={StyleSheet.absoluteFillObject}
              />
              <LinearGradient
                colors={[
                  "rgba(7,11,22,0.40)",
                  "rgba(7,11,22,0.82)",
                ]}
                style={StyleSheet.absoluteFillObject}
              />
              {/* Subtle gold lift along the top edge — slightly
                  brighter so the glassy bar reads as elevated. */}
              <LinearGradient
                colors={[
                  "rgba(212,176,113,0.24)",
                  "rgba(212,176,113,0)",
                ]}
                style={styles.topGlow}
              />
            </View>
          ) : (
            <View style={StyleSheet.absoluteFillObject}>
              <View
                style={[
                  StyleSheet.absoluteFillObject,
                  { backgroundColor: "rgba(5,9,18,0.96)" },
                ]}
              />
              <LinearGradient
                colors={[
                  "rgba(212,176,113,0.18)",
                  "rgba(212,176,113,0)",
                ]}
                style={styles.topGlow}
              />
            </View>
          ),
      }}
    >
      <Tabs.Screen
        name="today"
        options={{
          title: "Today",
          tabBarIcon: ({ color, focused }) => (
            <TabIcon
              focused={focused}
              color={color}
              ios="sun.max"
              fallback="sun"
            />
          ),
        }}
      />
      <Tabs.Screen
        name="library"
        options={{
          title: "Library",
          tabBarIcon: ({ color, focused }) => (
            <TabIcon
              focused={focused}
              color={color}
              ios="books.vertical"
              fallback="book-open"
            />
          ),
        }}
      />
      <Tabs.Screen
        name="about"
        options={{
          title: "About",
          tabBarIcon: ({ color, focused }) => (
            <TabIcon
              focused={focused}
              color={color}
              ios="book"
              fallback="book-open"
            />
          ),
        }}
      />
      <Tabs.Screen
        name="profile"
        options={{
          title: "Profile",
          tabBarIcon: ({ color, focused }) => (
            <TabIcon
              focused={focused}
              color={color}
              ios="person"
              fallback="user"
            />
          ),
        }}
      />
    </Tabs>
  );
}

interface TabIconProps {
  focused: boolean;
  color: string;
  ios: string;
  fallback: React.ComponentProps<typeof Feather>["name"];
}

function TabIcon({ focused, color, ios, fallback }: TabIconProps) {
  const isIOS = Platform.OS === "ios";
  return (
    // task-571 — refined active pill. Slightly larger footprint, a
    // soft inner gold gradient when focused, and a warm gold shadow
    // so the selected tab subtly glows against the glassy bar.
    <View
      style={[
        styles.iconWrap,
        focused ? styles.iconWrapFocused : null,
      ]}
    >
      {focused ? (
        <LinearGradient
          colors={[
            "rgba(212,176,113,0.28)",
            "rgba(212,176,113,0.08)",
          ]}
          start={{ x: 0.5, y: 0 }}
          end={{ x: 0.5, y: 1 }}
          style={StyleSheet.absoluteFillObject}
        />
      ) : null}
      {isIOS ? (
        <SymbolView name={ios as never} tintColor={color} size={21} />
      ) : (
        <Feather name={fallback} size={21} color={color} />
      )}
    </View>
  );
}

export default function TabLayout() {
  // The MiniPlayer is mounted once at the tab layout level so it sits
  // above the bottom tab bar and stays visible across every tab.
  if (isLiquidGlassAvailable()) {
    // On iOS Liquid Glass we use the native tab bar; overlay positioning
    // on top of the native tabs is not feasible, so the MiniPlayer
    // floats above the tab bar at the same View hierarchy level.
    return (
      <View style={styles.host} pointerEvents="box-none">
        <NativeTabLayout />
        <MiniPlayer />
      </View>
    );
  }
  return (
    <View style={styles.host} pointerEvents="box-none">
      <ClassicTabLayout />
      <MiniPlayer />
    </View>
  );
}

const styles = StyleSheet.create({
  host: { flex: 1 },
  topGlow: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: 18,
  },
  iconWrap: {
    width: 46,
    height: 30,
    borderRadius: 15,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  // task-571 — focused active pill with a soft warm gold glow so the
  // selected tab reads as elevated against the frosted bar.
  iconWrapFocused: {
    borderColor: "rgba(212,176,113,0.55)",
    ...Platform.select({
      ios: {
        shadowColor: "#D4B071",
        shadowOpacity: 0.45,
        shadowRadius: 8,
        shadowOffset: { width: 0, height: 0 },
      },
      android: {
        elevation: 4,
      },
      default: {},
    }),
  },
});
