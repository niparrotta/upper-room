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

import { GoldButton } from "@/components/ui/GoldButton";
import { shadows } from "@/constants/theme";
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
//
// Task #598 — the screen is now framed as a calm "Your voice is being
// prepared" success state with a single "Continue to App" CTA. The
// underlying state machine still runs the same upload + clone +
// refresh sequence; the user is no longer asked to watch the per-step
// progress card.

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
  // the success card for one frame before the redirect effect above
  // bounced them.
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

  // Task #598 — error state aside, every other pipeline state shows
  // the same calm success screen. Tapping Continue to App while the
  // pipeline is still in flight is intentionally allowed: the API
  // call continues in the background and AuthContext refreshes on
  // next focus will surface the saved voice on Profile when ready.
  const isError = stage === "error";

  const handleContinue = () => {
    handleDone();
  };

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.scroll}>
        {isError ? (
          <ErrorBlock
            colors={colors}
            error={error}
            onReRecord={() =>
              router.replace("/upgrade/record?mode=voice-only")
            }
            onTryAgain={() => {
              startedRef.current = false;
              run();
            }}
          />
        ) : (
          <View style={styles.successBlock}>
            <View
              style={[
                styles.successBadge,
                shadows.goldGlowSoft,
                {
                  backgroundColor: "rgba(212,176,113,0.18)",
                  borderColor: "rgba(212,176,113,0.55)",
                },
              ]}
            >
              <Feather name="check" size={26} color={colors.gold} />
            </View>

            <Text
              style={[
                styles.title,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Your voice is being prepared
            </Text>
            <Text
              style={[
                styles.subtitle,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              {`We\u2019re saving your new voice now. Take a slow breath \u2014 you don\u2019t need to wait here.`}
            </Text>

            <Text
              style={[
                styles.helper,
                { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
              ]}
            >
              Usually ready in 1-3 minutes
            </Text>

            <View style={styles.ctaWrap}>
              <GoldButton
                label="Continue to App"
                icon="arrow-right"
                onPress={handleContinue}
              />
            </View>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

interface ErrorBlockProps {
  colors: ReturnType<typeof useColors>;
  error: string | null;
  onReRecord: () => void;
  onTryAgain: () => void;
}

function ErrorBlock({ colors, error, onReRecord, onTryAgain }: ErrorBlockProps) {
  return (
    <View style={styles.successBlock}>
      <View
        style={[
          styles.successBadge,
          {
            backgroundColor: "rgba(255,255,255,0.04)",
            borderColor: colors.destructive,
          },
        ]}
      >
        <Feather name="alert-triangle" size={22} color={colors.destructive} />
      </View>
      <Text
        style={[
          styles.title,
          { color: colors.cream, fontFamily: "Inter_600SemiBold" },
        ]}
      >
        Something went wrong
      </Text>
      <ScrollView
        style={styles.errorScroll}
        contentContainerStyle={styles.errorScrollContent}
        nestedScrollEnabled
      >
        <Text
          style={[
            styles.errorText,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          {error ?? "Something went wrong."}
        </Text>
      </ScrollView>

      <View style={styles.ctaWrap}>
        <GoldButton label="Try again" onPress={onTryAgain} />
      </View>
      <Pressable
        onPress={onReRecord}
        accessibilityRole="button"
        accessibilityLabel="Re-record"
        style={({ pressed }) => [
          styles.secondaryCta,
          {
            borderColor: "rgba(212,176,113,0.45)",
            opacity: pressed ? 0.7 : 1,
          },
        ]}
      >
        <Text
          style={[
            styles.secondaryText,
            { color: colors.gold, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          Re-record
        </Text>
      </Pressable>
    </View>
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

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "transparent" },
  scroll: {
    paddingHorizontal: 24,
    paddingTop: 32,
    paddingBottom: 60,
    flexGrow: 1,
  },
  successBlock: {
    alignItems: "center",
    paddingTop: 24,
  },
  successBadge: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 24,
    borderWidth: 1,
  },
  title: {
    fontSize: 26,
    lineHeight: 32,
    letterSpacing: -0.3,
    marginBottom: 12,
    textAlign: "center",
  },
  subtitle: {
    fontSize: 15,
    lineHeight: 22,
    marginBottom: 20,
    textAlign: "center",
    paddingHorizontal: 8,
  },
  helper: {
    fontSize: 13,
    letterSpacing: 0.2,
    marginBottom: 28,
    textAlign: "center",
  },
  ctaWrap: { marginTop: 4, alignSelf: "stretch" },
  errorScroll: { alignSelf: "stretch", maxHeight: 140, marginBottom: 24 },
  errorScrollContent: { paddingHorizontal: 4 },
  errorText: { fontSize: 14, lineHeight: 20, textAlign: "center" },
  secondaryCta: {
    paddingVertical: 14,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    marginTop: 12,
    alignSelf: "stretch",
  },
  secondaryText: { fontSize: 15, letterSpacing: 0.2 },
});
