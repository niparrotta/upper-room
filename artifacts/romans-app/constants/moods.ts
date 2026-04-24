import type { MeditationCategory } from "@/context/MeditationContext";

/**
 * Soft mood gradients used as a tinted overlay on top of the dark
 * background image — Library mood cards and the hero card on the mood
 * playlist screen. Lower alpha so the underlying photo still reads.
 */
export const MOOD_GRADIENTS: Record<MeditationCategory, [string, string]> = {
  Peace: ["rgba(82, 117, 168, 0.55)", "rgba(28, 42, 78, 0.85)"],
  Anxiety: ["rgba(108, 152, 168, 0.55)", "rgba(34, 56, 76, 0.85)"],
  Grief: ["rgba(122, 102, 168, 0.55)", "rgba(38, 32, 68, 0.85)"],
  Confidence: ["rgba(201, 169, 110, 0.50)", "rgba(98, 76, 42, 0.85)"],
};

/**
 * Stronger, opaque mood gradients used for standalone artwork tiles
 * (e.g. the left-edge tile on each meditation track card). Same palette
 * as MOOD_GRADIENTS, just with higher alpha so the tile reads as solid
 * artwork rather than a scrim.
 */
export const MOOD_TILE_GRADIENTS: Record<
  MeditationCategory,
  [string, string]
> = {
  Peace: ["rgba(82, 117, 168, 0.95)", "rgba(28, 42, 78, 0.98)"],
  Anxiety: ["rgba(108, 152, 168, 0.95)", "rgba(34, 56, 76, 0.98)"],
  Grief: ["rgba(122, 102, 168, 0.95)", "rgba(38, 32, 68, 0.98)"],
  Confidence: ["rgba(201, 169, 110, 0.85)", "rgba(98, 76, 42, 0.98)"],
};
