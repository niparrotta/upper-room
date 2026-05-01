import { useMemo } from "react";

import { useMeditation } from "@/context/MeditationContext";

/**
 * Single source of truth for "how much of the user's voice library is
 * personalized on this device" (task-592).
 *
 * Every UI surface that wants to show counts, progress, or the
 * "Complete Voice Library" CTA must consume this hook instead of
 * reading `voiceLibraryStatus.available` / `.total` directly or
 * computing `total - available` inline. Inlined math is what produced
 * the contradictory wording bug we are fixing — Profile saying
 * "5 of 60 personalized" while the post-upgrade card said
 * "55 of 60 ready to personalize" for the same underlying state.
 *
 * The hook is a thin, derived view over the existing
 * `voiceLibraryStatus` state in `MeditationContext`. We deliberately
 * do NOT introduce a parallel count: `entitledTotal` and
 * `countAvailableCustomAudio` remain the underlying computation; this
 * hook just normalizes their output into the names every screen uses.
 */
export interface VoiceLibrarySnapshot {
  /** Total entitled meditations (1 for free users, full catalogue for premium). */
  totalCount: number;
  /** Meditations the user has personalized in their voice on this device. */
  generatedCount: number;
  /** Entitled meditations still missing in the user's voice. */
  remainingCount: number;
  /** True iff `generatedCount === totalCount` and there is at least one entitled. */
  isComplete: boolean;
  /** 0..1, clamped. Useful for progress bars without extra math at call sites. */
  percentComplete: number;
  /** Mirrors the underlying refresh state — surfaced so CTAs can disable. */
  isRefreshing: boolean;
  /** Mirrors the underlying error string for inline error rendering. */
  lastRefreshError: string | null;
}

export function useVoiceLibraryStatus(): VoiceLibrarySnapshot {
  const { voiceLibraryStatus } = useMeditation();
  return useMemo(() => {
    const totalCount = Math.max(0, voiceLibraryStatus.total);
    const rawAvailable = Math.max(0, voiceLibraryStatus.available);
    // Defensive clamp: an availability scan that races ahead of an
    // entitlement downgrade (e.g. premium → free) could briefly
    // report `available > total`. Clamping here prevents a negative
    // `remainingCount` from leaking into UI strings.
    const generatedCount = Math.min(rawAvailable, totalCount);
    const remainingCount = Math.max(0, totalCount - generatedCount);
    const isComplete = totalCount > 0 && generatedCount === totalCount;
    const percentComplete =
      totalCount > 0 ? Math.min(1, generatedCount / totalCount) : 0;
    return {
      totalCount,
      generatedCount,
      remainingCount,
      isComplete,
      percentComplete,
      isRefreshing: voiceLibraryStatus.isRefreshing,
      lastRefreshError: voiceLibraryStatus.lastRefreshError,
    };
  }, [
    voiceLibraryStatus.total,
    voiceLibraryStatus.available,
    voiceLibraryStatus.isRefreshing,
    voiceLibraryStatus.lastRefreshError,
  ]);
}
