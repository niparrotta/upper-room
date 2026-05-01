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

import { GlassCard } from "@/components/ui/GlassCard";
import { GoldButton } from "@/components/ui/GoldButton";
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
          STEP 4 OF 4
        </Text>
        <Text
          style={[
            styles.title,
            { color: colors.cream, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          {stage === "done"
            ? "Your voice is ready"
            : skipClone
              ? "Generating your meditation"
              : "Creating your voice"}
        </Text>
        <Text
          style={[
            styles.subtitle,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          {stage === "done"
            ? `“${meditation?.title}” will play first in your own voice, followed by the rest of your library.`
            : skipClone
              ? "Hang tight while we generate your meditation in your own voice. This usually takes under a minute."
              : "Hang tight while we create your voice and generate your meditation. This usually takes under a minute."}
        </Text>

        <GlassCard lifted style={styles.progressCard}>
          {skipClone ? null : (
            // Task #569: the underlying state machine still has separate
            // `uploading` and `cloning` stages (see Stage type and run()
            // above) because the API call genuinely has two phases, but
            // from the user's perspective these are the same action —
            // they recorded their voice, we're making it usable. Render
            // one unified "Creating your voice" row that stays active
            // for the whole upload + clone window so the displayed step
            // count matches what the user actually experiences.
            <ProgressRow
              label="Creating your voice"
              done={stageOrder(stage) > stageOrder("cloning")}
              active={stage === "uploading" || stage === "cloning"}
              colors={colors}
            />
          )}
          <ProgressRow
            label={`Generating "${meditation?.title ?? "meditation"}"`}
            done={stage === "done"}
            active={stage === "generating"}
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
            <GoldButton label="Play in the library" onPress={handleDone} />
          </View>
        ) : stage === "error" ? (
          <View style={styles.actionRow}>
            {skipClone ? null : (
              // Re-record only makes sense when we actually have a
              // recording to replace. The returning-user fast path
              // (Task #350) skips the recording step entirely, so
              // show only the "Try again" CTA in that case.
              <Pressable
                onPress={() => router.replace("/upgrade/record")}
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
            )}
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
    case "generating":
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
