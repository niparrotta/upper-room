import { Feather } from "@expo/vector-icons";
import * as FS from "expo-file-system/legacy";
import { useRouter } from "expo-router";
import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { GlassCard } from "@/components/ui/GlassCard";
import { GoldButton } from "@/components/ui/GoldButton";
import { useAuth } from "@/context/AuthContext";
import { useOnboarding } from "@/context/OnboardingContext";
import { useUpgrade } from "@/context/UpgradeContext";
import { useColors } from "@/hooks/useColors";
import { isPremiumUser } from "@/services/access";
import { apiCloneVoice } from "@/services/api";

// Voice-only "save my voice" screen (Task #342). Used when a Premium
// user records (or re-records) their voice from the Profile tab. Unlike
// /upgrade/generate, we do NOT generate a meditation as a side-effect —
// the user's library remains untouched and they pick what to listen to
// next on their own. The flow is:
//   1. Read recording → base64
//   2. POST /clone-voice (with `meditationId: null` so no chosen
//      meditation gets stamped onto the user)
//   3. refresh() so AuthContext picks up the new customVoiceId
//   4. setVoicePreference("original") so the Default Voice picker
//      flips to "Your voice" automatically
//   5. Dismiss the upgrade modal stack and land back on Profile
//
// Free / signed-out users never reach this screen — record.tsx only
// hands off here when ?mode=voice-only is set, and that param is only
// passed by the Premium-only Profile buttons.

type Stage = "idle" | "uploading" | "cloning" | "saving" | "done" | "error";

