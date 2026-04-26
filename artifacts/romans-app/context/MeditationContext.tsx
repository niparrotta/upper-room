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
  Platform,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { useAuth } from "@/context/AuthContext";
import { useOnboarding } from "@/context/OnboardingContext";
import { isPremiumUser, isUnlimitedEmail } from "@/services/access";
import { isApiHttpError } from "@/services/api";
import { isMeditationLockedForUser } from "@/services/meditationAccess";
import {
  audioCacheKey,
  countAvailableCustomAudio,
  downloadAndSaveCustomAudio,
  generateAndSaveCustomAudio,
  getCustomVoiceUri,
  getDefaultVoiceUri,
  listServerAudioForVoice,
  meditationVersion,
  purgeOldCustomAudio,
  rehydrateUserAudioFromServerWithRetry,
  _memCache,
} from "@/services/audioGenerationService";
import {
  preloadBundledAudio,
  type DefaultVoice,
  type VoicePreference,
} from "@/services/bundledAudio";

// ─── Types ─────────────────────────────────────────────────────────────────

export type MeditationCategory = "Peace" | "Anxiety" | "Grief" | "Confidence";
export type LoopMode = "off" | "one" | "queue";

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

  currentQueue: number[];

  startQueue: (indices: number[], loop: boolean) => void;
  stopPlayback: () => void;
  pause: () => void;
  resume: () => void;
  playMeditation: (index: number) => void;
  loopMeditation: (index: number) => void;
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
  startBulkGenerate: () => void;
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
  | { ok: true; downloaded: number; skipped?: boolean }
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
    id: "peace",
    title: "Peace Guards My Mind",
    scripture: "Psalm 46:10",
    text: "I am still because I know God is with me. I am anxious for nothing. My Father provides everything I need. I lack nothing. And my heart rests in peace. I am still. I know God is with me.",
    category: "Peace",
    isFree: true,
    isPremium: false,
    isActive: true,
  }),
  buildMeditation({
    id: "perfect-love",
    title: "Perfect Love Casts Out Fear",
    scripture: "1 John 4:18",
    text: "There is no fear in perfect love. because perfect love casts out all my fear. and I live fearless because I am in perfect love. free from torment and fear. There is no fear in perfect love because perfect love casts out all my fear.",
    category: "Anxiety",
    isFree: true,
    isPremium: false,
    isActive: true,
  }),
  buildMeditation({
    id: "yesterday",
    title: "Yesterday Is Gone",
    scripture: "2 Peter 3:8",
    text: "One day with the Lord is as a thousand years. and a thousand years are as one day. so yesterday is gone. I forgive and forget. and I walk forward in peace. Yesterday is gone and I forgive and forget.",
    category: "Grief",
    isFree: true,
    isPremium: false,
    isActive: true,
  }),
  buildMeditation({
    id: "strength",
    title: "Strength in Christ",
    scripture: "Philippians 4:13",
    text: "I have strength in Christ. because Jesus has suffered through every tribulation for me. conquered the darkness for me. and strengthens me from within. so I do not break. I do not quit. I have strength in Christ.",
    category: "Confidence",
    isFree: true,
    isPremium: false,
    isActive: true,
  }),
  // ─── Premium library (paid) ────────────────────────────────────────────
  buildMeditation({
    id: "love-god-first",
    title: "Love God First",
    scripture: "Mark 12:30–31",
    text: "I love the Lord my God with all my heart. With all my understanding. With all my soul. With all my strength. From that love, I love my neighbor as myself.",
    category: "Confidence",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "gods-love-in-me",
    title: "God's Love in Me",
    scripture: "1 John 4:7",
    text: "God and I love all people. We accept everyone as they are. We have compassion for all. We do not judge anyone. God's love flows through me to all people.",
    category: "Peace",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "love-my-enemies",
    title: "Love My Enemies",
    scripture: "Matthew 5:44",
    text: "God and I love my enemies. I bless those who curse me. I do good to those who hate me. I pray for those who use me and persecute me.",
    category: "Grief",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "the-golden-rule",
    title: "The Golden Rule",
    scripture: "Matthew 7:12",
    text: "I treat others the way I want to be treated. I choose kindness. I choose respect. I choose brotherly love. I give what I would want to receive. I serve with humility. I do not seek status.",
    category: "Peace",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-forgive-everyone",
    title: "I Forgive Everyone",
    scripture: "Matthew 6:14–15",
    text: "I forgive all. I forgive everyone for everything. I release every offense. My heart becomes light and free. Compassion fills me completely. I forgive all. I let it go.",
    category: "Grief",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-am-slow-to-anger",
    title: "I Am Slow to Anger",
    scripture: "Proverbs 15:18",
    text: "I am slow to anger. I do not stir up strife. I choose peace. I respond with wisdom. Calmness guides my reactions. I am slow to anger. Peace leads me.",
    category: "Anxiety",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "love-is-of-god",
    title: "Love Is of God",
    scripture: "1 John 4:7",
    text: "God and I love all people because love is of God. Everyone who loves is born of God and knows God. Love flows naturally through me to all people.",
    category: "Peace",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-have-the-fruit-of-the-spirit",
    title: "I Have the Fruit of the Spirit",
    scripture: "Galatians 5:22–23",
    text: "The fruit of the Spirit lives in me. Love. Joy. Peace. Gentleness. Goodness. Faith. Humility. Self control. It shapes who I am from the inside out. The fruit of the Spirit lives in me.",
    category: "Confidence",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "delight-in-his-word",
    title: "Delight in His Word",
    scripture: "Psalm 1",
    text: "I delight in His Word. I am strong, like a tree planted by the river. I am full of His strength. I do not wither. Everything I do with Him succeeds.",
    category: "Confidence",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-am-humble",
    title: "I Am Humble",
    scripture: "1 Peter 5:7",
    text: "I humble myself before God. I give Him all my anxieties and fears. He lifts me up. He loves me.",
    category: "Anxiety",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "god-gives-me-strength-and-peace",
    title: "God Gives Me Strength and Peace",
    scripture: "Psalm 29:11",
    text: "God gives me strength. God gives me peace. I do not worry. I am safe with Him.",
    category: "Peace",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "jesus-is-my-helper",
    title: "Jesus Is My Helper",
    scripture: "Hebrews 13:6",
    text: "I am confident. Jesus is my helper. I will not be afraid. What can anyone do to me?",
    category: "Confidence",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "jesus-forgives-me",
    title: "Jesus Forgives Me",
    scripture: "Hebrews 4:15",
    text: "Jesus understands me. He knows my experience. He loves me. I confidently come to God. Through Jesus, I receive grace.",
    category: "Grief",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "my-fortress",
    title: "My Fortress",
    scripture: "Proverbs 14:26",
    text: "I worship God. He is my secure fortress. He is my refuge. He protects my family. He protects me always.",
    category: "Confidence",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "gods-gift-to-me",
    title: "God's Gift to Me",
    scripture: "2 Timothy 1:7",
    text: "God has given me His Spirit. I do not fear. I have power. I have courage. His Spirit lives in me.",
    category: "Confidence",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-follow-christ",
    title: "I Follow Christ",
    scripture: "Matthew 11:28",
    text: "I follow Christ. He gives me rest. I learn from Him. He is gentle. He is humble in heart. He gives my soul rest. He makes my path light.",
    category: "Peace",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-do-not-give-up",
    title: "I Do Not Give Up",
    scripture: "Galatians 6:9",
    text: "I do good to all. Even when I feel like giving up. I know Christ is with me. I will reap the harvest.",
    category: "Confidence",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "seek-first-the-kingdom",
    title: "Seek First the Kingdom",
    scripture: "Matthew 6:33",
    text: "I seek the kingdom of God and His righteousness. He gives me direction. He answers my questions. He calms my worries.",
    category: "Anxiety",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "poor-and-rich",
    title: "Poor and Rich",
    scripture: "Proverbs 15:17",
    text: "I am surrounded by love. It is better to have little and be full of love than to be rich and full of hate.",
    category: "Peace",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-live-in-harmony",
    title: "I Live in Harmony",
    scripture: "1 Peter 3:8",
    text: "I live in harmony. I am sympathetic. I am compassionate. I am humble. I repay evil with blessing. I am called to bless all people. I am called to inherit a blessing.",
    category: "Peace",
    isFree: false,
    isPremium: true,
    isActive: true,
  }),
  buildMeditation({
    id: "i-answer-gently",
    title: "I Answer Gently",
    scripture: "Proverbs 15:18",
    text: "I answer gently. I do not respond harshly. I am kind to everyone. I do not stir up anger. I bring peace.",
    category: "Anxiety",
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

/**
 * Display labels for each mood category. The underlying type still uses
 * the original keys ("Grief", "Confidence") so saved data, audio cache
 * keys, and mood-to-meditation mappings keep working — only what we
 * SHOW the user changed.
 *   Grief      → "Healing"
 *   Confidence → "Identity"
 */
export const CATEGORY_LABEL: Record<MeditationCategory, string> = {
  Peace: "Peace",
  Anxiety: "Anxiety",
  Grief: "Healing",
  Confidence: "Identity",
};

export const CATEGORY_META: Record<
  MeditationCategory,
  { subtitle: string; description: string }
> = {
  Peace: {
    subtitle: "Find stillness and rest",
    description: "Quiet your mind and remember God is with you.",
  },
  Anxiety: {
    subtitle: "Release worry, receive peace",
    description: "Trade fear for the perfect love that casts it out.",
  },
  Grief: {
    subtitle: "Heal and let go",
    description: "Forgive yesterday and walk forward in peace.",
  },
  Confidence: {
    subtitle: "Walk in strength and wisdom",
    description: "Stand strong in who Christ has made you to be.",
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

const BETWEEN_TRACK_PAUSE_MS = 4000;

// How early (relative to a track's known end) we kick off the silent
// pad. The pad is silent so a brief overlap with the track's tail
// produces no audible artifact; the point is to make the audio
// session continuously active across the track→pad boundary so iOS
// doesn't suspend the JS thread on the lock screen — see task-293.
const TRACK_END_OVERLAP_MS = 300;

// Bundled silent MP3 used as inter-track padding on native. Playing this
// during the gap keeps the audio session active so iOS doesn't suspend the
// JS thread while the screen is locked — see `sleepGuarded` below.
const SILENT_PAD_MODULE = require("@/assets/audio/silence_4s.mp3");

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
  const [playbackPositionMs, setPlaybackPositionMs] = useState(0);
  const [playbackDurationMs, setPlaybackDurationMs] = useState(0);

  const errorClearTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pauseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastOpacity = useRef(new Animated.Value(0)).current;

  const audioRef = useRef<any>(null);
  // Pre-loaded silent MP3 used to keep the iOS audio session active across
  // every queue handoff (track→pad and pad→next-track). Loaded once at
  // provider mount with `isLooping: true` so the audio engine drives the
  // gap end-to-end and we never have to do a `createAsync` while audio
  // is silent on the lock screen — see task-293.
  const silentPadRef = useRef<any>(null);
  const padPlayingRef = useRef(false);
  const stoppedRef = useRef(false);
  const currentIndexRef = useRef(-1);
  const queueRef = useRef<number[]>([]);
  const queuePosRef = useRef(-1);
  const loopModeRef = useRef<LoopMode>("off");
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
    tokenRef.current = token ?? null;
  }, [token]);

  // Pre-warm the bundled MP3 cache so first-tap playback is instant.
  useEffect(() => {
    preloadBundledAudio().catch(() => {});
  }, []);

  // Configure the audio session ONCE at startup so the OS knows we want
  // background-capable playback before the first track loads. Setting it
  // here (instead of inside `playAudioUrl`) means the session category is
  // already correct when the user locks the phone mid-track. The
  // interruption modes ensure other apps don't permanently steal the
  // session when, e.g., a phone call ends — we resume playback cleanly.
  useEffect(() => {
    if (Platform.OS === "web") return;
    let cancelled = false;
    (async () => {
      try {
        const { Audio, InterruptionModeIOS, InterruptionModeAndroid } =
          await import("expo-av");
        if (cancelled) return;
        await Audio.setAudioModeAsync({
          allowsRecordingIOS: false,
          playsInSilentModeIOS: true,
          staysActiveInBackground: true,
          shouldDuckAndroid: false,
          interruptionModeIOS: InterruptionModeIOS.DoNotMix,
          interruptionModeAndroid: InterruptionModeAndroid.DoNotMix,
          playThroughEarpieceAndroid: false,
        });
      } catch (err) {
        console.warn("[Audio] background session init failed:", err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Pre-load the bundled silent MP3 once at provider mount and keep the
  // `Audio.Sound` instance alive for the lifetime of the provider. We
  // re-use this single loaded sound for every inter-track gap via
  // `setPositionAsync(0)` + `playAsync()`, which removes the
  // `createAsync` delay that previously dominated the track→pad gap and
  // gave iOS a window to suspend the JS thread on the lock screen — see
  // task-293. `isLooping: true` lets the audio engine keep the pad
  // running across the entire gap (including the next-track createAsync)
  // without any JS intervention, so the audio session never goes silent.
  useEffect(() => {
    if (Platform.OS === "web") return;
    let cancelled = false;
    (async () => {
      try {
        const { Audio } = await import("expo-av");
        const { sound } = await Audio.Sound.createAsync(
          SILENT_PAD_MODULE,
          { shouldPlay: false, isLooping: true, volume: 1.0 },
        );
        if (cancelled) {
          sound.unloadAsync().catch(() => {});
          return;
        }
        silentPadRef.current = sound;
      } catch (err) {
        console.warn("[Audio] silent pad preload failed:", err);
      }
    })();
    return () => {
      cancelled = true;
      const pad = silentPadRef.current;
      silentPadRef.current = null;
      padPlayingRef.current = false;
      if (pad?.unloadAsync) pad.unloadAsync().catch(() => {});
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
  //     voices we still have on disk (different account / re-recorded voice)
  //     and warm the in-memory cache for the chosen meditation. If the file
  //     is missing locally (fresh install / cleared cache), regenerate it
  //     in the background so the user voice is restored on sign-in.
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
    const chosenId = user?.chosenMeditationId ?? null;
    if (!userId || !token) return;
    if (rehydratedUsersRef.current.has(userId)) return;
    // Mark BEFORE awaiting so a fast re-render (e.g. /me refresh that
    // returns a new user object reference) cannot double-fire it.
    rehydratedUsersRef.current.add(userId);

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
      // user lands on Profile and sees "0 of 25" until they trigger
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
      if (cancelled || !chosenId) return;

      // 2) Last-resort: if the chosen meditation still isn't on disk
      //    after the server pull (e.g. the user recorded their voice
      //    but never generated this one, or the cloud row was lost
      //    pre-task-236 and we are about to self-heal), regenerate it.
      //    This is the only path here that may incur an ElevenLabs
      //    charge; the server's lock exception covers a re-render of
      //    the user's already-chosen meditation without burning their
      //    free credit again.
      const meditation = MEDITATIONS.find((m) => m.id === chosenId);
      if (!meditation) return;
      const existing = await getCustomVoiceUri(
        meditation.id,
        customVoiceId,
        meditation.textVersion,
      ).catch(() => null);
      if (existing || cancelled) return;
      generateAndSaveCustomAudio(
        meditation.id,
        customVoiceId,
        meditation.textVersion,
        token,
      ).catch((err) => {
        console.warn("[Audio] background re-hydrate failed:", err);
      });
    })();

    return () => {
      cancelled = true;
    };
  }, [user?.id, user?.customVoiceId, user?.chosenMeditationId, token, rehydrateRetryTick]);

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
        // the chosen meditation. Cheap heuristic: just clear the
        // dedupe entry; the effect's own logic decides whether work
        // is actually needed.
        rehydratedUsersRef.current.delete(id);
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

  // Reset progress whenever the active track changes.
  useEffect(() => {
    setPlaybackPositionMs(0);
    setPlaybackDurationMs(0);
  }, [currentMeditationIndex]);

  // Read-only progress observer. Polls the existing audio object so the
  // Now Playing card can show a progress bar without changing any of the
  // playback / queue logic above.
  useEffect(() => {
    if (!isPlaying) return;
    let cancelled = false;
    const interval = setInterval(async () => {
      if (cancelled) return;
      const audio = audioRef.current;
      if (!audio) return;
      try {
        if (Platform.OS === "web") {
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
        } else if (audio.getStatusAsync) {
          const status = await audio.getStatusAsync();
          if (cancelled) return;
          if (status?.isLoaded) {
            if (typeof status.positionMillis === "number") {
              setPlaybackPositionMs(status.positionMillis);
            }
            if (
              typeof status.durationMillis === "number" &&
              status.durationMillis > 0
            ) {
              setPlaybackDurationMs(status.durationMillis);
            }
          }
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

  const setLoopMode = useCallback((m: LoopMode) => {
    setLoopModeState(m);
  }, []);

  const toggleLoopMode = useCallback(() => {
    setLoopModeState((prev) => {
      const next: LoopMode =
        prev === "off" ? "one" : prev === "one" ? "queue" : "off";
      return next;
    });
  }, []);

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
      if (availableCustomIdsRef.current.has(meditationId)) return "custom";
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
        const playableVoiceId =
          availableCustomIdsRef.current.get(meditation.id) ?? null;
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
        const expectedCustom =
          !!customVoiceId &&
          (chosenMeditationIdRef.current === meditation.id ||
            isOwnerRef.current ||
            cloudCustomMeditationIdsRef.current.has(meditation.id));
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

  const runBulkGenerate = useCallback(
    async (idsToGenerate: string[]) => {
      // Synchronous mutex — set the flag *before* awaiting anything so a
      // double-tap during the cache scan cannot launch a second run.
      // Cleared in `finally` no matter what so we never wedge in "running".
      if (bulkRunningRef.current) return;
      bulkRunningRef.current = true;
      bulkCancelRef.current = false;
      bulkStopReasonRef.current = null;

      // Snapshot identity at run start so the loop can detect mid-run
      // changes (sign-out, voice re-record, account switch) and abort
      // cleanly instead of writing audio under the wrong cache key or
      // hammering the API with a stale token.
      const startToken = token;
      const startVoiceId = customVoiceIdRef.current;
      const startUserId = user?.id ?? null;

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
              await generateAndSaveCustomAudio(
                meditation.id,
                startVoiceId,
                meditation.textVersion,
                startToken,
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
            //           instead of grinding through 25 identical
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
        // of pretending 25 things were attempted.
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

  const startBulkGenerate = useCallback(() => {
    // Entitlement guard mirrors the server: only premium / unlimited
    // users may generate beyond their one free meditation. Free users
    // who managed to call this anyway just no-op with a clear toast.
    if (!user || !user.customVoiceId) {
      showPlaybackError("Record your voice first.");
      return;
    }
    if (!isPremiumUser(user)) {
      showPlaybackError("Premium required to generate every meditation.");
      return;
    }
    if (bulkRunningRef.current) return;
    void runBulkGenerate(MEDITATIONS.map((m) => m.id));
  }, [user, runBulkGenerate, showPlaybackError]);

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
    void runBulkGenerate(bulkGenStatus.failedIds);
  }, [bulkGenStatus, runBulkGenerate]);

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

  const recomputeVoiceLibraryAvailability =
    useCallback(async (): Promise<void> => {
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
        return;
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
      } catch (err) {
        console.warn("[Audio] availability scan failed:", err);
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
        return { ok: true, downloaded: 0, skipped: true };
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
        await recomputeVoiceLibraryAvailability();
        setVoiceLibraryStatus((prev) => ({
          ...prev,
          isRefreshing: false,
          lastRefreshError: null,
        }));
        return { ok: true, downloaded: summary.downloaded };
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
        const uri = await generateAndSaveCustomAudio(
          meditation.id,
          customVoiceId,
          meditation.textVersion,
          token,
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

  // Native-only: start the pre-loaded silent pad from position 0.
  // Idempotent — concurrent / repeated calls while the pad is already
  // playing are no-ops. Returns true if the pad is (or was already)
  // playing afterwards. The pad is created with `isLooping: true` so
  // the audio engine keeps it running across the entire inter-track
  // gap (including the next track's createAsync) without any JS
  // intervention — that's what keeps the audio session active end-to-
  // end and stops iOS from suspending us on the lock screen.
  const startSilentPad = useCallback(async (): Promise<boolean> => {
    if (Platform.OS === "web") return false;
    const pad = silentPadRef.current;
    if (!pad) return false;
    if (padPlayingRef.current) return true;
    try {
      // Best-effort rewind; some platforms may reject before play, so
      // we don't fail the whole start if this throws.
      await pad.setPositionAsync(0).catch(() => {});
      await pad.playAsync();
      padPlayingRef.current = true;
      return true;
    } catch (err) {
      console.warn("[Audio] silent pad start failed:", err);
      return false;
    }
  }, []);

  // Native-only: pause the silent pad. We pause (not unload) so the
  // very next handoff can re-use the same loaded instance without a
  // createAsync delay.
  const stopSilentPad = useCallback(async (): Promise<void> => {
    if (Platform.OS === "web") return;
    const pad = silentPadRef.current;
    if (!pad || !padPlayingRef.current) return;
    padPlayingRef.current = false;
    try {
      await pad.pauseAsync();
    } catch {}
  }, []);

  // Native-only: attach a finish detector to an already-loaded sound and
  // arm a duration-based safety net so the queue still advances if iOS
  // delays or drops `didJustFinish` while the JS thread is suspended in
  // the background. The caller is responsible for actually starting
  // playback (via createAsync's `shouldPlay: true`, `playAsync`, or
  // `replayAsync`); this helper purely watches for completion.
  //
  // The safety timer is **playback-time aware**: when status reports
  // `isPlaying: false` (the user paused) we clear the timer so it can
  // never advance through a paused track. When playback resumes we
  // re-arm using the latest reported position so the deadline stays
  // anchored to actual playback time, not wall-clock time.
  //
  // The optional `onApproachingEnd` callback fires once, scheduled
  // `TRACK_END_OVERLAP_MS` before the track's reported end (computed
  // from the audio engine's reported position so pause/resume re-arm
  // correctly — never from a wall-clock timer set at track start). It
  // is the queue engine's hook to start the silent pad early so the
  // audio session stays active across the track→pad boundary.
  const awaitSoundFinish = useCallback(
    (
      sound: any,
      knownDurationMs?: number,
      onApproachingEnd?: () => void,
    ): Promise<void> => {
      return new Promise((resolve) => {
        let settled = false;
        let safetyTimer: ReturnType<typeof setTimeout> | null = null;
        let approachingTimer: ReturnType<typeof setTimeout> | null = null;
        let approachingFired = false;
        let lastDurationMs: number | undefined =
          typeof knownDurationMs === "number" && knownDurationMs > 0
            ? knownDurationMs
            : undefined;
        const clearSafety = () => {
          if (safetyTimer) {
            clearTimeout(safetyTimer);
            safetyTimer = null;
          }
        };
        const clearApproaching = () => {
          if (approachingTimer) {
            clearTimeout(approachingTimer);
            approachingTimer = null;
          }
        };
        const fireApproaching = () => {
          if (approachingFired) return;
          approachingFired = true;
          clearApproaching();
          if (onApproachingEnd) {
            try {
              onApproachingEnd();
            } catch {}
          }
        };
        const finish = () => {
          if (settled) return;
          settled = true;
          clearSafety();
          clearApproaching();
          // Safety: if the track ended faster than the schedule could
          // fire (very short track, missed status update), still kick
          // off the approaching-end hook so the pad has a chance to
          // start. This is best-effort — at this point the audio
          // session has already gone silent so iOS may have suspended
          // us, but on platforms where it didn't this still keeps the
          // queue advancing.
          if (!approachingFired && onApproachingEnd) {
            approachingFired = true;
            try {
              onApproachingEnd();
            } catch {}
          }
          // Detach the listener so a stale post-finish status update
          // can't double-resolve later.
          try {
            sound.setOnPlaybackStatusUpdate(null);
          } catch {}
          resolve();
        };
        const armTimers = (durationMs: number, positionMs: number) => {
          if (settled) return;
          // Clear any prior timer so we always anchor the deadline to
          // the freshest position the audio engine reported. This is
          // what makes resume-after-pause re-arm correctly instead of
          // firing immediately based on a stale pre-pause deadline.
          clearSafety();
          const remaining = Math.max(0, durationMs - positionMs);
          safetyTimer = setTimeout(finish, remaining + 1000);
          // Re-arm the approaching-end timer the same way: if the
          // user pauses then resumes, we want the pad to start
          // `TRACK_END_OVERLAP_MS` before the *real* (post-resume)
          // end, not based on a stale pre-pause deadline.
          if (onApproachingEnd && !approachingFired) {
            clearApproaching();
            const untilApproach = Math.max(
              0,
              remaining - TRACK_END_OVERLAP_MS,
            );
            approachingTimer = setTimeout(fireApproaching, untilApproach);
          }
        };
        sound.setOnPlaybackStatusUpdate((status: any) => {
          if (!status?.isLoaded) return;
          if (status.didJustFinish) {
            finish();
            return;
          }
          if (
            typeof status.durationMillis === "number" &&
            status.durationMillis > 0
          ) {
            lastDurationMs = status.durationMillis;
          }
          // Pause = cancel safety timer (and the pad-start schedule),
          // never advance through a paused track. Resume / actively-
          // playing = (re-)arm with current position so the deadline
          // tracks real playback.
          if (status.isPlaying === false) {
            clearSafety();
            clearApproaching();
            return;
          }
          if (
            status.isPlaying === true &&
            typeof lastDurationMs === "number" &&
            lastDurationMs > 0
          ) {
            const pos =
              typeof status.positionMillis === "number"
                ? status.positionMillis
                : 0;
            armTimers(lastDurationMs, pos);
          }
        });
      });
    },
    [],
  );

  // Native-only: replay the currently-loaded sound from position 0
  // without unloading and recreating it. Used by loop-one paths so the
  // audio session never goes silent across the repeat (a load gap is
  // long enough on iOS for the OS to suspend the JS thread on the lock
  // screen and stall the loop). Returns false if there is no active
  // sound to replay so the caller can fall back to a fresh load.
  const replayCurrent = useCallback((): Promise<boolean> => {
    return new Promise((resolve) => {
      if (Platform.OS === "web") {
        resolve(false);
        return;
      }
      const sound = audioRef.current;
      if (!sound?.replayAsync) {
        resolve(false);
        return;
      }
      const finishPromise = awaitSoundFinish(sound);
      sound
        .replayAsync()
        .then(() => {
          finishPromise.then(() => resolve(true));
        })
        .catch(() => {
          // Replay failed — detach the listener we attached and tell
          // the caller to use the fresh-load fallback.
          try {
            sound.setOnPlaybackStatusUpdate(null);
          } catch {}
          resolve(false);
        });
    });
  }, [awaitSoundFinish]);

  const playAudioUrl = useCallback(
    (url: string, onApproachingEnd?: () => void): Promise<void> => {
      return new Promise((resolve, reject) => {
        if (Platform.OS === "web") {
          const audio = new Audio(url);
          audioRef.current = audio;
          audio.onended = () => resolve();
          audio.onerror = () => reject(new Error("Audio playback error"));
          audio.play().catch(reject);
        } else {
          // Audio session is configured once at startup (see the
          // setAudioModeAsync useEffect above) so we don't reset it
          // here — that would briefly tear down the background-capable
          // session on every track and risk dropping playback while
          // the screen is locked.
          import("expo-av")
            .then(({ Audio }) => {
              // Capture the previous sound BEFORE swapping it out so
              // we can unload it AFTER the new sound is playing. iOS
              // suspends the JS thread within a few seconds of the
              // audio session going silent, so we deliberately avoid
              // a "unload then load" gap here — see task-275.
              const prev = audioRef.current;
              Audio.Sound.createAsync(
                { uri: url },
                { shouldPlay: true },
              )
                .then(({ sound, status }) => {
                  audioRef.current = sound;
                  // New sound is already playing (shouldPlay: true), so
                  // tearing down the previous one now does NOT leave
                  // an audio-session gap.
                  if (prev?.unloadAsync) {
                    prev.unloadAsync().catch(() => {});
                  }
                  // Pad → next-track handoff: the silent pad (if any)
                  // kept the audio session alive across the inter-
                  // track gap and through this very createAsync. Now
                  // that the new track is playing, we stop the pad —
                  // task-293. Safe no-op if the pad isn't running.
                  void stopSilentPad();
                  const knownDuration =
                    status?.isLoaded &&
                    typeof status.durationMillis === "number" &&
                    status.durationMillis > 0
                      ? status.durationMillis
                      : undefined;
                  // Don't unload on didJustFinish — leave the sound
                  // loaded so loop-one's seek-and-replay path can
                  // reuse it, and so the next caller (next track or
                  // silent pad) can take over with no session gap.
                  // stopPlayback / the next playAudioUrl / sleepGuarded
                  // all unload audioRef.current as needed.
                  awaitSoundFinish(
                    sound,
                    knownDuration,
                    onApproachingEnd,
                  ).then(resolve);
                })
                .catch((err) => {
                  // Failed to load the new sound — the previous sound
                  // (if any) is still loaded; clean it up to avoid a
                  // leak. The queue's caller will recover.
                  if (prev?.unloadAsync) {
                    prev.unloadAsync().catch(() => {});
                  }
                  if (audioRef.current === prev) audioRef.current = null;
                  reject(err);
                });
            })
            .catch(() => setTimeout(resolve, 3000));
        }
      });
    },
    [awaitSoundFinish, stopSilentPad],
  );

  const stopPlayback = useCallback(() => {
    stoppedRef.current = true;
    setIsPlaying(false);
    setIsPaused(false);
    setCurrentMeditationIndex(-1);
    currentIndexRef.current = -1;
    queuePosRef.current = -1;

    if (pauseTimerRef.current) {
      clearTimeout(pauseTimerRef.current);
      pauseTimerRef.current = null;
    }

    if (Platform.OS === "web" && audioRef.current instanceof Audio) {
      audioRef.current.pause();
      audioRef.current = null;
    } else if (audioRef.current?.unloadAsync) {
      audioRef.current.unloadAsync().catch(() => {});
      audioRef.current = null;
    }
    // Pause the silent pad too so a stopped queue doesn't leave the
    // pad looping silently in the background. We pause (not unload) so
    // the next playback can re-use the same loaded instance — task-293.
    void stopSilentPad();
  }, [stopSilentPad]);

  const pause = useCallback(() => {
    if (!isPlaying || isPaused) return;
    setIsPaused(true);
    if (Platform.OS === "web" && audioRef.current instanceof Audio) {
      audioRef.current.pause();
    } else if (audioRef.current?.pauseAsync) {
      audioRef.current.pauseAsync().catch(() => {});
    }
  }, [isPlaying, isPaused]);

  const resume = useCallback(() => {
    if (!isPlaying || !isPaused) return;
    setIsPaused(false);
    if (Platform.OS === "web" && audioRef.current instanceof Audio) {
      audioRef.current.play().catch(() => {});
    } else if (audioRef.current?.playAsync) {
      audioRef.current.playAsync().catch(() => {});
    }
  }, [isPlaying, isPaused]);

  // ─── Queue engine ─────────────────────────────────────────────────────────

  // Inter-track gap. We can't just `setTimeout` here on native if the
  // audio session has gone silent: iOS will suspend the JS thread
  // within a few seconds and a wall-clock timer set during an "audio
  // off" window is unreliable. Instead, we lean on the pre-loaded,
  // looping silent pad — see task-293. The track that just finished
  // should already have started the pad via its `onApproachingEnd`
  // hook, so the audio session is already continuously active across
  // the track→pad boundary. We start the pad here too as a safety net
  // (idempotent — it's a no-op if already playing) and then a plain
  // setTimeout is safe because the active audio session keeps iOS
  // from suspending the JS thread.
  //
  // We deliberately don't unload the previous track's sound here —
  // the next `playAudioUrl` does that once the new track is playing,
  // and `stopSilentPad` is called from within `playAudioUrl` so the
  // pad → next-track handoff stays continuously active too.
  const sleepGuarded = useCallback(
    (ms: number): Promise<void> => {
      return new Promise((resolve) => {
        // Web has no background-suspension problem — keep the simple timer.
        if (Platform.OS === "web") {
          pauseTimerRef.current = setTimeout(() => {
            pauseTimerRef.current = null;
            resolve();
          }, ms);
          return;
        }
        if (stoppedRef.current) {
          resolve();
          return;
        }
        // Safety: ensure the pad is running. The track's approaching-
        // end hook should already have started it; this catches edge
        // cases (very short tracks, missed schedule, fallback paths).
        // Fire-and-forget — startSilentPad handles its own errors and
        // is a no-op if the pad is already playing.
        void startSilentPad();
        pauseTimerRef.current = setTimeout(() => {
          pauseTimerRef.current = null;
          resolve();
        }, ms);
      });
    },
    [startSilentPad],
  );

  const runQueueFrom = useCallback(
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

      const dv = defaultVoiceRef.current;
      const pref = voicePreferenceRef.current;
      // Three-state preference (Task #274): when the user has actively
      // picked "female" or "male" we ALWAYS key the cache by that
      // bundled narrator and skip the custom slot — even when a cached
      // custom render exists for this meditation. That way switching
      // the Profile picker takes effect on the next play without any
      // explicit cache eviction (the new lookup naturally lands on a
      // different `_memCache` slot from the prior preference's lookup).
      const wantsBundled = pref === "female" || pref === "male";
      const bundledVoice: DefaultVoice = wantsBundled ? pref : dv;
      // The available-IDs map records the EXACT voiceId under which a
      // local custom-voice render exists for this meditation (current
      // or prior voice — see `scanLocalCustomAudio`). Using that voiceId
      // for the cache key guarantees the in-mem cache lookup hits the
      // same slot the resolver would write/read on disk, so a
      // memory-cached default can't shadow a now-rehydrated custom.
      const playableVoiceId = wantsBundled
        ? null
        : availableCustomIdsRef.current.get(meditation.id) ?? null;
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
        setPreparingTitle(meditation.title);
        setIsPreparing(true);
        const resolved = await resolveAudioUri(meditation);
        setIsPreparing(false);
        setPreparingTitle("");
        if (resolved.kind === "ready") {
          audioUrl = resolved.uri;
        }
      }

      if (stoppedRef.current) return;

      const nextPos = queuePos + 1;

      if (!audioUrl) {
        const newConsecutive = consecutiveFailures + 1;
        // The resolver guarantees we only hit this branch when BOTH the
        // user's voice and the default narrator are unavailable — i.e.
        // a real I/O / asset error, not just "missing custom voice"
        // (which now silently falls back to the default narrator and
        // restores in the background).
        const skipMessage = `"${meditation.title}" was skipped — audio unavailable.`;
        const stopMessage =
          "Audio is unavailable. Check your connection and try again.";
        if (newConsecutive >= queue.length) {
          showPlaybackError(stopMessage);
          setIsPlaying(false);
          setCurrentMeditationIndex(-1);
          currentIndexRef.current = -1;
          queuePosRef.current = -1;
          return;
        }
        showPlaybackError(skipMessage);
        if (nextPos < queue.length) {
          runQueueFrom(nextPos, newConsecutive);
        } else if (loopModeRef.current === "queue") {
          runQueueFrom(0, 0);
        } else {
          setIsPlaying(false);
          setCurrentMeditationIndex(-1);
          currentIndexRef.current = -1;
          queuePosRef.current = -1;
        }
        return;
      }

      // Predict whether *something* will play after this track. If yes,
      // we want the silent pad to start ~TRACK_END_OVERLAP_MS before
      // this track ends so the audio session stays continuously active
      // across the track→pad and pad→next-track handoffs (see
      // task-293). If not (truly the last track of a non-looping
      // queue), starting the pad would just leave us looping silence
      // after the queue ended, so we suppress the hook.
      //
      // We snapshot loopMode at hook call time (not now) so a user
      // toggling loop mid-track flips behavior on the next handoff
      // boundary, not retroactively. The hook fires once per track.
      const willHaveNext = (): boolean => {
        if (stoppedRef.current) return false;
        const m = loopModeRef.current;
        if (m === "one") return true;
        if (nextPos < queue.length) return true;
        if (m === "queue" && queue.length > 0) return true;
        return false;
      };

      try {
        await playAudioUrl(audioUrl, () => {
          // Approaching the end of this track: start the silent pad
          // now so the audio session is continuously active across
          // the upcoming gap. Only do this if something is actually
          // going to play next — otherwise the pad would just loop
          // silently after the queue ends.
          if (willHaveNext()) {
            void startSilentPad();
          }
        });
      } catch (err) {
        console.warn("[Player] queue playback error:", err);
      }

      if (stoppedRef.current) return;

      const mode = loopModeRef.current;
      if (mode === "one") {
        // Loop-one: keep looping the same track via seek-and-replay
        // so the audio session never goes silent across the repeat.
        // Recreating the sound on every iteration opens a load gap
        // long enough for iOS to suspend the JS thread on the lock
        // screen and stall the loop — see task-275.
        if (Platform.OS !== "web") {
          while (
            loopModeRef.current === "one" &&
            !stoppedRef.current
          ) {
            const ok = await replayCurrent();
            if (!ok) break;
          }
          if (stoppedRef.current) return;
          // If loop-one was turned off mid-loop, fall through to the
          // natural post-track flow below.
          if (loopModeRef.current === "one") {
            // Replay broke (sound was lost). Start the silent pad
            // first so the audio session stays alive through the
            // recreate path — otherwise the createAsync gap would
            // hand iOS a window to suspend the JS thread on the lock
            // screen and stall the loop. The next playAudioUrl will
            // call stopSilentPad once the new sound is playing —
            // see task-293.
            void startSilentPad();
            runQueueFrom(queuePos, 0);
            return;
          }
          // Re-evaluate next-step with the (possibly changed) mode.
          const newMode = loopModeRef.current;
          if (nextPos < queue.length) {
            // Loop-one was turned off mid-track and we're advancing
            // to a real next track. The track's approaching-end hook
            // never fired (we exited via `replayCurrent` paths, not
            // through a natural finish), so we have to start the pad
            // here ourselves to keep the audio session active across
            // the handoff. Same reasoning for the `queue` branch.
            void startSilentPad();
            await sleepGuarded(BETWEEN_TRACK_PAUSE_MS);
            if (stoppedRef.current) return;
            runQueueFrom(nextPos, 0);
          } else if (newMode === "queue") {
            void startSilentPad();
            await sleepGuarded(BETWEEN_TRACK_PAUSE_MS);
            if (stoppedRef.current) return;
            runQueueFrom(0, 0);
          } else {
            // Loop-one ended into "off" with no next track — make
            // sure the pad is paused so we don't leave silent audio
            // looping in the background.
            void stopSilentPad();
            setIsPlaying(false);
            setCurrentMeditationIndex(-1);
            currentIndexRef.current = -1;
            queuePosRef.current = -1;
          }
          return;
        }
        // Web: no background-suspension problem, recreate as before.
        runQueueFrom(queuePos, 0);
      } else if (nextPos < queue.length) {
        await sleepGuarded(BETWEEN_TRACK_PAUSE_MS);
        if (stoppedRef.current) return;
        runQueueFrom(nextPos, 0);
      } else if (mode === "queue") {
        await sleepGuarded(BETWEEN_TRACK_PAUSE_MS);
        if (stoppedRef.current) return;
        runQueueFrom(0, 0);
      } else {
        // End of queue, no looping. Pause the pad so we don't leave
        // silent audio looping after playback ends.
        void stopSilentPad();
        setIsPlaying(false);
        setCurrentMeditationIndex(-1);
        currentIndexRef.current = -1;
        queuePosRef.current = -1;
      }
    },
    [
      playAudioUrl,
      replayCurrent,
      resolveAudioUri,
      showPlaybackError,
      sleepGuarded,
      startSilentPad,
      stopSilentPad,
    ],
  );

  const startQueue = useCallback(
    async (indices: number[], loop: boolean) => {
      stopPlayback();
      await new Promise<void>((r) => setTimeout(r, 0));
      if (indices.length === 0) return;

      stoppedRef.current = false;
      queueRef.current = indices;
      const mode = loop ? "queue" : "off";
      loopModeRef.current = mode;
      setLoopModeState(mode);
      setCurrentQueue(indices);
      runQueueFrom(0);
    },
    [stopPlayback, runQueueFrom],
  );

  const seekToQueuePos = useCallback(
    (pos: number) => {
      const queue = queueRef.current;
      if (pos < 0 || pos >= queue.length) return;
      stoppedRef.current = true;
      if (Platform.OS === "web" && audioRef.current instanceof Audio) {
        audioRef.current.pause();
        audioRef.current = null;
      } else if (audioRef.current?.unloadAsync) {
        audioRef.current.unloadAsync().catch(() => {});
        audioRef.current = null;
      }
      setIsPaused(false);
      stoppedRef.current = false;
      runQueueFrom(pos, 0);
    },
    [runQueueFrom],
  );

  const nextTrack_action = useCallback(() => {
    const queue = queueRef.current;
    const nextPos = queuePosRef.current + 1;
    if (nextPos < queue.length) {
      seekToQueuePos(nextPos);
    } else if (loopModeRef.current === "queue") {
      seekToQueuePos(0);
    }
  }, [seekToQueuePos]);

  const previousTrack = useCallback(() => {
    const prevPos = queuePosRef.current - 1;
    if (prevPos >= 0) seekToQueuePos(prevPos);
  }, [seekToQueuePos]);

  // ─── Play shortcuts ───────────────────────────────────────────────────────

  const playMeditation = useCallback(
    async (index: number) => {
      const meditation = MEDITATIONS[index];
      if (!meditation) return;

      stopPlayback();
      stoppedRef.current = false;

      queueRef.current = [index];
      queuePosRef.current = 0;
      setCurrentQueue([index]);
      setCurrentMeditationIndex(index);
      currentIndexRef.current = index;
      setIsPlaying(true);

      const dv = defaultVoiceRef.current;
      const pref = voicePreferenceRef.current;
      // Same selection rule as `runQueueFrom` / `resolveAudioUri`. When
      // the user has explicitly picked one of the bundled narrators we
      // skip the custom slot entirely so a Profile preference change
      // takes effect on the next play with no cache eviction.
      const wantsBundled = pref === "female" || pref === "male";
      const bundledVoice: DefaultVoice = wantsBundled ? pref : dv;
      const playableVoiceId = wantsBundled
        ? null
        : availableCustomIdsRef.current.get(meditation.id) ?? null;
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
        setPreparingTitle(meditation.title);
        setIsPreparing(true);
        const resolved = await resolveAudioUri(meditation);
        setIsPreparing(false);
        setPreparingTitle("");
        if (resolved.kind === "ready") {
          audioUrl = resolved.uri;
        }
      }

      if (!audioUrl || stoppedRef.current) {
        if (!audioUrl) {
          // Resolver fell through to "unavailable" — both the user's
          // voice (if any) and the default narrator failed. Real
          // network / asset error rather than a missing custom voice.
          showPlaybackError(
            `Could not play "${meditation.title}". Check your connection.`,
          );
        }
        setIsPlaying(false);
        setCurrentMeditationIndex(-1);
        currentIndexRef.current = -1;
        return;
      }

      let firstIteration = true;
      while (!stoppedRef.current) {
        try {
          if (firstIteration) {
            await playAudioUrl(audioUrl);
            firstIteration = false;
          } else {
            // Subsequent loop-one iterations: replay the same loaded
            // sound instead of recreating it. This keeps the audio
            // session alive across the repeat so iOS doesn't suspend
            // the JS thread on the lock screen — see task-275.
            const replayed = await replayCurrent();
            if (!replayed) {
              // Replay failed (sound was lost). Start the silent pad
              // first so the audio session stays continuously active
              // through the recreate path — without it the createAsync
              // gap would let iOS suspend the JS thread on the lock
              // screen and stall the loop. The next playAudioUrl will
              // call stopSilentPad once the new sound is playing —
              // see task-293.
              void startSilentPad();
              await playAudioUrl(audioUrl);
            }
          }
        } catch (err) {
          console.warn("[Player] single play error:", err);
          break;
        }
        if (stoppedRef.current) break;
        if (loopModeRef.current === "one") continue;
        break;
      }

      if (!stoppedRef.current) {
        // Make sure the pad is paused on the natural end of a single-
        // play (loop-one toggled off, or never enabled). Idempotent
        // when the pad isn't running.
        void stopSilentPad();
        setIsPlaying(false);
        setCurrentMeditationIndex(-1);
        currentIndexRef.current = -1;
      }
    },
    [
      stopPlayback,
      playAudioUrl,
      replayCurrent,
      resolveAudioUri,
      showPlaybackError,
      startSilentPad,
      stopSilentPad,
    ],
  );

  const loopMeditation = useCallback(
    (index: number) => {
      loopModeRef.current = "one";
      setLoopModeState("one");
      playMeditation(index);
    },
    [playMeditation],
  );

  const addToQueue = useCallback(
    (index: number) => {
      if (index < 0 || index >= MEDITATIONS.length) return;
      const queue = queueRef.current;
      if (queue.length === 0 || !isPlaying) {
        stoppedRef.current = false;
        const newQueue = [index];
        queueRef.current = newQueue;
        queuePosRef.current = 0;
        setCurrentQueue(newQueue);
        runQueueFrom(0);
      } else {
        const newQueue = [...queue, index];
        queueRef.current = newQueue;
        setCurrentQueue(newQueue);
      }
    },
    [isPlaying, runQueueFrom],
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
          seekToQueuePos(pos);
        } else {
          queueRef.current = newQueue;
          setCurrentQueue(newQueue);
          stopPlayback();
        }
      } else {
        queueRef.current = newQueue;
        if (pos < currentQueuePos) queuePosRef.current = currentQueuePos - 1;
        setCurrentQueue(newQueue);
      }
    },
    [seekToQueuePos, stopPlayback],
  );

  // Build queue with chosen meditation (if any) FIRST.
  const orderForFullQueue = useCallback((indices: number[]): number[] => {
    const chosen = chosenMeditationIdRef.current;
    if (!chosen || !customVoiceIdRef.current) return indices;
    const chosenIdx = MEDITATIONS.findIndex((m) => m.id === chosen);
    if (chosenIdx < 0 || !indices.includes(chosenIdx)) return indices;
    return [chosenIdx, ...indices.filter((i) => i !== chosenIdx)];
  }, []);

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

  const playAll = useCallback(() => {
    const indices = filterPlayableIndices(MEDITATIONS.map((_, i) => i));
    startQueue(orderForFullQueue(indices), false);
  }, [startQueue, orderForFullQueue, filterPlayableIndices]);

  const loopAll = useCallback(() => {
    const indices = filterPlayableIndices(MEDITATIONS.map((_, i) => i));
    startQueue(orderForFullQueue(indices), true);
  }, [startQueue, orderForFullQueue, filterPlayableIndices]);

  const playCategory = useCallback(
    (category: MeditationCategory) => {
      const indices = filterPlayableIndices(
        MEDITATIONS.map((m, i) => (m.category === category ? i : -1)).filter(
          (i) => i !== -1,
        ),
      );
      startQueue(orderForFullQueue(indices), false);
    },
    [startQueue, orderForFullQueue, filterPlayableIndices],
  );

  const loopCategory = useCallback(
    (category: MeditationCategory) => {
      const indices = filterPlayableIndices(
        MEDITATIONS.map((m, i) => (m.category === category ? i : -1)).filter(
          (i) => i !== -1,
        ),
      );
      startQueue(orderForFullQueue(indices), true);
    },
    [startQueue, orderForFullQueue, filterPlayableIndices],
  );

  // Generic playback for an arbitrary list of meditation ids (used by
  // user-created playlists). We DO NOT apply `orderForFullQueue` here —
  // user-built playlists must play in the exact order the user arranged.
  // We DO drop locked meditations so a free user who saved a playlist
  // containing premium ids (e.g. created earlier as premium then
  // downgraded) silently skips those tracks instead of stalling the
  // engine on audio it can never fetch.
  const playMeditationsByIds = useCallback(
    (ids: string[]) => {
      const indices = filterPlayableIndices(meditationIndicesByIds(ids));
      if (indices.length === 0) return;
      startQueue(indices, false);
    },
    [startQueue, filterPlayableIndices],
  );

  const loopMeditationsByIds = useCallback(
    (ids: string[]) => {
      const indices = filterPlayableIndices(meditationIndicesByIds(ids));
      if (indices.length === 0) return;
      startQueue(indices, true);
    },
    [startQueue, filterPlayableIndices],
  );

  // ─── Derived values ───────────────────────────────────────────────────────

  const currentTrack = useMemo<Meditation | null>(() => {
    if (currentMeditationIndex < 0) return null;
    return MEDITATIONS[currentMeditationIndex] ?? null;
  }, [currentMeditationIndex]);

  const nextTrack = useMemo<Meditation | null>(() => {
    if (currentQueue.length === 0 || currentMeditationIndex < 0) return null;
    const pos = currentQueue.indexOf(currentMeditationIndex);
    const nextPos = pos + 1;
    if (nextPos < currentQueue.length) {
      return MEDITATIONS[currentQueue[nextPos]] ?? null;
    }
    if (loopMode === "queue" && currentQueue.length > 1) {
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
        currentQueue,
        startQueue,
        stopPlayback,
        pause,
        resume,
        playMeditation,
        loopMeditation,
        addToQueue,
        clearQueue,
        removeFromQueue,
        playAll,
        loopAll,
        playCategory,
        loopCategory,
        playMeditationsByIds,
        loopMeditationsByIds,
        toggleLoopMode,
        nextTrack_action,
        previousTrack,
        generateCustomAudioForChosen,
        voiceForMeditation,
        playbackError,
        bulkGenStatus,
        startBulkGenerate,
        cancelBulkGenerate,
        retryFailedBulkGenerate,
        voiceLibraryStatus,
        refreshVoiceLibrary,
        customAudioSyncing,
      }}
    >
      <View style={styles.flex}>
        {children}
        {playbackError ? (
          <Animated.View style={[styles.toast, { opacity: toastOpacity }]}>
            <Text style={styles.toastText}>{playbackError}</Text>
          </Animated.View>
        ) : null}
      </View>
    </MeditationContext.Provider>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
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
    borderColor: "rgba(220, 80, 60, 0.6)",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 8,
  },
  toastText: {
    color: "#fff",
    fontSize: 14,
    lineHeight: 20,
    textAlign: "center",
  },
});

export function useMeditation() {
  const ctx = useContext(MeditationContext);
  if (!ctx) throw new Error("useMeditation must be used inside MeditationProvider");
  return ctx;
}
