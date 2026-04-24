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
}

interface UpgradeContextValue extends UpgradeState {
  setChosenMeditationId: (id: string | null) => void;
  setRecordingUri: (uri: string | null) => void;
  reset: () => void;
}

const UpgradeContext = createContext<UpgradeContextValue | null>(null);

export function UpgradeProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<UpgradeState>({
    chosenMeditationId: null,
    recordingUri: null,
  });

  const setChosenMeditationId = useCallback((id: string | null) => {
    setState((prev) => ({ ...prev, chosenMeditationId: id }));
  }, []);

  const setRecordingUri = useCallback((uri: string | null) => {
    setState((prev) => ({ ...prev, recordingUri: uri }));
  }, []);

  const reset = useCallback(() => {
    setState({ chosenMeditationId: null, recordingUri: null });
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
