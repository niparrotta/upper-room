import { Feather } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import React from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { MEDITATIONS } from "@/context/MeditationContext";
import { useUpgrade } from "@/context/UpgradeContext";
import { useAuth } from "@/context/AuthContext";
import { useColors } from "@/hooks/useColors";

export default function UpgradePickMeditationScreen() {
  const colors = useColors();
  const router = useRouter();
  const { setChosenMeditationId } = useUpgrade();
  const { user } = useAuth();

  const lockedId = user?.chosenMeditationId ?? null;

  const choose = (id: string) => {
    if (lockedId && lockedId !== id) return;
    setChosenMeditationId(id);
    if (user) {
      router.push("/upgrade/record");
    } else {
      router.push("/upgrade/auth");
    }
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <Pressable
          onPress={() => router.back()}
          hitSlop={12}
          style={styles.backRow}
        >
          <Feather name="x" size={22} color={colors.creamMuted} />
          <Text style={[styles.backText, { color: colors.creamMuted }]}>
            Close
          </Text>
        </Pressable>

        <Text style={[styles.eyebrow, { color: colors.gold }]}>STEP 1 OF 4</Text>
        <Text style={[styles.title, { color: colors.cream }]}>
          Pick the meditation you want in your own voice
        </Text>
        <Text style={[styles.subtitle, { color: colors.creamMuted }]}>
          Free upgrade covers one meditation. The other three keep playing in
          the default voice you chose.
        </Text>

        {lockedId ? (
          <View
            style={[
              styles.lockedNotice,
              { backgroundColor: colors.highlight, borderColor: colors.gold },
            ]}
          >
            <Feather name="lock" size={16} color={colors.gold} />
            <Text style={[styles.lockedText, { color: colors.cream }]}>
              You already chose a meditation. You can re-record it, but you
              can&apos;t switch to a different one.
            </Text>
          </View>
        ) : null}

        <View style={styles.list}>
          {MEDITATIONS.map((m) => {
            const isLocked = lockedId !== null && lockedId !== m.id;
            const isChosen = lockedId === m.id;
            return (
              <Pressable
                key={m.id}
                onPress={() => choose(m.id)}
                disabled={isLocked}
                style={({ pressed }) => [
                  styles.row,
                  {
                    backgroundColor: colors.midNavy,
                    borderColor: pressed
                      ? colors.gold
                      : isChosen
                        ? colors.gold
                        : colors.lightNavy,
                    opacity: isLocked ? 0.4 : 1,
                  },
                ]}
              >
                <View style={styles.rowText}>
                  <Text style={[styles.rowTitle, { color: colors.cream }]}>
                    {m.title}
                  </Text>
                  <Text style={[styles.rowMeta, { color: colors.creamMuted }]}>
                    {m.scripture} · {m.category}
                  </Text>
                </View>
                <Feather
                  name={isChosen ? "check-circle" : "chevron-right"}
                  size={22}
                  color={colors.gold}
                />
              </Pressable>
            );
          })}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  scroll: { padding: 24, paddingBottom: 60 },
  backRow: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 24 },
  backText: { fontSize: 14 },
  eyebrow: { fontSize: 11, letterSpacing: 2.5, fontWeight: "600", marginBottom: 12 },
  title: { fontSize: 26, fontWeight: "700", lineHeight: 32, marginBottom: 12 },
  subtitle: { fontSize: 15, lineHeight: 22, marginBottom: 24 },
  lockedNotice: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 24,
  },
  lockedText: { flex: 1, fontSize: 13, lineHeight: 18 },
  list: { gap: 12 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    padding: 18,
    borderRadius: 14,
    borderWidth: 1,
    gap: 12,
  },
  rowText: { flex: 1 },
  rowTitle: { fontSize: 16, fontWeight: "600", marginBottom: 4 },
  rowMeta: { fontSize: 12 },
});
