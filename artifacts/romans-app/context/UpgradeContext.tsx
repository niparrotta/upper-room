/**
 * UpgradeContext
 * ──────────────
 * Holds transient state for the multi-step upgrade flow:
 * the chosen meditation id and the URI of the recorded voice sample.
 * Reset whenever the flow completes or the user backs out.
 */

import React, {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";

interface UpgradeState {
  chosenMeditationId: string | null;
  recordingUri: string | null;
  /**
   * Mime type of the recorded sample, propagated to the clone-voice
   * upload so ElevenLabs doesn't have to guess and re-decode (Task #74).
   * Filled in by the recording screen when the recording is finalised.
   */
  recordingMimeType: string | null;
}

interface UpgradeContextValue extends UpgradeState {
  setChosenMeditationId: (id: string | null) => void;
  setRecordingUri: (uri: string | null, mimeType?: string | null) => void;
  reset: () => void;
}

const UpgradeContext = createContext<UpgradeContextValue | null>(null);

export function UpgradeProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<UpgradeState>({
    chosenMeditationId: null,
    recordingUri: null,
    recordingMimeType: null,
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
      }));
    },
    [],
  );

  const reset = useCallback(() => {
    setState({
      chosenMeditationId: null,
      recordingUri: null,
      recordingMimeType: null,
    });
  }, []);

  const value = useMemo<UpgradeContextValue>(
    () => ({
      ...state,
      setChosenMeditationId,
      setRecordingUri,
      reset,
    }),
    [state, setChosenMeditationId, setRecordingUri, reset],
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
