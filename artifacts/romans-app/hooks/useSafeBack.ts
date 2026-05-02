import { useCallback } from "react";
import { Platform } from "react-native";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";

/**
 * Default fallback destination when there's no history or modal stack
 * to fall back on (e.g. cold launch / deep link straight onto a screen).
 * Lands the user on the Library tab so they're never stranded.
 */
const DEFAULT_FALLBACK = "/";

/**
 * Single, consistent selection haptic fired by every back/close
 * affordance routed through these helpers. Centralised here so the
 * tap feel of every back/close button in the app stays in lockstep —
 * any future change (softer haptic, opt-in for accessibility, etc.)
 * happens in exactly one place instead of in every screen's own
 * `handleBack` / `handleClose`.
 *
 * Exported so screens that can't fully delegate to `goBack` /
 * `dismissModal` / `dismissTo` (e.g. the paywall, which sometimes
 * does its own `router.replace(nextRoute)` instead of going back)
 * can still fire the exact same haptic from the same source of
 * truth — see task #611.
 *
 * Web is a deliberate no-op: there's no haptic engine in the browser
 * and `expo-haptics` will reject on web, which would just produce
 * useless console noise.
 */
export function fireBackHaptic() {
  if (Platform.OS === "web") return;
  Haptics.selectionAsync().catch(() => {});
}

/**
 * Shared back/close helpers used by every screen that needs a safe
 * "go back" or "dismiss" affordance.
 *
 * Replaces the ~10 hand-rolled copies of the canGoBack / canDismiss /
 * replace("/") fallback chain that used to live in player.tsx,
 * paywall.tsx, the playlist screens, the admin screens,
 * contact-support.tsx and the upgrade flow.
 *
 * Each helper also fires the standard back/close selection haptic via
 * `fireBackHaptic` so callers don't need their own
 * `Haptics.selectionAsync()` line — see task #610.
 *
 * Three variants are exposed:
 *
 * - `goBack(fallback?)` — pop one screen. Use this from a normal stack
 *   header back button. Falls back to `replace(fallback)` (Library by
 *   default) when there's no history.
 *
 * - `dismissModal(fallback?)` — tear down the whole modal stack and
 *   stay wherever the user came from. Use this from the close (×)
 *   button of a presented modal screen. Falls back to a single
 *   `back()` and finally to `replace(fallback)` (Library by default)
 *   when neither a modal nor history is available.
 *
 * - `dismissTo(target)` — tear down the modal stack (if any) and
 *   explicitly navigate to a known destination. Use this when the
 *   user just finished a flow and you want them to land on a
 *   specific tab regardless of where they entered from.
 */
export function useSafeBack() {
  const router = useRouter();

  const goBack = useCallback(
    (fallback: string = DEFAULT_FALLBACK) => {
      fireBackHaptic();
      if (router.canGoBack()) {
        router.back();
      } else {
        router.replace(fallback as never);
      }
    },
    [router],
  );

  const dismissModal = useCallback(
    (fallback: string = DEFAULT_FALLBACK) => {
      fireBackHaptic();
      if (router.canDismiss()) {
        router.dismissAll();
      } else if (router.canGoBack()) {
        router.back();
      } else {
        router.replace(fallback as never);
      }
    },
    [router],
  );

  const dismissTo = useCallback(
    (target: string) => {
      fireBackHaptic();
      if (router.canDismiss()) {
        router.dismissAll();
      }
      router.navigate(target as never);
    },
    [router],
  );

  return { goBack, dismissModal, dismissTo };
}
