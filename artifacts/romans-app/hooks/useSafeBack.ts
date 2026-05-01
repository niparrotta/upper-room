import { useCallback } from "react";
import { useRouter } from "expo-router";

/**
 * Default fallback destination when there's no history or modal stack
 * to fall back on (e.g. cold launch / deep link straight onto a screen).
 * Lands the user on the Library tab so they're never stranded.
 */
const DEFAULT_FALLBACK = "/";

/**
 * Shared back/close helpers used by every screen that needs a safe
 * "go back" or "dismiss" affordance.
 *
 * Replaces the ~10 hand-rolled copies of the canGoBack / canDismiss /
 * replace("/") fallback chain that used to live in player.tsx,
 * paywall.tsx, the playlist screens, the admin screens,
 * contact-support.tsx and the upgrade flow.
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
      if (router.canDismiss()) {
        router.dismissAll();
      }
      router.navigate(target as never);
    },
    [router],
  );

  return { goBack, dismissModal, dismissTo };
}
