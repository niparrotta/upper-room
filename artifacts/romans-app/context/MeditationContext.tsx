/**
 * MeditationContext
 * ─────────────────
 * Central state hub for meditation data and the audio queue engine.
 *
 * Voice resolution (per-meditation, mixed):
 *   • If the signed-in user has a custom voice AND `chosenMeditationId`
 *     matches the meditation → play in custom voice (saved file).
 *   • Otherwise → play in the user's selected default voice (bundled
 *     female / male MP3 — works fully offline).
 *
 * Queues (Play All / Loop All / Category):
 *   The chosen-meditation track always appears first when a custom voice
 *   is present. The remaining meditations follow in their natural order.
 */

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Animated,
  Easing,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import AsyncStorage from "@react-native-async-storage/async-storage";
import { useRouter } from "expo-router";

import { recordListened } from "@/services/listeningTracker";
import {
  addListeningMinutes as addStreakListeningMinutes,
  markQualifyingEvent as markStreakQualifyingEvent,
} from "@/services/streakTracker";
import { scheduleNextSmartReminder } from "@/services/notifications";
import { useAuth } from "@/context/AuthContext";
import { useOnboarding } from "@/context/OnboardingContext";
import { isPremiumUser, isUnlimitedEmail } from "@/services/access";
import {
  apiListMeditations,
  apiListNeedsUpdate,
  isApiHttpError,
  meditationImageAbsoluteUrl,
  type NeedsUpdateMeditation,
  type PublicMeditation,
} from "@/services/api";
import { isMeditationLockedForUser } from "@/services/meditationAccess";
import { trackEvent } from "@/services/analytics";
import {
  audioCacheKey,
  countAvailableCustomAudio,
  downloadAndSaveCustomAudio,
  generateAndSaveCustomAudio,
  getCustomVoiceTimings,
  getCustomVoiceUri,
  getDefaultVoiceTimings,
  getDefaultVoiceUri,
  listServerAudioForVoice,
  meditationVersion,
  pruneDefaultAudio,
  purgeOldCustomAudio,
  rehydrateUserAudioFromServerWithRetry,
  _memCache,
} from "@/services/audioGenerationService";
import {
  preloadBundledAudio,
  type DefaultVoice,
  type VoicePreference,
} from "@/services/bundledAudio";
import type { WordTimingsPayload } from "@/services/wordTimings";

// ─── Types ─────────────────────────────────────────────────────────────────

export type MeditationCategory = "Identity" | "Peace" | "Anxiety" | "Healing";
/**
 * Loop / playback advancement mode.
 *
 *   • "off"   — single-shot: play and stop at end of queue.
 *   • "one"   — repeat the current meditation.
 *   • "queue" — wrap the queue continuously (Loop All / Loop Category /
 *               looping playlist). For shuffle-on-loop runs we drive the
 *               wrap in JS so each pass re-shuffles (see task-345).
 *   • "timed" — Task #389 "Just 10 minutes a day". Like "queue" with
 *               shuffle-on-loop, but the queue auto-stops once the
 *               user-chosen window (5/10/15/20 min) elapses. The window
 *               is checked at each track boundary so the active track
 *               always finishes naturally — we never cut audio mid-track.
 */
export type LoopMode = "off" | "one" | "queue" | "timed";

/**
 * Allowed durations (minutes) for the "timed" loop mode preset picker.
 *
 * Task #529 — expanded to 10/15/20/33. Persisted preferences set under
 * the older [5,10,15,20] options that aren't in this list (i.e. `5`)
 * snap back to `DEFAULT_TIMED_DURATION_MIN` on hydration so users
 * don't get stuck with a value the picker can no longer surface.
 */
export const TIMED_DURATION_OPTIONS_MIN: readonly number[] = [10, 15, 20, 33];
/** Default duration (minutes) for the "timed" loop mode. */
export const DEFAULT_TIMED_DURATION_MIN = 10;

export interface Meditation {
  id: string;
  title: string;
  scripture: string;
  text: string;
  category: MeditationCategory;
  textVersion: string;
  /**
   * Tier flags. `isFree` meditations are always visible to free users;
   * `isPremium` meditations are gated behind the premium check (see
   * `services/meditationAccess.ts`). The four bundled meditations all
   * ship as `isFree: true, isPremium: false`. Premium-only meditations
   * are flagged `isFree: false, isPremium: true` and hidden/locked for
   * free users automatically by the visibility helpers.
   * Keep these flags in lockstep with the server's MEDITATIONS array
   * in artifacts/api-server/src/routes/meditations.ts.
   */
  isFree: boolean;
  isPremium: boolean;
  /**
   * Soft-disable switch. When `false`, the meditation is filtered out
   * of every list/playback path (the exported `MEDITATIONS` array
   * already excludes it), so a meditation can be retired without
   * touching call sites. Defaults to `true` for every entry today.
   * Mirrors the same flag on the server's ServerMeditation.
   */
  isActive: boolean;
  /**
   * Absolute URL for the meditation's cover image, or `null` when no
   * image is attached. Populated from the server library sync — the
   * bundled fallback list always carries `null` since cover art is a
   * server-managed asset (Task #347).
   */
  imageUrl?: string | null;
}

interface MeditationContextType {
  meditations: Meditation[];
  defaultVoice: DefaultVoice;

  currentMeditationIndex: number;
  currentTrack: Meditation | null;
  nextTrack: Meditation | null;
  isPlaying: boolean;
  isPaused: boolean;
  loopMode: LoopMode;
  setLoopMode: (m: LoopMode) => void;
  isPreparing: boolean;
  preparingTitle: string;

  /** Read-only playback position of the current track, in ms. */
  playbackPositionMs: number;
  /** Read-only duration of the current track, in ms. 0 until known. */
  playbackDurationMs: number;

  /**
   * Read-along word timings for the currently-loaded track (Task #537),
   * or `null` when no track is loaded OR no timings file is available
   * for that track's voice/text combination. The player uses this to
   * highlight one word at a time in sync with the spoken audio; when
   * `null` it falls back to the legacy proportional-by-character
   * highlighter so playback never blocks on missing timings.
   */
  currentTrackTimings: WordTimingsPayload | null;

  currentQueue: number[];

  startQueue: (
    indices: number[],
    loop: boolean,
    shuffleOnLoop?: boolean,
  ) => void;
  stopPlayback: () => void;
  pause: () => void;
  resume: () => void;
  playMeditation: (index: number) => void;
  loopMeditation: (index: number) => void;
  /**
   * Library row-tap entry point (task-437). Starts a queue containing
   * every meditation the current user can play (locked premium rows
   * dropped for free users), with the tapped meditation pinned to the
   * first slot and the rest following in their normal catalogue order.
   * The queue plays in "queue" loop mode so advancing/looping walks
   * through the entire library rather than repeating a single track.
   *
   * The "chosen meditation first" rule (custom voice + chosen
   * meditation) is intentionally bypassed here — the tapped meditation
   * replaces the chosen-first slot for this entry point only.
   * Single-track entry points (loopMeditation, playlist play, mood
   * play, timed-from-here, mini-player resume) keep their existing
   * behavior via `playMeditation`.
   */
  playMeditationFromLibrary: (index: number) => void;
  addToQueue: (index: number) => void;
  clearQueue: () => void;
  removeFromQueue: (meditationIndex: number) => void;
  playAll: () => void;
  loopAll: () => void;
  playCategory: (category: MeditationCategory) => void;
  loopCategory: (category: MeditationCategory) => void;
  /** Play an arbitrary list of meditations by id, once. Unknown ids are skipped. */
  playMeditationsByIds: (ids: string[]) => void;
  /** Loop an arbitrary list of meditations by id continuously. Unknown ids are skipped. */
  loopMeditationsByIds: (ids: string[]) => void;
  toggleLoopMode: () => void;
  nextTrack_action: () => void;
  previousTrack: () => void;

  /**
   * Task #389 — "Just 10 minutes a day".
   *
   * Currently-selected window length (in minutes) for the "timed" loop
   * mode. Persisted across launches; defaults to
   * DEFAULT_TIMED_DURATION_MIN. Always one of TIMED_DURATION_OPTIONS_MIN.
   */
  timedDurationMin: number;
  /**
   * Update the timed-mode window length. Must be one of
   * TIMED_DURATION_OPTIONS_MIN — otherwise the call is a no-op. When the
   * timed mode is currently active, the in-flight countdown is reset to
   * the new full window starting from "now" so the user immediately
   * sees the new value reflected in the player.
   */
  setTimedDurationMin: (n: number) => void;
  /**
   * Remaining time (ms) in the current timed-mode session. 0 when not
   * in timed mode. Refreshed roughly once per second; the source of
   * truth for stopping playback is the wall-clock end-time check at
   * each track boundary.
   */
  timedRemainingMs: number;
  /**
   * Like `loopAll` but starts a timed shuffle of the catalogue that
   * auto-stops once `timedDurationMin` minutes have elapsed (current
   * track always finishes first).
   */
  loopAllTimed: () => void;
  /**
   * Like `loopAllTimed` but restricted to a single category. Powers
   * the Today screen's per-category "Start Today's 10 Minutes" action
   * (task-505). Mirrors `loopAllTimed`'s shuffle + timed-window
   * arming pattern; the playable subset is filtered down to
   * `MEDITATIONS[i].category === category` first.
   */
  loopCategoryTimed: (category: MeditationCategory) => void;
  /**
   * Start a timed shuffle of the catalogue with the given meditation
   * playing first. Powers the per-card "Play X minutes from here"
   * action.
   */
  startTimedFromHere: (meditationIndex: number) => void;
  /**
   * Task #529 — Smart Session Play from a list of meditation ids.
   * Builds a smart timed queue (sized to the active timed budget,
   * no back-to-back duplicates) from the given source set and starts
   * playback. Powers the timed-Play action on built-in playlists,
   * user playlists, and the Favorites tile. Unknown / locked ids are
   * skipped before sizing.
   */
  loopMeditationsByIdsTimed: (ids: string[]) => void;

  /**
   * Used by the upgrade flow once the voice has just been cloned.
   * Pass the freshly-issued customVoiceId so we don't race the React
   * re-render that propagates it from AuthContext into our refs.
   */
  generateCustomAudioForChosen: (
    meditationId: string,
    customVoiceIdOverride?: string,
  ) => Promise<string | null>;

  voiceForMeditation: (meditationId: string) => "default" | "custom";

  playbackError: string;

  /**
   * Soft, non-error "preparing your meditation…" notice (task-476).
   * Surfaces when a track in the queue (or one being appended) hasn't
   * finished generating / hasn't loaded yet — i.e. the cause is "not
   * ready" rather than a genuine failure. Auto-dismisses on the same
   * cadence as `playbackError` and uses the calm warm palette so it
   * doesn't read as an error. Genuine failures continue to flow
   * through `playbackError` (also recolored, no red).
   */
  playbackNotice: string;

  /**
   * Background bulk-generation status for "Generate all meditations in
   * my voice" (Profile screen action). Survives navigation so the user
   * can leave Profile and come back to live progress.
   */
  bulkGenStatus: BulkGenStatus;
  /**
   * Start bulk-generating custom-voice audio for every meditation the
   * user is allowed to generate. Skips items already cached for the
   * current customVoiceId. No-op if a run is already in progress, the
   * user has no custom voice, or the user is not entitled
   * (premium / unlimited owner).
   */
  startBulkGenerate: (idsToGenerate?: string[]) => void;
  /** Cancel an in-progress bulk run after the current item completes. */
  cancelBulkGenerate: () => void;
  /** Re-run bulk generation for just the meditations that failed. */
  retryFailedBulkGenerate: () => void;

  /**
   * Read-only summary of how much of the user's voice library is on this
   * device right now. Drives the "X of Y in your voice on this device"
   * line on Profile and tells the UI when a manual refresh is in flight.
   */
  voiceLibraryStatus: VoiceLibraryStatus;
  /**
   * Manual "Refresh my voice library" action. Re-runs the cloud
   * rehydrate (free, no ElevenLabs cost) and updates
   * `voiceLibraryStatus`.
   *
   * Returns a discriminated result so the UI can tell apart:
   *   • `{ ok: true, downloaded: 0 }` — refresh succeeded, nothing new
   *   • `{ ok: true, downloaded: N }` — refresh succeeded, N new files
   *   • `{ ok: false, error }`        — refresh failed (network / auth)
   *   • `{ ok: true, downloaded: 0, skipped: true }` — no custom voice
   *
   * Without the discriminator the Profile UI cannot distinguish a
   * silent failure from a true "already up to date" state.
   */
  refreshVoiceLibrary: () => Promise<RefreshVoiceLibraryResult>;
  /**
   * True while the on-sign-in cloud rehydrate is actively pulling at
   * least one previously-generated track down to this device. The
   * Library uses this to show a small "Syncing your meditations…"
   * banner so the user understands why tracks may be appearing a
   * moment after sign-in. Goes back to false the moment the rehydrate
   * is finished (success or failure).
   */
  customAudioSyncing: boolean;

  /**
   * Meditations whose admin-side text has changed since this user last
   * rendered them in their own voice. Drives the "X meditations to
   * update" banner on Profile and is refreshed on sign-in, app
   * foreground, and on receipt of a "meditations_to_update" push.
   *
   * Always empty for free users, users without a custom voice, and
   * users whose library is fully up to date.
   */
  meditationsNeedingUpdate: NeedsUpdateMeditation[];
  /**
   * Re-fetch the needs-update list. Safe to call from any
   * surface (foreground, sign-in, push tap). Silently swallows
   * network errors so a flaky lookup doesn't surface as a banner
   * flicker.
   */
  refreshNeedsUpdate: () => Promise<void>;
  /**
   * Re-render the supplied meditation ids in the user's custom voice.
   * Wraps the existing bulk-generate pipeline so progress flows into
   * `bulkGenStatus` exactly like "Generate all in my voice". When `ids`
   * is omitted, defaults to every meditation currently flagged as
   * needing an update.
   */
  updateStaleMeditations: (ids?: string[]) => void;

  /**
   * Force a re-fetch of the master meditation library from the server.
   * Used by the owner-only Meditation Library Manager admin screen
   * after a create/edit/delete/regenerate so other open screens see
   * the new list immediately, without waiting for the next cold start
   * or AppState foreground refresh. (Task #347.)
   *
   * Resolves once the in-place mutation has happened and React has
   * been notified. Network failures are swallowed and logged — the
   * resolved value tells the caller whether the refresh actually
   * touched the in-memory list.
   */
  refreshMeditations: () => Promise<{ ok: boolean }>;
}

/**
 * Public progress shape for the bulk generate-in-my-voice action.
 *   • idle       — no run has started, or the last completion summary
 *                  was dismissed.
 *   • running    — a run is in progress; `currentIndex` is 1-based and
 *                  reflects the meditation being generated right now.
 *   • completed  — a run finished (cancelled, all-success, or partial).
 *                  `failedIds` is the list of meditation ids that the
 *                  Profile UI surfaces behind a "Retry failed" affordance.
 */
export type BulkGenStatus =
  | { state: "idle" }
  | {
      state: "running";
      currentIndex: number;
      total: number;
      succeeded: number;
      failed: number;
      /**
       * Subset of `succeeded` that came from the server's already-rendered
       * cache instead of a fresh ElevenLabs render. Used to message the
       * user clearly ("12 already in your voice — pulled from the cloud").
       */
      downloaded: number;
    }
  | {
      state: "completed";
      total: number;
      succeeded: number;
      failed: number;
      downloaded: number;
      failedIds: string[];
      cancelled: boolean;
      /**
       * Discriminates WHY a run stopped early so the UI can surface a
       * differentiated message + appropriate CTA instead of generically
       * counting every remaining item as a per-item failure:
       *   • "auth"        — server rejected our token (401). The user
       *                     needs to sign in again. Bulk gen aborted.
       *   • "entitlement" — server returned 403 premium_required. The
       *                     user's premium status is not yet visible to
       *                     the API server (e.g. RevenueCat still
       *                     syncing). Show a Restore Purchases CTA.
       *   • "user"        — the user tapped Cancel.
       *   • null          — the run completed naturally (succeeded +
       *                     per-item failures only, no early stop).
       */
      stoppedReason: "auth" | "entitlement" | "user" | null;
    };

/**
 * Snapshot of "how much of my voice library is on this device" that the
 * Profile screen renders so a returning user immediately sees that the
 * audio they paid for elsewhere is already accounted for.
 *
 *   • `available` — meditations with a saved custom-voice render under
 *                   the current `customVoiceId` on this device.
 *   • `total`     — meditations the user is entitled to generate
 *                   (1 for free, the full active catalogue for premium /
 *                   unlimited). Drives the "X of Y" denominator.
 *   • `isRefreshing` — a manual refresh is in flight.
 *   • `lastRefreshError` — last manual-refresh failure message (or null).
 */
export type RefreshVoiceLibraryResult =
  | {
      ok: true;
      downloaded: number;
      /** Files this user is entitled to have in their voice ("X of Y"
       *  denominator after the refresh). 0 when the user has no
       *  custom voice / is signed out. */
      total: number;
      /** Files actually present on this device after the refresh. */
      available: number;
      /** Convenience field — `total - available`. The Profile UI uses
       *  this to swap a misleading "Already up to date" notice for an
       *  actionable "N of M still need to be generated" line and a
       *  one-tap "Generate the rest in your voice" CTA. */
      missing: number;
      /** True when the refresh was a no-op because the user has no
       *  custom voice on file (or is signed out). */
      skipped?: boolean;
    }
  | { ok: false; error: string };

export interface VoiceLibraryStatus {
  available: number;
  total: number;
  /**
   * IDs of meditations whose custom-voice render is currently saved on
   * THIS device for the signed-in user's voice. Drives both the
   * Profile "X of Y" line and — critically — the playback resolver:
   * any meditation in this set should play in the user's voice
   * regardless of `chosenMeditationId`, so a premium user signing in
   * on a new device can play every previously-rendered track in their
   * own voice without re-tapping "Generate all".
   */
  availableIds: string[];
  isRefreshing: boolean;
  lastRefreshError: string | null;
}

// ─── Meditation data (single source of truth) ──────────────────────────────

function buildMeditation(
  raw: Omit<Meditation, "textVersion">,
): Meditation {
  // `textVersion` is the cache-busting key used everywhere audio is read or
  // saved. `meditationVersion` mixes in an `AUDIO_RENDER_VERSION` constant
  // (kept in lockstep with the API server) so bumping that constant
  // invalidates every cached render in one place.
  return { ...raw, textVersion: meditationVersion(raw.text) };
}

