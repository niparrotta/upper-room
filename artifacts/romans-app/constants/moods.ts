import type { Feather } from "@expo/vector-icons";
import type React from "react";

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
 * Soft icon per curated mood, used as both a small chip in the top-left
 * of each playlist card and a large low-opacity watermark in the
 * bottom-right corner. Same icon in both places ties the card together
 * while keeping the dark-navy / gold palette intact (no new colors).
 * Shared between the Library tile (task-299) and the mood playlist
 * detail hero (task-300) so the premium card look carries through.
 */
export const CATEGORY_ICONS: Record<
  MeditationCategory,
  React.ComponentProps<typeof Feather>["name"]
> = {
  Peace: "moon",
  Anxiety: "wind",
  Grief: "heart",
  Confidence: "sun",
};

/**
 * Gradient palette for user-created playlist tiles in the Library grid
 * and for the matching hero card on the user playlist detail screen
 * (task-300). Distinct from the curated four (Peace/Anxiety/Grief/
 * Confidence) but in the same dusk-tinted family so the grid and
 * detail screens read as one unified visual set. Cycled by index so
 * each user playlist gets a stable colour.
 */
export const CUSTOM_PLAYLIST_GRADIENTS: [string, string][] = [
  ["rgba(168, 102, 130, 0.55)", "rgba(78, 32, 56, 0.85)"], // rose
  ["rgba(102, 168, 138, 0.55)", "rgba(32, 68, 52, 0.85)"], // emerald
  ["rgba(140, 122, 198, 0.55)", "rgba(56, 42, 96, 0.85)"], // lavender
  ["rgba(168, 138, 102, 0.55)", "rgba(78, 56, 32, 0.85)"], // bronze
  ["rgba(102, 138, 168, 0.55)", "rgba(32, 52, 78, 0.85)"], // dusk blue
  ["rgba(168, 122, 102, 0.55)", "rgba(78, 48, 32, 0.85)"], // terracotta
];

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
