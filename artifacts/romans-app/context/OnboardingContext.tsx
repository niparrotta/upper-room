/**
 * OnboardingContext
 * ─────────────────
 * Tracks the user's choice of default voice (Male/Female) made on first
 * launch. The picker screen at `/onboarding/voice-picker` is mounted by
 * the root layout when `selectedDefaultVoice` is null.
 */

import AsyncStorage from "@react-native-async-storage/async-storage";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";

import type { DefaultVoice } from "@/services/bundledAudio";

const STORAGE_KEY_DEFAULT_VOICE = "romans_default_voice";

interface OnboardingContextValue {
  selectedDefaultVoice: DefaultVoice | null;
  ready: boolean;
  setDefaultVoice: (v: DefaultVoice) => Promise<void>;
  reset: () => Promise<void>;
}

const OnboardingContext = createContext<OnboardingContextValue | null>(null);

export function OnboardingProvider({ children }: { children: React.ReactNode }) {
  const [selectedDefaultVoice, setVoiceState] = useState<DefaultVoice | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(STORAGE_KEY_DEFAULT_VOICE).then((val) => {
      if (cancelled) return;
      if (val === "female" || val === "male") setVoiceState(val);
      setReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const setDefaultVoice = useCallback(async (v: DefaultVoice) => {
    setVoiceState(v);
    try {
      await AsyncStorage.setItem(STORAGE_KEY_DEFAULT_VOICE, v);
    } catch {}
  }, []);

  const reset = useCallback(async () => {
    setVoiceState(null);
    try {
      await AsyncStorage.removeItem(STORAGE_KEY_DEFAULT_VOICE);
    } catch {}
  }, []);

  const value = useMemo<OnboardingContextValue>(
    () => ({ selectedDefaultVoice, ready, setDefaultVoice, reset }),
    [selectedDefaultVoice, ready, setDefaultVoice, reset],
  );

  return (
    <OnboardingContext.Provider value={value}>
      {children}
    </OnboardingContext.Provider>
  );
}

export function useOnboarding(): OnboardingContextValue {
  const ctx = useContext(OnboardingContext);
  if (!ctx) throw new Error("useOnboarding must be used inside OnboardingProvider");
  return ctx;
}
