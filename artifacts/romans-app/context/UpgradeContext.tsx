/**
 * UpgradeContext
 * ──────────────
 * Holds transient state for the multi-step upgrade flow:
 * the chosen meditation id, the URI of the recorded voice sample,
 * and (post-#538) the freshly-cloned voice id so the review-sample
 * screen can hand off to save-voice / generate without re-cloning.
 * Reset whenever the flow completes or the user backs out.
 */

import React, {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";

import type { UpgradePromptSource } from "@/services/analytics";

/**
 * Identifying context about what triggered the upgrade flow. Populated
 * from the upgrade-prompt sheet's router params on the index screen
 * and forwarded with `upgrade_started` / `upgrade_completed` analytics
 * events so the prompt → started → completed funnel can be sliced by
 * the same `meditation_id` / `mood` / `source` dimensions as the
 * prompt-shown event. All fields are nullable because the flow can
 * also be entered from non-prompt surfaces (Library upsell card,
 * Profile upgrade button) where there is no originating prompt.
 */
export interface UpgradeOriginatingContext {
  meditation_id: string | null;
  mood: string | null;
  source: UpgradePromptSource | null;
}

interface UpgradeState {
  chosenMeditationId: string | null;
  recordingUri: string | null;
  /**
   * Mime type of the recorded sample, propagated to the clone-voice
   * upload so ElevenLabs doesn't have to guess and re-decode (Task #74).
   * Filled in by the recording screen when the recording is finalised.
   */
  recordingMimeType: string | null;
  /**
   * Voice id returned by the clone-voice call performed in the
   * post-record review-sample screen (Task #538). When present, the
   * downstream save-voice / generate screens skip their own
   * clone-voice call and use this id directly so the user is not
   * billed twice for the same recording. Cleared by `reset()` and
   * also cleared whenever the recording uri changes (a re-record
   * invalidates any previously-cloned voice).
   */
  clonedVoiceId: string | null;
  /**
   * What triggered the user to enter the upgrade flow. Set once on the
   * upgrade index screen from forwarded router params and read by the
   * generate screen when firing `upgrade_completed`. Null when the
   * flow was entered without an originating prompt (or before the
   * index screen has had a chance to populate it).
   */
  originatingContext: UpgradeOriginatingContext | null;
}

interface UpgradeContextValue extends UpgradeState {
  setChosenMeditationId: (id: string | null) => void;
  setRecordingUri: (uri: string | null, mimeType?: string | null) => void;
  setClonedVoiceId: (voiceId: string | null) => void;
  setOriginatingContext: (ctx: UpgradeOriginatingContext | null) => void;
  reset: () => void;
}

const UpgradeContext = createContext<UpgradeContextValue | null>(null);

export function UpgradeProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<UpgradeState>({
    chosenMeditationId: null,
    recordingUri: null,
    recordingMimeType: null,
    clonedVoiceId: null,
    originatingContext: null,
  });

  const setChosenMeditationId = useCallback((id: string | null) => {
    setState((prev) => ({ ...prev, chosenMeditationId: id }));
  }, []);

  const setRecordingUri = useCallback(
    (uri: string | null, mimeType?: string | null) => {
      setState((prev) => ({
        ...prev,
        recordingUri: uri,
        // When the recording is cleared (uri === null) we also clear the
        // mime so a stale value can't leak into the next attempt.
        recordingMimeType: uri === null ? null : mimeType ?? prev.recordingMimeType,
        // Any change to the recording (including clearing it) invalidates
        // a previously-cloned voice id — the next flow must re-clone
        // against the new recording.
        clonedVoiceId: null,
      }));
    },
    [],
  );

  const setClonedVoiceId = useCallback((voiceId: string | null) => {
    setState((prev) => ({ ...prev, clonedVoiceId: voiceId }));
  }, []);

  const setOriginatingContext = useCallback(
    (ctx: UpgradeOriginatingContext | null) => {
      setState((prev) => ({ ...prev, originatingContext: ctx }));
    },
    [],
  );

  const reset = useCallback(() => {
    setState({
      chosenMeditationId: null,
      recordingUri: null,
      recordingMimeType: null,
      clonedVoiceId: null,
      originatingContext: null,
    });
  }, []);

  const value = useMemo<UpgradeContextValue>(
    () => ({
      ...state,
      setChosenMeditationId,
      setRecordingUri,
      setClonedVoiceId,
      setOriginatingContext,
      reset,
    }),
    [
      state,
      setChosenMeditationId,
      setRecordingUri,
      setClonedVoiceId,
      setOriginatingContext,
      reset,
    ],
  );

  return (
    <UpgradeContext.Provider value={value}>{children}</UpgradeContext.Provider>
  );
}

export function useUpgrade(): UpgradeContextValue {
  const ctx = useContext(UpgradeContext);
  if (!ctx) throw new Error("useUpgrade must be used inside UpgradeProvider");
  return ctx;
}
