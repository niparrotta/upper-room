/**
 * OnboardingContext
 * ─────────────────
 * Single source of truth for the user's voice-narration choice.
 *
 * Two related values are tracked:
 *   • voicePreference   — what plays right now: "female" | "male" | "original".
 *                         May be `null` until the user has explicitly picked
 *                         (used by the post-sign-in picker to detect
 *                         "first time here on this device").
 *   • defaultNarrator   — the bundled narrator used for any meditation that
 *                         has no custom render available, AND used as the
 *                         fallback when voicePreference is "original" but a
 *                         particular meditation has no cached custom audio.
 *                         Always resolves to "female" or "male".
 *
 * Storage migration:
 *   The legacy key (romans_default_voice, "female"|"male") is preserved as
 *   the narrator key. On hydrate, if the new preference key is missing but
 *   the legacy narrator key exists, we copy that value into the preference
 *   so existing users are not asked to re-pick.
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

import type { DefaultVoice, VoicePreference } from "@/services/bundledAudio";

const STORAGE_KEY_DEFAULT_NARRATOR = "romans_default_voice";
const STORAGE_KEY_VOICE_PREFERENCE = "romans_voice_preference";
// Task #369: a one-time flag set after the user has finished the
// first-launch onboarding flow (or skipped it via the Welcome screen
// Skip / Sign-in early exits — see Task #597). Once "1", the
// onboarding flow never appears again on this install. Storage key
// kept for backwards compatibility with installs that already wrote
// it under the original name.
const STORAGE_KEY_FIRST_LAUNCH_PERMISSIONS = "romans_first_launch_permissions_v1";
const DEFAULT_FALLBACK_NARRATOR: DefaultVoice = "female";

interface OnboardingContextValue {
  /** Active preference. `null` means "user has never picked on this device". */
  voicePreference: VoicePreference | null;
  /** Bundled narrator used when preference is "original" and there's no cached custom render, or when no preference is stored yet. Always non-null. */
  defaultNarrator: DefaultVoice;
  /** True iff the user has explicitly picked a voice on this device (covers legacy storage too). */
  hasStoredPreference: boolean;
  /** True once the user has been through the first-launch onboarding (or skipped it via the Welcome screen, or the flow doesn't apply on this platform — see `app/onboarding/permissions.tsx`). */
  firstLaunchPermissionsCompleted: boolean;
  /** Persist the first-launch onboarding flag so the flow never reappears. Safe to call repeatedly. */
  markFirstLaunchPermissionsCompleted: () => Promise<void>;
  /** True once AsyncStorage hydration has completed. */
  ready: boolean;
  /**
   * Persist the active preference. When `v` is "female" or "male", the
   * default narrator is also updated to match (so a user toggling between
   * the two in Profile keeps the narrator and preference in sync).
   * When `v` is "original", the previously-stored narrator is preserved
   * (so falling back to the bundled narrator stays consistent).
   */
  setVoicePreference: (v: VoicePreference) => Promise<void>;
  /**
   * Apply a default preference ONLY when the user has never explicitly
   * picked one on this device (i.e. `voicePreference` is currently
   * `null`). Used by sign-in to default to "original" when the account
   * has a custom voice — without overwriting an explicit prior pick.
   * No-op when a preference is already stored.
   */
  ensureVoicePreference: (v: VoicePreference) => Promise<void>;
  /**
   * Legacy alias. Equivalent to `setVoicePreference(v)` for v in
   * "female" | "male". Kept so older callers (e.g. the disabled
   * onboarding voice-picker screen) keep working.
   */
  setDefaultVoice: (v: DefaultVoice) => Promise<void>;
  /**
   * Legacy alias for `voicePreference` interpreted strictly as the
   * default-narrator pick. Equals `defaultNarrator` so existing code
   * paths that use this for the bundled-narrator fallback stay correct.
   */
  selectedDefaultVoice: DefaultVoice;
  reset: () => Promise<void>;
}

const OnboardingContext = createContext<OnboardingContextValue | null>(null);

function isDefaultVoice(v: unknown): v is DefaultVoice {
  return v === "female" || v === "male";
}

function isVoicePreference(v: unknown): v is VoicePreference {
  return v === "female" || v === "male" || v === "original";
}