// The four bundled meditations ship in the free tier; the rest are premium
// (`isFree: false, isPremium: true`). Free users only see the free four; the
// premium entries are hidden/locked by the helpers in
// services/meditationAccess.ts and the server's POST /api/meditations/generate
// will reject a free user trying to render audio for them (premium_required).
//
// To add a premium-only meditation later: append a new buildMeditation({...})
// with `isFree: false, isPremium: true, isActive: true` and mirror the same
// entry (same id/order) in the server's MEDITATIONS array.
//
// `isActive: false` soft-disables a meditation everywhere it would otherwise
// be listed/played — it is filtered out of the exported `MEDITATIONS` array
// below so no call site needs to change.
const ALL_MEDITATIONS: Meditation[] = [
  buildMeditation({
    id: "he-will-not-leave-me",
    title: "He Will Not Leave Me",
    scripture: "Hebrews 13:5",
    text: "I am never alone. God will never leave me. He will never forsake me. His presence surrounds me every moment. I am safe. I am secure. I am held in His love. God will never leave me. He will never forsake me.",
    category: "Identity",
    isFree: true,
    isPremium: false,
    isActive: true,
  }),
  buildMeditation({
    id: "i-am-a-new-creation",
    title: "I Am a New Creation",
    scripture: "2 Corinthians 5:17",
    text: "I am a new creation in Christ. The old has gone. The new has come. My past no longer defines me. I walk in complete freedom. I walk in newness of life. I am completely renewed in Him.",
    category: "Identity",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-am-chosen-and-loved",
    title: "I Am Chosen and Loved",
    scripture: "Ephesians 1:4-6",
    text: "I am chosen by God. I am dearly loved. I am fully accepted in the Beloved. Nothing can separate me from His love. I am chosen. I am loved. I am accepted forever.",
    category: "Identity",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-am-safe-in-god",
    title: "I Am Safe in God",
    scripture: "Psalm 91:1-2",
    text: "I am safe in God. He holds me securely. His arms are around me. I am protected and cared for. I rest in His perfect care. I am safe in God.",
    category: "Identity",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-am-free-indeed",
    title: "I Am Free Indeed",
    scripture: "John 8:36",
    text: "Whom the Son sets free is free indeed. I am free from shame. I am free from guilt. I am free from condemnation. I am free from every chain that once held me.",
    category: "Identity",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-am-fearfully-and-wonderfully-made",
    title: "I Am Fearfully and Wonderfully Made",
    scripture: "Psalm 139:14",
    text: "I am fearfully and wonderfully made. I am God's masterpiece. I am created with purpose and great care.",
    category: "Identity",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-am-blessed",
    title: "I Am Blessed",
    scripture: "Ephesians 1:3",
    text: "I am blessed with every spiritual blessing in Christ. I walk in favor and abundance. God's goodness follows me every day.",
    category: "Identity",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-abide-in-christ",
    title: "I Abide in Christ",
    scripture: "John 15:5",
    text: "I abide in Christ and He abides in me. I stay close to Him. He stays close to me. Together we bear much fruit.",
    category: "Identity",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "love-god-first",
    title: "Love God First",
    scripture: "Mark 12:30-31",
    text: "I love the Lord my God with all my heart. I love Him with all my soul. I love Him with all my mind. I love Him with all my strength. This is my greatest desire.",
    category: "Identity",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-carry-his-presence",
    title: "I Carry His Presence",
    scripture: "2 Corinthians 2:14",
    text: "I carry the presence of God everywhere I go. His light shines brightly through me. I carry His glory.",
    category: "Identity",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-am-called-and-equipped",
    title: "I Am Called and Equipped",
    scripture: "2 Timothy 1:9",
    text: "God has called me. He equips me for everything He asks me to do. I am ready.",
    category: "Identity",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "my-life-is-in-his-hands",
    title: "My Life Is in His Hands",
    scripture: "Psalm 31:15",
    text: "My life is in God's hands. He holds my future. I trust Him completely with everything.",
    category: "Identity",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-am-led-by-the-spirit",
    title: "I Am Led by the Spirit",
    scripture: "Romans 8:14",
    text: "I am led by the Spirit of God. I am a child of God. I follow His gentle voice every day. I walk in step with the Holy Spirit.",
    category: "Identity",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-am-more-than-a-conqueror",
    title: "I Am More Than a Conqueror",
    scripture: "Romans 8:37",
    text: "I am more than a conqueror through Him who loved me. Greater is He who is in me than he who is in the world. I overcome every challenge.",
    category: "Identity",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-am-victorious",
    title: "I Am Victorious",
    scripture: "1 Corinthians 15:57",
    text: "I am victorious in Christ Jesus. I stand firm. I overcome every challenge through Him.",
    category: "Identity",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "peace-guards-my-mind",
    title: "Peace Guards My Mind",
    scripture: "Philippians 4:7",
    text: "I am still and I know that God is with me. I am anxious for nothing. My Father provides everything I need. His peace guards my heart and mind in Christ Jesus.",
    category: "Peace",
    isFree: true,
    isPremium: false,
    isActive: true,
  }),
  buildMeditation({
    id: "my-mind-is-renewed",
    title: "My Mind Is Renewed",
    scripture: "Romans 12:2",
    text: "My mind is being renewed day by day. I am transformed by the renewing of my mind. I think God's thoughts. I think His truth. I think His promises. I choose His perspective.",
    category: "Peace",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "god-provides-for-me",
    title: "God Provides for Me",
    scripture: "Matthew 6:26, 33",
    text: "I do not worry about tomorrow. My Father feeds the birds of the air. He clothes the lilies of the field. He knows exactly what I need. He provides generously for me every day.",
    category: "Peace",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "yesterday-is-gone",
    title: "Yesterday Is Gone",
    scripture: "Isaiah 43:18-19",
    text: "Yesterday is gone. I forgive completely. I release every hurt. I let it all go. Today is new. I walk forward in freedom and peace. Yesterday is gone.",
    category: "Peace",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-rest-in-god",
    title: "I Rest in God",
    scripture: "1 Peter 5:7",
    text: "I cast all my cares on Him because He cares for me. I rest in His presence. My soul is quiet. My soul is at peace. I rest completely in Him.",
    category: "Peace",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "the-joy-of-the-lord",
    title: "The Joy of the Lord",
    scripture: "Nehemiah 8:10",
    text: "The joy of the Lord is my strength. I choose joy today. No circumstance can steal my joy because it comes from Him. His joy fills me.",
    category: "Peace",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-live-in-gratitude",
    title: "I Live in Gratitude",
    scripture: "1 Thessalonians 5:18",
    text: "I give thanks in all things. Gratitude fills my heart. I see God's goodness everywhere I look. I am thankful every day.",
    category: "Peace",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-receive-his-peace",
    title: "I Receive His Peace",
    scripture: "Philippians 4:6-7",
    text: "God's perfect peace guards my heart and mind in Christ Jesus. I receive His peace daily. I let His peace rule in me.",
    category: "Peace",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-am-patient",
    title: "I Am Patient",
    scripture: "Psalm 27:14",
    text: "I wait on the Lord. I am strong. My heart takes courage. God's timing is perfect. I trust His timing completely.",
    category: "Peace",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-trust-god-completely",
    title: "I Trust God Completely",
    scripture: "Proverbs 3:5-6",
    text: "I trust in the Lord with all my heart. He makes my paths straight. I trust Him completely in every season of life.",
    category: "Peace",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-have-the-fruit-of-the-spirit",
    title: "I Have the Fruit of the Spirit",
    scripture: "Galatians 5:22-23",
    text: "The fruit of the Spirit lives in me. Love. Joy. Peace. Patience. Kindness. Goodness. Faithfulness. Gentleness. Self control. This is who I am becoming every day.",
    category: "Peace",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-am-slow-to-anger",
    title: "I Am Slow to Anger",
    scripture: "James 1:19",
    text: "I am slow to anger and quick to listen. I respond with wisdom and grace. Peace rules my reactions in every situation. Calmness guides me.",
    category: "Peace",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-dwell-in-his-presence",
    title: "I Dwell in His Presence",
    scripture: "Psalm 16:11",
    text: "I dwell in the presence of God. In His presence is fullness of joy. I stay close to Him.",
    category: "Peace",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-stand-firm",
    title: "I Stand Firm",
    scripture: "Ephesians 6:13",
    text: "I stand firm in my faith. I am rooted and grounded in Christ. I will not be shaken.",
    category: "Peace",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-finish-strong",
    title: "I Finish Strong",
    scripture: "Hebrews 12:1-2",
    text: "I run my race with endurance. I keep my eyes on Jesus. I will finish strong and hear well done.",
    category: "Peace",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "perfect-love-casts-out-fear",
    title: "Perfect Love Casts Out Fear",
    scripture: "1 John 4:18",
    text: "There is no fear in perfect love. Perfect love casts out all my fear. I live fearless because I am perfectly loved. Torment has no place in me. I am completely free.",
    category: "Anxiety",
    isFree: true,
    isPremium: false,
    isActive: true,
  }),
  buildMeditation({
    id: "god-is-my-refuge",
    title: "God Is My Refuge",
    scripture: "Psalm 46:1",
    text: "God is my refuge and strength. He is an ever present help in trouble. I will not fear. I run to Him and I am safe. He protects me and shelters me always.",
    category: "Anxiety",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "his-grace-is-enough",
    title: "His Grace Is Enough",
    scripture: "2 Corinthians 12:9",
    text: "His grace is sufficient for me. His power is made perfect in my weakness. I am strong in Him. I boast in my weakness.",
    category: "Anxiety",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-have-boldness",
    title: "I Have Boldness",
    scripture: "Hebrews 4:16",
    text: "I come boldly before God's throne. I pray with confidence. I pray with faith. I approach Him without fear.",
    category: "Anxiety",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-am-protected",
    title: "I Am Protected",
    scripture: "Isaiah 54:17",
    text: "No weapon formed against me shall prosper. I dwell in the secret place of the Most High. I am protected and covered by His hand.",
    category: "Anxiety",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "god-is-fighting-for-me",
    title: "God Is Fighting For Me",
    scripture: "Exodus 14:14",
    text: "The Lord fights for me. I only need to be still. I trust Him completely. He is my defender and my victory.",
    category: "Anxiety",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-rise-above",
    title: "I Rise Above",
    scripture: "Ephesians 2:6",
    text: "I rise above every circumstance. I am seated with Christ in heavenly places. I live from victory.",
    category: "Anxiety",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-have-hope",
    title: "I Have Hope",
    scripture: "Romans 5:5",
    text: "I have hope that does not disappoint. God's love has been poured into my heart. I hope in Him.",
    category: "Anxiety",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-overflow-with-hope",
    title: "I Overflow with Hope",
    scripture: "Romans 15:13",
    text: "I overflow with hope by the power of the Holy Spirit. Hope fills me every day.",
    category: "Anxiety",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-renew-my-strength",
    title: "I Renew My Strength",
    scripture: "Isaiah 40:31",
    text: "Those who wait on the Lord renew their strength. I mount up with wings like eagles. I run and I am not weary.",
    category: "Anxiety",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-walk-by-faith",
    title: "I Walk by Faith",
    scripture: "2 Corinthians 5:7",
    text: "I walk by faith and not by sight. I trust God even when I cannot see the way. He is faithful.",
    category: "Anxiety",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-speak-life",
    title: "I Speak Life",
    scripture: "Proverbs 18:21",
    text: "I speak life over myself and others. My words carry power. I speak truth. I speak hope. I speak blessing. My tongue brings life.",
    category: "Anxiety",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "my-future-is-bright",
    title: "My Future Is Bright",
    scripture: "Jeremiah 29:11",
    text: "God has plans to prosper me. He gives me hope and a future. My future is bright in Him.",
    category: "Anxiety",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-believe-and-i-receive",
    title: "I Believe and I Receive",
    scripture: "Mark 11:24",
    text: "I believe God's promises. I receive them by faith. I walk in expectation.",
    category: "Anxiety",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "my-steps-are-ordered",
    title: "My Steps Are Ordered",
    scripture: "Psalm 37:23",
    text: "The Lord orders my steps. He directs my path. I trust Him fully with my future. He guides me perfectly.",
    category: "Anxiety",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-am-healed-and-whole",
    title: "I Am Healed and Whole",
    scripture: "Isaiah 53:5",
    text: "By His stripes I am healed. I am whole in spirit. I am whole in soul. I am whole in body. I receive His healing.",
    category: "Healing",
    isFree: true,
    isPremium: false,
    isActive: true,
  }),
  buildMeditation({
    id: "i-release-bitterness",
    title: "I Release Bitterness",
    scripture: "Ephesians 4:31-32",
    text: "I release all bitterness and unforgiveness. My heart is healed. My heart is free. I walk in forgiveness.",
    category: "Healing",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-forgive-everyone",
    title: "I Forgive Everyone",
    scripture: "Ephesians 4:32",
    text: "I forgive everyone for everything. I release every offense. My heart is light. My heart is free. Compassion and peace fill me completely. I forgive and I am free.",
    category: "Healing",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-love-others-well",
    title: "I Love Others Well",
    scripture: "1 Corinthians 13:4-7",
    text: "I love others the way God loves me. I am patient. I am kind. I am quick to forgive. Love flows through me.",
    category: "Healing",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-am-a-peacemaker",
    title: "I Am a Peacemaker",
    scripture: "Matthew 5:9",
    text: "I am a peacemaker. I pursue peace. I bring harmony wherever I go. I sow peace in every situation.",
    category: "Healing",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-build-others-up",
    title: "I Build Others Up",
    scripture: "1 Thessalonians 5:11",
    text: "I use my words to build others up. I encourage. I strengthen. I speak hope into their lives every day.",
    category: "Healing",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-walk-in-humility",
    title: "I Walk in Humility",
    scripture: "James 4:6",
    text: "I walk in humility. God gives grace to the humble. I humble myself before Him.",
    category: "Healing",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-am-generous",
    title: "I Am Generous",
    scripture: "2 Corinthians 9:7",
    text: "I am generous and cheerful. God loves a cheerful giver. I give freely as He has given to me.",
    category: "Healing",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-honor-my-family",
    title: "I Honor My Family",
    scripture: "Ephesians 6:2",
    text: "I honor my family. Our relationships are filled with love and respect. I walk in honor every day.",
    category: "Healing",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-have-self-control",
    title: "I Have Self Control",
    scripture: "Galatians 5:23",
    text: "I have self control through the Holy Spirit. I make wise choices every day. I rule over my desires.",
    category: "Healing",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-receive-gods-mercy",
    title: "I Receive God's Mercy",
    scripture: "Lamentations 3:22-23",
    text: "I receive God's mercy every day. His mercies are new every morning. I walk forgiven and free.",
    category: "Healing",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "gods-love-in-me",
    title: "God's Love in Me",
    scripture: "1 John 4:7",
    text: "God's perfect love flows through me. I see every person as He sees them. Compassion and kindness move powerfully through me to everyone I meet every day.",
    category: "Healing",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "love-my-enemies",
    title: "Love My Enemies",
    scripture: "Matthew 5:44",
    text: "I choose to love my enemies. I bless those who curse me. I do good to those who hate me. I pray for those who mistreat me. God's love makes this possible.",
    category: "Healing",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "the-golden-rule",
    title: "The Golden Rule",
    scripture: "Matthew 7:12",
    text: "I treat others the way I want to be treated. I choose kindness. I choose respect. I choose humility in every interaction. I give what I want to receive.",
    category: "Healing",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-praise-god-always",
    title: "I Praise God Always",
    scripture: "Psalm 34:1",
    text: "I praise God in every season. He is worthy at all times. My mouth is filled with worship.",
    category: "Healing",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
];

/**
 * Active meditations in display order. Inactive entries (`isActive: false`)
 * are filtered out here so every consumer that imports `MEDITATIONS`
 * automatically respects the soft-disable flag without needing to know
 * about it. Index-based lookups (`MEDITATIONS[i]`) and
 * `meditationIndexById` operate against this filtered view, so indices
 * stay consistent across the app.
 */
export const MEDITATIONS: Meditation[] = ALL_MEDITATIONS.filter(
  (m) => m.isActive,
);

// ─── Server library sync (Task #347) ──────────────────────────────────────
//
// The exported `MEDITATIONS` array above is the bundled fallback that
// every consumer imports. To keep the existing index-based call sites
// working (`MEDITATIONS[i]`, `MEDITATIONS.findIndex(...)`, queue runs
// holding numeric indices, etc.) we never replace the array reference —
// we mutate it IN PLACE on every successful server pull. Same for
// `ALL_MEDITATIONS` so the soft-disable filter still applies.
//
// Persistence: the most recent server response is mirrored to
// AsyncStorage (`MEDITATION_LIBRARY_CACHE_KEY`). On cold start we pre-
// hydrate from that cache before the network call lands, so a returning
// user sees the same library they had on their last session even when
// offline. On first install (no cache) we fall back to the bundled
// list above, which carries the launch master library (60 entries
// across Identity / Peace / Anxiety / Healing).
//
// Audio cache: after every sync we compute the set of valid default-
// voice cache keys (medId + female|male + textVersion) and ask the
// audio service to evict any default-voice file outside that set, so
// stale renders from older textVersions get cleaned off the device.

const MEDITATION_LIBRARY_CACHE_KEY = "meditation_library_v1";

const VALID_CATEGORIES: ReadonlySet<MeditationCategory> = new Set<
  MeditationCategory
>(["Identity", "Peace", "Anxiety", "Healing"]);

function coerceCategory(raw: string): MeditationCategory {
  return VALID_CATEGORIES.has(raw as MeditationCategory)
    ? (raw as MeditationCategory)
    : "Peace";
}

function publicMeditationToMeditation(p: PublicMeditation): Meditation {
  return {
    id: p.id,
    title: p.title,
    scripture: p.scripture,
    text: p.text,
    category: coerceCategory(p.category),
    isFree: p.isFree,
    isPremium: p.isPremium,
    isActive: p.isActive,
    // Server is authoritative on `textVersion` — already mixes in
    // AUDIO_RENDER_VERSION on the server side, matching what the
    // client's own `meditationVersion(text)` would produce.
    textVersion: p.textVersion || meditationVersion(p.text),
    imageUrl: meditationImageAbsoluteUrl(p.imageUrl),
  };
}

/**
 * Replace the contents of `ALL_MEDITATIONS` and `MEDITATIONS` with the
 * supplied list, preserving array identity so existing imports keep
 * working. After mutation we drop any default-voice cache file whose
 * key is no longer valid (text changed, meditation deleted), so disk
 * usage doesn't grow unbounded as the owner edits the library.
 */
function applyMeditationListInPlace(items: Meditation[]): void {
  ALL_MEDITATIONS.length = 0;
  ALL_MEDITATIONS.push(...items);
  const active = items.filter((m) => m.isActive);
  MEDITATIONS.length = 0;
  MEDITATIONS.push(...active);

  // Build the set of cache keys the active library still considers
  // current. Both default voices need an entry per meditation so a
  // user who has the female narrator cached but switches to male
  // doesn't lose either set.
  const keep = new Set<string>();
  for (const m of active) {
    keep.add(audioCacheKey(m.id, "female", m.textVersion));
    keep.add(audioCacheKey(m.id, "male", m.textVersion));
  }
  // Fire and forget — disk eviction is best-effort.
  pruneDefaultAudio(keep).catch(() => {});
}

async function loadCachedMeditationList(): Promise<PublicMeditation[] | null> {
  try {
    const raw = await AsyncStorage.getItem(MEDITATION_LIBRARY_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed as PublicMeditation[];
  } catch {
    return null;
  }
}

async function saveCachedMeditationList(
  list: PublicMeditation[],
): Promise<void> {
  try {
    await AsyncStorage.setItem(
      MEDITATION_LIBRARY_CACHE_KEY,
      JSON.stringify(list),
    );
  } catch {
    // Cache is best-effort — silent failure is fine.
  }
}

/**
   * Display labels for each mood category. Identity mapping today —
   * keys match labels — but kept as a Record so future renames can
   * decouple the wire/category key from the user-facing string in
   * exactly one place.
   */
  export const CATEGORY_LABEL: Record<MeditationCategory, string> = {
    Identity: "Identity",
    Peace: "Peace",
    Anxiety: "Anxiety",
    Healing: "Healing",
  };

export const CATEGORY_META: Record<
    MeditationCategory,
    { subtitle: string; description: string }
  > = {
    Identity: {
      subtitle: "Walk in who Christ made you",
      description: "Stand strong in your identity in Him.",
    },
    Peace: {
      subtitle: "Find stillness and rest",
      description: "Quiet your mind and remember God is with you.",
    },
    Anxiety: {
      subtitle: "Release worry, receive peace",
      description: "Trade fear for the perfect love that casts it out.",
    },
    Healing: {
      subtitle: "Be made whole and free",
      description: "Receive His healing in spirit, soul, and body.",
    },
  };

/** Convert a meditation id to its index in the MEDITATIONS array. */
export function meditationIndexById(id: string): number {
  return MEDITATIONS.findIndex((m) => m.id === id);
}

/** Convert an array of meditation ids to indices, dropping unknown ids. */
export function meditationIndicesByIds(ids: string[]): number[] {
  return ids
    .map((id) => meditationIndexById(id))
    .filter((idx) => idx >= 0);
}

const BETWEEN_TRACK_PAUSE_MS = 1000;

// Task #476 — single source of truth for the soft "still loading" copy
// shown by the three queue paths (native prep, web runner, native
// append) when a track isn't ready yet. Keeps wording in lockstep so
// the user sees the same calm message regardless of platform / entry.
const PREPARING_NOTICE = "We're preparing your meditation…";

// AsyncStorage key for the user-chosen window length (minutes) of the
// "timed" loop mode (Task #389). Stored as a stringified integer that
// must be one of TIMED_DURATION_OPTIONS_MIN; anything else is ignored.
const STORAGE_KEY_TIMED_DURATION_MIN = "romans_timed_duration_min";
// AsyncStorage key for the smart-queue learned-duration cache
// (Task #529). Stored as a JSON object: { [meditationId]: durationMs }.
// Versioned so a future schema change can ignore older entries.
const STORAGE_KEY_LEARNED_DURATIONS = "romans_learned_durations_v1";
// Sentinel that records "we have already chosen this device's initial
// loop mode" — written exactly once on first run. Lets us default new
// installs to "timed" without ever re-overriding an existing user's
// implicit "off" default on subsequent launches.
const STORAGE_KEY_LOOP_MODE_INITIALIZED = "romans_loop_mode_initialized_v1";
// Mirror of the OnboardingContext key (kept in sync intentionally —
// duplicated value, not imported, to avoid a circular module dep). When
// "1", this device has already completed the first-launch onboarding
// flow at least once → treat as an existing user and DO NOT auto-flip
// the loop mode to "timed".
const STORAGE_KEY_FIRST_LAUNCH_PERMISSIONS = "romans_first_launch_permissions_v1";

// True on every supported native platform (iOS / Android). Used to
// branch the playback path between react-native-track-player (native)
// and the legacy HTMLAudioElement queue runner (web). RNTP owns the
// audio session AND the queue advancement so playback survives lock-
// screen and app-switch on its own — task-328.
const IS_NATIVE = Platform.OS !== "web";

// Fisher–Yates shuffle. Used by Loop All / Loop Category so each pass
// through the loop reorders the meditations instead of replaying the
// same sequence forever (task-345). Returns a new array — never mutates
// the input. User-built playlists do NOT go through this helper; they
// must always play in the user's arranged order.
function shuffleArray<T>(arr: T[]): T[] {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// ─── Context ────────────────────────────────────────────────────────────────

const MeditationContext = createContext<MeditationContextType | null>(null);

export function MeditationProvider({ children }: { children: React.ReactNode }) {
  const { user, token } = useAuth();
  const {
    defaultNarrator,
    voicePreference,
    ready: onboardingReady,
    ensureVoicePreference,
  } = useOnboarding();
  const defaultVoice: DefaultVoice = defaultNarrator;

  const [currentMeditationIndex, setCurrentMeditationIndex] = useState(-1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [loopMode, setLoopModeState] = useState<LoopMode>("off");
  const [isPreparing, setIsPreparing] = useState(false);
  const [preparingTitle, setPreparingTitle] = useState("");
  const [currentQueue, setCurrentQueue] = useState<number[]>([]);
  const [playbackError, setPlaybackError] = useState("");
  // Task #476 — calm "preparing your meditation…" notice channel,
  // separate from the failure toast so a per-track "not ready yet" no
  // longer reads as a hard error. Both channels render through the
  // recolored toast container at the bottom of the provider.
  const [playbackNotice, setPlaybackNotice] = useState("");
  const [playbackPositionMs, setPlaybackPositionMs] = useState(0);
  const [playbackDurationMs, setPlaybackDurationMs] = useState(0);
  // Read-along word timings for the active track (Task #537). Reset to
  // null whenever the track changes; populated asynchronously by the
  // resolver effect below from disk cache, the bundled JSON sibling,
  // or the network endpoint (in that order).
  const [currentTrackTimings, setCurrentTrackTimings] =
    useState<WordTimingsPayload | null>(null);
  // Task #389 — "timed" loop mode session state.
  const [timedDurationMin, setTimedDurationMinState] = useState<number>(
    DEFAULT_TIMED_DURATION_MIN,
  );
  const [timedRemainingMs, setTimedRemainingMs] = useState<number>(0);

  const errorClearTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noticeClearTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pauseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastOpacity = useRef(new Animated.Value(0)).current;
  // Task #476 — separate animated value so the calm "preparing" notice
  // can fade in/out independently from the genuine-failure toast.
  const noticeOpacity = useRef(new Animated.Value(0)).current;
  // Task #396 — non-blocking "Session complete" confirmation shown when
  // a timed session auto-stops at a natural track boundary. We bump
  // `sessionEndedTick` from every auto-stop branch (silence-pad gate,
  // queue-ended, web wrap-around) so a single effect can drive the
  // fade-in / hold / fade-out animation. The tick is NOT bumped from
  // `stopPlayback` (manual stop) or from user-driven skips, so the
  // banner only ever appears when the timer ran its full course.
  const [sessionEndedTick, setSessionEndedTick] = useState<number>(0);
  const sessionEndedOpacity = useRef(new Animated.Value(0)).current;
  // Task #470 — additional drivers for the full-screen celebration:
  // `sessionEndedScale` lifts the central glow into view on entrance,
  // and `sessionEndedGlowPulse` powers the slow breathing pulse on the
  // halo while the moment is held. Both stay on the native driver.
  const sessionEndedScale = useRef(new Animated.Value(0.88)).current;
  const sessionEndedGlowPulse = useRef(new Animated.Value(0)).current;
  const sessionEndedSequenceRef = useRef<Animated.CompositeAnimation | null>(
    null
  );
  const sessionEndedPulseRef = useRef<Animated.CompositeAnimation | null>(null);
  const markTimedSessionEnded = useCallback(() => {
    setSessionEndedTick((n) => n + 1);
    // Streak qualifying event #1 — a timed session has run to its
    // natural end. Fire-and-forget; the tracker swallows storage
    // errors so this can never break the playback path.
    try {
      void markStreakQualifyingEvent("today_session");
    } catch {
      // Defensive — markStreakQualifyingEvent already swallows
      // internally, this is belt-and-braces.
    }
    // Task #539 — Today's "renewal complete." copy is driven by the
    // `hasListenedToday()` flag. We used to stamp it at play start,
    // which made an early Stop look like a finished session. Now we
    // stamp it here, when the timed session has actually run its
    // course. `recordListened()` is idempotent in spirit (it just
    // overwrites the latest timestamp), so re-firing it on a second
    // session later in the day is a harmless no-op.
    try {
      void recordListened();
    } catch {
      // Defensive — recordListened already swallows storage errors.
    }
  }, []);
  // Task #470 — tap-to-dismiss for the celebration overlay. Stops the
  // ongoing entrance/hold sequence and the breathing pulse, then runs
  // a quick fade-out before unmounting the overlay (tick → 0).
  const dismissSessionEnded = useCallback(() => {
    if (sessionEndedSequenceRef.current) {
      sessionEndedSequenceRef.current.stop();
      sessionEndedSequenceRef.current = null;
    }
    if (sessionEndedPulseRef.current) {
      sessionEndedPulseRef.current.stop();
      sessionEndedPulseRef.current = null;
    }
    Animated.timing(sessionEndedOpacity, {
      toValue: 0,
      duration: 380,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) setSessionEndedTick(0);
    });
  }, [sessionEndedOpacity]);

  // Web-only: HTMLAudioElement used by the legacy JS queue runner.
  // Native uses react-native-track-player and never touches this ref.
  const audioRef = useRef<any>(null);
  const stoppedRef = useRef(false);
  const currentIndexRef = useRef(-1);
  const queueRef = useRef<number[]>([]);
  const queuePosRef = useRef(-1);
  const loopModeRef = useRef<LoopMode>("off");
  // Web-only: latest `isPaused` state mirrored into a ref so the
  // recursive `runWebQueueFrom` runner (and its inter-track-gap
  // setTimeout callback) can read the up-to-date value without being
  // re-created on every pause/resume. When the gap timer fires while
  // paused, the runner stores the queue position it WOULD have started
  // in `pendingResumeQueuePosRef` and bails — `resume()` then kicks
  // off the runner from that exact position. This makes pause/resume
  // robust even when the user taps Pause during the silent 1-second
  // window between tracks (task-579).
  const isPausedRef = useRef(false);
  const pendingResumeQueuePosRef = useRef<number>(-1);
  // True when the active loop should re-shuffle the queue on every
  // wrap-around (Loop All / Loop Category). False for user-built
  // playlists (`loopMeditationsByIds`) and for plain non-loop "Play
  // All" — those keep their original order. Lives on a ref because the
  // RNTP PlaybackQueueEnded listener (set up once at provider mount)
  // and the web wrap-around block both need to read the latest value
  // without re-subscribing. See task-345.
  const shuffleOnLoopRef = useRef<boolean>(false);
  // Task #389 — currently-active "timed" mode window length, mirrored
  // here so the engine paths (which already read every other piece of
  // state through refs to avoid re-creating callbacks) can compute end
  // times without depending on React state identity.
  const timedDurationMinRef = useRef<number>(DEFAULT_TIMED_DURATION_MIN);
  // Task #529 — accumulated-listening timer. Replaces the previous
  // wall-clock end-time so a paused session does NOT burn the budget;
  // the timer only counts time the player is actively producing
  // audio (i.e. `isPlaying === true && isPaused === false`).
  //
  // Three pieces of state make up the model:
  //   • `timedBudgetMsRef` — total budget for the active session in
  //     milliseconds. `0` means "no timed session armed".
  //   • `timedAccumulatedMsRef` — frozen credit accumulated across all
  //     past play→pause/idle transitions for the current session.
  //   • `timedPlayingSinceMsRef` — wall-clock timestamp of the most
  //     recent transition INTO the playing state. `0` means "not
  //     currently accruing". Live elapsed = now - playingSince.
  //
  // The single `getTimedAccumulatedMs()` helper folds all three into a
  // monotonic "ms listened so far" reading that every boundary check
  // (queue ended, silence-pad gate, web wrap, 1Hz tick) consumes.
  const timedBudgetMsRef = useRef<number>(0);
  const timedAccumulatedMsRef = useRef<number>(0);
  const timedPlayingSinceMsRef = useRef<number>(0);
  /**
   * Read the total milliseconds of accumulated listening time for the
   * currently-armed timed session, including the live in-progress
   * stretch when the player is currently playing. Returns 0 when no
   * timed session is armed.
   */
  const getTimedAccumulatedMs = useCallback((): number => {
    if (timedBudgetMsRef.current <= 0) return 0;
    let total = timedAccumulatedMsRef.current;
    if (timedPlayingSinceMsRef.current > 0) {
      total += Date.now() - timedPlayingSinceMsRef.current;
    }
    return total;
  }, []);
  /**
   * True when the active timed session has reached or exceeded its
   * budget. Convenience wrapper over `getTimedAccumulatedMs()` so the
   * boundary checks in the queue/silence-pad/web paths read cleanly.
   */
  const isTimedSessionExpired = useCallback((): boolean => {
    if (timedBudgetMsRef.current <= 0) return false;
    return getTimedAccumulatedMs() >= timedBudgetMsRef.current;
  }, [getTimedAccumulatedMs]);
  /** Reset all timed-session refs. Used by stop / disarm paths. */
  const clearTimedSession = useCallback((): void => {
    timedBudgetMsRef.current = 0;
    timedAccumulatedMsRef.current = 0;
    timedPlayingSinceMsRef.current = 0;
  }, []);
  /**
   * Arm (or re-arm) a timed session. Resets accumulated credit and the
   * playing-since timestamp; the play→pause effect will start the
   * accumulator on the next playing transition. Pass `0` to disarm.
   */
  const armTimedBudget = useCallback((budgetMs: number): void => {
    if (budgetMs <= 0) {
      clearTimedSession();
      return;
    }
    timedBudgetMsRef.current = budgetMs;
    timedAccumulatedMsRef.current = 0;
    timedPlayingSinceMsRef.current = 0;
  }, [clearTimedSession]);
  // Latest `runNativeQueue` callback. Held in a ref so the
  // PlaybackQueueEnded listener (subscribed once at mount) can call
  // the up-to-date version without re-subscribing on every render. The
  // listener uses this to re-launch a freshly shuffled queue when
  // shuffle-on-loop is active.
  const runNativeQueueRef = useRef<
    ((indices: number[], startQueuePos: number) => void) | null
  >(null);
  // Web counterpart of `runNativeQueueRef`. Held in a ref so `resume()`
  // can kick off the recursive web queue runner from a parked
  // pendingResume position without depending on the runner's own
  // useCallback identity.
  const runWebQueueFromRef = useRef<
    ((queuePos: number, consecutiveFailures?: number) => void) | null
  >(null);
  const defaultVoiceRef = useRef<DefaultVoice>(defaultVoice);
  // Active voice preference. Drives the resolver / cache-key choice
  // between bundled narrator and the user's cloned voice. `null` means
  // "user has not picked yet" — playback then behaves as the bundled
  // default narrator (defensive fallback; the sign-in picker prevents
  // most users from ever ending up here).
  const voicePreferenceRef = useRef<VoicePreference | null>(voicePreference);
  const customVoiceIdRef = useRef<string | null>(user?.customVoiceId ?? null);
  const chosenMeditationIdRef = useRef<string | null>(
    user?.chosenMeditationId ?? null,
  );
  // Owner allowlist (mirrors the server's unlimited-email rule). When true,
  // any cached custom-voice file for the current customVoiceId is preferred
  // over the bundled default for ALL meditations, not just the chosen one.
  // For every other user this stays false → playback behavior is unchanged.
  const isOwnerRef = useRef<boolean>(isUnlimitedEmail(user?.email));
  // Premium status mirror — drives the "any previously-generated meditation
  // can play in the user's voice" branch. Free users (including users who
  // were premium and have since cancelled and run out their billing period)
  // must NOT be able to play their old custom renders for meditations
  // other than `chosenMeditationId`. The server's `/api/meditations/audio`
  // endpoints enforce the same rule — this client gate just keeps the
  // resolver from optimistically fetching audio that would 404.
  const isPremiumRef = useRef<boolean>(isPremiumUser(user));
  // ─── Analytics ─────────────────────────────────────────────────────────
  // Track meditation_started / meditation_completed by watching
  // `currentMeditationIndex` transitions. `lastTrackEndedNaturallyRef`
  // is flipped true ONLY by the natural-end audio paths
  // (web `audio.onended`, native PlaybackActiveTrackChanged silence
  // entry, native PlaybackQueueEnded). Manual stop / skip leave it
  // false, so those transitions don't fire a `meditation_completed`.
  const prevMedIndexRef = useRef<number>(-1);
  const lastTrackEndedNaturallyRef = useRef<boolean>(false);
  // Skip-detection flag. Set true by any user-initiated skip — the
  // in-app next/previous track buttons and the lock-screen / Control
  // Center / CarPlay RemoteNext + RemotePrevious commands. Consumed by
  // the silence-pad branch of PlaybackActiveTrackChanged: when RNTP's
  // built-in SkipToNext capability lands on the inter-track silence
  // pad, we must NOT treat that as a natural end (it would emit a
  // false `meditation_completed` for the skipped track). Always reset
  // by the silence branch and again by the analytics useEffect so a
  // stale flag never carries between transitions.
  const wasSkippedRef = useRef<boolean>(false);

  // ─── Post-completion paywall trigger ─────────────────────────────
  // Surfaces the paywall once a non-premium user has completed at
  // least PAYWALL_COMPLETION_THRESHOLD meditations. Strictly
  // post-completion: the navigation only fires when the queue is
  // idle (`currentMeditationIndex === -1`), so we never interrupt an
  // in-progress track. One-time per user (persisted), so we don't
  // pester after the first showing.
  //
  // All inputs flow through refs so the existing analytics useEffect
  // can read them without taking on new deps that would change its
  // re-run cadence.
  const PAYWALL_COMPLETION_THRESHOLD = 2;
  const router = useRouter();
  const routerRef = useRef(router);
  useEffect(() => {
    routerRef.current = router;
  }, [router]);
  const lifetimeCompletionsRef = useRef<number>(0);
  const paywallShownRef = useRef<boolean>(false);
  // `isPremiumRef` already exists further down the file and is kept
  // in sync with `user` via its own effect — we read from it.
  const userIdRef = useRef<string | null>(user?.id ?? null);

  useEffect(() => {
    userIdRef.current = user?.id ?? null;
  }, [user?.id]);

  // Load persisted completion count + paywall-shown flag whenever the
  // active user changes. Keys are scoped per user id so multiple
  // accounts on the same device stay isolated. Read failures fall
  // back to zero / unshown — we'd rather over-show than crash.
  useEffect(() => {
    const uid = user?.id ?? null;
    if (!uid) {
      lifetimeCompletionsRef.current = 0;
      paywallShownRef.current = false;
      return;
    }
    let cancelled = false;
    Promise.all([
      AsyncStorage.getItem(`@romans12:lifetimeCompletions:${uid}`),
      AsyncStorage.getItem(`@romans12:paywallCompletionShown:${uid}`),
    ])
      .then(([countStr, shownStr]) => {
        if (cancelled) return;
        const n = countStr ? parseInt(countStr, 10) : 0;
        lifetimeCompletionsRef.current =
          Number.isFinite(n) && n >= 0 ? n : 0;
        paywallShownRef.current = shownStr === "1";
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  // Stable ref to MEDITATIONS so the analytics useEffect doesn't need
  // to take it as a dep (the array is module-stable but TS doesn't
  // know that — this also keeps the dep list minimal).
  useEffect(() => {
    const curr = currentMeditationIndex;
    const prev = prevMedIndexRef.current;
    if (curr === prev) return;

    // Previous meditation ended naturally → completion event.
    if (prev >= 0 && lastTrackEndedNaturallyRef.current) {
      const prevMed = MEDITATIONS[prev];
      if (prevMed) {
        trackEvent(tokenRef.current, "meditation_completed", {
          meditationId: prevMed.id,
          meditationTitle: prevMed.title,
        });
      }
      // Streak qualifying event #3 — a queued/playlist session ran
      // its course. The natural-end ref is true ONLY when the audio
      // path itself signalled a clean end (web `audio.onended`,
      // native silence-pad transition, native PlaybackQueueEnded);
      // manual stops and skips leave it false, so this only fires
      // for genuine end-to-end completions. The "today_session"
      // earn already covers timed sessions, but markQualifyingEvent
      // is idempotent per day so an overlap is a no-op.
      if (curr < 0) {
        try {
          void markStreakQualifyingEvent("playlist_complete");
        } catch {
          // Defensive — internal helper already swallows.
        }
      }
      // Bump the persisted lifetime completion count for the active
      // user. Fire-and-forget — a storage write failure here must not
      // affect playback or analytics.
      const uid = userIdRef.current;
      if (uid) {
        lifetimeCompletionsRef.current += 1;
        AsyncStorage.setItem(
          `@romans12:lifetimeCompletions:${uid}`,
          String(lifetimeCompletionsRef.current),
        ).catch(() => {});
      }
    }
    // New meditation just became active → start event. Covers
    // explicit user taps, queue auto-advance (web + native), and
    // skip-to-track navigation.
    if (curr >= 0) {
      const currMed = MEDITATIONS[curr];
      if (currMed) {
        trackEvent(tokenRef.current, "meditation_started", {
          meditationId: currMed.id,
          meditationTitle: currMed.title,
        });
      }
    }

    // Queue is now idle → safe moment to surface the paywall, but
    // ONLY if the user just crossed the lifetime-completions
    // threshold, isn't already premium, hasn't seen this prompt
    // before, and is signed in. Anything else and we silently skip.
    if (
      curr < 0 &&
      !paywallShownRef.current &&
      !isPremiumRef.current &&
      lifetimeCompletionsRef.current >= PAYWALL_COMPLETION_THRESHOLD &&
      userIdRef.current
    ) {
      paywallShownRef.current = true;
      AsyncStorage.setItem(
        `@romans12:paywallCompletionShown:${userIdRef.current}`,
        "1",
      ).catch(() => {});
      // Defer one tick so the player teardown / state writes that
      // accompany the queue-idle transition complete before the
      // navigation re-renders the tree.
      setTimeout(() => {
        try {
          routerRef.current.push("/paywall");
        } catch {
          // Router may be momentarily unavailable during teardown
          // (e.g. mid-route-transition) — never let a navigation
          // failure surface to the user.
        }
      }, 0);
    }

    lastTrackEndedNaturallyRef.current = false;
    // Defence-in-depth: the silence-pad branch already consumes this
    // flag on the silence transition, but in code paths that skip
    // the silence branch entirely (in-app skip-meditation, web,
    // anything that lands directly on a meditation track) we must
    // also clear it here so it can never carry over.
    wasSkippedRef.current = false;
    prevMedIndexRef.current = curr;
  }, [currentMeditationIndex]);

  // Stable ref to the current auth token so the resolver / playback
  // paths can fire-and-forget a background "pull from server" restore
  // without taking `token` as a dep on their useCallback (which would
  // re-create the playback callbacks on every token rotation).
  const tokenRef = useRef<string | null>(token ?? null);

  useEffect(() => {
    loopModeRef.current = loopMode;
  }, [loopMode]);
  useEffect(() => {
    defaultVoiceRef.current = defaultVoice;
  }, [defaultVoice]);
  useEffect(() => {
    // Update the active preference. Two follow-on effects are
    // intentional:
    //   1. The next call to `resolveAudioUri` / `playMeditation` /
    //      `runQueueFrom` recomputes the cache key based on the new
    //      preference, so the in-memory `_memCache` lookup naturally
    //      switches sources without any manual eviction.
    //   2. We deliberately DO NOT unload `audioRef.current` here — if a
    //      track is mid-playback we honour the task's "no abrupt cut"
    //      requirement and let the change apply on the next play.
    voicePreferenceRef.current = voicePreference;
  }, [voicePreference]);
  useEffect(() => {
    customVoiceIdRef.current = user?.customVoiceId ?? null;
    chosenMeditationIdRef.current = user?.chosenMeditationId ?? null;
  }, [user?.customVoiceId, user?.chosenMeditationId]);
  useEffect(() => {
    isOwnerRef.current = isUnlimitedEmail(user?.email);
  }, [user?.email]);
  useEffect(() => {
    isPremiumRef.current = isPremiumUser(user);
  }, [user]);
  useEffect(() => {
    tokenRef.current = token ?? null;
  }, [token]);

  // Pre-warm the bundled MP3 cache so first-tap playback is instant.
  useEffect(() => {
    preloadBundledAudio().catch(() => {});
  }, []);

  // ─── Smart-reminder hook (Task #371, updated by Task #539) ───────────────
  //
  // Called from every play-start path (single playMeditation, native
  // queue runner, web queue runner) to re-run the smart reminder
  // scheduler. The scheduler will pick a fresh fire-time / copy based
  // on the current local clock and the user's settings.
  //
  // Note (Task #539): we deliberately do NOT stamp "listened today"
  // here. Doing so used to make Today flip to "renewal complete." the
  // moment Play was tapped, even if the user immediately pressed
  // Stop. The completion stamp now lives on the natural-end paths
  // (`markTimedSessionEnded` and the 10-minute accumulator in
  // `streakTracker.addListeningMinutes`) so it only fires on a
  // genuinely completed session.
  //
  // Wrapped in useCallback so the play paths can list it as a stable
  // dependency. Best-effort: any failure inside the helpers is
  // already swallowed at the service layer.
  const noteListeningStarted = useCallback(() => {
    void scheduleNextSmartReminder({
      hasOwnVoice: Boolean(customVoiceIdRef.current),
    }).catch(() => {});
  }, []);

  // ─── Server library sync (Task #347) ──────────────────────────────────
  //
  // Tick state used purely to force a re-render of every consumer that
  // reads `MEDITATIONS` after we mutate it in place. The array
  // identity is intentionally preserved (so index-based lookups stay
  // valid mid-playback) but React doesn't know to re-render off a
  // mutation, so this counter is the explicit notification.
  const [, setMeditationListTick] = useState(0);

  const performMeditationSync = useCallback(async (): Promise<{
    ok: boolean;
  }> => {
    try {
      const fresh = await apiListMeditations();
      if (!Array.isArray(fresh) || fresh.length === 0) {
        return { ok: false };
      }
      applyMeditationListInPlace(fresh.map(publicMeditationToMeditation));
      setMeditationListTick((n) => n + 1);
      void saveCachedMeditationList(fresh);
      return { ok: true };
    } catch (err) {
      if (__DEV__) {
        console.warn("[MeditationContext] library sync failed:", err);
      }
      return { ok: false };
    }
  }, []);

  // On mount, first try to swap in the cached list (so a returning
  // user doesn't briefly see the bundled fallback while the network
  // round-trips), then fire the network sync. The network sync is
  // also re-fired when the auth token changes so an admin who just
  // mutated the library on another device picks the changes up on
  // their next sign-in.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const cached = await loadCachedMeditationList();
      if (cancelled) return;
      if (cached && cached.length > 0) {
        applyMeditationListInPlace(cached.map(publicMeditationToMeditation));
        setMeditationListTick((n) => n + 1);
      }
      await performMeditationSync();
    })();
    return () => {
      cancelled = true;
    };
  }, [performMeditationSync, token]);

  // Initialise react-native-track-player once at provider mount. RNTP
  // owns the audio session (Playback / SpokenAudio), the foreground
  // service (Android), and the lock-screen / Now Playing controls so
  // playback survives lock-screen and app-switch on its own — task-328.
  // Wire up the event listeners that mirror native playback state into
  // React (active track changed, state changed, progress, queue ended,
  // error). Web is unaffected; this effect early-returns.
  useEffect(() => {
    if (!IS_NATIVE) return;
    let cancelled = false;
    const subscriptions: { remove: () => void }[] = [];
    (async () => {
      try {
        const tp = await import("@/services/audioPlayerNative");
        if (cancelled) return;
        await tp.ensurePlayerReady();
        if (cancelled) return;
        const TP = tp.TrackPlayer;

        subscriptions.push(
          TP.addEventListener(
            tp.TPEvent.PlaybackActiveTrackChanged,
            async (event: any) => {
              const meta = tp.readTrackMeta(event?.track ?? null);
              if (!meta) return;
              if (meta.kind === "silence") {
                // Hitting the silence pad means the just-played
                // meditation ended naturally (RNTP advanced of its own
                // accord) UNLESS the user just skipped via a system
                // surface (lock screen / Control Center / CarPlay /
                // Android notification). RNTP's built-in SkipToNext
                // capability lands on the silence pad, so without
                // this guard a remote skip would emit a false
                // `meditation_completed`. Always consume the skip
                // flag so it can't carry over to a later transition.
                if (!wasSkippedRef.current) {
                  // Mark the next index transition as a natural
                  // completion for analytics; gets reset to false in
                  // the analytics useEffect after it fires.
                  lastTrackEndedNaturallyRef.current = true;
                }
                wasSkippedRef.current = false;
                // Active is the inter-track silence pad. Don't update
                // currentMeditationIndex — keep the UI showing the
                // meditation that just ended through the gap. If loop
                // mode is "one" we've landed on silence by accident
                // (toggled mid-meditation, then natural end into pad);
                // skip past it so we don't loop silence forever.
                if (loopModeRef.current === "one") {
                  TP.skipToNext().catch(() => {});
                }
                // Task #389: timed-mode auto-stop check. The silence
                // pad is the natural between-track gate, so this fires
                // exactly when the previously-played meditation has
                // finished and the next one is about to start. If the
                // user's window is up, stop here so the active track
                // always finishes naturally and we never cut audio
                // mid-sentence.
                if (
                  loopModeRef.current === "timed" &&
                  isTimedSessionExpired()
                ) {
                  stoppedRef.current = true;
                  clearTimedSession();
                  setTimedRemainingMs(0);
                  setIsPlaying(false);
                  setIsPaused(false);
                  setCurrentMeditationIndex(-1);
                  currentIndexRef.current = -1;
                  queuePosRef.current = -1;
                  TP.reset().catch(() => {});
                  markTimedSessionEnded();
                  return;
                }
                setPlaybackPositionMs(0);
                setPlaybackDurationMs(0);
                return;
              }
              // Compute the user-facing queue position by counting
              // meditation tracks before the active index. This stays
              // accurate across mid-playback queue mutations because
              // we don't rely on a stored position field.
              const queuePos = await tp.computeActiveQueuePos();
              if (queuePos < 0) return;
              const meditationIndex = queueRef.current[queuePos] ?? -1;
              if (meditationIndex < 0) return;
              queuePosRef.current = queuePos;
              currentIndexRef.current = meditationIndex;
              setCurrentMeditationIndex(meditationIndex);
              setPlaybackPositionMs(0);
              setPlaybackDurationMs(0);
            },
          ),
        );

        subscriptions.push(
          TP.addEventListener(
            tp.TPEvent.PlaybackState,
            (event: any) => {
              const ui = tp.deriveUiPlayState(event?.state);
              setIsPlaying(ui.isPlaying);
              setIsPaused(ui.isPaused);
            },
          ),
        );

        subscriptions.push(
          TP.addEventListener(
            tp.TPEvent.PlaybackProgressUpdated,
            (event: any) => {
              if (typeof event?.position === "number") {
                setPlaybackPositionMs(event.position * 1000);
              }
              if (
                typeof event?.duration === "number" &&
                event.duration > 0
              ) {
                setPlaybackDurationMs(event.duration * 1000);
              }
            },
          ),
        );

        // Lock-screen / Control Center / CarPlay / Android-notification
        // skip buttons. RNTP's built-in handler for the SkipToNext /
        // SkipToPrevious capabilities advances to the literal next /
        // previous track in the queue — which on our queue is the
        // inter-track silence pad. Mark the upcoming silence transition
        // as a skip so the silence-pad branch above doesn't flip the
        // natural-end flag (which would emit a false completion event).
        subscriptions.push(
          TP.addEventListener(tp.TPEvent.RemoteNext, () => {
            wasSkippedRef.current = true;
          }),
        );
        subscriptions.push(
          TP.addEventListener(tp.TPEvent.RemotePrevious, () => {
            wasSkippedRef.current = true;
          }),
        );

        subscriptions.push(
          TP.addEventListener(tp.TPEvent.PlaybackQueueEnded, () => {
            // Queue ending naturally means the last-played meditation
            // ended naturally — flag it for the analytics useEffect
            // before the cleanup below resets currentMeditationIndex.
            lastTrackEndedNaturallyRef.current = true;
            // Two cases when this fires:
            //   1. Non-looping queue (`loopMode === "off"`) ended →
            //      mirror the JS runner's "end of queue" cleanup.
            //   2. Loop All / Loop Category (`loopMode === "queue"` AND
            //      shuffleOnLoopRef === true) finished a pass — RNTP is
            //      in RepeatMode.Off for these (see runNativeQueue) so
            //      we drive the wrap-around in JS, re-shuffle the
            //      indices, and restart the queue. This implements the
            //      shuffle-each-loop behaviour from task-345.
            //   3. Looping playlist (`loopMode === "queue"` with
            //      shuffleOnLoopRef === false) — RNTP is in
            //      RepeatMode.Queue and wraps internally without firing
            //      this event, so we never reach here in that case. The
            //      early return is just a safety belt.
            if (
              loopModeRef.current === "queue" ||
              loopModeRef.current === "timed"
            ) {
              // Task #389: a "timed" session uses the same JS-driven
              // wrap-around as shuffle-on-loop, but ALSO checks the
              // user's window. If the window is up we stop here
              // instead of restarting; otherwise we re-shuffle and
              // run another pass exactly like Loop All.
              if (
                loopModeRef.current === "timed" &&
                isTimedSessionExpired()
              ) {
                stoppedRef.current = true;
                clearTimedSession();
                setTimedRemainingMs(0);
                setIsPlaying(false);
                setIsPaused(false);
                setCurrentMeditationIndex(-1);
                currentIndexRef.current = -1;
                queuePosRef.current = -1;
                markTimedSessionEnded();
                return;
              }
              if (
                (shuffleOnLoopRef.current ||
                  loopModeRef.current === "timed") &&
                queueRef.current.length > 0 &&
                !stoppedRef.current
              ) {
                const shuffled =
                  queueRef.current.length > 1
                    ? shuffleArray(queueRef.current)
                    : queueRef.current.slice();
                const runFn = runNativeQueueRef.current;
                if (runFn) runFn(shuffled, 0);
              }
              return;
            }
            stoppedRef.current = true;
            setIsPlaying(false);
            setIsPaused(false);
            setCurrentMeditationIndex(-1);
            currentIndexRef.current = -1;
            queuePosRef.current = -1;
          }),
        );

        subscriptions.push(
          TP.addEventListener(
            tp.TPEvent.PlaybackError,
            (event: any) => {
              console.warn("[Audio] RNTP playback error:", event);
            },
          ),
        );
      } catch (err) {
        console.warn("[Audio] RNTP setup failed:", err);
      }
    })();
    return () => {
      cancelled = true;
      subscriptions.forEach((s) => {
        try {
          s.remove();
        } catch {}
      });
    };
  }, []);

  // Profile-visible "X of Y in your voice on this device" snapshot.
  // Declared up here (instead of next to its action below) so the
  // rehydrate effect just below can update it inline after the cloud
  // pull lands without hitting a TDZ on the setter.
  const [voiceLibraryStatus, setVoiceLibraryStatus] =
    useState<VoiceLibraryStatus>({
      available: 0,
      total: 0,
      availableIds: [],
      isRefreshing: false,
      lastRefreshError: null,
    });

  // Mirror of `voiceLibraryStatus.availableIds` as a Map<medId, voiceId>
  // so the resolver and badge helpers (which run on the playback hot
  // path and use refs to keep stable callback identity) can both
  // O(1) membership-check AND look up which voiceId actually has bytes
  // on disk for a given meditation. The voiceId may be the user's
  // CURRENT customVoiceId or a PRIOR voice (post-rerecord) — we keep
  // both so previously-paid renders survive a re-record (task-246).
  const availableCustomIdsRef = useRef<Map<string, string>>(new Map());

  // Per-meditation in-flight background restore promises. Prevents a
  // tap-storm from issuing duplicate server fetches for the same
  // meditation while the first download is still in flight, AND
  // exposes the promise itself so the playback resolver can briefly
  // await it (with a bounded timeout) before falling back to the
  // bundled narrator. The promise resolves to `true` when the restore
  // succeeded and the local cache was updated; `false` on failure.
  const pendingBackgroundRestoreRef = useRef<Map<string, Promise<boolean>>>(
    new Map(),
  );

  // Set of meditation ids the SERVER has at least one custom-voice
  // render for under the current user. Populated as soon as the
  // post-sign-in cloud-asset list call succeeds (BEFORE per-asset
  // downloads finish) so the resolver can identify "expected custom"
  // for any meditation the user previously generated — not just the
  // single `chosenMeditationId`. Cleared on sign-out.
  const cloudCustomMeditationIdsRef = useRef<Set<string>>(new Set());

  // ─── Cloud rehydrate of the user's previously-paid custom-voice audio ───
  //
  // Trigger contract (task-236 step 3): this MUST run once per
  // (user.id, app session) when (a) auth transitions to signed-in AND
  // (b) on every cold start while signed in. The previous implementation
  // gated on `customVoiceId / chosenMeditationId / token` change, which
  // meant a cold start where those values were already populated from a
  // prior session would NOT re-fire the rehydrate — the failure mode the
  // affected user hit. We now key strictly on `user?.id + token` and
  // dedupe with a session-scoped Set so we are guaranteed to attempt the
  // rehydrate exactly once per sign-in event AND every cold start.
  //
  // We deliberately DO NOT short-circuit on a populated local cache —
  // a partial cache from a previous failure heals on the next launch.
  //
  // Custom-voice cache lifecycle:
  //   • If the signed-in user has a customVoiceId, drop any other custom
  //     voices we still have on disk (different account / re-recorded
  //     voice) and download anything the server already has stored under
  //     this voice. Task #486: if the chosen meditation is missing both
  //     locally AND from the server's listing we do NOT auto-regenerate
  //     here — ElevenLabs generation only ever happens in response to a
  //     direct user tap. The playback resolver falls back to the bundled
  //     narrator and a server-side restore fires on the next play tap.
  //   • If we have no customVoiceId (signed out, or never recorded), keep
  //     existing custom files on disk so signing back in to the same
  //     account immediately restores the user voice.
  const rehydratedUsersRef = useRef<Set<string>>(new Set());
  const [customAudioSyncing, setCustomAudioSyncing] = useState(false);
  // Monotonic counter used as a dependency on the rehydrate effect.
  // Bumping this guarantees React re-runs the effect even if user/
  // token references are unchanged — used by the AppState foreground
  // listener below to retry without relying on a fragile no-op state
  // update (which React may bail on for identical state).
  const [rehydrateRetryTick, setRehydrateRetryTick] = useState(0);
  useEffect(() => {
    const userId = user?.id ?? null;
    const customVoiceId = user?.customVoiceId ?? null;
    if (!userId || !token) return;
    // Dedupe key includes `tier` so that a free→premium upgrade mid-
    // session re-runs the rehydrate (task-403 audit). The server's
    // /audio listing is tier-filtered: a free user sees only their
    // chosenMeditationId; a premium user sees their full inventory.
    // Without re-running on tier flip, a user who was previously
    // premium, lapsed, and just resubscribed would stay missing all
    // their stranded renders until next sign-in / next AppState
    // foreground. Keying the dedupe on (userId, tier) means each
    // (user, tier) combination gets exactly one rehydrate.
    const dedupeKey = `${userId}:${user?.tier ?? ""}`;
    if (rehydratedUsersRef.current.has(dedupeKey)) return;
    // Mark BEFORE awaiting so a fast re-render (e.g. /me refresh that
    // returns a new user object reference) cannot double-fire it.
    rehydratedUsersRef.current.add(dedupeKey);

    let cancelled = false;
    (async () => {
      if (!customVoiceId) {
        // Signed in but no voice recorded yet — nothing to rehydrate.
        // Drop any leftover custom-voice files from a previous account
        // (this user has no voice library, so any custom files on disk
        // must belong to someone else). Leave the dedupe entry in
        // place; next sign-in for THIS user this session won't re-poll,
        // which is fine: the post-clone-voice flow updates
        // `user.customVoiceId` and the generate path writes the cloud
        // row inline.
        await purgeOldCustomAudio(null).catch(() => {});
        cloudCustomMeditationIdsRef.current = new Set();
        return;
      }

      // 1) Free, fast path: pull anything the server already has stored
      //    for this user (saved at original generation time). This is
      //    what makes a sign-in on a brand-new device "just work"
      //    without re-billing ElevenLabs. Retries with capped backoff
      //    cover transient server cold starts / network blips so the
      //    user does not have to relaunch the app to recover.
      setCustomAudioSyncing(true);
      try {
        const summary = await rehydrateUserAudioFromServerWithRetry(
          customVoiceId,
          token,
          MEDITATIONS.map((m) => ({ id: m.id, text: m.text })),
          {
            // Populate the resolver-visible cloud inventory the moment
            // the server's asset list comes back — well before all the
            // per-asset downloads finish. This is what lets a Play tap
            // immediately after sign-in identify "expected custom" for
            // any meditation the user previously generated, not just
            // the chosen one.
            onAssetsListed: (ids) => {
              if (cancelled) return;
              cloudCustomMeditationIdsRef.current = new Set(ids);
            },
          },
        );
        console.log(
          `[Audio] rehydrate summary userId=${userId} listed=${summary.listed} ` +
            `eligible=${summary.eligible} downloaded=${summary.downloaded} ` +
            `cached=${summary.skippedAlreadyCached} ` +
            `textHashMismatch=${summary.skippedTextHashMismatch} ` +
            `unknownMed=${summary.skippedUnknownMeditation} ` +
            `fetchErrors=${summary.fetchErrors} ` +
            `listFailed=${summary.listFailed} ` +
            `voiceIds=${summary.voiceIds.length}`,
        );
        // Purge ANY local custom-voice files whose voiceId is not in the
        // user's full server-confirmed voice library. Done AFTER the
        // rehydrate (not before) so we don't briefly delete prior-voice
        // renders we are about to download — and so a re-recorded user's
        // previously-paid renders survive.
        const keep = new Set<string>([customVoiceId, ...summary.voiceIds]);
        await purgeOldCustomAudio(keep).catch(() => {});
      } catch (err) {
        console.warn("[Audio] server rehydrate threw:", err);
      } finally {
        if (!cancelled) setCustomAudioSyncing(false);
      }
      if (cancelled) return;
      // Refresh the Profile-visible "X of Y in your voice on this device"
      // count after the cloud pull completes — without this, a returning
      // user lands on Profile and sees "0 of N" until they trigger
      // another action that touches the count. Inlined (instead of
      // calling `recomputeVoiceLibraryAvailability`) so this effect's
      // dep array can stay tied to identity changes only.
      try {
        const { count, availableIds, voiceByMedId } =
          await countAvailableCustomAudio(
            customVoiceId,
            MEDITATIONS.map((m) => ({ id: m.id, text: m.text })),
          );
        if (!cancelled) {
          const total = isPremiumUser(user) ? MEDITATIONS.length : 1;
          availableCustomIdsRef.current = new Map(Object.entries(voiceByMedId));
          setVoiceLibraryStatus((prev) => ({
            available: count,
            total,
            availableIds,
            isRefreshing: prev.isRefreshing,
            lastRefreshError: prev.lastRefreshError,
          }));
        }
      } catch (err) {
        console.warn("[Audio] post-rehydrate count failed:", err);
      }
      // Task #486: we deliberately do NOT regenerate the chosen
      // meditation here when it's missing both locally AND from the
      // server's listing. ElevenLabs generation may only happen as the
      // direct response to a user tap. If the chosen meditation isn't
      // on disk yet, the playback resolver silently falls back to the
      // bundled narrator until the user taps Play / Generate themselves.
    })();

    return () => {
      cancelled = true;
    };
  }, [user?.id, user?.tier, user?.customVoiceId, user?.chosenMeditationId, token, rehydrateRetryTick]);

  // Forget the dedupe entry on sign-out so the next sign-in re-runs the
  // rehydrate. We key on (user.id || token) becoming null — both go null
  // together in `signOut`. Without this, switching accounts on the same
  // app session would not re-rehydrate.
  //
  // Also wipe the resolver-visible cloud inventory and any in-flight
  // background-restore promises — both belonged to the previous account
  // and would otherwise mislead the resolver after a different user
  // signs in next.
  useEffect(() => {
    if (user?.id || token) return;
    rehydratedUsersRef.current.clear();
    cloudCustomMeditationIdsRef.current = new Set();
    pendingBackgroundRestoreRef.current = new Map();
  }, [user?.id, token]);

  // Default the voice preference to "original" on sign-in for accounts
  // that already own a custom voice on the server, when this device
  // has no explicit prior pick stored (task-278 step 3).
  //
  // This fixes the previous behaviour where, after signing in on a
  // fresh device, every meditation played the bundled narrator until
  // the user manually flipped Profile → Voice → Original — even
  // though the server already had the user's voice for them.
  //
  // `ensureVoicePreference` is a no-op when the user has explicitly
  // chosen Female / Male / Original on this device, so it never
  // overrides an intentional pick.
  useEffect(() => {
    if (!onboardingReady) return;
    if (!user?.customVoiceId) return;
    if (voicePreference !== null) return;
    void ensureVoicePreference("original");
  }, [
    onboardingReady,
    user?.customVoiceId,
    voicePreference,
    ensureVoicePreference,
  ]);

  // AppState foreground retry: if the rehydrate left transient errors
  // behind (server cold start, network drop) the user shouldn't have to
  // relaunch the app. When the app returns to foreground, allow the
  // rehydrate to fire again for the current user by clearing their
  // dedupe entry. The effect above will then re-run on its next render.
  useEffect(() => {
    if (Platform.OS === "web") return;
    let active = true;
    let sub: { remove: () => void } | null = null;
    (async () => {
      const { AppState } = await import("react-native");
      if (!active) return;
      sub = AppState.addEventListener("change", (state) => {
        if (state !== "active") return;
        const id = user?.id;
        if (!id) return;
        // Don't churn the rehydrate while a queue is actively
        // playing. The whole point of task-275 is that the queue
        // keeps advancing in the background, so on the
        // background→active transition there is very likely a queue
        // already running. The rehydrate is only meant to recover
        // from transient errors at sign-in / cold start — leaving an
        // in-flight queue alone here also avoids any churn on
        // `availableCustomIdsRef` mid-track that could flip the
        // resolver between voices on the next transition.
        if (queuePosRef.current >= 0 || currentIndexRef.current >= 0) {
          return;
        }
        // Only re-arm the rehydrate if last run was incomplete — i.e.
        // we still have a customVoiceId but local cache is empty for
        // the chosen meditation. Cheap heuristic: just clear every
        // dedupe entry for this user (one per tier value we have
        // observed); the effect's own logic decides whether work is
        // actually needed.
        for (const key of Array.from(rehydratedUsersRef.current)) {
          if (key === id || key.startsWith(`${id}:`)) {
            rehydratedUsersRef.current.delete(key);
          }
        }
        // Bump a monotonic counter so the rehydrate effect re-runs
        // deterministically — React always re-runs an effect when one
        // of its dependencies changes, and an integer tick is
        // guaranteed-distinct across foregrounds.
        setRehydrateRetryTick((t) => t + 1);
      });
    })();
    return () => {
      active = false;
      sub?.remove();
    };
  }, [user?.id]);

  useEffect(() => {
    return () => {
      if (errorClearTimer.current) clearTimeout(errorClearTimer.current);
      if (pauseTimerRef.current) clearTimeout(pauseTimerRef.current);
    };
  }, []);

  // Mirror the `isPaused` state into a ref so the recursive web queue
  // runner can read the latest value from inside its inter-track-gap
  // setTimeout without forcing the callback to be re-created on every
  // pause/resume. See `isPausedRef` declaration for the full story.
  useEffect(() => {
    isPausedRef.current = isPaused;
  }, [isPaused]);

  // Reset progress whenever the active track changes.
  useEffect(() => {
    setPlaybackPositionMs(0);
    setPlaybackDurationMs(0);
  }, [currentMeditationIndex]);

  // Web-only progress observer. Polls the HTMLAudioElement so the Now
  // Playing card can show a progress bar without changing any of the
  // queue logic. Native uses RNTP's PlaybackProgressUpdated event
  // (wired in the RNTP setup effect above) so it has no polling here.
  useEffect(() => {
    if (IS_NATIVE) return;
    if (!isPlaying) return;
    let cancelled = false;
    const interval = setInterval(() => {
      if (cancelled) return;
      const audio = audioRef.current;
      if (!audio) return;
      try {
        if (typeof audio.currentTime === "number") {
          setPlaybackPositionMs(audio.currentTime * 1000);
        }
        if (
          typeof audio.duration === "number" &&
          isFinite(audio.duration) &&
          audio.duration > 0
        ) {
          setPlaybackDurationMs(audio.duration * 1000);
        }
      } catch {
        // Ignore polling errors — they don't affect playback.
      }
    }, 250);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [isPlaying, currentMeditationIndex]);

  // ─── Streak listening accumulator ────────────────────────────────────────
  // Streak qualifying event #2 — accumulate ten total minutes of
  // real listening on a calendar day. We piggy-back on the existing
  // playback-position updates (web polls every 250ms; native fires
  // the RNTP PlaybackProgressUpdated event at a similar cadence)
  // rather than starting a fresh timer loop. Each tick we add the
  // forward delta in ms to the streak service. Deltas are clamped
  // to ≤ 2000ms so a seek, a track jump, or a backgrounded resume
  // can never inflate the counter; negative deltas (back-seeks /
  // new track resets to 0) are dropped entirely.
  const lastStreakPositionRef = useRef<number>(0);
  const lastStreakTrackIdRef = useRef<string | null>(null);
  useEffect(() => {
    const trackId =
      currentMeditationIndex >= 0
        ? MEDITATIONS[currentMeditationIndex]?.id ?? null
        : null;
    // Reset the baseline whenever playback is not actively running
    // or the active track changes — both invalidate any in-flight
    // delta. The next position update on a real playing track will
    // then start a fresh window.
    if (!isPlaying || isPaused || !trackId) {
      lastStreakPositionRef.current = playbackPositionMs;
      lastStreakTrackIdRef.current = trackId;
      return;
    }
    if (trackId !== lastStreakTrackIdRef.current) {
      lastStreakTrackIdRef.current = trackId;
      lastStreakPositionRef.current = playbackPositionMs;
      return;
    }
    const delta = playbackPositionMs - lastStreakPositionRef.current;
    lastStreakPositionRef.current = playbackPositionMs;
    if (delta > 0 && delta <= 2000) {
      try {
        void addStreakListeningMinutes(delta / 60000);
      } catch {
        // Defensive — internal helper already swallows.
      }
    }
  }, [playbackPositionMs, isPlaying, isPaused, currentMeditationIndex]);

  // ─── Toast helpers ────────────────────────────────────────────────────────

  const showPlaybackError = useCallback(
    (msg: string) => {
      if (errorClearTimer.current) clearTimeout(errorClearTimer.current);
      setPlaybackError(msg);
      Animated.sequence([
        Animated.timing(toastOpacity, {
          toValue: 1,
          duration: 200,
          useNativeDriver: true,
        }),
        Animated.delay(3800),
        Animated.timing(toastOpacity, {
          toValue: 0,
          duration: 300,
          useNativeDriver: true,
        }),
      ]).start();
      errorClearTimer.current = setTimeout(() => setPlaybackError(""), 4300);
    },
    [toastOpacity],
  );

  // Task #476 — calm "preparing your meditation…" notice. Mirrors the
  // error toast's fade/hold/fade rhythm so the two channels feel like
  // siblings, but it's intentionally non-alarming wording with a calm
  // warm palette (see `styles.toast` / `styles.toastNotice`). Repeat
  // calls don't stack — each call resets the timer and refreshes the
  // displayed message instead of layering toasts on top of each other.
  const showPlaybackNotice = useCallback(
    (msg: string) => {
      if (noticeClearTimer.current) clearTimeout(noticeClearTimer.current);
      setPlaybackNotice(msg);
      Animated.sequence([
        Animated.timing(noticeOpacity, {
          toValue: 1,
          duration: 200,
          useNativeDriver: true,
        }),
        Animated.delay(3800),
        Animated.timing(noticeOpacity, {
          toValue: 0,
          duration: 300,
          useNativeDriver: true,
        }),
      ]).start();
      noticeClearTimer.current = setTimeout(() => setPlaybackNotice(""), 4300);
    },
    [noticeOpacity],
  );

  // Task #470 — drive the celebration overlay's gentle entrance, hold,
  // and exit. The opacity drives the scrim/text fade, scale lifts the
  // central glow into place, and the glow pulse runs on a slow loop
  // while the moment is held to give the halo a soft breathing feel.
  // After the full sequence completes the tick resets to 0 so the
  // overlay unmounts and never blocks touches.
  useEffect(() => {
    if (sessionEndedTick === 0) return;
    sessionEndedOpacity.stopAnimation();
    sessionEndedScale.stopAnimation();
    sessionEndedGlowPulse.stopAnimation();
    sessionEndedOpacity.setValue(0);
    sessionEndedScale.setValue(0.88);
    sessionEndedGlowPulse.setValue(0);

    const sequence = Animated.sequence([
      Animated.parallel([
        Animated.timing(sessionEndedOpacity, {
          toValue: 1,
          duration: 720,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(sessionEndedScale, {
          toValue: 1,
          duration: 1100,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
      ]),
      Animated.delay(4200),
      Animated.timing(sessionEndedOpacity, {
        toValue: 0,
        duration: 720,
        easing: Easing.in(Easing.quad),
        useNativeDriver: true,
      }),
    ]);

    const pulse = Animated.loop(
      Animated.sequence([
        Animated.timing(sessionEndedGlowPulse, {
          toValue: 1,
          duration: 2400,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(sessionEndedGlowPulse, {
          toValue: 0,
          duration: 2400,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
      ])
    );

    sessionEndedSequenceRef.current = sequence;
    sessionEndedPulseRef.current = pulse;

    sequence.start(({ finished }) => {
      if (!finished) return;
      sessionEndedSequenceRef.current = null;
      if (sessionEndedPulseRef.current) {
        sessionEndedPulseRef.current.stop();
        sessionEndedPulseRef.current = null;
      }
      setSessionEndedTick(0);
    });
    pulse.start();

    return () => {
      sequence.stop();
      pulse.stop();
      sessionEndedSequenceRef.current = null;
      sessionEndedPulseRef.current = null;
    };
  }, [
    sessionEndedTick,
    sessionEndedOpacity,
    sessionEndedScale,
    sessionEndedGlowPulse,
  ]);

  // When the active loop is a shuffle-on-loop one (Loop All / Loop
  // Category — task-345), we drive the wrap-around in JS via the
  // PlaybackQueueEnded listener so we can re-shuffle each pass. RNTP
  // therefore must NOT be told RepeatMode.Queue in that case (it would
  // wrap silently and skip our handler). Translate "queue" → "off" for
  // the native side whenever shuffle-on-loop is active. All other
  // modes pass through unchanged. The user-facing `loopMode` state is
  // unaffected — UI still shows the loop badge.
  const effectiveNativeLoopMode = useCallback((m: LoopMode): LoopMode => {
    if (m === "queue" && shuffleOnLoopRef.current) return "off";
    // "timed" mode is a JS-driven shuffle-on-loop with an end-time
    // gate, so RNTP must be told RepeatMode.Off — wrap-around and
    // auto-stop are handled in the PlaybackQueueEnded /
    // PlaybackActiveTrackChanged listeners below. See task-389.
    if (m === "timed") return "off";
    return m;
  }, []);

  // Arm / disarm the accumulated-listening budget when the user
  // switches into or out of "timed". Splitting this out keeps
  // `setLoopMode` and `toggleLoopMode` (and the native repeat-mode
  // push) symmetrical. Task #529 — accumulator model: arming resets
  // the credit to zero; the play→pause effect below starts/stops the
  // accrual based on actual playing state.
  const armTimedSession = useCallback(() => {
    const ms = timedDurationMinRef.current * 60_000;
    armTimedBudget(ms);
    setTimedRemainingMs(ms);
  }, [armTimedBudget]);
  const disarmTimedSession = useCallback(() => {
    clearTimedSession();
    setTimedRemainingMs(0);
  }, [clearTimedSession]);

  const setLoopMode = useCallback(
    (m: LoopMode) => {
      setLoopModeState(m);
      if (m === "timed") armTimedSession();
      else disarmTimedSession();
      if (IS_NATIVE) {
        // Apply the new repeat mode natively. `applyLoopMode` skips
        // the inter-track silence pad first when switching to "one"
        // so we don't loop silence forever — see audioPlayerNative.
        const native = effectiveNativeLoopMode(m);
        import("@/services/audioPlayerNative")
          .then((tp) => tp.applyLoopMode(native).catch(() => {}))
          .catch(() => {});
      }
    },
    [effectiveNativeLoopMode, armTimedSession, disarmTimedSession],
  );

  const toggleLoopMode = useCallback(() => {
    setLoopModeState((prev) => {
      // Cycle: off → one → queue → timed → off. "timed" is the new
      // Task #389 mode and slots in at the end of the cycle so users
      // who never reach for it (existing-user default) keep the
      // legacy off → one → queue → off rhythm one extra tap longer.
      const next: LoopMode =
        prev === "off"
          ? "one"
          : prev === "one"
            ? "queue"
            : prev === "queue"
              ? "timed"
              : "off";
      if (next === "timed") armTimedSession();
      else disarmTimedSession();
      if (IS_NATIVE) {
        const native = effectiveNativeLoopMode(next);
        import("@/services/audioPlayerNative")
          .then((tp) => tp.applyLoopMode(native).catch(() => {}))
          .catch(() => {});
      }
      return next;
    });
  }, [effectiveNativeLoopMode, armTimedSession, disarmTimedSession]);

  // Persist + apply a new timed-mode window length. Resets the active
  // session's accumulator so the new value takes effect immediately
  // if the user changes it mid-session.
  const setTimedDurationMin = useCallback((n: number) => {
    if (!TIMED_DURATION_OPTIONS_MIN.includes(n)) return;
    timedDurationMinRef.current = n;
    setTimedDurationMinState(n);
    if (loopModeRef.current === "timed") {
      const ms = n * 60_000;
      armTimedBudget(ms);
      setTimedRemainingMs(ms);
    }
    AsyncStorage.setItem(STORAGE_KEY_TIMED_DURATION_MIN, String(n)).catch(
      () => {},
    );
  }, [armTimedBudget]);

  // Hydrate the timed-mode preference + decide the initial loop mode
  // for this device. Runs once on provider mount. Fresh installs
  // (sentinel absent AND first-launch onboarding never completed)
  // default to "timed" per Task #389. Existing users keep "off" so
  // their muscle memory doesn't change underneath them.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [storedDurationRaw, sentinel, firstLaunchRaw] = await Promise.all(
          [
            AsyncStorage.getItem(STORAGE_KEY_TIMED_DURATION_MIN),
            AsyncStorage.getItem(STORAGE_KEY_LOOP_MODE_INITIALIZED),
            AsyncStorage.getItem(STORAGE_KEY_FIRST_LAUNCH_PERMISSIONS),
          ],
        );
        if (cancelled) return;
        const parsed = parseInt(storedDurationRaw ?? "", 10);
        if (
          Number.isFinite(parsed) &&
          TIMED_DURATION_OPTIONS_MIN.includes(parsed)
        ) {
          timedDurationMinRef.current = parsed;
          setTimedDurationMinState(parsed);
        } else if (
          Number.isFinite(parsed) &&
          !TIMED_DURATION_OPTIONS_MIN.includes(parsed)
        ) {
          // Task #529 — the persisted preference is from an older
          // options set (e.g. the legacy `5` minute option). Snap to
          // the current default so the picker can surface it again
          // and rewrite storage so we don't keep reinterpreting it.
          timedDurationMinRef.current = DEFAULT_TIMED_DURATION_MIN;
          setTimedDurationMinState(DEFAULT_TIMED_DURATION_MIN);
          AsyncStorage.setItem(
            STORAGE_KEY_TIMED_DURATION_MIN,
            String(DEFAULT_TIMED_DURATION_MIN),
          ).catch(() => {});
        }
        if (sentinel !== "1") {
          // Fresh install (or this device hasn't been initialised by
          // this codepath yet) → if onboarding has never been
          // completed either, this is genuinely a new user → seed
          // loopMode with "timed" so the very first Library visit
          // shows "Play 10 minutes" as the primary CTA.
          if (firstLaunchRaw !== "1") {
            setLoopModeState("timed");
            const ms = timedDurationMinRef.current * 60_000;
            armTimedBudget(ms);
            setTimedRemainingMs(ms);
          }
          AsyncStorage.setItem(STORAGE_KEY_LOOP_MODE_INITIALIZED, "1").catch(
            () => {},
          );
        }
      } catch (err) {
        console.warn("[MeditationContext] timed-mode hydrate failed:", err);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Refresh the displayed remaining-time once per second while a
  // timed session is active. The ref is the source of truth; this
  // interval just keeps the visible MM:SS in step. Task #529 — the
  // accumulator-based model means the visible MM:SS pauses with the
  // audio: while `isPlaying === false` (or paused), `timedPlayingSinceMsRef`
  // is `0` and `getTimedAccumulatedMs()` returns the frozen credit.
  useEffect(() => {
    if (loopMode !== "timed") return;
    const tick = () => {
      const budget = timedBudgetMsRef.current;
      if (budget <= 0) {
        setTimedRemainingMs(0);
        return;
      }
      const remaining = Math.max(0, budget - getTimedAccumulatedMs());
      setTimedRemainingMs(remaining);
    };
    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [loopMode, getTimedAccumulatedMs]);

  // Task #529 — accumulator effect. Tracks the actual playing state and
  // accrues / freezes the timed-session credit accordingly. We accrue
  // only when `loopMode === "timed"`, audio is playing, and not
  // paused. Any other state (idle, buffering, paused, stopped) freezes
  // the accumulator at its current value.
  useEffect(() => {
    const isAccruing =
      loopMode === "timed" &&
      timedBudgetMsRef.current > 0 &&
      isPlaying &&
      !isPaused;
    if (isAccruing) {
      // Begin a new accrual stretch if we aren't already in one.
      if (timedPlayingSinceMsRef.current === 0) {
        timedPlayingSinceMsRef.current = Date.now();
      }
    } else {
      // Freeze the accumulator: fold any in-progress stretch into the
      // stored credit and clear the playing-since marker.
      if (timedPlayingSinceMsRef.current > 0) {
        timedAccumulatedMsRef.current +=
          Date.now() - timedPlayingSinceMsRef.current;
        timedPlayingSinceMsRef.current = 0;
      }
    }
  }, [loopMode, isPlaying, isPaused]);

  const voiceForMeditation = useCallback(
    (meditationId: string): "default" | "custom" => {
      // A meditation should display the "Your voice" badge whenever the
      // user actually has the custom render available for it on this
      // device, regardless of `chosenMeditationId`. This is what makes
      // the post-rehydrate flow on a new device feel correct: every
      // previously-rendered meditation should show + play in the user's
      // own voice, not just the one they originally tapped from.
      //
      // Three-state preference (Task #274): when the user has actively
      // selected one of the bundled narrators ("female" / "male") we
      // must NOT advertise their custom voice as the playback source —
      // that would lie about what the next tap will play. We only badge
      // "custom" when the active preference is "original" (or `null`,
      // for legacy users who haven't opted in to the new picker).
      if (!customVoiceIdRef.current) return "default";
      const pref = voicePreferenceRef.current;
      if (pref === "female" || pref === "male") return "default";
      if (chosenMeditationIdRef.current === meditationId) return "custom";
      // Owner-allowlist accounts also keep the optimistic badge for the
      // full catalogue (older affordance — preserved for clarity).
      if (isOwnerRef.current) return "custom";
      // Cloud inventory of past renders only counts for current premium
      // users. A user who paid premium, generated the full library in
      // their voice, then cancelled and ran out their billing period
      // drops back to "free" — only their `chosenMeditationId` may still
      // be badged / played in their voice (one of the free meditations).
      // The other free meditations and every premium meditation revert
      // to the default narrator. Server-side `/api/meditations/audio` and
      // `/api/meditations/audio/:meditationId` enforce the same rule so
      // a stale local cache cannot bypass it.
      if (
        isPremiumRef.current &&
        availableCustomIdsRef.current.has(meditationId)
      ) {
        return "custom";
      }
      return "default";
    },
    [],
  );

  // Background restore: when the user expected their voice but no
  // local file is available, ask the server for the bytes (it picks
  // the best render across the user's voices) and save under the
  // current customVoiceId. The next play of this meditation will then
  // use the user's voice.
  //
  // Returns a promise that resolves to `true` on success / `false` on
  // failure so the playback resolver can briefly await an in-flight
  // restore before falling back to the bundled narrator. Concurrent
  // calls for the same meditation share the same in-flight promise via
  // the dedupe map — a tap-storm cannot stack duplicate fetches.
  // Contract (task-486): this helper MUST only DOWNLOAD bytes the
  // server already has (`downloadAndSaveCustomAudio` →
  // GET /api/meditations/audio/:id). It MUST NEVER call
  // `generateAndSaveCustomAudio` or any other path that hits
  // ElevenLabs. ElevenLabs generation is restricted to direct user
  // taps; see `assertUserInitiated` in audioGenerationService.ts.
  const triggerBackgroundCustomRestore = useCallback(
    (meditation: Meditation): Promise<boolean> => {
      const customVoiceId = customVoiceIdRef.current;
      const token = tokenRef.current;
      if (!customVoiceId || !token) return Promise.resolve(false);
      const existing = pendingBackgroundRestoreRef.current.get(meditation.id);
      if (existing) return existing;
      const promise: Promise<boolean> = (async () => {
        try {
          await downloadAndSaveCustomAudio(
            meditation.id,
            customVoiceId,
            meditation.textVersion,
            token,
          );
          // Refresh the in-memory map so the next resolver call picks
          // up the freshly-saved render under the current voiceId.
          availableCustomIdsRef.current.set(meditation.id, customVoiceId);
          return true;
        } catch (err) {
          // Server has nothing (or fetch failed) — silently leave the
          // meditation on the default narrator. Subsequent plays may
          // succeed if e.g. a server-side render completes later.
          console.warn(
            `[Audio] background custom restore failed for ${meditation.id}:`,
            err,
          );
          return false;
        } finally {
          pendingBackgroundRestoreRef.current.delete(meditation.id);
        }
      })();
      pendingBackgroundRestoreRef.current.set(meditation.id, promise);
      return promise;
    },
    [],
  );

  // Bounded wait used by the playback resolver. Resolves `true` if the
  // restore finishes within the budget, `false` on timeout / failure.
  // Kept short on purpose — the user is waiting on Play, so a longer
  // wait would feel laggy. The common cached case never reaches this
  // path (resolveAudioUri returns early when the local file exists).
  const PLAY_WAIT_FOR_RESTORE_MS = 5000;

  // ─── URI resolver — never auto-generates on the playback path. ───────────
  //
  // Tapping play must NEVER dead-end (task-246): if the user expected
  // their voice but the local file is missing, we play the default
  // narrator AND fire a background server-side restore so the next
  // play uses the user's voice. The discriminated `unavailable` is
  // reserved for the truly-broken case (default narrator also missing).
  type ResolvedAudio =
    | { kind: "ready"; uri: string }
    | { kind: "unavailable" };

  const resolveAudioUri = useCallback(
    async (meditation: Meditation): Promise<ResolvedAudio> => {
      const customVoiceId = customVoiceIdRef.current;
      const pref = voicePreferenceRef.current;
      const dv = defaultVoiceRef.current;

      // Three-state preference (Task #274):
      //   • "female" / "male" → always play that bundled narrator,
      //     even if a cached custom render exists. Skip the custom
      //     lookup entirely so a Profile toggle takes effect on the
      //     next play without requiring any cache eviction.
      //   • "original" (or `null` for legacy users who never picked) →
      //     prefer the cached custom render and fall back to `dv`.
      const wantsBundled = pref === "female" || pref === "male";
      // Choose which bundled narrator to play. When the user explicitly
      // picked "female" or "male" we honour that exact pick; otherwise
      // we fall back to the stored default narrator.
      const bundledVoice: DefaultVoice = wantsBundled ? pref : dv;

      if (!wantsBundled) {
        // The available-IDs map records the EXACT voiceId under which a
        // local custom-voice render exists for each meditation. It may
        // be the user's CURRENT customVoiceId or a PRIOR one (post-
        // rerecord) — either way the bytes are valid and were already
        // paid for.
        //
        // Tier gate (task-442): a free user (including a former premium
        // user past their billing period) may only play the custom
        // render for their `chosenMeditationId`. Without this check a
        // stale local file from a prior premium subscription would keep
        // streaming the user's voice on a meditation the server would
        // refuse to re-issue, violating the "exactly one free meditation
        // in your voice" rule.
        const allowCustomFor =
          !!customVoiceId &&
          (chosenMeditationIdRef.current === meditation.id ||
            isOwnerRef.current ||
            isPremiumRef.current);
        const playableVoiceId = allowCustomFor
          ? availableCustomIdsRef.current.get(meditation.id) ?? null
          : null;
        if (playableVoiceId) {
          const customUri = await getCustomVoiceUri(
            meditation.id,
            playableVoiceId,
            meditation.textVersion,
          ).catch(() => null);
          if (customUri) return { kind: "ready", uri: customUri };
          // Map said we had it but the file vanished (cache eviction /
          // disk error). Fall through to the restore path so the user
          // still hears their voice on this play if at all possible.
          availableCustomIdsRef.current.delete(meditation.id);
        }

        // "Expected custom" — the user's voice should be playing for
        // this meditation, but we don't have local bytes yet. Three
        // cases qualify:
        //   • the user's currently-chosen meditation (legacy seed),
        //   • owner-allowlist accounts (full catalogue badge), and
        //   • any meditation in the post-sign-in cloud inventory
        //     (i.e. the user has previously generated this exact
        //     meditation in their voice on the server, even if this
        //     device hasn't downloaded it yet — task-278).
        //
        // For these we kick off a server-side restore AND briefly
        // await it (bounded timeout). If the bytes land in time we
        // play the user's voice on this very tap; otherwise we fall
        // through to the bundled narrator below, while the restore
        // continues in the background so subsequent plays pick up
        // the user's voice.
        // Same downgrade rule as `voiceForMeditation` above: a free user
        // (including a former premium user past their billing period)
        // may only restore custom audio for their `chosenMeditationId`.
        // The cloud inventory branch is gated on current premium status
        // so the resolver doesn't burn a 5-second wait fetching audio
        // the server will refuse to stream.
        const expectedCustom =
          !!customVoiceId &&
          (chosenMeditationIdRef.current === meditation.id ||
            isOwnerRef.current ||
            (isPremiumRef.current &&
              cloudCustomMeditationIdsRef.current.has(meditation.id)));
        if (expectedCustom) {
          const restorePromise = triggerBackgroundCustomRestore(meditation);
          let timer: ReturnType<typeof setTimeout> | null = null;
          const won = await Promise.race<boolean>([
            restorePromise,
            new Promise<boolean>((resolve) => {
              timer = setTimeout(
                () => resolve(false),
                PLAY_WAIT_FOR_RESTORE_MS,
              );
            }),
          ]);
          if (timer) clearTimeout(timer);
          if (won) {
            const restoredVoiceId =
              availableCustomIdsRef.current.get(meditation.id) ?? null;
            if (restoredVoiceId) {
              const customUri = await getCustomVoiceUri(
                meditation.id,
                restoredVoiceId,
                meditation.textVersion,
              ).catch(() => null);
              if (customUri) return { kind: "ready", uri: customUri };
            }
          }
        }
      }

      const defaultUri = await getDefaultVoiceUri(
        meditation.id,
        bundledVoice,
        meditation.textVersion,
      ).catch(() => null);
      if (defaultUri) return { kind: "ready", uri: defaultUri };
      return { kind: "unavailable" };
    },
    [triggerBackgroundCustomRestore],
  );

  // ─── Custom voice generation (called from the upgrade flow only) ─────────

  // ─── Bulk "generate all in my voice" ─────────────────────────────────────
  // Iterates the catalogue one-at-a-time, skipping items that already
  // have a cached file for the current customVoiceId. Survives Profile
  // navigation away/back because the state lives on the provider, not
  // on the screen. A single ref-based cancellation flag interrupts the
  // loop after the in-flight item resolves so we never abandon an
  // ElevenLabs request mid-flight.

  const [bulkGenStatus, setBulkGenStatus] = useState<BulkGenStatus>({
    state: "idle",
  });
  const bulkRunningRef = useRef(false);
  const bulkCancelRef = useRef(false);
  // Distinguishes a user-initiated cancel from a server-driven abort
  // (401 / 403). Read once when assembling the final "completed" summary
  // and reset on every fresh run so a stale value can't leak across runs.
  const bulkStopReasonRef = useRef<"auth" | "entitlement" | "user" | null>(
    null,
  );

  // Tracks the runId of the last bulk-generate sweep so the
  // "Retry failed" path can reuse it and not double-charge the
  // monthly slot (Task #441).
  const lastBulkRunIdRef = useRef<string | null>(null);

  const runBulkGenerate = useCallback(
    async (idsToGenerate: string[], options?: { reuseRunId?: boolean }) => {
      // Synchronous mutex — set the flag *before* awaiting anything so a
      // double-tap during the cache scan cannot launch a second run.
      // Cleared in `finally` no matter what so we never wedge in "running".
      if (bulkRunningRef.current) return;
      bulkRunningRef.current = true;
      bulkCancelRef.current = false;
      bulkStopReasonRef.current = null;

      // Surface the "running" state synchronously so any UI that
      // mounts between this tick and the queue-resolution awaits
      // below renders the live progress card on first paint instead
      // of flashing the idle "Generate all in my voice" button
      // (Task #498). The initial counts use `idsToGenerate.length`
      // as an upper bound — the cache-skip pass below replaces them
      // with the real `queue.length` once it completes.
      setBulkGenStatus({
        state: "running",
        currentIndex: 1,
        total: Math.max(1, idsToGenerate.length),
        succeeded: 0,
        failed: 0,
        downloaded: 0,
      });

      // Snapshot identity at run start so the loop can detect mid-run
      // changes (sign-out, voice re-record, account switch) and abort
      // cleanly instead of writing audio under the wrong cache key or
      // hammering the API with a stale token.
      const startToken = token;
      const startVoiceId = customVoiceIdRef.current;
      const startUserId = user?.id ?? null;

      // One bulk-run id is sent with every /generate call inside this
      // sweep so the server coalesces all N renders into a single
      // monthly-quota slot (Task #441). Retries (the "Retry failed"
      // button below) reuse the previous run's id so they don't
      // double-charge. Using `Date.now()` + a random suffix keeps
      // this dependency-free and unique across devices.
      const runId =
        options?.reuseRunId && lastBulkRunIdRef.current
          ? lastBulkRunIdRef.current
          : `run_${Date.now().toString(36)}_${Math.random()
              .toString(36)
              .slice(2, 10)}`;
      lastBulkRunIdRef.current = runId;

      try {
        if (!startToken || !startVoiceId) {
          showPlaybackError("Sign in and record your voice first.");
          setBulkGenStatus({ state: "idle" });
          return;
        }

        // Resolve to actual meditations and skip already-cached items.
        // We do this before announcing "running" so the progress total
        // reflects the real amount of network work.
        const queue: Meditation[] = [];
        for (const id of idsToGenerate) {
          const meditation = MEDITATIONS.find((m) => m.id === id);
          if (!meditation) continue;
          const cached = await getCustomVoiceUri(
            meditation.id,
            startVoiceId,
            meditation.textVersion,
          ).catch(() => null);
          if (!cached) queue.push(meditation);
        }

        if (queue.length === 0) {
          // Nothing to do — surface a "completed all-success" so the
          // Profile UI shows a brief "Already up to date" confirmation.
          setBulkGenStatus({
            state: "completed",
            total: 0,
            succeeded: 0,
            failed: 0,
            downloaded: 0,
            failedIds: [],
            cancelled: false,
            stoppedReason: null,
          });
          return;
        }

        // Pull the server's already-rendered asset list ONCE so the
        // hot loop can route each item to the cheap download path
        // (`/audio/:id`, no premium gate, no ElevenLabs spend) when
        // possible. Returning users on a fresh device land here for
        // every meditation — the loop never even hits the
        // entitlement-gated `/generate` endpoint, so a transient
        // RevenueCat sync delay can't cause spurious 403s.
        const serverAssets = await listServerAudioForVoice(
          startVoiceId,
          startToken,
          MEDITATIONS.map((m) => ({ id: m.id, text: m.text })),
        );

        let succeeded = 0;
        let failed = 0;
        let downloaded = 0;
        const failedIds: string[] = [];

        setBulkGenStatus({
          state: "running",
          currentIndex: 1,
          total: queue.length,
          succeeded: 0,
          failed: 0,
          downloaded: 0,
        });

        for (let i = 0; i < queue.length; i++) {
          if (bulkCancelRef.current) {
            if (bulkStopReasonRef.current === null) {
              bulkStopReasonRef.current = "user";
            }
            break;
          }

          // Identity invariant: if the user signed out, switched
          // accounts, or re-recorded their voice mid-run, abort the
          // whole run. Treating this as a cancellation gives the UI
          // a single consistent "stopped early" surface, and the
          // remaining items become "failed" so the user can retry.
          if (
            !token ||
            token !== startToken ||
            (user?.id ?? null) !== startUserId ||
            customVoiceIdRef.current !== startVoiceId
          ) {
            bulkCancelRef.current = true;
            bulkStopReasonRef.current = "user";
            break;
          }

          const meditation = queue[i];

          setBulkGenStatus({
            state: "running",
            currentIndex: i + 1,
            total: queue.length,
            succeeded,
            failed,
            downloaded,
          });

          try {
            if (serverAssets.has(meditation.id)) {
              // Cheap path: bytes already exist on the server. Pull
              // them down — no ElevenLabs spend, no premium gate, no
              // free-tier counter advance.
              await downloadAndSaveCustomAudio(
                meditation.id,
                startVoiceId,
                meditation.textVersion,
                startToken,
              );
              downloaded += 1;
              succeeded += 1;
            } else {
              // Task #486: bulk generate is reached only via an
              // explicit "Generate all" tap in Profile / Upgrade —
              // tag the call as user-initiated so the generation
              // chokepoint allows it through.
              await generateAndSaveCustomAudio(
                meditation.id,
                startVoiceId,
                meditation.textVersion,
                startToken,
                { trigger: "user-tap", runId },
              );
              succeeded += 1;
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.warn(`[BulkGen] failed for ${meditation.id}:`, msg);
            // Differentiate the two server-driven abort signals,
            // using the typed `ApiHttpError` from api.ts (status +
            // server `code` field). We deliberately do NOT regex
            // the error message — the human-readable string is
            // localised / phrased per endpoint and would silently
            // miss legitimate 401/403 responses.
            //   • 401 → our bearer token is dead. The user has to
            //           sign in again; nothing else in this batch can
            //           succeed.
            //   • 403 with `premium_required` (or any 403 from the
            //           generate endpoint) → the server doesn't see
            //           this user as premium yet (e.g. RevenueCat
            //           still syncing on a brand-new device). Stop
            //           the batch and surface a Restore Purchases CTA
            //           instead of grinding through N identical
            //           403s.
            // For both cases we count the current item as failed (it
            // genuinely didn't render) but DON'T mass-fail the
            // remaining queue items in the per-item counter — the
            // post-loop reconciliation below adds the un-attempted
            // ids to `failedIds` (so retry covers them) without
            // inflating `failed` (so the headline stays honest).
            if (isApiHttpError(err)) {
              if (err.status === 401) {
                failed += 1;
                failedIds.push(meditation.id);
                bulkCancelRef.current = true;
                bulkStopReasonRef.current = "auth";
                break;
              }
              if (err.status === 403) {
                failed += 1;
                failedIds.push(meditation.id);
                bulkCancelRef.current = true;
                bulkStopReasonRef.current = "entitlement";
                break;
              }
            }
            failed += 1;
            failedIds.push(meditation.id);
          }
        }

        // When the run stopped early because of a server-driven gate
        // (auth or entitlement), the remaining un-attempted items
        // should be retry-able as soon as the user fixes the gate
        // (Restore Purchases / Sign in again). We add them to
        // `failedIds` here — but DON'T inflate `failed`, so the
        // headline still honestly says "0 succeeded, 1 failed" instead
        // of pretending the whole queue was attempted.
        if (
          bulkStopReasonRef.current === "auth" ||
          bulkStopReasonRef.current === "entitlement"
        ) {
          const lastAttempted =
            failedIds[failedIds.length - 1] ?? null;
          const lastIdx = lastAttempted
            ? queue.findIndex((m) => m.id === lastAttempted)
            : -1;
          for (let j = lastIdx + 1; j < queue.length; j++) {
            failedIds.push(queue[j].id);
          }
        }

        const cancelled = bulkCancelRef.current;
        setBulkGenStatus({
          state: "completed",
          total: queue.length,
          succeeded,
          failed,
          downloaded,
          failedIds,
          cancelled,
          stoppedReason: cancelled ? bulkStopReasonRef.current : null,
        });
      } finally {
        bulkRunningRef.current = false;
        bulkCancelRef.current = false;
        // Reset for the next run; the just-completed run already
        // captured this value into setBulkGenStatus above.
        bulkStopReasonRef.current = null;
        // Bulk gen mutates the on-device cache, so refresh the
        // Profile-visible "X of Y" count when we're done.
        void recomputeVoiceLibraryAvailability();
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [token, user, showPlaybackError],
  );

  const startBulkGenerate = useCallback(
    (idsToGenerate?: string[]) => {
      // Under the monthly-quota model (Task #441) BOTH free and paid
      // tiers can run a bulk sweep — the server reservation registry
      // coalesces every render in one runId into a single quota slot.
      // Caller chooses which meditations to include (free clients
      // pass just the isFree ids; premium passes the full active
      // catalogue). If no list is supplied we default to every
      // meditation, preserving the pre-task-441 callsite.
      if (!user || !user.customVoiceId) {
        showPlaybackError("Record your voice first.");
        return;
      }
      if (bulkRunningRef.current) return;
      const ids =
        idsToGenerate && idsToGenerate.length > 0
          ? idsToGenerate
          : MEDITATIONS.map((m) => m.id);
      void runBulkGenerate(ids);
    },
    [user, runBulkGenerate, showPlaybackError],
  );

  const cancelBulkGenerate = useCallback(() => {
    if (!bulkRunningRef.current) {
      // If we're sitting on a "completed" summary, dismissing it
      // returns to idle so the button can be pressed again later.
      setBulkGenStatus({ state: "idle" });
      return;
    }
    bulkCancelRef.current = true;
    bulkStopReasonRef.current = "user";
  }, []);

  const retryFailedBulkGenerate = useCallback(() => {
    if (bulkGenStatus.state !== "completed") return;
    if (bulkGenStatus.failedIds.length === 0) return;
    // Reuse the previous run's runId so the server doesn't bill the
    // monthly slot twice for what's conceptually one "regenerate all"
    // intent (Task #441).
    void runBulkGenerate(bulkGenStatus.failedIds, { reuseRunId: true });
  }, [bulkGenStatus, runBulkGenerate]);

  // ─── Needs-update banner (Task #385) ────────────────────────────────────
  // Tracks meditations whose admin-side text has changed since this
  // user last rendered them in their own voice. Refreshed on sign-in,
  // app foreground, and on receipt of a "meditations_to_update" push.
  const [meditationsNeedingUpdate, setMeditationsNeedingUpdate] = useState<
    NeedsUpdateMeditation[]
  >([]);

  const refreshNeedsUpdate = useCallback(async (): Promise<void> => {
    if (!token) {
      setMeditationsNeedingUpdate([]);
      return;
    }
    if (!user?.customVoiceId) {
      setMeditationsNeedingUpdate([]);
      return;
    }
    if (!isPremiumUser(user)) {
      setMeditationsNeedingUpdate([]);
      return;
    }
    try {
      const list = await apiListNeedsUpdate(token);
      setMeditationsNeedingUpdate(list);
    } catch (err) {
      // Network failures are non-fatal — leave the previous list in
      // place so a flaky lookup doesn't make the banner flicker on
      // and off across foreground transitions.
      console.warn("[needs-update] refresh failed:", err);
    }
  }, [token, user]);

  // Initial fetch + refresh whenever auth identity / voice / tier
  // changes. Mirrors the cadence of `recomputeVoiceLibraryAvailability`
  // so the banner reflects the current account at all times.
  useEffect(() => {
    void refreshNeedsUpdate();
  }, [refreshNeedsUpdate, user?.id, user?.customVoiceId, user?.tier]);

  const updateStaleMeditations = useCallback(
    (ids?: string[]) => {
      const targetIds = ids ?? meditationsNeedingUpdate.map((m) => m.id);
      if (targetIds.length === 0) return;
      if (!user || !user.customVoiceId) {
        showPlaybackError("Record your voice first.");
        return;
      }
      if (!isPremiumUser(user)) {
        showPlaybackError("Premium required to update your meditations.");
        return;
      }
      if (bulkRunningRef.current) return;
      void runBulkGenerate(targetIds).then(() => {
        // After a run finishes (success, partial, or cancelled) the
        // stale list will have shrunk for any meditation we
        // successfully re-rendered. Re-fetch from the server so the
        // banner count goes down without waiting for the next
        // foreground transition.
        void refreshNeedsUpdate();
      });
    },
    [
      meditationsNeedingUpdate,
      runBulkGenerate,
      user,
      showPlaybackError,
      refreshNeedsUpdate,
    ],
  );

  // ─── Voice library availability (Profile "X of Y in your voice") ─────────
  // The `voiceLibraryStatus` useState itself is hoisted above the
  // rehydrate effect so that effect can update it inline; below are the
  // helpers that drive the manual "Refresh my voice library" Profile
  // action and the post-rehydrate scan.

  // `total` for the "X of Y" line: free users can only have one
  // meditation in their voice; premium / unlimited can have all of
  // them. Mirror that here so the denominator matches what the
  // server actually permits, not just the active catalogue size.
  const entitledTotal = useMemo(() => {
    if (!user?.customVoiceId) return 0;
    if (isPremiumUser(user)) return MEDITATIONS.length;
    return 1;
  }, [user]);

  const recomputeVoiceLibraryAvailability = useCallback(async (): Promise<{
    available: number;
    total: number;
  }> => {
    const customVoiceId = customVoiceIdRef.current;
    if (!customVoiceId) {
      availableCustomIdsRef.current = new Map();
      setVoiceLibraryStatus((prev) => ({
        available: 0,
        total: 0,
        availableIds: [],
        isRefreshing: false,
        lastRefreshError: prev.lastRefreshError,
      }));
      return { available: 0, total: 0 };
    }
    try {
      const { count, availableIds, voiceByMedId } =
        await countAvailableCustomAudio(
          customVoiceId,
          MEDITATIONS.map((m) => ({ id: m.id, text: m.text })),
        );
      availableCustomIdsRef.current = new Map(Object.entries(voiceByMedId));
      setVoiceLibraryStatus((prev) => ({
        available: count,
        total: entitledTotal,
        availableIds,
        isRefreshing: prev.isRefreshing,
        lastRefreshError: prev.lastRefreshError,
      }));
      return { available: count, total: entitledTotal };
    } catch (err) {
      console.warn("[Audio] availability scan failed:", err);
      return { available: 0, total: entitledTotal };
    }
  }, [entitledTotal]);

  // Keep the visible count in sync whenever the user's identity, voice,
  // or tier changes (the bg rehydrate effect below will also call this
  // on its own, but starting from a clean baseline avoids a stale "0"
  // flash on first paint after sign-in).
  useEffect(() => {
    void recomputeVoiceLibraryAvailability();
  }, [
    recomputeVoiceLibraryAvailability,
    user?.id,
    user?.customVoiceId,
    user?.tier,
  ]);

  const refreshVoiceLibrary =
    useCallback(async (): Promise<RefreshVoiceLibraryResult> => {
      const customVoiceId = customVoiceIdRef.current;
      if (!customVoiceId || !token) {
        // Treated as a non-error no-op; the UI shouldn't show a
        // failure state just because the user hasn't recorded a voice.
        return {
          ok: true,
          downloaded: 0,
          available: 0,
          total: 0,
          missing: 0,
          skipped: true,
        };
      }
      setVoiceLibraryStatus((prev) => ({
        ...prev,
        isRefreshing: true,
        lastRefreshError: null,
      }));
      try {
        const summary = await rehydrateUserAudioFromServerWithRetry(
          customVoiceId,
          token,
          MEDITATIONS.map((m) => ({ id: m.id, text: m.text })),
          {
            // Keep the resolver-visible cloud inventory in sync with
            // anything the user generated on another device since the
            // last rehydrate ran. Same callback contract as the
            // post-sign-in rehydrate above.
            onAssetsListed: (ids) => {
              cloudCustomMeditationIdsRef.current = new Set(ids);
            },
          },
        );
        // Keep on-disk cache in sync with the server's voice library —
        // this is the same purge the cold-start rehydrate runs.
        const keep = new Set<string>([customVoiceId, ...summary.voiceIds]);
        await purgeOldCustomAudio(keep).catch(() => {});
        const snapshot = await recomputeVoiceLibraryAvailability();
        setVoiceLibraryStatus((prev) => ({
          ...prev,
          isRefreshing: false,
          lastRefreshError: null,
        }));
        const missing = Math.max(0, snapshot.total - snapshot.available);
        return {
          ok: true,
          downloaded: summary.downloaded,
          available: snapshot.available,
          total: snapshot.total,
          missing,
        };
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : "Could not refresh voice library.";
        setVoiceLibraryStatus((prev) => ({
          ...prev,
          isRefreshing: false,
          lastRefreshError: msg,
        }));
        return { ok: false, error: msg };
      }
    }, [token, recomputeVoiceLibraryAvailability]);

  const generateCustomAudioForChosen = useCallback(
    async (
      meditationId: string,
      customVoiceIdOverride?: string,
    ): Promise<string | null> => {
      if (!token) {
        showPlaybackError("Sign in required to generate audio.");
        return null;
      }
      const meditation = MEDITATIONS.find((m) => m.id === meditationId);
      // Prefer the freshly-cloned voice id passed by the upgrade flow; the
      // ref is only updated after AuthContext re-renders, so on the same
      // tick as cloning it can still be `null`.
      const customVoiceId = customVoiceIdOverride ?? customVoiceIdRef.current;
      if (!meditation || !customVoiceId) return null;
      try {
        // Task #486: invoked exclusively from the explicit
        // per-meditation "Generate" callback (Profile / Upgrade
        // single-tap and the post-record-voice initial generate) —
        // tag the call as user-initiated so the generation chokepoint
        // allows it through.
        const uri = await generateAndSaveCustomAudio(
          meditation.id,
          customVoiceId,
          meditation.textVersion,
          token,
          { trigger: "user-tap" },
        );
        // Pre-populate the refs too so the very next playback tick already
        // resolves to the custom voice without waiting for the auth-driven
        // useEffect to fire.
        customVoiceIdRef.current = customVoiceId;
        chosenMeditationIdRef.current = meditation.id;
        // Record the just-saved render in the in-memory available-IDs map
        // so resolveAudioUri picks the custom file on the very first play
        // after generation. Without this, the resolver doesn't yet know
        // the file exists and falls back to the default narrator until
        // the background restore populates the map after the fact.
        availableCustomIdsRef.current.set(meditation.id, customVoiceId);
        return uri;
      } catch (err) {
        console.warn("[Audio] generateCustomAudioForChosen failed:", err);
        showPlaybackError(
          err instanceof Error ? err.message : "Could not generate audio.",
        );
        return null;
      }
    },
    [token, showPlaybackError],
  );

  // ─── Playback ─────────────────────────────────────────────────────────────

  // Native playback is owned by react-native-track-player (see
  // services/audioPlayerNative.ts). All native action callbacks below
  // dispatch through that wrapper so the audio session and queue
  // advancement happen natively and survive lock-screen / app-switch
  // — task-328. Web continues to use the legacy HTMLAudioElement path
  // farther down the file.

  // Web-only: load and play `url` via HTMLAudioElement, resolve when
  // the track ends. Native NEVER calls this — react-native-track-
  // player handles native playback end-to-end (see audioPlayerNative
  // and the RNTP setup effect above).
  const playAudioUrlWeb = useCallback(
    (url: string): Promise<void> => {
      return new Promise((resolve, reject) => {
        const audio = new Audio(url);
        audioRef.current = audio;
        audio.onended = () => {
          // Natural end of a web track — flag for the analytics
          // useEffect so the next index transition counts as a
          // `meditation_completed`.
          lastTrackEndedNaturallyRef.current = true;
          resolve();
        };
        audio.onerror = () => reject(new Error("Audio playback error"));
        audio.play().catch(reject);
      });
    },
    [],
  );

  const stopPlayback = useCallback(() => {
    stoppedRef.current = true;
    setIsPlaying(false);
    setIsPaused(false);
    setCurrentMeditationIndex(-1);
    currentIndexRef.current = -1;
    queuePosRef.current = -1;
    // Drop any pending "resume next track once unpaused" intent so a
    // subsequent fresh playback session doesn't accidentally jump to
    // an old queue slot.
    pendingResumeQueuePosRef.current = -1;
    // Drop the shuffle-on-loop flag so a brand-new playback session
    // (single tap, playlist, plain Play All) doesn't inherit a stale
    // shuffle directive from a previous Loop All / Loop Category. The
    // next startQueue call sets this fresh anyway; this is a safety
    // belt for paths that bypass startQueue (playMeditation, etc.).
    shuffleOnLoopRef.current = false;
    // Task #389 + #529: tear down any in-flight timed session — manual
    // stop ends the budget, and the next "Play X minutes" tap should
    // start a fresh full-duration accumulator.
    clearTimedSession();
    setTimedRemainingMs(0);

    if (pauseTimerRef.current) {
      clearTimeout(pauseTimerRef.current);
      pauseTimerRef.current = null;
    }

    if (IS_NATIVE) {
      // RNTP owns the entire audio stack on native. Reset() stops
      // playback, clears the queue, and tears down the lock-screen
      // Now Playing card — see services/audioPlayerNative.ts.
      import("@/services/audioPlayerNative")
        .then((tp) => tp.TrackPlayer.reset().catch(() => {}))
        .catch(() => {});
      return;
    }

    if (audioRef.current instanceof Audio) {
      audioRef.current.pause();
      audioRef.current = null;
    }
  }, [clearTimedSession]);

  const pause = useCallback(() => {
    if (!isPlaying || isPaused) return;
    setIsPaused(true);
    isPausedRef.current = true;
    if (IS_NATIVE) {
      import("@/services/audioPlayerNative")
        .then((tp) => tp.TrackPlayer.pause().catch(() => {}))
        .catch(() => {});
      return;
    }
    // Web: pause the loaded HTMLAudioElement (if any). When the user
    // pauses during the inter-track gap, audioRef may be the just-
    // ended track or null; the gap-timer callback in runWebQueueFrom
    // checks `isPausedRef` and parks the next position instead of
    // auto-starting it.
    if (audioRef.current instanceof Audio) {
      audioRef.current.pause();
    }
  }, [isPlaying, isPaused]);

  const resume = useCallback(() => {
    if (!isPlaying || !isPaused) return;
    setIsPaused(false);
    isPausedRef.current = false;
    if (IS_NATIVE) {
      import("@/services/audioPlayerNative")
        .then((tp) => tp.TrackPlayer.play().catch(() => {}))
        .catch(() => {});
      return;
    }
    // Web: if the user paused during the inter-track gap, the runner
    // parked the next queue position in `pendingResumeQueuePosRef`
    // instead of auto-advancing. Kick the runner off from that exact
    // position now that we're un-paused. Otherwise resume the
    // currently-loaded HTMLAudioElement from its paused position.
    if (pendingResumeQueuePosRef.current >= 0) {
      const pendingPos = pendingResumeQueuePosRef.current;
      pendingResumeQueuePosRef.current = -1;
      runWebQueueFromRef.current?.(pendingPos, 0);
      return;
    }
    if (audioRef.current instanceof Audio) {
      audioRef.current.play().catch(() => {});
    }
  }, [isPlaying, isPaused]);

  // ─── Queue engine ─────────────────────────────────────────────────────────

  // Resolve a single meditation index to a playable URI using the
  // exact same cache-key / preference logic the native + web runners
  // both depend on. Returns null when the resolver gives up (custom +
  // bundled both unavailable). Shared by the native pre-resolver and
  // the legacy web queue runner.
  const resolveMeditationUri = useCallback(
    async (
      meditationIndex: number,
      showPreparing: boolean,
    ): Promise<{ meditation: Meditation; uri: string } | null> => {
      const meditation = MEDITATIONS[meditationIndex];
      if (!meditation) return null;
      const dv = defaultVoiceRef.current;
      const pref = voicePreferenceRef.current;
      // Three-state preference (Task #274): see prior runner comment.
      const wantsBundled = pref === "female" || pref === "male";
      const bundledVoice: DefaultVoice = wantsBundled ? pref : dv;
      // Tier gate (task-442): mirror the gate in `resolveAudioUri`. A
      // free user may only see the custom render for their
      // `chosenMeditationId`; everything else falls back to the
      // bundled narrator even when a stale local file exists.
      const allowCustomFor =
        !wantsBundled &&
        !!customVoiceIdRef.current &&
        (chosenMeditationIdRef.current === meditation.id ||
          isOwnerRef.current ||
          isPremiumRef.current);
      const playableVoiceId = allowCustomFor
        ? availableCustomIdsRef.current.get(meditation.id) ?? null
        : null;
      const cacheKey = playableVoiceId
        ? audioCacheKey(
            meditation.id,
            "custom",
            meditation.textVersion,
            playableVoiceId,
          )
        : audioCacheKey(meditation.id, bundledVoice, meditation.textVersion);
      let audioUrl: string | null = _memCache[cacheKey] ?? null;
      if (!audioUrl) {
        if (showPreparing) {
          setPreparingTitle(meditation.title);
          setIsPreparing(true);
        }
        const resolved = await resolveAudioUri(meditation);
        if (showPreparing) {
          setIsPreparing(false);
          setPreparingTitle("");
        }
        if (resolved.kind === "ready") audioUrl = resolved.uri;
      }
      if (!audioUrl) return null;
      return { meditation, uri: audioUrl };
    },
    [resolveAudioUri],
  );

  // Native queue runner. Pre-resolves every meditation in the queue,
  // hands the resulting list to RNTP (which interleaves silence pads
  // and runs the entire queue from the foreground service), and
  // returns. PlaybackActiveTrackChanged / PlaybackState event
  // listeners (see the RNTP setup effect) mirror RNTP's state into
  // React as it advances. JS does not babysit the queue — that's the
  // whole point of the refactor (task-328).
  const runNativeQueue = useCallback(
    async (queueIndices: number[], startQueuePos: number) => {
      if (queueIndices.length === 0) return;
      stoppedRef.current = false;

      const items: { meditation: Meditation; uri: string | null; queuePos: number }[] = [];
      let preparingShown = false;
      for (let i = 0; i < queueIndices.length; i++) {
        if (stoppedRef.current) return;
        // Show the "Preparing..." overlay only for the first item that
        // has to actually fetch / generate. If everything is in cache
        // (the common case for an already-played queue), the overlay
        // never appears.
        const showPreparing = i === startQueuePos && !preparingShown;
        const resolved = await resolveMeditationUri(
          queueIndices[i],
          showPreparing,
        );
        if (showPreparing && isPreparing) preparingShown = true;
        if (resolved) {
          items.push({
            meditation: resolved.meditation,
            uri: resolved.uri,
            queuePos: i,
          });
        } else {
          // Task #476 — failed-to-resolve here usually just means
          // "audio for this track isn't ready yet" (fresh install,
          // mid-voice-change rehydrate, generation still in flight).
          // Surface the calm preparing notice instead of the alarming
          // red "skipped — audio unavailable" toast. The track is
          // dropped from the RNTP queue; the all-failed branch below
          // still escalates to a real (recolored) failure toast.
          showPlaybackNotice(PREPARING_NOTICE);
        }
      }

      if (stoppedRef.current) return;
      if (items.length === 0) {
        showPlaybackError(
          "Audio is unavailable. Check your connection and try again.",
        );
        setIsPlaying(false);
        setCurrentMeditationIndex(-1);
        currentIndexRef.current = -1;
        queuePosRef.current = -1;
        return;
      }

      // Sync the React queue to ONLY the playable items so its index
      // space stays 1:1 with the TP queue's meditation tracks. Skipped
      // items remain announced via `showPlaybackError` toast above but
      // are dropped from the queue panel — same effect as the legacy
      // runner's "skip and continue" path, applied upfront.
      const playableIndices = items.map((it) =>
        MEDITATIONS.indexOf(it.meditation),
      );
      queueRef.current = playableIndices;
      setCurrentQueue(playableIndices);

      // Translate the original startQueuePos to the position within
      // the (possibly shorter) playable items list.
      let mappedStart = items.findIndex((it) => it.queuePos === startQueuePos);
      if (mappedStart < 0) mappedStart = 0;

      // Set initial visible state synchronously so the mini-player
      // doesn't flicker through "nothing playing" while we wait for
      // PlaybackActiveTrackChanged to fire.
      currentIndexRef.current = playableIndices[mappedStart];
      queuePosRef.current = mappedStart;
      setCurrentMeditationIndex(currentIndexRef.current);
      setIsPlaying(true);
      setIsPaused(false);
      noteListeningStarted();

      try {
        const tp = await import("@/services/audioPlayerNative");
        if (stoppedRef.current) return;
        // For shuffle-on-loop queues we drive the wrap-around in JS
        // (PlaybackQueueEnded → re-shuffle → restart) so RNTP must
        // be told RepeatMode.Off rather than RepeatMode.Queue. Other
        // modes pass through unchanged. See task-345.
        const nativeLoopMode = effectiveNativeLoopMode(loopModeRef.current);
        await tp.setQueueAndPlay(items, nativeLoopMode, mappedStart);
      } catch (err) {
        console.warn("[Audio] native queue start failed:", err);
        setIsPlaying(false);
        setCurrentMeditationIndex(-1);
        currentIndexRef.current = -1;
        queuePosRef.current = -1;
      }
    },
    [resolveMeditationUri, showPlaybackError, showPlaybackNotice, isPreparing, effectiveNativeLoopMode, noteListeningStarted],
  );

  // Web-only queue runner. The legacy JS-managed queue with
  // HTMLAudioElement and a setTimeout gap. Native uses runNativeQueue
  // (above) which delegates to react-native-track-player. Web has no
  // background-suspension problem so the simple recursive runner is
  // both reliable and easy to reason about.
  const runWebQueueFrom = useCallback(
    async (queuePos: number, consecutiveFailures = 0) => {
      const queue = queueRef.current;
      if (queuePos < 0 || queuePos >= queue.length || stoppedRef.current) return;

      const meditationIndex = queue[queuePos];
      const meditation = MEDITATIONS[meditationIndex];
      if (!meditation) return;

      queuePosRef.current = queuePos;
      setCurrentMeditationIndex(meditationIndex);
      currentIndexRef.current = meditationIndex;
      setIsPlaying(true);
      noteListeningStarted();

      const resolved = await resolveMeditationUri(meditationIndex, true);

      if (stoppedRef.current) return;

      const nextPos = queuePos + 1;

      if (!resolved) {
        const newConsecutive = consecutiveFailures + 1;
        const stopMessage =
          "Audio is unavailable. Check your connection and try again.";
        if (newConsecutive >= queue.length) {
          // Genuine failure: every track in the queue failed to
          // resolve. Keep this as a real (now recolored, non-red)
          // error toast so the user knows something is actually wrong.
          showPlaybackError(stopMessage);
          setIsPlaying(false);
          setCurrentMeditationIndex(-1);
          currentIndexRef.current = -1;
          queuePosRef.current = -1;
          return;
        }
        // Task #476 — single-track skip in the queue is most often
        // "audio just isn't ready yet" rather than a real failure, so
        // surface the calm preparing notice instead of the alarming
        // red "was skipped — audio unavailable" toast. Continues on
        // to the next track exactly as before.
        showPlaybackNotice(PREPARING_NOTICE);
        if (nextPos < queue.length) {
          runWebQueueFrom(nextPos, newConsecutive);
        } else if (
          loopModeRef.current === "queue" ||
          loopModeRef.current === "timed"
        ) {
          // Wrap-around via the failure path. Re-shuffle here too when
          // shuffle-on-loop is active so even a queue that stumbles
          // its way to the end still plays the next pass in a fresh
          // order. See task-345. Task #389: timed mode wraps the same
          // way but stops once the window has elapsed.
          if (
            loopModeRef.current === "timed" &&
            isTimedSessionExpired()
          ) {
            clearTimedSession();
            setTimedRemainingMs(0);
            setIsPlaying(false);
            setCurrentMeditationIndex(-1);
            currentIndexRef.current = -1;
            queuePosRef.current = -1;
            markTimedSessionEnded();
            return;
          }
          if (
            (shuffleOnLoopRef.current ||
              loopModeRef.current === "timed") &&
            queueRef.current.length > 1
          ) {
            const shuffled = shuffleArray(queueRef.current);
            queueRef.current = shuffled;
            setCurrentQueue(shuffled);
          }
          runWebQueueFrom(0, 0);
        } else {
          setIsPlaying(false);
          setCurrentMeditationIndex(-1);
          currentIndexRef.current = -1;
          queuePosRef.current = -1;
        }
        return;
      }

      try {
        await playAudioUrlWeb(resolved.uri);
      } catch (err) {
        console.warn("[Player] queue playback error:", err);
      }

      if (stoppedRef.current) return;

      const mode = loopModeRef.current;
      // Helper: returns true once and only once when the timed window
      // has elapsed (live read of the ref so a window that expired
      // mid-track is honoured). Centralised so the next-track and
      // wrap-around paths agree.
      const timedWindowExpired = () =>
        mode === "timed" && isTimedSessionExpired();
      if (mode === "one") {
        // Task #579 — true pause/resume: if the user paused while the
        // current track was playing, don't immediately re-loop into it.
        // Park the same position so resume() can pick it back up.
        if (isPausedRef.current) {
          pendingResumeQueuePosRef.current = queuePos;
          return;
        }
        runWebQueueFrom(queuePos, 0);
      } else if (nextPos < queue.length) {
        await new Promise<void>((r) => {
          pauseTimerRef.current = setTimeout(() => {
            pauseTimerRef.current = null;
            r();
          }, BETWEEN_TRACK_PAUSE_MS);
        });
        if (stoppedRef.current) return;
        if (timedWindowExpired()) {
          clearTimedSession();
          setTimedRemainingMs(0);
          setIsPlaying(false);
          setCurrentMeditationIndex(-1);
          currentIndexRef.current = -1;
          queuePosRef.current = -1;
          markTimedSessionEnded();
          return;
        }
        // Task #579 — true pause/resume: if the user pressed Pause
        // during the inter-track gap, don't auto-advance. Park the
        // next queue position so resume() can pick up exactly there
        // without losing the user's place in a "Just 10 minutes"
        // session.
        if (isPausedRef.current) {
          pendingResumeQueuePosRef.current = nextPos;
          return;
        }
        runWebQueueFrom(nextPos, 0);
      } else if (mode === "queue" || mode === "timed") {
        await new Promise<void>((r) => {
          pauseTimerRef.current = setTimeout(() => {
            pauseTimerRef.current = null;
            r();
          }, BETWEEN_TRACK_PAUSE_MS);
        });
        if (stoppedRef.current) return;
        if (timedWindowExpired()) {
          clearTimedSession();
          setTimedRemainingMs(0);
          setIsPlaying(false);
          setCurrentMeditationIndex(-1);
          currentIndexRef.current = -1;
          queuePosRef.current = -1;
          markTimedSessionEnded();
          return;
        }
        // Loop wrap-around. For Loop All / Loop Category we re-shuffle
        // the queue here so each pass through plays the meditations in
        // a fresh random order (task-345). User-built playlists keep
        // shuffleOnLoopRef === false and therefore replay in the same
        // arranged order, as required. Timed mode (task-389) always
        // re-shuffles each wrap regardless of shuffleOnLoopRef.
        if (
          (shuffleOnLoopRef.current || mode === "timed") &&
          queueRef.current.length > 1
        ) {
          const shuffled = shuffleArray(queueRef.current);
          queueRef.current = shuffled;
          setCurrentQueue(shuffled);
        }
        // Task #579 — same pause-during-gap guard as the next-track
        // branch above, but for the wrap-around case.
        if (isPausedRef.current) {
          pendingResumeQueuePosRef.current = 0;
          return;
        }
        runWebQueueFrom(0, 0);
      } else {
        setIsPlaying(false);
        setCurrentMeditationIndex(-1);
        currentIndexRef.current = -1;
        queuePosRef.current = -1;
      }
    },
    [
      playAudioUrlWeb,
      resolveMeditationUri,
      showPlaybackError,
      showPlaybackNotice,
      noteListeningStarted,
      markTimedSessionEnded,
    ],
  );

  // Keep the ref in sync so the long-lived PlaybackQueueEnded listener
  // (subscribed once at mount) can invoke the latest closure without
  // resubscribing — needed for shuffle-on-loop wrap-around.
  useEffect(() => {
    runNativeQueueRef.current = runNativeQueue;
  }, [runNativeQueue]);

  // Mirror runWebQueueFrom into a ref so `resume()` can kick off the
  // parked next-track position when the user un-pauses during the
  // inter-track gap (task-579). Without the ref `resume()` would have
  // to depend on runWebQueueFrom directly, dragging its (large)
  // dependency chain into pause/resume's identity.
  useEffect(() => {
    runWebQueueFromRef.current = runWebQueueFrom;
  }, [runWebQueueFrom]);

  // Start a queue in an explicit loop mode. Underlies both the legacy
  // boolean-flag `startQueue(loop)` API and the new "timed" entry
  // points (task-389). For "timed" mode the engine is the
  // authoritative owner of the timed-session refs — we (re-)arm them
  // here after the inner `stopPlayback()` has torn down any prior
  // session, so the between-track gates always see a valid budget
  // from the first meditation onward. `loopAllTimed` /
  // `startTimedFromHere` also pre-arm for symmetry with the visible
  // countdown, but the engine's arm below is what the gates actually
  // rely on.
  const startQueueWithMode = useCallback(
    async (
      indices: number[],
      mode: LoopMode,
      shuffleOnLoop: boolean,
    ) => {
      stopPlayback();
      await new Promise<void>((r) => setTimeout(r, 0));
      if (indices.length === 0) return;

      stoppedRef.current = false;
      queueRef.current = indices;
      loopModeRef.current = mode;
      // shuffleOnLoopRef gates the JS-driven re-shuffle for "queue" wrap.
      // For "timed" we always re-shuffle (the spec says shuffled
      // playback), so we set the flag too — and the native side reads
      // effectiveNativeLoopMode("timed") === "off" so RNTP yields
      // wrap-around control to JS exactly like the queue+shuffle case.
      shuffleOnLoopRef.current =
        (mode === "queue" && shuffleOnLoop) || mode === "timed";
      // Task #389 + #529: the `stopPlayback()` call above intentionally
      // tears down any prior in-flight timed session. For a fresh
      // "timed" run we therefore RE-arm the budget here (engine-side)
      // so the between-track / wrap-around gates downstream see a
      // valid budget from the very first meditation onward. Callers
      // (`loopAllTimed`, `startTimedFromHere`) also pre-arm for
      // symmetry, but the engine is the authoritative source.
      if (mode === "timed") {
        const ms = timedDurationMinRef.current * 60_000;
        armTimedBudget(ms);
        setTimedRemainingMs(ms);
      }
      setLoopModeState(mode);
      setCurrentQueue(indices);
      if (IS_NATIVE) {
        runNativeQueue(indices, 0);
      } else {
        runWebQueueFrom(0);
      }
    },
    [stopPlayback, runNativeQueue, runWebQueueFrom, armTimedBudget],
  );

  const startQueue = useCallback(
    (indices: number[], loop: boolean, shuffleOnLoop = false) => {
      // Caller is using the legacy boolean API — turn it into an
      // explicit mode and forward. We must be careful: stopPlayback()
      // (called inside startQueueWithMode) disarms any in-flight timed
      // session, so a plain "Play All" tap correctly clears the timer
      // even if the user was in the middle of a timed session.
      void startQueueWithMode(indices, loop ? "queue" : "off", shuffleOnLoop);
    },
    [startQueueWithMode],
  );

  const seekToQueuePos = useCallback(
    (pos: number) => {
      const queue = queueRef.current;
      if (pos < 0 || pos >= queue.length) return;
      if (IS_NATIVE) {
        // The TP queue mirrors the React queue (minus skipped items).
        // The PlaybackActiveTrackChanged listener will sync queuePos /
        // currentMeditationIndex when the seek lands.
        import("@/services/audioPlayerNative")
          .then((tp) => tp.skipToQueuePos(pos).catch(() => {}))
          .catch(() => {});
        setIsPaused(false);
        return;
      }
      stoppedRef.current = true;
      if (audioRef.current instanceof Audio) {
        audioRef.current.pause();
        audioRef.current = null;
      }
      setIsPaused(false);
      stoppedRef.current = false;
      runWebQueueFrom(pos, 0);
    },
    [runWebQueueFrom],
  );

  const nextTrack_action = useCallback(() => {
    // Mark this transition as user-initiated so the analytics layer
    // never treats it as a natural completion. In-app skip already
    // walks over the silence pad on native, so the silence-branch
    // guard isn't strictly required for this path — but flagging
    // unconditionally keeps the contract simple and is defence-in-
    // depth against any future code that lands on the silence pad.
    wasSkippedRef.current = true;
    if (IS_NATIVE) {
      // Native: defer to RNTP's queue. `skipToNextMeditation` walks
      // over the silence pad to land on the next meditation, and
      // respects the current RepeatMode at end-of-queue.
      import("@/services/audioPlayerNative")
        .then((tp) => tp.skipToNextMeditation().catch(() => {}))
        .catch(() => {});
      return;
    }
    const queue = queueRef.current;
    const nextPos = queuePosRef.current + 1;
    if (nextPos < queue.length) {
      seekToQueuePos(nextPos);
    } else if (loopModeRef.current === "queue") {
      seekToQueuePos(0);
    }
  }, [seekToQueuePos]);

  const previousTrack = useCallback(() => {
    // See nextTrack_action — same skip-flag rationale.
    wasSkippedRef.current = true;
    if (IS_NATIVE) {
      import("@/services/audioPlayerNative")
        .then((tp) => tp.skipToPreviousMeditation().catch(() => {}))
        .catch(() => {});
      return;
    }
    const prevPos = queuePosRef.current - 1;
    if (prevPos >= 0) seekToQueuePos(prevPos);
  }, [seekToQueuePos]);

  // ─── Play shortcuts ───────────────────────────────────────────────────────

  const playMeditation = useCallback(
    async (index: number) => {
      const meditation = MEDITATIONS[index];
      if (!meditation) return;
      // Tier gate (task-442): defense-in-depth. The Library row tap
      // already opens the upgrade prompt before reaching this entry
      // point, but deep-links and stale state could still land here
      // with a locked meditation. Silently bail so a free or anonymous
      // user can never start playback of a premium track.
      if (isMeditationLockedForUser(meditation, user)) return;

      stopPlayback();
      stoppedRef.current = false;

      queueRef.current = [index];
      queuePosRef.current = 0;
      setCurrentQueue([index]);
      setCurrentMeditationIndex(index);
      currentIndexRef.current = index;
      setIsPlaying(true);
      noteListeningStarted();

      if (IS_NATIVE) {
        // Native: hand the single-track queue to RNTP. With only one
        // meditation in the queue there's no inter-track silence, so
        // RepeatMode.Track on this track loops cleanly with no
        // silence-loops-forever risk. The PlaybackActiveTrackChanged /
        // PlaybackState event listeners (set up at provider mount)
        // mirror RNTP's state into React from here on.
        const resolved = await resolveMeditationUri(index, true);
        if (stoppedRef.current) return;
        if (!resolved) {
          showPlaybackError(
            `Could not play "${meditation.title}". Check your connection.`,
          );
          setIsPlaying(false);
          setCurrentMeditationIndex(-1);
          currentIndexRef.current = -1;
          return;
        }
        try {
          const tp = await import("@/services/audioPlayerNative");
          if (stoppedRef.current) return;
          await tp.setQueueAndPlay(
            [
              {
                meditation: resolved.meditation,
                uri: resolved.uri,
                queuePos: 0,
              },
            ],
            loopModeRef.current,
            0,
          );
        } catch (err) {
          console.warn("[Audio] native playMeditation start failed:", err);
          setIsPlaying(false);
          setCurrentMeditationIndex(-1);
          currentIndexRef.current = -1;
        }
        return;
      }

      // Web path — legacy HTMLAudioElement loop.
      const resolved = await resolveMeditationUri(index, true);
      if (!resolved || stoppedRef.current) {
        if (!resolved) {
          showPlaybackError(
            `Could not play "${meditation.title}". Check your connection.`,
          );
        }
        setIsPlaying(false);
        setCurrentMeditationIndex(-1);
        currentIndexRef.current = -1;
        return;
      }

      while (!stoppedRef.current) {
        try {
          await playAudioUrlWeb(resolved.uri);
        } catch (err) {
          console.warn("[Player] single play error:", err);
          break;
        }
        if (stoppedRef.current) break;
        if (loopModeRef.current === "one") continue;
        break;
      }

      if (!stoppedRef.current) {
        setIsPlaying(false);
        setCurrentMeditationIndex(-1);
        currentIndexRef.current = -1;
      }
    },
    [
      stopPlayback,
      playAudioUrlWeb,
      resolveMeditationUri,
      showPlaybackError,
      noteListeningStarted,
      user,
    ],
  );

  const loopMeditation = useCallback(
    (index: number) => {
      // Tier gate (task-442): a locked meditation can never be looped.
      // We flip `loopMode` to "one" here, so we must reject the call
      // BEFORE that side-effect — otherwise a deep-link to a premium
      // track for a free user would silently mutate the loop mode while
      // playback bails.
      const meditation = MEDITATIONS[index];
      if (!meditation || isMeditationLockedForUser(meditation, user)) return;
      loopModeRef.current = "one";
      setLoopModeState("one");
      playMeditation(index);
    },
    [playMeditation, user],
  );

  const addToQueue = useCallback(
    async (index: number) => {
      if (index < 0 || index >= MEDITATIONS.length) return;
      // Tier gate (task-442): never enqueue a locked track. The
      // actions menu that exposes this is opened from the row's "more"
      // affordance which is hidden on locked rows, so this is a
      // belt-and-braces guard for deep-links / stale state.
      const lockCheck = MEDITATIONS[index];
      if (lockCheck && isMeditationLockedForUser(lockCheck, user)) return;
      const queue = queueRef.current;
      if (queue.length === 0 || !isPlaying) {
        stoppedRef.current = false;
        const newQueue = [index];
        queueRef.current = newQueue;
        queuePosRef.current = 0;
        setCurrentQueue(newQueue);
        if (IS_NATIVE) {
          runNativeQueue(newQueue, 0);
        } else {
          runWebQueueFrom(0);
        }
      } else {
        if (IS_NATIVE) {
          // Native: resolve & append the new meditation (with leading
          // silence pad) to the running TP queue. Only commit the
          // React queue addition if the TP append succeeded so the
          // two queues stay 1:1 aligned.
          const newQueuePos = queue.length;
          const resolved = await resolveMeditationUri(index, false);
          if (!resolved) {
            // Task #476 — appended track isn't ready yet (audio still
            // generating / cache not yet hydrated). Show the calm
            // preparing notice instead of the red "skipped — audio
            // unavailable" toast. The track is silently not added to
            // the running queue, matching the prior behavior.
            showPlaybackNotice(PREPARING_NOTICE);
            return;
          }
          try {
            const tp = await import("@/services/audioPlayerNative");
            await tp.appendToQueue({
              meditation: resolved.meditation,
              uri: resolved.uri,
              queuePos: newQueuePos,
            });
            const newQueue = [...queueRef.current, index];
            queueRef.current = newQueue;
            setCurrentQueue(newQueue);
          } catch (err) {
            console.warn("[Audio] native append failed:", err);
          }
        } else {
          const newQueue = [...queue, index];
          queueRef.current = newQueue;
          setCurrentQueue(newQueue);
        }
      }
    },
    [
      isPlaying,
      runNativeQueue,
      runWebQueueFrom,
      resolveMeditationUri,
      showPlaybackNotice,
      user,
    ],
  );

  const clearQueue = useCallback(() => {
    stopPlayback();
  }, [stopPlayback]);

  const removeFromQueue = useCallback(
    (meditationIndex: number) => {
      const queue = [...queueRef.current];
      const pos = queue.indexOf(meditationIndex);
      if (pos === -1) return;
      const currentQueuePos = queuePosRef.current;
      const newQueue = queue.filter((_, i) => i !== pos);

      if (pos === currentQueuePos) {
        if (pos < newQueue.length) {
          queueRef.current = newQueue;
          setCurrentQueue(newQueue);
          if (IS_NATIVE) {
            // Native: skip to the meditation that took this slot's
            // place, then drop the removed one from the TP queue.
            // Order matters — remove first would land RNTP on the
            // wrong track briefly.
            (async () => {
              try {
                const tp = await import("@/services/audioPlayerNative");
                await tp.skipToQueuePos(pos + 1).catch(() => {});
                await tp.removeQueuePos(pos);
              } catch {}
            })();
          } else {
            seekToQueuePos(pos);
          }
        } else {
          queueRef.current = newQueue;
          setCurrentQueue(newQueue);
          stopPlayback();
        }
      } else {
        queueRef.current = newQueue;
        if (pos < currentQueuePos) queuePosRef.current = currentQueuePos - 1;
        setCurrentQueue(newQueue);
        if (IS_NATIVE) {
          import("@/services/audioPlayerNative")
            .then((tp) => tp.removeQueuePos(pos).catch(() => {}))
            .catch(() => {});
        }
      }
    },
    [seekToQueuePos, stopPlayback],
  );

  // Task-468 — remember the last Library‑initiated starting meditation
  // id so we can avoid back-to-back identical starts. In-memory only:
  // intentionally not persisted across app launches because the goal
  // is just to make consecutive presses feel fresh, not to track
  // long-term history. Updated by `pickRandomStartIndex` below; read
  // by every Library‑level play/loop/timed entry point on the next
  // press so the same meditation isn't picked two times in a row when
  // the playable set has 2+ items.
  const lastLibraryStartIdRef = useRef<string | null>(null);

  // Task-468 — pick a random catalogue index from `indices` (positions
  // into MEDITATIONS) and stamp it as the new "last Library start" so
  // subsequent presses know what to avoid. When the playable set has
  // 2+ items the previously‑remembered start id is excluded from the
  // pool, guaranteeing two consecutive presses of the same Library
  // play button never open on the same meditation. With 0 items we
  // return -1 and leave the ref untouched; with exactly 1 item we
  // pick it (and stamp it) since there's no other choice.
  const pickRandomStartIndex = useCallback((indices: number[]): number => {
    if (indices.length === 0) return -1;
    if (indices.length === 1) {
      lastLibraryStartIdRef.current = MEDITATIONS[indices[0]]?.id ?? null;
      return indices[0];
    }
    const lastId = lastLibraryStartIdRef.current;
    const filtered = lastId
      ? indices.filter((i) => MEDITATIONS[i]?.id !== lastId)
      : indices;
    // If the avoid-immediate-repeat filter wiped everything (would
    // only happen if the only available index is the last start) fall
    // back to the full set so we still play something.
    const pool = filtered.length > 0 ? filtered : indices;
    const choice = pool[Math.floor(Math.random() * pool.length)];
    lastLibraryStartIdRef.current = MEDITATIONS[choice]?.id ?? null;
    return choice;
  }, []);

  // Task-468 — rotate `indices` so that `start` sits at position 0
  // and the rest follow in their original order (e.g. [A,B,C,D] with
  // start=C becomes [C,D,A,B]). Used by the non-shuffled Library
  // entry points (Play once, mood Play, user-playlist Play) so the
  // user's catalogue / curated / saved order is preserved from the
  // random starting point onward instead of being fully reshuffled.
  const rotateFromStart = useCallback(
    (indices: number[], start: number): number[] => {
      const idx = indices.indexOf(start);
      if (idx <= 0) return indices.slice();
      return [...indices.slice(idx), ...indices.slice(0, idx)];
    },
    [],
  );

  // Task-468 — initial-play ordering for the looping Library entry
  // points (Loop All, Loop Category, Just X minutes timed). Picks a
  // random starting meditation via `pickRandomStartIndex` (so the
  // first track varies on every press) and shuffles the remaining
  // playable meditations around it. Subsequent loop passes (handled
  // by the wrap-around in runWebQueueFrom and the native
  // PlaybackQueueEnded listener) continue to re-shuffle the entire
  // queue freely as before — see task-345.
  const shuffledFromRandomStart = useCallback(
    (indices: number[]): number[] => {
      if (indices.length <= 1) return indices.slice();
      const start = pickRandomStartIndex(indices);
      if (start < 0) return indices.slice();
      const rest = indices.filter((i) => i !== start);
      return [start, ...shuffleArray(rest)];
    },
    [pickRandomStartIndex],
  );

  // Drop meditations the current user can't actually play (locked
  // premium meditations for non-premium users). Free users now SEE the
  // full catalogue (locked rows are visible in lists), but the queue
  // engine must never enqueue a locked meditation — Loop All
  // Meditations, mood Play/Loop, and user-playlist play all funnel through this
  // helper. The server's generate endpoint enforces the same rule, so
  // this is a defense-in-depth check that also keeps the playback
  // engine from spinning on a track it can never resolve audio for.
  // For premium users this is a no-op since nothing is locked.
  const filterPlayableIndices = useCallback(
    (indices: number[]): number[] =>
      indices.filter((i) => {
        const m = MEDITATIONS[i];
        return m ? !isMeditationLockedForUser(m, user) : false;
      }),
    [user],
  );

  // Task-437 — Library row tap. Builds a queue containing every
  // meditation the current user can play, with `index` pinned to the
  // first slot and the remaining playable meditations following in
  // their normal catalogue (MEDITATIONS) order. Started in queue-loop
  // mode so advancing past the last track wraps to the first one
  // instead of looping just the tapped track in place.
  //
  // Locked premium meditations are excluded for free users via
  // `filterPlayableIndices`. If the tapped index isn't playable
  // (locked / out of range) we bail — the caller (MeditationRow) is
  // already responsible for opening the upgrade prompt before we
  // reach this point.
  //
  // The random-start rule used by the Library's "Just X minutes" /
  // "Loop continuously" / "Play once" buttons (task-468) is
  // intentionally NOT applied here: the tapped meditation IS the
  // explicit user choice for the starting track — see task-437 spec.
  const playMeditationFromLibrary = useCallback(
    (index: number) => {
      const playable = filterPlayableIndices(MEDITATIONS.map((_, i) => i));
      if (playable.length === 0) return;
      if (!playable.includes(index)) return;
      const queue = [index, ...playable.filter((i) => i !== index)];
      // loop=true → queue mode, so wrap-around plays the whole library
      // instead of repeating just the tapped track.
      startQueue(queue, true);
    },
    [startQueue, filterPlayableIndices],
  );

  // Task-468 — "Play once" overflow option. Picks a random starting
  // meditation from the playable catalogue (avoiding the previous
  // Library start so back-to-back presses don't open on the same
  // track) and rotates the rest of the catalogue around it so the
  // session still walks the library in its natural order from that
  // starting point. The chosen-meditation pin (custom voice + chosen
  // meditation) is intentionally no longer applied here — every user,
  // tier, and sign-in state now gets a fresh starting track.
  const playAll = useCallback(() => {
    const indices = filterPlayableIndices(MEDITATIONS.map((_, i) => i));
    if (indices.length === 0) return;
    const start = pickRandomStartIndex(indices);
    if (start < 0) return;
    startQueue(rotateFromStart(indices, start), false);
  }, [startQueue, pickRandomStartIndex, rotateFromStart, filterPlayableIndices]);

  // ─── Task #529 — smart timed-session queue builder ───────────────
  //
  // The smart builder tries to fill a timed budget with meditations
  // whose total *playing* duration lands just under the budget. We
  // estimate per-track duration from a learned cache of observed
  // playback durations, falling back to a coarse text-length heuristic
  // (≈ 80 words / minute + 4s overhead for opening / closing silence).
  // Cache entries are keyed by meditation id and persisted via
  // `AsyncStorage` so estimates improve organically across sessions.
  //
  // Selection rules:
  //   • Random shuffle of the source set, then walk in shuffled order
  //     packing tracks until the next track would push the running
  //     estimate past `budgetMs * 1.10`.
  //   • Avoid back-to-back duplicates by re-shuffling the source if we
  //     need to wrap (i.e. the source set is shorter than what fits in
  //     the budget) and skipping any candidate that matches the most
  //     recently-pushed id.
  //   • Avoid following the previously-completed session's final track
  //     (`lastPlayedId`) at the very start of the new queue when the
  //     source has more than one option.
  //   • Always emit at least one track when the source is non-empty.
  // The final id is recorded in `lastSmartTimedFinalIdRef` so the
  // next session's first track avoids it.
  const learnedDurationsRef = useRef<Map<string, number>>(new Map());
  const lastSmartTimedFinalIdRef = useRef<string | null>(null);
  // Hydrate the learned-duration cache once. Storage key is versioned
  // so a future schema change can ignore older entries.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(STORAGE_KEY_LEARNED_DURATIONS);
        if (cancelled || !raw) return;
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          const next = new Map<string, number>();
          for (const [id, ms] of Object.entries(parsed)) {
            if (typeof ms === "number" && ms > 0 && Number.isFinite(ms)) {
              next.set(id, ms);
            }
          }
          learnedDurationsRef.current = next;
        }
      } catch {
        // Defensive — corrupt cache falls through to empty.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  // Capture observed track durations whenever the player advertises
  // a positive duration. We only persist when the value differs
  // meaningfully from the cached estimate (≥ 500 ms drift) to avoid
  // hammering AsyncStorage during normal playback.
  useEffect(() => {
    if (currentMeditationIndex < 0) return;
    const med = MEDITATIONS[currentMeditationIndex];
    if (!med) return;
    if (!Number.isFinite(playbackDurationMs) || playbackDurationMs <= 0) return;
    const id = med.id;
    const prior = learnedDurationsRef.current.get(id);
    if (prior !== undefined && Math.abs(prior - playbackDurationMs) < 500) {
      return;
    }
    learnedDurationsRef.current.set(id, playbackDurationMs);
    // Also remember this id so the next smart timed queue avoids
    // opening on the same track that just played.
    lastSmartTimedFinalIdRef.current = id;
    const obj: Record<string, number> = {};
    for (const [k, v] of learnedDurationsRef.current.entries()) obj[k] = v;
    AsyncStorage.setItem(
      STORAGE_KEY_LEARNED_DURATIONS,
      JSON.stringify(obj),
    ).catch(() => {});
  }, [currentMeditationIndex, playbackDurationMs]);
  /**
   * Estimate a meditation's playable duration in ms. Reads from the
   * learned cache when present; otherwise approximates from the text
   * body's word count assuming 80 wpm + 4s of opening/closing silence.
   * Falls back to 90 s (≈ a typical short Bible meditation) for empty
   * texts so the planner never picks zero-length entries.
   */
  const estimateMeditationDurationMs = useCallback(
    (m: Meditation | undefined): number => {
      if (!m) return 90_000;
      const cached = learnedDurationsRef.current.get(m.id);
      if (cached && cached > 0) return cached;
      const text = (m.text ?? "").trim();
      if (!text) return 90_000;
      const words = text.split(/\s+/).filter(Boolean).length;
      // 80 wpm = ~750 ms per word; +4s opening/closing silence pad.
      const ms = Math.round((words / 80) * 60_000) + 4_000;
      // Clamp to a sane range so a runaway estimate can't poison the
      // planner. 30 s minimum, 12 min maximum.
      return Math.max(30_000, Math.min(12 * 60_000, ms));
    },
    [],
  );
  /**
   * Build a smart timed queue from a pool of meditation indices. See
   * the section header for the selection rules. Returns the queue in
   * the order it should play.
   */
  const buildSmartTimedQueue = useCallback(
    (
      sourceIndices: number[],
      budgetMs: number,
      lastPlayedId: string | null,
    ): number[] => {
      if (sourceIndices.length === 0 || budgetMs <= 0) return [];
      const cap = budgetMs * 1.1;
      // Defensively dedupe and snapshot to avoid mutating the caller's
      // array.
      const pool = Array.from(new Set(sourceIndices));
      const queue: number[] = [];
      let totalMs = 0;
      let lastPushedId: string | null = lastPlayedId;
      let workingShuffle = shuffleArray(pool);
      // Skip the previously-completed final track at the very start
      // when the source has alternatives — gives variety across runs.
      if (workingShuffle.length > 1 && lastPlayedId) {
        const firstIdx = workingShuffle.findIndex(
          (i) => MEDITATIONS[i]?.id === lastPlayedId,
        );
        if (firstIdx === 0) {
          // Swap with the next candidate so we don't open on the
          // duplicate.
          [workingShuffle[0], workingShuffle[1]] = [
            workingShuffle[1],
            workingShuffle[0],
          ];
        }
      }
      let cursor = 0;
      // Hard ceiling on iterations so a pathological estimate (every
      // track sub-1s) can't loop forever. 4 × pool.length is plenty.
      let iterations = 0;
      const maxIterations = Math.max(8, pool.length * 4);
      while (totalMs < budgetMs && iterations < maxIterations) {
        iterations++;
        if (cursor >= workingShuffle.length) {
          // Wrap: re-shuffle and continue. If pool has only one entry
          // and we'd be repeating the same id, accept the duplicate
          // (better to fill the budget than stall).
          workingShuffle = shuffleArray(pool);
          cursor = 0;
          if (
            workingShuffle.length > 1 &&
            lastPushedId &&
            MEDITATIONS[workingShuffle[0]]?.id === lastPushedId
          ) {
            [workingShuffle[0], workingShuffle[1]] = [
              workingShuffle[1],
              workingShuffle[0],
            ];
          }
        }
        const candidate = workingShuffle[cursor++];
        const candidateId = MEDITATIONS[candidate]?.id;
        if (!candidateId) continue;
        // Avoid back-to-back duplicates when the pool offers options.
        if (candidateId === lastPushedId && pool.length > 1) continue;
        const dur = estimateMeditationDurationMs(MEDITATIONS[candidate]);
        if (queue.length === 0) {
          queue.push(candidate);
          totalMs += dur;
          lastPushedId = candidateId;
          continue;
        }
        if (totalMs + dur > cap) {
          // This candidate would overshoot the soft cap. Stop here so
          // the running session lands just under (or near) the budget
          // — the auto-stop gates handle the actual zero-cross.
          break;
        }
        queue.push(candidate);
        totalMs += dur;
        lastPushedId = candidateId;
      }
      return queue;
    },
    [estimateMeditationDurationMs],
  );

  // Task-468 — "Loop continuously" overflow option. Picks a random
  // starting meditation (avoiding the previous Library start) and
  // shuffles the remaining playable catalogue around it. Each
  // subsequent loop pass continues to fully re-shuffle the queue at
  // wrap-around (see task-345). The chosen-first pin is no longer
  // applied — see task-468.
  const loopAll = useCallback(() => {
    const indices = filterPlayableIndices(MEDITATIONS.map((_, i) => i));
    startQueue(shuffledFromRandomStart(indices), true, true);
  }, [startQueue, shuffledFromRandomStart, filterPlayableIndices]);

  // Task #389 / task-468 / #529 — shuffled "Just X minutes a day"
  // pass over the full catalogue. Now uses the smart-queue builder so
  // the queue length is sized to the budget (no extra material to
  // wrap-shuffle through, no back-to-back duplicates). Arming the
  // budget BEFORE startQueueWithMode is critical so the very first
  // between-track gate sees a valid window.
  const loopAllTimed = useCallback(() => {
    const indices = filterPlayableIndices(MEDITATIONS.map((_, i) => i));
    if (indices.length === 0) return;
    const ms = timedDurationMinRef.current * 60_000;
    armTimedBudget(ms);
    setTimedRemainingMs(ms);
    const queue = buildSmartTimedQueue(
      indices,
      ms,
      lastSmartTimedFinalIdRef.current,
    );
    void startQueueWithMode(queue, "timed", true);
  }, [
    startQueueWithMode,
    filterPlayableIndices,
    armTimedBudget,
    buildSmartTimedQueue,
  ]);

  // task-505 — Today screen's per-category "Start Today's 10 Minutes".
  // Mirrors loopAllTimed but filters to a single category first.
  const loopCategoryTimed = useCallback(
    (category: MeditationCategory) => {
      const indices = filterPlayableIndices(
        MEDITATIONS.map((m, i) => (m.category === category ? i : -1)).filter(
          (i) => i !== -1,
        ),
      );
      if (indices.length === 0) return;
      const ms = timedDurationMinRef.current * 60_000;
      armTimedBudget(ms);
      setTimedRemainingMs(ms);
      const queue = buildSmartTimedQueue(
        indices,
        ms,
        lastSmartTimedFinalIdRef.current,
      );
      void startQueueWithMode(queue, "timed", true);
    },
    [
      startQueueWithMode,
      filterPlayableIndices,
      armTimedBudget,
      buildSmartTimedQueue,
    ],
  );

  // Task #529 — Smart Session Play from a list of meditation ids
  // (built-in playlist mood / user playlist / Favorites). Mirrors
  // loopAllTimed but the source set is the playlist's filtered ids.
  const loopMeditationsByIdsTimed = useCallback(
    (ids: string[]) => {
      const indexLookup = new Map<string, number>();
      MEDITATIONS.forEach((m, i) => indexLookup.set(m.id, i));
      const sourceIndices = filterPlayableIndices(
        ids
          .map((id) => indexLookup.get(id))
          .filter((i): i is number => typeof i === "number"),
      );
      if (sourceIndices.length === 0) return;
      const ms = timedDurationMinRef.current * 60_000;
      armTimedBudget(ms);
      setTimedRemainingMs(ms);
      const queue = buildSmartTimedQueue(
        sourceIndices,
        ms,
        lastSmartTimedFinalIdRef.current,
      );
      void startQueueWithMode(queue, "timed", true);
    },
    [
      startQueueWithMode,
      filterPlayableIndices,
      armTimedBudget,
      buildSmartTimedQueue,
    ],
  );

  // Task #389: per-card "Play X minutes from here" — chosen track
  // pinned to the first slot, smart-builder fills the rest of the
  // budget from the full catalogue. Subsequent loop wraps re-shuffle
  // freely so the chosen track can land anywhere on later passes.
  const startTimedFromHere = useCallback(
    (meditationIndex: number) => {
      const allIndices = filterPlayableIndices(
        MEDITATIONS.map((_, i) => i),
      );
      if (allIndices.length === 0) return;
      // Locked / unknown index → fall back to plain smart timed pass
      // so the user still gets a session.
      const orderedFirst = allIndices.includes(meditationIndex)
        ? meditationIndex
        : null;
      const ms = timedDurationMinRef.current * 60_000;
      armTimedBudget(ms);
      setTimedRemainingMs(ms);
      let queue: number[];
      if (orderedFirst !== null) {
        const rest = allIndices.filter((i) => i !== orderedFirst);
        const firstDuration = estimateMeditationDurationMs(
          MEDITATIONS[orderedFirst],
        );
        const remainingBudget = Math.max(0, ms - firstDuration);
        const tail =
          rest.length > 0 && remainingBudget > 0
            ? buildSmartTimedQueue(
                rest,
                remainingBudget,
                MEDITATIONS[orderedFirst].id,
              )
            : [];
        queue = [orderedFirst, ...tail];
      } else {
        queue = buildSmartTimedQueue(
          allIndices,
          ms,
          lastSmartTimedFinalIdRef.current,
        );
      }
      void startQueueWithMode(queue, "timed", true);
    },
    [
      startQueueWithMode,
      filterPlayableIndices,
      armTimedBudget,
      buildSmartTimedQueue,
      estimateMeditationDurationMs,
    ],
  );

  // Task-468 — mood playlist Play. Picks a random starting meditation
  // from the playable subset of the mood (avoiding the previous
  // Library start) and rotates the rest of the mood around it so
  // the curated mood order is preserved from that point onward. The
  // chosen-first pin (custom voice + chosen-meditation in this mood)
  // is no longer applied — every press feels fresh.
  const playCategory = useCallback(
    (category: MeditationCategory) => {
      const indices = filterPlayableIndices(
        MEDITATIONS.map((m, i) => (m.category === category ? i : -1)).filter(
          (i) => i !== -1,
        ),
      );
      if (indices.length === 0) return;
      const start = pickRandomStartIndex(indices);
      if (start < 0) return;
      startQueue(rotateFromStart(indices, start), false);
    },
    [startQueue, pickRandomStartIndex, rotateFromStart, filterPlayableIndices],
  );

  // Task-468 — mood playlist Loop. Picks a random starting meditation
  // from the playable subset of the mood (avoiding the previous
  // Library start) and shuffles the rest around it. Each subsequent
  // loop pass continues to fully re-shuffle the queue at wrap-around
  // (see task-345). The chosen-first pin is no longer applied.
  const loopCategory = useCallback(
    (category: MeditationCategory) => {
      const indices = filterPlayableIndices(
        MEDITATIONS.map((m, i) => (m.category === category ? i : -1)).filter(
          (i) => i !== -1,
        ),
      );
      startQueue(shuffledFromRandomStart(indices), true, true);
    },
    [startQueue, shuffledFromRandomStart, filterPlayableIndices],
  );

  // Task-468 — user-created playlist Play and Loop. Picks a random
  // starting meditation from the playlist's playable items (avoiding
  // the previous Library start) and rotates the rest in the user's
  // saved order from that starting point: a playlist [A, B, C, D]
  // starting at C plays C, D, A, B. We DO NOT shuffle the rest, even
  // in loop mode, because user-built playlists must always preserve
  // the user's arranged order. We DO drop locked meditations so a
  // free user who saved a playlist containing premium ids silently
  // skips those tracks instead of stalling the engine on audio it
  // can never fetch.
  const playMeditationsByIds = useCallback(
    (ids: string[]) => {
      const indices = filterPlayableIndices(meditationIndicesByIds(ids));
      if (indices.length === 0) return;
      const start = pickRandomStartIndex(indices);
      if (start < 0) return;
      startQueue(rotateFromStart(indices, start), false);
    },
    [startQueue, pickRandomStartIndex, rotateFromStart, filterPlayableIndices],
  );

  const loopMeditationsByIds = useCallback(
    (ids: string[]) => {
      const indices = filterPlayableIndices(meditationIndicesByIds(ids));
      if (indices.length === 0) return;
      const start = pickRandomStartIndex(indices);
      if (start < 0) return;
      startQueue(rotateFromStart(indices, start), true);
    },
    [startQueue, pickRandomStartIndex, rotateFromStart, filterPlayableIndices],
  );

  // Task-442 — tier-transition queue rebuild.
  //
  // When a user signs out, signs in, upgrades to premium, or downgrades,
  // the rules for which meditations are playable change instantly. An
  // active queue built under the old rules must not keep playing tracks
  // the user can no longer access (the most consequential case is a
  // mid-loop downgrade from premium to free — without this guard the
  // engine would happily continue cycling through the ~60-meditation
  // catalogue).
  //
  // Approach:
  //   • If the current track has just become locked → stop playback.
  //     The user re-taps Play to start a tier-correct queue.
  //   • If the current track is still allowed but the queue contains
  //     locked tracks → drop them from the React queue. On native, also
  //     drop them from the RNTP queue so lock-screen Skip-Next can
  //     never advance onto a freshly-locked track.
  //   • Upgrades (free → premium) only widen the playable set so the
  //     existing queue stays valid as a subset; the next user-initiated
  //     Play action picks up the full library via filterPlayableIndices.
  useEffect(() => {
    const queue = queueRef.current;
    if (queue.length === 0) return;
    const filtered = queue.filter((i) => {
      const m = MEDITATIONS[i];
      return m ? !isMeditationLockedForUser(m, user) : false;
    });
    if (filtered.length === queue.length) return; // upgrade or no-op
    const currentIdx = currentIndexRef.current;
    const currentLocked =
      currentIdx >= 0 && !filtered.includes(currentIdx);
    if (filtered.length === 0 || currentLocked) {
      stopPlayback();
      return;
    }
    const newPos = filtered.indexOf(currentIdx);
    queueRef.current = filtered;
    queuePosRef.current = newPos;
    setCurrentQueue(filtered);
    if (IS_NATIVE) {
      // Walk the original queue and drop each locked entry from RNTP
      // by its OLD queue position. We do this in reverse order so each
      // removal doesn't shift the indices we still have to remove.
      const lockedPositions: number[] = [];
      for (let i = 0; i < queue.length; i++) {
        const m = MEDITATIONS[queue[i]];
        if (m && isMeditationLockedForUser(m, user)) {
          lockedPositions.push(i);
        }
      }
      lockedPositions.sort((a, b) => b - a);
      void (async () => {
        try {
          const tp = await import("@/services/audioPlayerNative");
          for (const pos of lockedPositions) {
            await tp.removeQueuePos(pos).catch(() => {});
          }
        } catch (err) {
          console.warn("[Audio] tier-rebuild native prune failed:", err);
        }
      })();
    }
  }, [user, stopPlayback]);

  // ─── Derived values ───────────────────────────────────────────────────────

  const currentTrack = useMemo<Meditation | null>(() => {
    if (currentMeditationIndex < 0) return null;
    return MEDITATIONS[currentMeditationIndex] ?? null;
  }, [currentMeditationIndex]);

  // Read-along word timings resolver (Task #537). Whenever the active
  // track changes — including switches between custom and bundled
  // narrators driven by the same effect that picks the audio URI in
  // `resolveMeditationUri` — we kick off a best-effort async fetch for
  // the matching `.timings.json`. The resolver mirrors the audio
  // resolution order: in-memory → disk cache → bundled JSON sibling
  // → network endpoint. Cancellation via the local `cancelled` flag
  // makes sure a stale fetch from the previous track never overwrites
  // the timings of the current one.
  useEffect(() => {
    let cancelled = false;
    setCurrentTrackTimings(null);
    if (!currentTrack) return;
    const meditation = currentTrack;
    const dv = defaultVoiceRef.current;
    const pref = voicePreferenceRef.current;
    const wantsBundled = pref === "female" || pref === "male";
    const bundledVoice: DefaultVoice = wantsBundled ? pref : dv;
    const allowCustomFor =
      !wantsBundled &&
      !!customVoiceIdRef.current &&
      (chosenMeditationIdRef.current === meditation.id ||
        isOwnerRef.current ||
        isPremiumRef.current);
    const playableVoiceId = allowCustomFor
      ? availableCustomIdsRef.current.get(meditation.id) ?? null
      : null;
    const token = tokenRef.current;
    void (async () => {
      try {
        const timings = playableVoiceId
          ? await getCustomVoiceTimings(
              meditation.id,
              playableVoiceId,
              meditation.textVersion,
              token,
            )
          : await getDefaultVoiceTimings(
              meditation.id,
              bundledVoice,
              meditation.textVersion,
              token,
            );
        if (!cancelled) setCurrentTrackTimings(timings);
      } catch (err) {
        if (!cancelled) setCurrentTrackTimings(null);
        console.warn("[Audio] timings resolve failed:", err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [currentTrack]);

  const nextTrack = useMemo<Meditation | null>(() => {
    if (currentQueue.length === 0 || currentMeditationIndex < 0) return null;
    const pos = currentQueue.indexOf(currentMeditationIndex);
    const nextPos = pos + 1;
    if (nextPos < currentQueue.length) {
      return MEDITATIONS[currentQueue[nextPos]] ?? null;
    }
    if (
      (loopMode === "queue" || loopMode === "timed") &&
      currentQueue.length > 1
    ) {
      return MEDITATIONS[currentQueue[0]] ?? null;
    }
    return null;
  }, [currentQueue, currentMeditationIndex, loopMode]);

  return (
    <MeditationContext.Provider
      value={{
        meditations: MEDITATIONS,
        defaultVoice,
        currentMeditationIndex,
        currentTrack,
        nextTrack,
        isPlaying,
        isPaused,
        loopMode,
        setLoopMode,
        isPreparing,
        preparingTitle,
        playbackPositionMs,
        playbackDurationMs,
        currentTrackTimings,
        currentQueue,
        startQueue,
        stopPlayback,
        pause,
        resume,
        playMeditation,
        loopMeditation,
        playMeditationFromLibrary,
        addToQueue,
        clearQueue,
        removeFromQueue,
        playAll,
        loopAll,
        playCategory,
        loopCategory,
        playMeditationsByIds,
        loopMeditationsByIds,
        timedDurationMin,
        setTimedDurationMin,
        timedRemainingMs,
        loopAllTimed,
        loopCategoryTimed,
        startTimedFromHere,
        loopMeditationsByIdsTimed,
        toggleLoopMode,
        nextTrack_action,
        previousTrack,
        generateCustomAudioForChosen,
        voiceForMeditation,
        playbackError,
        playbackNotice,
        bulkGenStatus,
        startBulkGenerate,
        cancelBulkGenerate,
        retryFailedBulkGenerate,
        voiceLibraryStatus,
        refreshVoiceLibrary,
        customAudioSyncing,
        meditationsNeedingUpdate,
        refreshNeedsUpdate,
        updateStaleMeditations,
        refreshMeditations: performMeditationSync,
      }}
    >
      <View style={styles.flex}>
        {children}
        {playbackError ? (
          <Animated.View style={[styles.toast, { opacity: toastOpacity }]}>
            <Text style={styles.toastText}>{playbackError}</Text>
          </Animated.View>
        ) : null}
        {/* Task #476 — calm "preparing your meditation…" notice. Renders
            in the same slot as the failure toast (mutually exclusive in
            practice — a per-track skip emits the notice; an all-failed
            queue emits the error) and uses the same warm calm palette so
            neither reads as a hard error. */}
        {playbackNotice ? (
          <Animated.View
            style={[
              styles.toast,
              styles.toastNotice,
              { opacity: noticeOpacity },
            ]}
            accessibilityLiveRegion="polite"
          >
            <Text style={styles.toastText}>{playbackNotice}</Text>
          </Animated.View>
        ) : null}
        {sessionEndedTick > 0 ? (
          <Animated.View
            style={[
              styles.sessionEndedOverlay,
              { opacity: sessionEndedOpacity },
            ]}
          >
            <Pressable
              style={styles.sessionEndedScrim}
              onPress={dismissSessionEnded}
              accessibilityRole="button"
              accessibilityLabel="Dismiss session complete"
            >
              <Animated.View
                style={[
                  styles.sessionEndedCard,
                  { transform: [{ scale: sessionEndedScale }] },
                ]}
              >
                <View style={styles.sessionEndedGlowWrap}>
                  <Animated.View
                    style={[
                      styles.sessionEndedGlowOuter,
                      {
                        opacity: sessionEndedGlowPulse.interpolate({
                          inputRange: [0, 1],
                          outputRange: [0.45, 0.85],
                        }),
                        transform: [
                          {
                            scale: sessionEndedGlowPulse.interpolate({
                              inputRange: [0, 1],
                              outputRange: [1, 1.08],
                            }),
                          },
                        ],
                      },
                    ]}
                  />
                  <Animated.View
                    style={[
                      styles.sessionEndedGlowMid,
                      {
                        opacity: sessionEndedGlowPulse.interpolate({
                          inputRange: [0, 1],
                          outputRange: [0.65, 1],
                        }),
                        transform: [
                          {
                            scale: sessionEndedGlowPulse.interpolate({
                              inputRange: [0, 1],
                              outputRange: [1, 1.05],
                            }),
                          },
                        ],
                      },
                    ]}
                  />
                  <View style={styles.sessionEndedGlowCore} />
                </View>
                <Text style={styles.sessionEndedTitle}>Session complete</Text>
                <Text style={styles.sessionEndedSubtitle}>
                  Rest in His peace.{"\n"}See you tomorrow.
                </Text>
                <Text style={styles.sessionEndedAmen}>Amen.</Text>
              </Animated.View>
            </Pressable>
          </Animated.View>
        ) : null}
      </View>
    </MeditationContext.Provider>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  // Task #476 — both the failure toast and the calm "preparing…"
  // notice render through this container. The previous red border
  // ("rgba(220, 80, 60, 0.6)") read as a hard error even when the
  // underlying cause was just "audio isn't ready yet"; the new warm
  // gold/cream border keeps the surface calm and on-palette while
  // still being visible on the dark backdrop. Genuine failures stay
  // distinguishable through wording, not color.
  toast: {
    position: "absolute",
    bottom: 110,
    left: 16,
    right: 16,
    backgroundColor: "rgba(30, 20, 10, 0.92)",
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderWidth: 1,
    borderColor: "rgba(212, 175, 110, 0.45)",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 8,
  },
  // Notice variant — slightly softer border so the preparing notice
  // sits a touch lower visually than a true failure even though both
  // share the warm palette. Kept subtle on purpose; the distinction is
  // primarily wording.
  toastNotice: {
    borderColor: "rgba(232, 198, 130, 0.35)",
  },
  toastText: {
    color: "#f5e9d0",
    fontSize: 14,
    lineHeight: 20,
    textAlign: "center",
  },
  // Task #470 — full-screen celebration overlay. The scrim softly
  // dims the app behind it so the moment reads as a "moment" rather
  // than a banner. The card is centered with a glowing halo built
  // from layered translucent circles; the pulse is driven by the
  // shared glow Animated.Value (see effect above). Palette stays in
  // the warm cream / muted gold family already used elsewhere.
  sessionEndedOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 1000,
  },
  sessionEndedScrim: {
    flex: 1,
    backgroundColor: "rgba(20, 14, 8, 0.78)",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 32,
  },
  sessionEndedCard: {
    alignItems: "center",
    justifyContent: "center",
    maxWidth: 420,
  },
  sessionEndedGlowWrap: {
    width: 200,
    height: 200,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 36,
  },
  sessionEndedGlowOuter: {
    position: "absolute",
    width: 200,
    height: 200,
    borderRadius: 100,
    backgroundColor: "rgba(212, 175, 110, 0.22)",
  },
  sessionEndedGlowMid: {
    position: "absolute",
    width: 130,
    height: 130,
    borderRadius: 65,
    backgroundColor: "rgba(232, 198, 130, 0.32)",
  },
  sessionEndedGlowCore: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: "rgba(245, 228, 188, 0.96)",
    shadowColor: "#f5e4bc",
    shadowOpacity: 0.9,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 0 },
    elevation: 12,
  },
  sessionEndedTitle: {
    color: "#f5e9d0",
    fontSize: 26,
    fontWeight: "500",
    letterSpacing: 0.6,
    textAlign: "center",
    marginBottom: 16,
  },
  sessionEndedSubtitle: {
    color: "rgba(245, 233, 208, 0.82)",
    fontSize: 16,
    lineHeight: 24,
    textAlign: "center",
    fontStyle: "italic",
    marginBottom: 22,
  },
  sessionEndedAmen: {
    color: "rgba(212, 175, 110, 0.9)",
    fontSize: 14,
    letterSpacing: 3,
    textAlign: "center",
    textTransform: "uppercase",
    fontWeight: "600",
  },
});

export function useMeditation() {
  const ctx = useContext(MeditationContext);
  if (!ctx) throw new Error("useMeditation must be used inside MeditationProvider");
  return ctx;
}
