/**
 * Web stub for `audioPlayerNative`. The native implementation pulls
 * in `react-native-track-player`, which transitively requires
 * `shaka-player` for its web build — a large dependency we don't
 * need because the web playback path uses an `HTMLAudioElement`
 * directly inside `MeditationContext`.
 *
 * Metro picks this `.web.ts` file ahead of `audioPlayerNative.ts`
 * for the web bundle. Every export below either throws or returns a
 * harmless default; `MeditationContext` already guards every native
 * call site with `IS_NATIVE`, so nothing here should ever execute on
 * web at runtime. Keeping the surface area identical avoids type
 * errors at the call sites.
 */

import type { LoopMode } from "@/context/MeditationContext";

export type MeditationTrackMeta = {
  kind: "meditation";
  meditationId: string;
  queuePos: number;
};
export type SilenceTrackMeta = { kind: "silence"; slot: number };
export type TrackMeta = MeditationTrackMeta | SilenceTrackMeta;

export interface MeditationQueueItem {
  meditation: { id: string; title: string; category?: string };
  uri: string;
  queuePos: number;
}

const NOT_SUPPORTED = "react-native-track-player is not available on web";

export async function ensurePlayerReady(): Promise<void> {
  throw new Error(NOT_SUPPORTED);
}

export function loopModeToRepeatMode(_mode: LoopMode): number {
  return 0;
}

export function buildTrackQueue(_items: MeditationQueueItem[]): never[] {
  return [];
}

export function readTrackMeta(_track: unknown): TrackMeta | null {
  return null;
}

export async function setQueueAndPlay(
  _items: MeditationQueueItem[],
  _mode: LoopMode,
  _startIndex?: number,
): Promise<void> {
  throw new Error(NOT_SUPPORTED);
}

export async function skipToQueuePos(_queuePos: number): Promise<void> {
  throw new Error(NOT_SUPPORTED);
}

export async function computeActiveQueuePos(): Promise<number> {
  return -1;
}

export async function skipToNextMeditation(): Promise<void> {
  throw new Error(NOT_SUPPORTED);
}

export async function skipToPreviousMeditation(): Promise<void> {
  throw new Error(NOT_SUPPORTED);
}

export async function applyLoopMode(_mode: LoopMode): Promise<void> {
  throw new Error(NOT_SUPPORTED);
}

export async function appendToQueue(
  _item: MeditationQueueItem,
): Promise<void> {
  throw new Error(NOT_SUPPORTED);
}

export async function removeQueuePos(_queuePos: number): Promise<void> {
  throw new Error(NOT_SUPPORTED);
}

export function deriveUiPlayState(_state: unknown): {
  isPlaying: boolean;
  isPaused: boolean;
} {
  return { isPlaying: false, isPaused: false };
}

// Mirror the named exports the native module forwards. Cast to `any`
// at the call site is unnecessary because every consumer of these
// runs only inside an `IS_NATIVE` branch.
export const TPEvent: Record<string, string> = {};
export const TPRepeatMode: Record<string, number> = {};
export const TPState: Record<string, string> = {};
export const TrackPlayer: {
  addEventListener: (...args: unknown[]) => { remove: () => void };
  skipToNext: () => Promise<void>;
} = {
  addEventListener: () => ({ remove: () => {} }),
  skipToNext: async () => {
    throw new Error(NOT_SUPPORTED);
  },
};
