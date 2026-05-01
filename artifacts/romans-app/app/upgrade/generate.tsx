import { Feather } from "@expo/vector-icons";
import * as FS from "expo-file-system/legacy";
import { useRouter } from "expo-router";
import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  InteractionManager,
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
import { MEDITATIONS, useMeditation } from "@/context/MeditationContext";
import { useOnboarding } from "@/context/OnboardingContext";
import { useUpgrade } from "@/context/UpgradeContext";
import { useColors } from "@/hooks/useColors";
import { AnalyticsEvents, track, trackEvent } from "@/services/analytics";
import { apiCloneVoice, hasUsedFreeGeneration } from "@/services/api";

type Stage = "idle" | "uploading" | "cloning" | "generating" | "done" | "error";

export default function UpgradeGenerateScreen() {
  const colors = useColors();
  const router = useRouter();
  const { token, refresh, user } = useAuth();
  const {
    chosenMeditationId,
    recordingUri,
    recordingMimeType,
    clonedVoiceId,
    originatingContext,
    reset,
  } = useUpgrade();
  const { generateCustomAudioForChosen, playAll, playMeditationFromLibrary } =
    useMeditation();
  const { setVoicePreference } = useOnboarding();

  const meditation = MEDITATIONS.find((m) => m.id === chosenMeditationId);

  const [stage, setStage] = useState<Stage>("idle");
  const [error, setError] = useState<string | null>(null);
  const startedRef = useRef(false);
  // Snapshot the originating context at mount so the completion event
  // fires with the same payload even if a later `reset()` clears the
  // upgrade context (which would otherwise null out our slice fields
  // before the user-facing "Done" tap actually happens).
  const originatingContextRef = useRef(originatingContext);
  const completedRef = useRef(false);

  // Returning-user fast path (Task #350). Users who already have a
  // cloned voice on the server can skip the recording step entirely:
  // /upgrade/auth replaces straight into this screen for them with
  // recordingUri = null. The clone-voice call is also skipped — we
  // generate against the existing customVoiceId instead.
  //
  // Task #538 extends the same idea to the "review-sample" handoff:
  // when the review screen has already cloned the voice, `clonedVoiceId`
  // is set in upgrade context and we generate against it directly
  // instead of cloning a second time. The upload + clone progress
  // rows are also skipped.
  const hasExistingVoice = Boolean(user?.customVoiceId);
  const hasPreClonedVoice = Boolean(clonedVoiceId);
  const skipClone = hasPreClonedVoice || (!recordingUri && hasExistingVoice);

  useEffect(() => {
    if (startedRef.current) return;
    if (!meditation || !token) {
      router.replace("/upgrade");
      return;
    }
    // Without a recording AND without an existing voice on file
    // there's nothing to generate against — bounce back to the
    // picker. (The recording step would normally have populated
    // recordingUri before we got here.)
    if (!recordingUri && !hasExistingVoice) {
      router.replace("/upgrade");
      return;
    }
    // Locked users can never generate again — route them straight to
    // the paywall (the only forward path). Going through `/upgrade`
    // would just bounce them through the locked screen first.
    if (hasUsedFreeGeneration(user)) {
      router.replace("/paywall");
      return;
    }
    startedRef.current = true;
    void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Fire `upgrade_completed` exactly once, the moment the generation
  // pipeline reports success. Done as a stage-watching effect rather
  // than inline in `run()` so the event is centralized and won't fire
  // twice if React re-runs the success path under StrictMode-style
  // re-invocation. The originating context is read from the ref so
  // it's stable for the lifetime of this screen.
  //
  // We deliberately fire at pipeline success (stage === "done"), NOT
  // at the user's "Play in the library" tap (handleDone). The upgrade
  // work — voice cloned, first custom meditation generated — is what
  // actually represents conversion; the CTA tap is post-conversion
  // navigation. Tying the funnel's terminal step to the CTA would
  // under-count users who close the success screen via the modal
  // dismiss / hardware back instead of tapping the labeled button,
  // even though their upgrade fully completed.
  useEffect(() => {
    if (stage !== "done") return;
    if (completedRef.current) return;
    completedRef.current = true;
    const ctx = originatingContextRef.current;
    const completedProps = {
      meditation_id: ctx?.meditation_id ?? null,
      mood: ctx?.mood ?? null,
      source: ctx?.source ?? null,
    };
    track(AnalyticsEvents.UPGRADE_COMPLETED, completedProps);
    // Mirror to the server-side analytics table (task #549) so the
    // upgrade_started → upgrade_completed conversion funnel is
    // queryable from the same dashboard. The user is always signed
    // in by this point (the generation pipeline above requires a
    // bearer token), but `trackEvent` no-ops if the token is missing.
    void trackEvent(token, AnalyticsEvents.UPGRADE_COMPLETED, completedProps);
  }, [stage, token]);

  const run = async () => {
    setError(null);
    let currentStage: Stage = skipClone ? "generating" : "uploading";
    setStage(currentStage);
    try {
      // Returning-user fast path (Task #350): the account already has
      // a cloned voice on the server. Skip recording upload + clone and
      // generate the chosen meditation against the existing voice.
      let voiceIdForGeneration: string;
      if (skipClone) {
        // Prefer the freshly-cloned voice id from the review-sample
        // handoff (#538) if present; otherwise fall back to the
        // returning-user voice already on the user row (#350). Both
        // ids point at a real ElevenLabs voice owned by the caller.
        voiceIdForGeneration = clonedVoiceId ?? user!.customVoiceId!;
      } else {
        const base64 = await readRecordingAsBase64(recordingUri!);

        currentStage = "cloning";
        setStage("cloning");
        // Pass through the recorded mime type (Task #74) so the server can
        // label the multipart upload to ElevenLabs accurately. Falls back
        // to a sensible per-platform default on the server if missing.
        const cloneResult = await apiCloneVoice(
          token!,
          base64,
          meditation!.id,
          deriveVoiceName(user?.email),
          recordingMimeType ??
            (Platform.OS === "web" ? "audio/webm" : "audio/mp4"),
        );

        // Refresh user so customVoiceId/chosenMeditationId are current for
        // the rest of the app (Library tag, Profile status, etc.).
        await refresh();
        voiceIdForGeneration = cloneResult.voice_id;
      }

      currentStage = "generating";
      setStage("generating");
      // Pass voice_id explicitly: the AuthContext refresh above triggers a
      // re-render, but our MeditationContext refs only sync on the next
      // useEffect tick. Without the override the generator could still
      // see customVoiceId === null and bail out.
      const uri = await generateCustomAudioForChosen(
        meditation!.id,
        voiceIdForGeneration,
      );
      if (!uri) throw new Error("Voice generation returned no audio");
      // Task #332: flip the active voice preference to "original" so the
      // playback resolver picks up the just-generated custom render
      // instead of the bundled narrator the user may have chosen
      // earlier (Profile or post-sign-in picker). Done BEFORE the
      // "done" stage transition so the subsequent Play in Library —
      // and the Profile toggle — read the updated preference. We
      // intentionally only run this on success; the outer catch
      // branch below leaves the prior preference untouched.
      // setVoicePreference swallows AsyncStorage errors internally,
      // so this won't surface a write failure as a generation error.
      await setVoicePreference("original");
      setStage("done");
    } catch (err) {
      // Always log the full original error so we can debug from the JS
      // console even when the in-app message is sanitized/truncated.
      console.error(`[upgrade/generate] ${currentStage} failed:`, err);
      setError(sanitizeErrorMessage(err));
      setStage("error");
    }
  };

  // Suppress the protected body when the prerequisites for this step
  // aren't satisfied AND we haven't started yet. Without this gate a
  // cold deep link to `/upgrade/generate` (no recording AND no existing
  // voice, no chosen meditation, no token, or a free user who already
  // burned their generation) would briefly render the progress card
  // before the redirect effect above bounced them.
  //
  // We only suppress while still in the pre-run "idle" stage. After
  // run() advances the stage, the screen owns the rest of the flow —
  // and `hasUsedFreeGeneration(user)` flips to true mid-success once
  // the generation completes and AuthContext.refresh() updates the
  // user, so a stage-agnostic gate would accidentally hide the
  // "Your voice is ready" success screen.
  const shouldGateRender =
    stage === "idle" &&
    (!meditation ||
      !token ||
      (!recordingUri && !hasExistingVoice) ||
      hasUsedFreeGeneration(user));

  const handleDone = () => {
    // Task #497 — for a signed-in free user who just generated their
    // own voice, the success-screen subtitle promises that the chosen
    // meditation will play first. The generic Library entry point
    // (playAll) intentionally picks a random starting track per
    // task-468, so we instead reuse the existing single-row "tapped
    // meditation first" helper (playMeditationFromLibrary) and pin
    // the chosen meditation to slot 0. The shared helper itself is
    // not modified — we just call it from this one handler.
    //
    // Gating: signed-in (token present) + free tier + we have both a
    // customVoiceId and a known chosen meditation that resolves to a
    // valid catalogue index. Anything else (paid users, returning-
    // user fast path with a missing chosen meditation, etc.) falls
    // back to the prior playAll() behavior so no other entry point
    // changes shape.
    //
    // We snapshot both the gate result and the index BEFORE reset()
    // clears the upgrade context — the deferred callback below runs
    // after reset and would otherwise see chosenMeditationId=null.
    const chosenIndex = chosenMeditationId
      ? MEDITATIONS.findIndex((m) => m.id === chosenMeditationId)
      : -1;
    const useChosenStart =
      Boolean(token) &&
      user?.tier === "free" &&
      Boolean(user?.customVoiceId) &&
      chosenIndex >= 0;

    // Smooth hand-off back to the Library tab:
    //   1. Dismiss the upgrade modal stack FIRST. While the modal is
    //      still mounted, router.navigate targets the modal's own
    //      stack — not the tabs underneath — so any tab switch issued
    //      before dismissAll() is silently a no-op against the tabs.
    //   2. Then explicitly switch to the Library tab (the index route
    //      inside the tabs group, not just the group as a whole) so
    //      the user always lands on Library — regardless of which tab
    //      was active when the upgrade flow was opened.
    //   3. Clear upgrade context state. The playback helpers read the
    //      chosen meditation id and custom voice id from
    //      MeditationContext refs (set during the generation step),
    //      not from upgrade context, so reset() is safe to run before
    //      playback starts.
    //   4. Defer the playback start until after the modal dismissal
    //      animation and any pending interactions settle, so audio
    //      doesn't begin while the modal is still visibly animating
    //      away.
    router.dismissAll();
    router.navigate("/");
    reset();
    InteractionManager.runAfterInteractions(() => {
      if (useChosenStart) {
        playMeditationFromLibrary(chosenIndex);
      } else {
        playAll();
      }
    });
  };

  // Defensive gate from main: while the bootstrapping effect is still
  // deciding whether to redirect (e.g. premium-only routing, missing
  // recording uri, signed-out fallback), render a quiet loader instead
  // of flashing the success UI for one frame.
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
  // the same calm "voice is being prepared" screen with a single
  // "Continue to App" CTA. The underlying state machine (idle →
  // uploading → cloning → generating → done) still runs untouched in
  // the background, but the user is no longer asked to watch a
  // step-by-step progress card.
  const isError = stage === "error";

  const handleContinue = () => {
    // If the pipeline already completed, run the existing
    // play-on-Library handoff so the chosen meditation auto-plays
    // (today's done-state behaviour).
    if (stage === "done") {
      handleDone();
      return;
    }
    // Otherwise dismiss back to Library while the clone + generation
    // continue running in the background. Existing AuthContext
    // refreshes (on next focus, on the next API call) will surface
    // the freshly-saved voice on Library and Profile when it lands.
    router.dismissAll();
    router.navigate("/");
  };

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.scroll}>
        {isError ? (
          <ErrorBlock
            colors={colors}
            error={error}
            canReRecord={!skipClone}
            onReRecord={() => router.replace("/upgrade/record")}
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
              {`We\u2019re creating your meditation now. Take a slow breath \u2014 you don\u2019t need to wait here.`}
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
  canReRecord: boolean;
  onReRecord: () => void;
  onTryAgain: () => void;
}

function ErrorBlock({
  colors,
  error,
  canReRecord,
  onReRecord,
  onTryAgain,
}: ErrorBlockProps) {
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
      {canReRecord ? (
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
      ) : null}
    </View>
  );
}

// Keep the in-app error message short and human-readable. Dev-server
// failures (Metro lazy-bundle fetches that return an HTML error page,
// or the "Failed to load split bundle" wrapper) used to flood the box
// with kilobytes of HTML/CSS, pushing the action buttons off-screen.
// We classify those here and substitute a friendly fallback. Unknown
// errors fall through unchanged but capped to ~200 chars.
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