export function OnboardingProvider({ children }: { children: React.ReactNode }) {
  const [voicePreference, setVoicePreferenceState] =
    useState<VoicePreference | null>(null);
  const [defaultNarratorRaw, setDefaultNarratorRaw] =
    useState<DefaultVoice | null>(null);
  const [
    firstLaunchPermissionsCompleted,
    setFirstLaunchPermissionsCompletedState,
  ] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!ENABLE_STARTUP_SERVICES) {
      // Crash-isolation: skip AsyncStorage hydration. Default narrator
      // fallback below keeps the app functional. We also pretend the
      // first-launch permissions flag is set so this kill-switch path
      // doesn't strand the user on the intro screen.
      setFirstLaunchPermissionsCompletedState(true);
      setReady(true);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const [prefRaw, narratorRaw, firstLaunchRaw] = await Promise.all([
          AsyncStorage.getItem(STORAGE_KEY_VOICE_PREFERENCE),
          AsyncStorage.getItem(STORAGE_KEY_DEFAULT_NARRATOR),
          AsyncStorage.getItem(STORAGE_KEY_FIRST_LAUNCH_PERMISSIONS),
        ]);
        if (cancelled) return;

        const narrator = isDefaultVoice(narratorRaw) ? narratorRaw : null;
        let preference: VoicePreference | null = isVoicePreference(prefRaw)
          ? prefRaw
          : null;

        // Legacy migration: a user who picked a voice before the
        // 3-state preference existed only has the narrator key set.
        // Treat that as their preference too so we don't ask them
        // to pick again on next launch.
        if (!preference && narrator) {
          preference = narrator;
        }

        // Wipe any corrupted / unknown stored values so subsequent
        // boots don't trip over the same bad data.
        if (prefRaw != null && !isVoicePreference(prefRaw)) {
          try {
            await AsyncStorage.removeItem(STORAGE_KEY_VOICE_PREFERENCE);
          } catch {}
        }
        if (narratorRaw != null && !isDefaultVoice(narratorRaw)) {
          try {
            await AsyncStorage.removeItem(STORAGE_KEY_DEFAULT_NARRATOR);
          } catch {}
        }

        setVoicePreferenceState(preference);
        setDefaultNarratorRaw(narrator);
        setFirstLaunchPermissionsCompletedState(firstLaunchRaw === "1");
      } catch (err) {
        console.warn("[Onboarding] hydrate failed; clearing bad data:", err);
        try {
          await AsyncStorage.multiRemove([
            STORAGE_KEY_VOICE_PREFERENCE,
            STORAGE_KEY_DEFAULT_NARRATOR,
          ]);
        } catch {}
      } finally {
        if (!cancelled) setReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Narrator falls back to a sensible default whenever nothing is
  // stored (or the picker is skipped during crash-isolation startup),
  // so audio playback never breaks waiting for the user to pick. We do
  // NOT persist the fallback — that way a true first launch is still
  // detectable via `hasStoredPreference`.
  const defaultNarrator: DefaultVoice =
    defaultNarratorRaw ??
    (isDefaultVoice(voicePreference) ? voicePreference : DEFAULT_FALLBACK_NARRATOR);

  const hasStoredPreference = voicePreference !== null;

  const setVoicePreference = useCallback(async (v: VoicePreference) => {
    setVoicePreferenceState(v);
    // Keep the bundled narrator in sync with female/male picks so the
    // "original → fallback" path lands on the user's most recent
    // explicit narrator choice. "original" intentionally leaves the
    // narrator untouched (preserves prior pick).
    if (isDefaultVoice(v)) {
      setDefaultNarratorRaw(v);
    }
    try {
      const writes: Promise<void>[] = [
        AsyncStorage.setItem(STORAGE_KEY_VOICE_PREFERENCE, v),
      ];
      if (isDefaultVoice(v)) {
        writes.push(AsyncStorage.setItem(STORAGE_KEY_DEFAULT_NARRATOR, v));
      }
      await Promise.all(writes);
    } catch {}
  }, []);

  const setDefaultVoice = useCallback(
    async (v: DefaultVoice) => {
      // Legacy entry point — same semantics as the new picker for the
      // two-state case.
      await setVoicePreference(v);
    },
    [setVoicePreference],
  );

  // Set the preference only when nothing is stored yet. Used by the
  // sign-in flow to default to "original" on accounts that have a
  // custom voice — without ever overriding a user's explicit Female /
  // Male pick on this device. Reads `voicePreference` directly from
  // state (not from a ref) since this only runs from effects that are
  // already keyed on its identity.
  const ensureVoicePreference = useCallback(
    async (v: VoicePreference) => {
      if (voicePreference !== null) return;
      await setVoicePreference(v);
    },
    [voicePreference, setVoicePreference],
  );

  const markFirstLaunchPermissionsCompleted = useCallback(async () => {
    setFirstLaunchPermissionsCompletedState(true);
    try {
      await AsyncStorage.setItem(STORAGE_KEY_FIRST_LAUNCH_PERMISSIONS, "1");
    } catch {}
  }, []);

  const reset = useCallback(async () => {
    setVoicePreferenceState(null);
    setDefaultNarratorRaw(null);
    setFirstLaunchPermissionsCompletedState(false);
    try {
      await AsyncStorage.multiRemove([
        STORAGE_KEY_VOICE_PREFERENCE,
        STORAGE_KEY_DEFAULT_NARRATOR,
        STORAGE_KEY_FIRST_LAUNCH_PERMISSIONS,
      ]);
    } catch {}
  }, []);

  const value = useMemo<OnboardingContextValue>(
    () => ({
      voicePreference,
      defaultNarrator,
      hasStoredPreference,
      firstLaunchPermissionsCompleted,
      markFirstLaunchPermissionsCompleted,
      selectedDefaultVoice: defaultNarrator,
      ready,
      setVoicePreference,
      ensureVoicePreference,
      setDefaultVoice,
      reset,
    }),
    [
      voicePreference,
      defaultNarrator,
      hasStoredPreference,
      firstLaunchPermissionsCompleted,
      markFirstLaunchPermissionsCompleted,
      ready,
      setVoicePreference,
      ensureVoicePreference,
      setDefaultVoice,
      reset,
    ],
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
