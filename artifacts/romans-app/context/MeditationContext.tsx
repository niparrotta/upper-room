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
import { isMeditationLockedForUser } from "@/services/meditationAccess";
import {
  audioCacheKey,
  generateAndSaveCustomAudio,
  getCustomVoiceUri,
  getDefaultVoiceUri,
  meditationVersion,
  purgeOldCustomAudio,
  rehydrateUserAudioFromServer,
  _memCache,
} from "@/services/audioGenerationService";
import { preloadBundledAudio, type DefaultVoice } from "@/services/bundledAudio";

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
    }
  | {
      state: "completed";
      total: number;
      succeeded: number;
      failed: number;
      failedIds: string[];
      cancelled: boolean;
    };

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

// Bundled silent MP3 used as inter-track padding on native. Playing this
// during the gap keeps the audio session active so iOS doesn't suspend the
// JS thread while the screen is locked — see `sleepGuarded` below.
const SILENT_PAD_MODULE = require("@/assets/audio/silence_4s.mp3");

// ─── Context ────────────────────────────────────────────────────────────────

const MeditationContext = createContext<MeditationContextType | null>(null);

export function MeditationProvider({ children }: { children: React.ReactNode }) {
  const { user, token } = useAuth();
  const { selectedDefaultVoice } = useOnboarding();
  const defaultVoice: DefaultVoice = selectedDefaultVoice ?? "female";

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
  const stoppedRef = useRef(false);
  const currentIndexRef = useRef(-1);
  const queueRef = useRef<number[]>([]);
  const queuePosRef = useRef(-1);
  const loopModeRef = useRef<LoopMode>("off");
  const defaultVoiceRef = useRef<DefaultVoice>(defaultVoice);
  const customVoiceIdRef = useRef<string | null>(user?.customVoiceId ?? null);
  const chosenMeditationIdRef = useRef<string | null>(
    user?.chosenMeditationId ?? null,
  );
  // Owner allowlist (mirrors the server's unlimited-email rule). When true,
  // any cached custom-voice file for the current customVoiceId is preferred
  // over the bundled default for ALL meditations, not just the chosen one.
  // For every other user this stays false → playback behavior is unchanged.
  const isOwnerRef = useRef<boolean>(isUnlimitedEmail(user?.email));

  useEffect(() => {
    loopModeRef.current = loopMode;
  }, [loopMode]);
  useEffect(() => {
    defaultVoiceRef.current = defaultVoice;
  }, [defaultVoice]);
  useEffect(() => {
    customVoiceIdRef.current = user?.customVoiceId ?? null;
    chosenMeditationIdRef.current = user?.chosenMeditationId ?? null;
  }, [user?.customVoiceId, user?.chosenMeditationId]);
  useEffect(() => {
    isOwnerRef.current = isUnlimitedEmail(user?.email);
  }, [user?.email]);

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

  // Custom-voice cache lifecycle:
  //   • If the signed-in user has a customVoiceId, drop any other custom
  //     voices we still have on disk (different account / re-recorded voice)
  //     and warm the in-memory cache for the chosen meditation. If the file
  //     is missing locally (fresh install / cleared cache), regenerate it
  //     in the background so the user voice is restored on sign-in.
  //   • If we have no customVoiceId (signed out, or never recorded), keep
  //     existing custom files on disk so signing back in to the same
  //     account immediately restores the user voice.
  useEffect(() => {
    const customVoiceId = user?.customVoiceId ?? null;
    const chosenId = user?.chosenMeditationId ?? null;
    if (!customVoiceId) return;

    let cancelled = false;
    (async () => {
      await purgeOldCustomAudio(customVoiceId).catch(() => {});
      if (cancelled || !token) return;

      // 1) Free, fast path: pull anything the server already has stored
      //    for this user (saved at original generation time). This is
      //    what makes a sign-in on a brand-new device "just work" without
      //    re-billing ElevenLabs for previously-rendered tracks.
      await rehydrateUserAudioFromServer(
        customVoiceId,
        token,
        MEDITATIONS.map((m) => ({ id: m.id, text: m.text })),
      ).catch((err) => {
        console.warn("[Audio] server rehydrate failed:", err);
      });
      if (cancelled || !chosenId) return;

      // 2) Last-resort: if the chosen meditation still isn't on disk
      //    after the server pull (e.g. the user recorded their voice
      //    but never generated this one), regenerate it. This is the
      //    only path that may incur an ElevenLabs charge.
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
  }, [user?.customVoiceId, user?.chosenMeditationId, token]);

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
      // Owner can have custom audio cached for any meditation, not just the
      // chosen one (see the Library "Generate all in my voice" affordance).
      // Reflect that in the badge so all 4 cards show "Your voice" once
      // generated. For every other user the chosen-only rule is unchanged.
      if (
        customVoiceIdRef.current &&
        (chosenMeditationIdRef.current === meditationId || isOwnerRef.current)
      ) {
        return "custom";
      }
      return "default";
    },
    [],
  );

  // ─── URI resolver — never auto-generates on the playback path. ───────────
  //
  // Returns a discriminated result so the playback paths can distinguish
  // "custom voice expected but the file is missing" from "audio unavailable
  // entirely". When the user has a custom voice for the chosen meditation we
  // MUST surface a visible error if the file is missing — silently swapping
  // in the default narrator hides regeneration failures from the user.
  type ResolvedAudio =
    | { kind: "ready"; uri: string }
    | { kind: "missing_custom" }
    | { kind: "unavailable" };

  const resolveAudioUri = useCallback(
    async (meditation: Meditation): Promise<ResolvedAudio> => {
      const customVoiceId = customVoiceIdRef.current;
      const chosen = chosenMeditationIdRef.current;
      const dv = defaultVoiceRef.current;
      const isOwner = isOwnerRef.current;

      // For non-owners, only the user's chosen meditation may resolve to
      // custom voice (matches free-tier "one and done" semantics). For the
      // owner, prefer ANY cached custom file regardless of chosen — but
      // still fall back to the bundled default if none exists, so the
      // resolver never auto-generates on the playback path.
      if (customVoiceId && (chosen === meditation.id || isOwner)) {
        const customUri = await getCustomVoiceUri(
          meditation.id,
          customVoiceId,
          meditation.textVersion,
        ).catch(() => null);
        if (customUri) return { kind: "ready", uri: customUri };
        // The user expects to hear THEIR voice for this meditation (either
        // their chosen track or, for the owner, any of the four). Do NOT
        // silently fall back to the default narrator — let the caller show
        // a clear message and offer a retry.
        return { kind: "missing_custom" };
      }

      const defaultUri = await getDefaultVoiceUri(
        meditation.id,
        dv,
        meditation.textVersion,
      ).catch(() => null);
      if (defaultUri) return { kind: "ready", uri: defaultUri };
      return { kind: "unavailable" };
    },
    [],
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

  const runBulkGenerate = useCallback(
    async (idsToGenerate: string[]) => {
      // Synchronous mutex — set the flag *before* awaiting anything so a
      // double-tap during the cache scan cannot launch a second run.
      // Cleared in `finally` no matter what so we never wedge in "running".
      if (bulkRunningRef.current) return;
      bulkRunningRef.current = true;
      bulkCancelRef.current = false;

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
            failedIds: [],
            cancelled: false,
          });
          return;
        }

        let succeeded = 0;
        let failed = 0;
        const failedIds: string[] = [];

        setBulkGenStatus({
          state: "running",
          currentIndex: 1,
          total: queue.length,
          succeeded: 0,
          failed: 0,
        });

        for (let i = 0; i < queue.length; i++) {
          if (bulkCancelRef.current) break;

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
            break;
          }

          const meditation = queue[i];

          setBulkGenStatus({
            state: "running",
            currentIndex: i + 1,
            total: queue.length,
            succeeded,
            failed,
          });

          try {
            await generateAndSaveCustomAudio(
              meditation.id,
              startVoiceId,
              meditation.textVersion,
              startToken,
            );
            succeeded += 1;
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.warn(`[BulkGen] failed for ${meditation.id}:`, msg);
            // 401 / 403 = our token or entitlement is no longer
            // valid; no point hammering ElevenLabs for the rest.
            if (/\b(401|403)\b/.test(msg)) {
              failed += 1;
              failedIds.push(meditation.id);
              bulkCancelRef.current = true;
              break;
            }
            failed += 1;
            failedIds.push(meditation.id);
          }
        }

        const cancelled = bulkCancelRef.current;
        setBulkGenStatus({
          state: "completed",
          total: queue.length,
          succeeded,
          failed,
          failedIds,
          cancelled,
        });
      } finally {
        bulkRunningRef.current = false;
        bulkCancelRef.current = false;
      }
    },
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
  }, []);

  const retryFailedBulkGenerate = useCallback(() => {
    if (bulkGenStatus.state !== "completed") return;
    if (bulkGenStatus.failedIds.length === 0) return;
    void runBulkGenerate(bulkGenStatus.failedIds);
  }, [bulkGenStatus, runBulkGenerate]);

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

  const playAudioUrl = useCallback((url: string): Promise<void> => {
    return new Promise((resolve, reject) => {
      if (Platform.OS === "web") {
        const audio = new Audio(url);
        audioRef.current = audio;
        audio.onended = () => resolve();
        audio.onerror = () => reject(new Error("Audio playback error"));
        audio.play().catch(reject);
      } else {
        // Audio session is configured once at startup (see the
        // setAudioModeAsync useEffect above) so we don't reset it here
        // — that would briefly tear down the background-capable session
        // on every track and risk dropping playback while the screen is
        // locked.
        import("expo-av")
          .then(({ Audio }) => {
            if (audioRef.current?.unloadAsync) {
              audioRef.current.unloadAsync().catch(() => {});
            }
            Audio.Sound.createAsync({ uri: url })
              .then(({ sound }) => {
                audioRef.current = sound;
                sound.setOnPlaybackStatusUpdate((status: any) => {
                  if (status.didJustFinish) {
                    sound.unloadAsync().catch(() => {});
                    resolve();
                  }
                });
                sound.playAsync().catch(reject);
              })
              .catch(reject);
          })
          .catch(() => setTimeout(resolve, 3000));
      }
    });
  }, []);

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
  }, []);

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

  // Inter-track gap. We can't just `setTimeout` here on native: when the
  // screen is locked, iOS will suspend the JS thread within a few seconds
  // of the audio session going silent, so a wall-clock timer set during
  // an "audio off" window is unreliable. Instead, we play a bundled
  // silent MP3 for the gap. The audio engine drives the timing and keeps
  // the audio session active end-to-end, so iOS keeps the app alive and
  // the queue advances reliably from the lock screen.
  const sleepGuarded = useCallback((ms: number): Promise<void> => {
    return new Promise((resolve) => {
      // Web has no background-suspension problem — keep the simple timer.
      if (Platform.OS === "web") {
        pauseTimerRef.current = setTimeout(() => {
          pauseTimerRef.current = null;
          resolve();
        }, ms);
        return;
      }
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (pauseTimerRef.current) {
          clearTimeout(pauseTimerRef.current);
          pauseTimerRef.current = null;
        }
        resolve();
      };
      import("expo-av")
        .then(({ Audio }) => {
          if (stoppedRef.current) {
            finish();
            return;
          }
          if (audioRef.current?.unloadAsync) {
            audioRef.current.unloadAsync().catch(() => {});
            audioRef.current = null;
          }
          Audio.Sound.createAsync(SILENT_PAD_MODULE)
            .then(({ sound }) => {
              if (stoppedRef.current) {
                sound.unloadAsync().catch(() => {});
                finish();
                return;
              }
              audioRef.current = sound;
              // Belt-and-suspenders timer: if `didJustFinish` doesn't
              // fire within the gap + a small buffer, advance anyway.
              pauseTimerRef.current = setTimeout(() => {
                pauseTimerRef.current = null;
                sound.unloadAsync().catch(() => {});
                if (audioRef.current === sound) audioRef.current = null;
                finish();
              }, ms + 500);
              sound.setOnPlaybackStatusUpdate((status: any) => {
                if (status.didJustFinish) {
                  sound.unloadAsync().catch(() => {});
                  if (audioRef.current === sound) audioRef.current = null;
                  finish();
                }
              });
              sound.playAsync().catch(() => {
                // Playback start failed — fall back to the wall-clock
                // timer that's already armed above so we still advance.
              });
            })
            .catch(() => {
              pauseTimerRef.current = setTimeout(() => {
                pauseTimerRef.current = null;
                finish();
              }, ms);
            });
        })
        .catch(() => {
          pauseTimerRef.current = setTimeout(() => {
            pauseTimerRef.current = null;
            finish();
          }, ms);
        });
    });
  }, []);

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

      const customVoiceId = customVoiceIdRef.current;
      const chosen = chosenMeditationIdRef.current;
      const dv = defaultVoiceRef.current;
      const isOwner = isOwnerRef.current;
      // Mirror the same chosen-or-owner rule the resolver uses so the
      // in-memory cache lookup hits the right key.
      const cacheKey =
        customVoiceId && (chosen === meditation.id || isOwner)
          ? audioCacheKey(meditation.id, "custom", meditation.textVersion, customVoiceId)
          : audioCacheKey(meditation.id, dv, meditation.textVersion);

      let audioUrl: string | null = _memCache[cacheKey] ?? null;
      let missingCustom = false;

      if (!audioUrl) {
        setPreparingTitle(meditation.title);
        setIsPreparing(true);
        const resolved = await resolveAudioUri(meditation);
        setIsPreparing(false);
        setPreparingTitle("");
        if (resolved.kind === "ready") {
          audioUrl = resolved.uri;
        } else if (resolved.kind === "missing_custom") {
          missingCustom = true;
        }
      }

      if (stoppedRef.current) return;

      const nextPos = queuePos + 1;

      if (!audioUrl) {
        const newConsecutive = consecutiveFailures + 1;
        // Custom-voice file missing for the chosen meditation: surface a
        // clear, dedicated message rather than the generic "audio
        // unavailable" — and never silently substitute the default narrator.
        const skipMessage = missingCustom
          ? `Your voice recording for "${meditation.title}" is missing. Re-record from the Voice tab to restore it.`
          : `"${meditation.title}" was skipped — audio unavailable.`;
        const stopMessage = missingCustom
          ? `Your voice recording for "${meditation.title}" is missing. Re-record from the Voice tab to restore it.`
          : "Audio is unavailable. Check your connection and try again.";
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

      try {
        await playAudioUrl(audioUrl);
      } catch (err) {
        console.warn("[Player] queue playback error:", err);
      }

      if (stoppedRef.current) return;

      const mode = loopModeRef.current;
      if (mode === "one") {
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
        setIsPlaying(false);
        setCurrentMeditationIndex(-1);
        currentIndexRef.current = -1;
        queuePosRef.current = -1;
      }
    },
    [playAudioUrl, resolveAudioUri, showPlaybackError, sleepGuarded],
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

      const customVoiceId = customVoiceIdRef.current;
      const chosen = chosenMeditationIdRef.current;
      const dv = defaultVoiceRef.current;
      const isOwner = isOwnerRef.current;
      // Mirror the same chosen-or-owner rule the resolver uses.
      const cacheKey =
        customVoiceId && (chosen === meditation.id || isOwner)
          ? audioCacheKey(meditation.id, "custom", meditation.textVersion, customVoiceId)
          : audioCacheKey(meditation.id, dv, meditation.textVersion);

      let audioUrl: string | null = _memCache[cacheKey] ?? null;
      let missingCustom = false;
      if (!audioUrl) {
        setPreparingTitle(meditation.title);
        setIsPreparing(true);
        const resolved = await resolveAudioUri(meditation);
        setIsPreparing(false);
        setPreparingTitle("");
        if (resolved.kind === "ready") {
          audioUrl = resolved.uri;
        } else if (resolved.kind === "missing_custom") {
          missingCustom = true;
        }
      }

      if (!audioUrl || stoppedRef.current) {
        if (!audioUrl) {
          // Don't silently substitute the default narrator when the user
          // expects their own voice — surface a dedicated message instead.
          showPlaybackError(
            missingCustom
              ? `Your voice recording for "${meditation.title}" is missing. Re-record from the Voice tab to restore it.`
              : `Could not play "${meditation.title}". Check your connection.`,
          );
        }
        setIsPlaying(false);
        setCurrentMeditationIndex(-1);
        currentIndexRef.current = -1;
        return;
      }

      while (!stoppedRef.current) {
        try {
          await playAudioUrl(audioUrl);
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
    [stopPlayback, playAudioUrl, resolveAudioUri, showPlaybackError],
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
