/**
 * OnboardingContext
 * ─────────────────
 * Tracks the user's choice of default voice (Male/Female) made on first
 * launch. The picker screen at `/onboarding/voice-picker` is mounted by
 * the root layout when `selectedDefaultVoice` is null.
 *
 * NOTE: The voice-picker onboarding screen is temporarily disabled in
 * `app/_layout.tsx`. While disabled, `selectedDefaultVoice` falls back
 * to `DEFAULT_FALLBACK_VOICE` ("female") in memory so audio playback and
 * any UI that depends on a default voice keep working — without
 * persisting the choice (so re-enabling onboarding still works cleanly).
 */

import AsyncStorage from "@react-native-async-storage/async-storage";
import { ENABLE_STARTUP_SERVICES } from "@/constants/featureFlags";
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
const DEFAULT_FALLBACK_VOICE: DefaultVoice = "female";

interface OnboardingContextValue {
  selectedDefaultVoice: DefaultVoice | null;
  ready: boolean;
  setDefaultVoice: (v: DefaultVoice) => Promise<void>;
  reset: () => Promise<void>;
}

const OnboardingContext = createContext<OnboardingContextValue | null>(null);

export function OnboardingProvider({ children }: { children: React.ReactNode }) {
  const [storedVoice, setVoiceState] = useState<DefaultVoice | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!ENABLE_STARTUP_SERVICES) {
      // Crash-isolation: skip AsyncStorage hydration. Default voice
      // fallback in the consumer hook below keeps the app functional.
      setReady(true);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const val = await AsyncStorage.getItem(STORAGE_KEY_DEFAULT_VOICE);
        if (cancelled) return;
        if (val === "female" || val === "male") {
          setVoiceState(val);
        } else if (val != null) {
          // Stored value is corrupted / from an older schema. Wipe it
          // so subsequent boots don't trip over the same bad data.
          try {
            await AsyncStorage.removeItem(STORAGE_KEY_DEFAULT_VOICE);
          } catch {}
        }
      } catch (err) {
        console.warn("[Onboarding] hydrate failed; clearing bad data:", err);
        try {
          await AsyncStorage.removeItem(STORAGE_KEY_DEFAULT_VOICE);
        } catch {}
      } finally {
        if (!cancelled) setReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Onboarding is disabled, so fall back to a sensible default voice
  // when nothing is stored. We do NOT persist this fallback — that way
  // re-enabling the picker later still detects a true "first launch".
  const selectedDefaultVoice: DefaultVoice | null =
    storedVoice ?? DEFAULT_FALLBACK_VOICE;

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