export default function UpgradeSaveVoiceScreen() {
  const colors = useColors();
  const router = useRouter();
  const { token, refresh, user } = useAuth();
  const { recordingUri, recordingMimeType, clonedVoiceId, reset } = useUpgrade();
  const { setVoicePreference } = useOnboarding();

  const [stage, setStage] = useState<Stage>("idle");
  const [error, setError] = useState<string | null>(null);
  const startedRef = useRef(false);

  // Task #538: when the review-sample screen has already cloned the
  // voice (clonedVoiceId in context), the upload + clone steps are
  // already done. We just need to refresh AuthContext and flip the
  // voice preference. Without a recording uri AND without a pre-cloned
  // voice id there's literally nothing to save.
  const hasPreClonedVoice = !!clonedVoiceId;

  useEffect(() => {
    if (startedRef.current) return;
    if (!hasPreClonedVoice && (!recordingUri || !token)) {
      // Defensive: nothing to save → bounce back to Profile (the only
      // entry point for voice-only mode). Going to /upgrade would bury
      // the user in the picker they were trying to skip.
      router.replace("/(tabs)/profile");
      return;
    }
    if (!token) {
      router.replace("/(tabs)/profile");
      return;
    }
    if (!isPremiumUser(user)) {
      // Defensive: free users should never land here. Send them through
      // the regular upgrade flow instead.
      router.replace("/upgrade");
      return;
    }
    startedRef.current = true;
    void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const run = async () => {
    setError(null);
    let currentStage: Stage = "uploading";
    try {
      if (!hasPreClonedVoice) {
        setStage("uploading");
        const base64 = await readRecordingAsBase64(recordingUri!);

        currentStage = "cloning";
        setStage("cloning");
        // meditationId is intentionally null: a Premium user re-recording
        // their voice should not have a meditation stamped as their
        // "chosen" one (that field is part of the free-trial flow).
        await apiCloneVoice(
          token!,
          base64,
          null,
          deriveVoiceName(user?.email),
          recordingMimeType ??
            (Platform.OS === "web" ? "audio/webm" : "audio/mp4"),
        );
      }

      currentStage = "saving";
      setStage("saving");
      // Refresh so AuthContext picks up the new customVoiceId — this
      // is what makes the Default Voice picker on Profile reveal
      // "Your voice" without the user needing to reload.
      await refresh();
      // Flip the active voice preference so the next playback (and the
      // Profile picker's selected row) defaults to the freshly-cloned
      // voice. setVoicePreference swallows AsyncStorage errors so it
      // won't surface a write failure as a save failure.
      await setVoicePreference("original");

      setStage("done");
    } catch (err) {
      console.error(`[upgrade/save-voice] ${currentStage} failed:`, err);
      setError(sanitizeErrorMessage(err));
      setStage("error");
    }
  };

  const handleDone = () => {
    // Dismiss the upgrade modal stack first so router.navigate targets
    // the tabs underneath instead of the modal's own stack, then land
    // back on Profile (the screen the user came from). Clear upgrade
    // context last so a future entry into /upgrade starts clean.
    router.dismissAll();
    router.navigate("/(tabs)/profile");
    reset();
  };

  // Suppress the protected body when the prerequisites for this step
  // aren't satisfied AND we haven't started yet. Without this gate a
  // cold deep link to `/upgrade/save-voice` (no recording AND no
  // pre-cloned voice, no token, or a free user) would briefly render
  // the "Saving your voice" progress card before the redirect effect
  // above bounced them.
  //
  // Restricting the gate to the pre-run "idle" stage keeps it from
  // accidentally re-firing later if the user object changes shape
  // mid-flow (e.g. an AuthContext refresh after the clone settles).
  const shouldGateRender =
    stage === "idle" &&
    (!token ||
      (!hasPreClonedVoice && !recordingUri) ||
      !isPremiumUser(user));
  if (shouldGateRender) {
    return (
      <SafeAreaView style={styles.safe}>
        <View
          style={{
            flex: 1,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <ActivityIndicator color={colors.gold} />
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <Text
          style={[
            styles.eyebrow,
            { color: colors.gold, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          SAVING YOUR VOICE
        </Text>
        <Text
          style={[
            styles.title,
            { color: colors.cream, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          {stage === "done" ? "Your voice is saved" : "Saving your voice"}
        </Text>
        <Text
          style={[
            styles.subtitle,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          {stage === "done"
            ? "Your meditations will now play in your own voice. You can change this anytime in Profile."
            : "Hang tight while we create your voice. This usually takes a few seconds."}
        </Text>

        <GlassCard lifted style={styles.progressCard}>
          {/* Task #569: from the user's perspective the upload and clone
              are a single action — they recorded their voice, we're
              making it usable. The state machine keeps both internal
              stages because the underlying request genuinely has two
              phases, but the displayed UI collapses them into one
              "Creating your voice" row that stays active for the whole
              upload + clone window. */}
          <ProgressRow
            label="Creating your voice"
            done={stageOrder(stage) > stageOrder("cloning")}
            active={stage === "uploading" || stage === "cloning"}
            colors={colors}
          />
          <ProgressRow
            label="Saving to your profile"
            done={stage === "done"}
            active={stage === "saving"}
            colors={colors}
          />
        </GlassCard>

        {stage === "error" ? (
          <View
            style={[
              styles.errorBox,
              {
                backgroundColor: "rgba(255,255,255,0.025)",
                borderColor: colors.destructive,
              },
            ]}
          >
            <Feather name="alert-triangle" size={18} color={colors.destructive} />
            <ScrollView
              style={styles.errorScroll}
              contentContainerStyle={styles.errorScrollContent}
              nestedScrollEnabled
            >
              <Text
                style={[
                  styles.errorText,
                  { color: colors.cream, fontFamily: "Inter_400Regular" },
                ]}
              >
                {error ?? "Something went wrong."}
              </Text>
            </ScrollView>
          </View>
        ) : null}

        {stage === "done" ? (
          <View style={styles.ctaWrap}>
            <GoldButton label="Done" onPress={handleDone} />
          </View>
        ) : stage === "error" ? (
          <View style={styles.actionRow}>
            <Pressable
              onPress={() => router.replace("/upgrade/record?mode=voice-only")}
              style={({ pressed }) => [
                styles.secondaryCta,
                {
                  backgroundColor: "rgba(255,255,255,0.025)",
                  borderColor: "rgba(212,176,113,0.28)",
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              <Text
                style={[
                  styles.secondaryText,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Re-record
              </Text>
            </Pressable>
            <View style={styles.ctaFlex}>
              <GoldButton
                label="Try again"
                onPress={() => {
                  startedRef.current = false;
                  run();
                }}
              />
            </View>
          </View>
        ) : (
          <View
            style={[
              styles.cta,
              {
                backgroundColor: "rgba(255,255,255,0.025)",
                borderWidth: 1,
                borderColor: "rgba(212,176,113,0.28)",
              },
            ]}
          >
            <ActivityIndicator color={colors.gold} />
            <Text
              style={[
                styles.ctaPlaceholder,
                { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
              ]}
            >
              Working…
            </Text>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

// Same friendly-fallback rules as /upgrade/generate so dev-server
// HTML error pages don't blow out the error box.
const FRIENDLY_NETWORK_FALLBACK =
  "We couldn't reach the server. Please check your connection and try again.";
const MAX_ERROR_LENGTH = 200;

function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : "";
  if (!raw) return "Something went wrong";
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  const looksLikeHtml =
    lower.includes("<!doctype") ||
    lower.includes("<html") ||
    /^<\s*[a-z!]/i.test(trimmed);
  const isMetroBundle = /failed to load split bundle/i.test(trimmed);
  if (looksLikeHtml || isMetroBundle) return FRIENDLY_NETWORK_FALLBACK;
  if (trimmed.length > MAX_ERROR_LENGTH) {
    return `${trimmed.slice(0, MAX_ERROR_LENGTH).trimEnd()}…`;
  }
  return trimmed;
}

function deriveVoiceName(email?: string): string {
  if (!email) return "Romans 12:2 voice";
  const handle = email.split("@")[0] ?? "user";
  return `${handle} voice`;
}

async function readRecordingAsBase64(uri: string): Promise<string> {
  if (Platform.OS === "web") {
    const resp = await fetch(uri);
    const blob = await resp.blob();
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () =>
        resolve((reader.result as string).split(",")[1] ?? "");
      reader.onerror = () => reject(new Error("Could not read recording"));
      reader.readAsDataURL(blob);
    });
  }
  return FS.readAsStringAsync(uri, { encoding: "base64" });
}

interface ProgressRowProps {
  label: string;
  done: boolean;
  active: boolean;
  colors: ReturnType<typeof useColors>;
}

function ProgressRow({ label, done, active, colors }: ProgressRowProps) {
  return (
    <View style={styles.progressRow}>
      <View
        style={[
          styles.progressIcon,
          {
            backgroundColor: done ? colors.gold : "rgba(255,255,255,0.06)",
            borderWidth: done ? 0 : 1,
            borderColor: "rgba(212,176,113,0.28)",
          },
        ]}
      >
        {done ? (
          <Feather name="check" size={14} color={colors.deepNavy} />
        ) : active ? (
          <ActivityIndicator color={colors.gold} size="small" />
        ) : null}
      </View>
      <Text
        style={[
          styles.progressLabel,
          {
            color: done || active ? colors.cream : colors.creamMuted,
            fontFamily:
              done || active ? "Inter_500Medium" : "Inter_400Regular",
          },
        ]}
      >
        {label}
      </Text>
    </View>
  );
}

function stageOrder(stage: Stage): number {
  switch (stage) {
    case "idle":
      return 0;
    case "uploading":
      return 1;
    case "cloning":
      return 2;
    case "saving":
      return 3;
    case "done":
      return 4;
    case "error":
      return -1;
    default:
      return 0;
  }
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "transparent" },
  scroll: { padding: 24, paddingBottom: 60 },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 2,
    textTransform: "uppercase",
    marginBottom: 12,
  },
  title: { fontSize: 28, lineHeight: 34, letterSpacing: -0.3, marginBottom: 12 },
  subtitle: { fontSize: 15, lineHeight: 22, marginBottom: 24 },
  progressCard: {
    padding: 20,
    gap: 16,
    marginBottom: 24,
  },
  ctaWrap: { marginTop: 4 },
  ctaFlex: { flex: 1 },
  progressRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  progressIcon: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  progressLabel: { fontSize: 15, flex: 1 },
  errorBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 16,
  },
  errorScroll: { flex: 1, maxHeight: 96 },
  errorScrollContent: { paddingRight: 4 },
  errorText: { fontSize: 14, lineHeight: 20 },
  cta: {
    paddingVertical: 16,
    borderRadius: 14,
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "center",
    gap: 12,
  },
  ctaText: { fontSize: 16, letterSpacing: 0.2 },
  ctaPlaceholder: { fontSize: 14 },
  actionRow: { flexDirection: "row", gap: 12 },
  secondaryCta: {
    paddingVertical: 16,
    paddingHorizontal: 18,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: "center",
  },
  secondaryText: { fontSize: 14 },
});
