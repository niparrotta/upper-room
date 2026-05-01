/**
 * Today preferences
 * ─────────────────
 * Tiny AsyncStorage layer for the user's last-selected Today focus
 * chip ("All Meditations" or one of the four categories). Mirrors the
 * established pattern in `listeningTracker.ts`: a single namespaced
 * key, best-effort reads/writes, and a safe default ("all") when
 * storage is unavailable so the rest of the app keeps working.
 *
 * No schema changes — one new AsyncStorage key, additive on purpose.
 */

import AsyncStorage from "@react-native-async-storage/async-storage";

import type { MeditationCategory } from "@/context/MeditationContext";

/** Persisted shape — matches the in-memory `TodayFocus` on the screen. */
export type TodayFocus = "all" | MeditationCategory;

const KEY_TODAY_FOCUS = "romans_today_focus";

const VALID_FOCUS: ReadonlySet<TodayFocus> = new Set<TodayFocus>([
  "all",
  "Identity",
  "Peace",
  "Anxiety",
  "Healing",
]);

/**
 * Read the user's last-selected Today focus, or `"all"` when nothing
 * has been stored yet (or storage is unavailable / value is corrupt).
 * Defaulting to `"all"` matches the screen's first-launch fallback so
 * the user sees a stable starting state.
 */
export async function getTodayFocus(): Promise<TodayFocus> {
  try {
    const raw = await AsyncStorage.getItem(KEY_TODAY_FOCUS);
    if (raw && VALID_FOCUS.has(raw as TodayFocus)) {
      return raw as TodayFocus;
    }
    return "all";
  } catch {
    return "all";
  }
}

/**
 * Persist the user's currently-selected Today focus. Best-effort — a
 * failed write just means the choice won't survive an app restart,
 * which is the same as today's behaviour.
 */
export async function setTodayFocus(focus: TodayFocus): Promise<void> {
  try {
    await AsyncStorage.setItem(KEY_TODAY_FOCUS, focus);
  } catch {
    // Swallow — see note above.
  }
}
