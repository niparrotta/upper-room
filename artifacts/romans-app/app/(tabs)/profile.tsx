import { Feather } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { router } from "expo-router";
import React from "react";
import {
  Alert,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useMeditation } from "@/context/MeditationContext";
import { useColors } from "@/hooks/useColors";

export default function ProfileScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { customVoice, setCustomVoice } = useMeditation();

  const topPad = Platform.OS === "web" ? 67 + 20 : insets.top + 20;
  const botPad = Platform.OS === "web" ? 34 + 100 : insets.bottom + 100;

  const handleDeleteVoice = () => {
    Alert.alert(
      "Delete My Voice",
      "This will remove your saved voice data from this app. Your meditations will revert to the default voice.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => {
            setCustomVoice(null);
          },
        },
      ]
    );
  };

  const handleRecordVoice = () => {
    router.navigate("/(tabs)/voice");
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.deepNavy }]}>
      <LinearGradient
        colors={[colors.deepNavy, colors.midNavy]}
        style={StyleSheet.absoluteFillObject}
      />

      <ScrollView
        contentContainerStyle={[
          styles.scroll,
          { paddingTop: topPad, paddingBottom: botPad },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <Text
          style={[
            styles.pageTitle,
            { color: colors.cream, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          Profile
        </Text>

        {/* ── Your Voice ── */}
        <Text
          style={[
            styles.sectionLabel,
            { color: colors.gold, fontFamily: "Inter_500Medium" },
          ]}
        >
          Your Voice
        </Text>
        <View
          style={[
            styles.card,
            { backgroundColor: colors.card, borderColor: colors.border },
          ]}
        >
          <View style={styles.row}>
            <View
              style={[
                styles.iconBg,
                {
                  backgroundColor: colors.highlight,
                  borderColor: colors.border,
                },
              ]}
            >
              <Feather name="mic" size={18} color={colors.gold} />
            </View>
            <View style={styles.rowText}>
              <Text
                style={[
                  styles.rowTitle,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {customVoice ? "Voice recorded" : "No voice recorded"}
              </Text>
              <Text
                style={[
                  styles.rowDesc,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_400Regular",
                  },
                ]}
              >
                {customVoice
                  ? `${customVoice.name} — meditations play in your voice`
                  : "Record your voice to personalize meditations"}
              </Text>
            </View>
            {customVoice && (
              <View
                style={[
                  styles.statusDot,
                  { backgroundColor: colors.gold },
                ]}
              />
            )}
          </View>

          <Pressable
            onPress={handleRecordVoice}
            style={({ pressed }) => [
              styles.actionBtn,
              {
                backgroundColor: pressed ? colors.goldDark : colors.gold,
                marginTop: 14,
              },
            ]}
          >
            <Feather name="mic" size={16} color={colors.deepNavy} />
            <Text
              style={[
                styles.actionBtnText,
                { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              {customVoice ? "Re-record Voice" : "Record Voice"}
            </Text>
          </Pressable>
        </View>

        {/* ── Plan ── */}
        <Text
          style={[
            styles.sectionLabel,
            { color: colors.gold, fontFamily: "Inter_500Medium" },
          ]}
        >
          Plan
        </Text>
        <View
          style={[
            styles.card,
            { backgroundColor: colors.card, borderColor: colors.border },
          ]}
        >
          <View style={styles.row}>
            <View
              style={[
                styles.iconBg,
                {
                  backgroundColor: colors.highlight,
                  borderColor: colors.border,
                },
              ]}
            >
              <Feather name="star" size={18} color={colors.gold} />
            </View>
            <View style={styles.rowText}>
              <Text
                style={[
                  styles.rowTitle,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Free Plan
              </Text>
              <Text
                style={[
                  styles.rowDesc,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_400Regular",
                  },
                ]}
              >
                All meditations included at no cost
              </Text>
            </View>
          </View>

          <Pressable
            style={[
              styles.actionBtn,
              {
                backgroundColor: colors.highlight,
                borderColor: colors.border,
                borderWidth: 1,
                marginTop: 14,
              },
            ]}
          >
            <Feather name="zap" size={16} color={colors.gold} />
            <Text
              style={[
                styles.actionBtnText,
                { color: colors.gold, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Upgrade to Premium
            </Text>
          </Pressable>
        </View>

        {/* ── Privacy ── */}
        <Text
          style={[
            styles.sectionLabel,
            { color: colors.gold, fontFamily: "Inter_500Medium" },
          ]}
        >
          Privacy
        </Text>
        <View
          style={[
            styles.card,
            { backgroundColor: colors.card, borderColor: colors.border },
          ]}
        >
          <Pressable
            onPress={handleDeleteVoice}
            disabled={!customVoice}
            style={({ pressed }) => [
              styles.destructiveBtn,
              {
                backgroundColor: customVoice
                  ? pressed
                    ? colors.destructive + "33"
                    : colors.destructive + "18"
                  : colors.muted,
                borderColor: customVoice
                  ? colors.destructive + "55"
                  : colors.border,
                opacity: customVoice ? 1 : 0.5,
              },
            ]}
          >
            <Feather
              name="trash-2"
              size={16}
              color={customVoice ? colors.destructive : colors.mutedForeground}
            />
            <Text
              style={[
                styles.actionBtnText,
                {
                  color: customVoice
                    ? colors.destructive
                    : colors.mutedForeground,
                  fontFamily: "Inter_600SemiBold",
                },
              ]}
            >
              Delete My Voice
            </Text>
          </Pressable>
          <Text
            style={[
              styles.hint,
              { color: colors.mutedForeground, fontFamily: "Inter_400Regular" },
            ]}
          >
            Removes your saved voice data from this device. Does not affect
            your meditations.
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scroll: { paddingHorizontal: 20 },
  pageTitle: {
    fontSize: 28,
    marginBottom: 28,
  },
  sectionLabel: {
    fontSize: 12,
    letterSpacing: 2,
    textTransform: "uppercase",
    marginBottom: 10,
  },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
    marginBottom: 24,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  iconBg: {
    width: 42,
    height: 42,
    borderRadius: 21,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  rowText: {
    flex: 1,
  },
  rowTitle: {
    fontSize: 15,
    marginBottom: 2,
  },
  rowDesc: {
    fontSize: 13,
    lineHeight: 18,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  actionBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  destructiveBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  actionBtnText: {
    fontSize: 15,
  },
  hint: {
    fontSize: 12,
    lineHeight: 18,
    marginTop: 10,
    textAlign: "center",
  },
});
