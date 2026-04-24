/**
 * MeditationContext
 * ─────────────────
 * Central state hub for meditation data, audio player, and generation state.
 *
 * Layers:
 *   1. Meditation Data  — single canonical MEDITATIONS array with textVersion hashes
 *   2. Audio Generation — delegated to audioGenerationService (no API calls here)
 *   3. Audio Player     — GlobalAudioPlayer logic: queue, loopMode, next/prev
 */

import AsyncStorage from "@react-native-async-storage/async-storage";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Animated, Platform, StyleSheet, Text, View } from "react-native";

import {
  MeditationRef,
  _memCache,
  audioCacheKey,
  generateAudioFromAPI,
  getPlaybackAudioForMeditation,
  getPlayableAudioForMeditation,
  getSavedAudio,
  hashText,
  purgeStaleAudioCache,
  saveGeneratedAudio,
} from "@/services/audioGenerationService";
import {
  addGeneratedAudioRecord,
  getFreeVoiceGenerationUsed,
  hasGeneratedAudioRecord,
  setFreeVoiceGenerationUsed,
} from "@/services/freeVersionStorage";

// ─── Types ─────────────────────────────────────────────────────────────────

export type MeditationCategory = "Peace" | "Anxiety" | "Grief" | "Confidence";
export type VoiceType = "female" | "male" | "custom";
export type LoopMode = "off" | "one" | "queue";

export interface Meditation {
  id: string;
  title: string;
  scripture: string;
  text: string;
  category: MeditationCategory;
  textVersion: string;
  isFree: boolean;
  isActive: boolean;
  defaultAudioUrl?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CustomVoice {
  voiceId: string;
  name: string;
}

interface MeditationContextType {
  meditations: Meditation[];

  selectedVoiceType: VoiceType;
  setSelectedVoiceType: (v: VoiceType) => void;
  customVoice: CustomVoice | null;
  setCustomVoice: (v: CustomVoice | null) => void;

  currentMeditationIndex: number;
  currentTrack: Meditation | null;
  nextTrack: Meditation | null;
  isPlaying: boolean;
  isPaused: boolean;
  loopMode: LoopMode;
  setLoopMode: (m: LoopMode) => void;
  isGenerating: boolean;
  generationProgress: string;
  isBatchGenerating: boolean;
  batchProgress: string;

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
  toggleLoopMode: () => void;
  nextTrack_action: () => void;
  previousTrack: () => void;

  audioCache: Record<string, string>;
  generateAudio: (meditationId: string) => Promise<string | null>;
  generateMissingAudiosForUser: (
    voiceId: string,
    voiceType: VoiceType
  ) => Promise<void>;

  playbackError: string;
  singlePlayError: string;
  staleAudioIds: string[];
}

// ─── Constants (declared before MEDITATIONS so they can be used inline) ────

const BASE_URL = `https://${process.env.EXPO_PUBLIC_DOMAIN}`;
const STORAGE_KEY_VOICE = "romans_custom_voice";

// ─── Meditation data (single source of truth) ──────────────────────────────

function buildMeditation(
  raw: Omit<Meditation, "textVersion" | "isFree" | "isActive" | "createdAt" | "updatedAt">
): Meditation {
  return {
    ...raw,
    textVersion: hashText(raw.text),
    isFree: true,
    isActive: true,
    createdAt: "2025-01-01T00:00:00Z",
    updatedAt: "2025-01-01T00:00:00Z",
  };
}

// defaultAudioUrl points to the server-cached GET endpoint:
//   GET /api/meditations/:id/audio/:voiceType
// The audioGenerationService substitutes the actual voiceType at call time,
// so these entries serve as the canonical CDN/server URL pattern.
export const MEDITATIONS: Meditation[] = [
  buildMeditation({
    id: "peace",
    title: "Peace Guards My Heart",
    scripture: "Psalm 46:10",
    text: "I am still because I know God is with me. I am anxious for nothing. My Father provides everything I need. I lack nothing. And my heart rests in peace. I am still because I know God is with me.",
    category: "Peace",
    defaultAudioUrl: `${BASE_URL}/api/meditations/peace/audio/female`,
  }),
  buildMeditation({
    id: "perfect-love",
    title: "Perfect Love Casts Out Fear",
    scripture: "1 John 4:18",
    text: "There is no fear in perfect love. because perfect love casts out all my fear. and I live fearless because I am in perfect love. free from torment and fear. There is no fear in perfect love because perfect love casts out all my fear.",
    category: "Anxiety",
    defaultAudioUrl: `${BASE_URL}/api/meditations/perfect-love/audio/female`,
  }),
  buildMeditation({
    id: "yesterday",
    title: "Yesterday Is Gone",
    scripture: "2 Peter 3:8",
    text: "One day with the Lord is as a thousand years. and a thousand years are as one day. so yesterday is gone. I forgive and forget. and I walk forward in peace. Yesterday is gone and I forgive and forget.",
    category: "Grief",
    defaultAudioUrl: `${BASE_URL}/api/meditations/yesterday/audio/female`,
  }),
  buildMeditation({
    id: "strength",
    title: "Strength in Christ",
    scripture: "Philippians 4:13",
    text: "I have strength in Christ. because Jesus has suffered through every tribulation for me. conquered the darkness for me. and strengthens me from within. so I do not break. I do not quit. I have strength in Christ.",
    category: "Confidence",
    defaultAudioUrl: `${BASE_URL}/api/meditations/strength/audio/female`,
  }),
];

export const CATEGORY_META: Record<MeditationCategory, { subtitle: string }> = {
  Peace: { subtitle: "Find stillness and rest" },
  Anxiety: { subtitle: "Release worry, receive peace" },
  Grief: { subtitle: "Heal and let go" },
  Confidence: { subtitle: "Walk in strength and wisdom" },
};

const TEXT_VERSIONS: Record<string, string> = Object.fromEntries(
  MEDITATIONS.map((m) => [m.id, m.textVersion])
);

function buildValidCacheKeySet(customVoiceId?: string): Set<string> {
  const keys = new Set<string>();
  for (const m of MEDITATIONS) {
    keys.add(audioCacheKey(m.id, "female", m.textVersion));
    keys.add(audioCacheKey(m.id, "male", m.textVersion));
    if (customVoiceId) {
      keys.add(audioCacheKey(m.id, "custom", m.textVersion, customVoiceId));
    }
  }
  return keys;
}

// ─── Context ────────────────────────────────────────────────────────────────

const MeditationContext = createContext<MeditationContextType | null>(null);

export function MeditationProvider({ children }: { children: React.ReactNode }) {
  const [selectedVoiceType, setSelectedVoiceTypeState] = useState<VoiceType>("female");
  const [customVoice, setCustomVoiceState] = useState<CustomVoice | null>(null);
  const [currentMeditationIndex, setCurrentMeditationIndex] = useState(-1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [loopMode, setLoopModeState] = useState<LoopMode>("off");
  const [isGenerating, setIsGenerating] = useState(false);
  const [generationProgress, setGenerationProgress] = useState("");
  const [isBatchGenerating, setIsBatchGenerating] = useState(false);
  const [batchProgress, setBatchProgress] = useState("");
  const [audioCache, setAudioCache] = useState<Record<string, string>>({});
  const [currentQueue, setCurrentQueue] = useState<number[]>([]);
  const [playbackError, setPlaybackError] = useState("");
  const [singlePlayError, setSinglePlayError] = useState("");
  const [staleAudioIds, setStaleAudioIds] = useState<string[]>([]);

  const errorClearTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const singleErrorClearTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pauseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastOpacity = useRef(new Animated.Value(0)).current;

  const BETWEEN_TRACK_PAUSE_MS = 4000;

  const audioRef = useRef<any>(null);
  const stoppedRef = useRef(false);
  const currentIndexRef = useRef(-1);
  const selectedVoiceTypeRef = useRef<VoiceType>("female");
  const customVoiceRef = useRef<CustomVoice | null>(null);
  const queueRef = useRef<number[]>([]);
  const queuePosRef = useRef(-1);
  const loopModeRef = useRef<LoopMode>("off");

  useEffect(() => { loopModeRef.current = loopMode; }, [loopMode]);
  useEffect(() => { selectedVoiceTypeRef.current = selectedVoiceType; }, [selectedVoiceType]);
  useEffect(() => { customVoiceRef.current = customVoice; }, [customVoice]);

  useEffect(() => {
    return () => {
      if (errorClearTimer.current) clearTimeout(errorClearTimer.current);
      if (singleErrorClearTimer.current) clearTimeout(singleErrorClearTimer.current);
      if (pauseTimerRef.current) clearTimeout(pauseTimerRef.current);
    };
  }, []);

  // Restore saved custom voice, THEN purge stale audio.
  // Must run in this order: if purge runs first without the restored voiceId,
  // all custom-voice cache files would be incorrectly treated as stale and deleted.
  useEffect(() => {
    AsyncStorage.getItem(STORAGE_KEY_VOICE).then((val) => {
      let restoredVoiceId: string | undefined;
      if (val) {
        try {
          const v = JSON.parse(val);
          setCustomVoiceState(v);
          setSelectedVoiceTypeState("custom");
          selectedVoiceTypeRef.current = "custom";
          customVoiceRef.current = v;
          restoredVoiceId = v.voiceId;
        } catch {}
      }
      // Purge AFTER voice is restored so the valid key set includes custom-voice files
      const validKeys = buildValidCacheKeySet(restoredVoiceId);
      purgeStaleAudioCache(validKeys).then((stale) => {
        if (stale.length > 0) {
          console.log(`[AudioGen] Stale audio detected for: ${stale.join(", ")}`);
          setStaleAudioIds(stale);
        }
      });
    });
  }, []);

  // ─── Toast helpers ────────────────────────────────────────────────────────

  const showPlaybackError = useCallback(
    (msg: string) => {
      if (errorClearTimer.current) clearTimeout(errorClearTimer.current);
      setPlaybackError(msg);
      Animated.sequence([
        Animated.timing(toastOpacity, { toValue: 1, duration: 200, useNativeDriver: true }),
        Animated.delay(3800),
        Animated.timing(toastOpacity, { toValue: 0, duration: 300, useNativeDriver: true }),
      ]).start();
      errorClearTimer.current = setTimeout(() => setPlaybackError(""), 4300);
    },
    [toastOpacity]
  );

  const showSinglePlayError = useCallback((msg: string) => {
    if (singleErrorClearTimer.current) clearTimeout(singleErrorClearTimer.current);
    setSinglePlayError(msg);
    singleErrorClearTimer.current = setTimeout(() => setSinglePlayError(""), 5000);
  }, []);

  // ─── Voice persistence ────────────────────────────────────────────────────

  const setCustomVoice = useCallback((v: CustomVoice | null) => {
    setCustomVoiceState(v);
    if (v) AsyncStorage.setItem(STORAGE_KEY_VOICE, JSON.stringify(v));
    else AsyncStorage.removeItem(STORAGE_KEY_VOICE);

    // Purge audio files cached for the old voice — they're now stale.
    // The new voice (or absence of one) determines which keys remain valid:
    // female + male entries are always kept; the new customVoiceId's entries
    // are added too. Anything else (old custom voice files) gets deleted.
    const validKeys = buildValidCacheKeySet(v?.voiceId);
    purgeStaleAudioCache(validKeys).then((stale) => {
      if (stale.length > 0) {
        console.log(
          `[AudioGen] Stale audio purged after voice change: ${stale.join(", ")}`
        );
        setStaleAudioIds(stale);
      }
    });
  }, []);

  const setSelectedVoiceType = useCallback((v: VoiceType) => {
    setSelectedVoiceTypeState(v);
    console.log(`[Player] Voice switched to "${v}"`);
  }, []);

  const setLoopMode = useCallback((m: LoopMode) => {
    setLoopModeState(m);
    console.log(`[Player] Loop mode changed: "${m}"`);
  }, []);

  const toggleLoopMode = useCallback(() => {
    setLoopModeState((prev) => {
      const next: LoopMode =
        prev === "off" ? "one" : prev === "one" ? "queue" : "off";
      console.log(`[Player] Loop mode toggled: "${prev}" → "${next}"`);
      return next;
    });
  }, []);

  // ─── Audio generation ─────────────────────────────────────────────────────

  const generateAudio = useCallback(
    async (meditationId: string): Promise<string | null> => {
      const vt = selectedVoiceTypeRef.current;
      const cv = customVoiceRef.current;
      const meditation = MEDITATIONS.find((m) => m.id === meditationId);
      if (!meditation) return null;

      const handleRetry = (attempt: number) => {
        setGenerationProgress(`Retrying "${meditation.title}"… (attempt ${attempt})`);
      };

      const cacheKey = audioCacheKey(
        meditationId,
        vt,
        meditation.textVersion,
        cv?.voiceId
      );

      // Pre-generation duplicate check — if we already have saved audio for
      // this exact meditation+voice, use it and skip the API call.
      const alreadySaved = await getSavedAudio(cacheKey);
      if (alreadySaved) {
        console.log(`Using saved audio: "${meditationId}"`);
        setAudioCache((prev) => ({ ...prev, [cacheKey]: alreadySaved }));
        setStaleAudioIds((prev) => prev.filter((id) => id !== meditationId));
        return alreadySaved;
      }

      // Default voices (female/male) come from the server-cached endpoint —
      // the Expo client never calls ElevenLabs for them. Free-version gating
      // applies only to custom-voice generation.
      if (vt !== "custom" || !cv) {
        try {
          const { uri, source } = await getPlayableAudioForMeditation(
            meditationId,
            vt,
            meditation.textVersion,
            cv?.voiceId,
            BASE_URL,
            meditation.defaultAudioUrl,
            handleRetry
          );

          if (uri) {
            console.log(`Using default audio: "${meditationId}"`);
            setAudioCache((prev) => ({ ...prev, [cacheKey]: uri }));
            setStaleAudioIds((prev) => prev.filter((id) => id !== meditationId));
            if (source === "generated") {
              console.log(`[AudioGen] Default audio cached: "${meditationId}"`);
            }
          }
          return uri;
        } catch (err) {
          console.error(
            `[AudioGen] generateAudio (default) crashed for "${meditationId}":`,
            err
          );
          return null;
        }
      }

      // Custom voice path — enforce the one-free-generation rule.
      const voiceKey = cv.voiceId;

      // The free-generation flag is the source of truth for blocking. We only
      // reach this point if the saved cache lookup above missed; if the user
      // has already used their free generation, block here (regardless of
      // whether a stale generatedAudioRecords entry still exists). The
      // playback path will fall back to default audio.
      if (await getFreeVoiceGenerationUsed()) {
        const reason = (await hasGeneratedAudioRecord(meditationId, voiceKey))
          ? "free generation already used; saved audio missing — falling back"
          : "free generation already used";
        console.log(`Generation blocked: "${meditationId}" (${reason})`);
        showSinglePlayError("You have already generated your free meditation");
        return null;
      }

      console.log(`Generating meditation: "${meditationId}" in custom voice`);
      try {
        const data = await generateAudioFromAPI(
          meditationId,
          "custom",
          voiceKey,
          BASE_URL,
          handleRetry
        );
        if (!data) {
          console.warn(`[AudioGen] Generation failed for "${meditationId}"`);
          return null;
        }
        const uri = await saveGeneratedAudio(cacheKey, data);
        await setFreeVoiceGenerationUsed(true);
        await addGeneratedAudioRecord(meditationId, voiceKey);
        setAudioCache((prev) => ({ ...prev, [cacheKey]: uri }));
        setStaleAudioIds((prev) => prev.filter((id) => id !== meditationId));
        console.log(`[AudioGen] Audio generated and cached: "${meditationId}"`);
        return uri;
      } catch (err) {
        console.error(`[AudioGen] generateAudio crashed for "${meditationId}":`, err);
        return null;
      }
    },
    [setGenerationProgress, showSinglePlayError]
  );

  const generateMissingAudiosForUser = useCallback(
    async (voiceId: string, voiceType: VoiceType): Promise<void> => {
      // Free-version rule: a user is allowed exactly ONE custom-voice
      // generation. Instead of batch-generating every meditation in the
      // user's voice (which would burn multiple ElevenLabs calls), we
      // generate at most ONE — the first meditation that doesn't already
      // have saved audio. All other meditations fall back to default audio
      // at playback time.
      if (voiceType !== "custom") {
        // Default voices are served from the server-cached endpoint.
        // No client-side batch generation is needed.
        console.log(
          `[AudioGen] Skipping batch generation for default voice "${voiceType}"`
        );
        return;
      }

      if (await getFreeVoiceGenerationUsed()) {
        console.log(
          `Generation blocked: batch (free generation already used, voice="${voiceId}")`
        );
        return;
      }

      const freeMeditations: MeditationRef[] = MEDITATIONS.filter(
        (m) => m.isFree && m.isActive
      );

      // Pick the first meditation that does not already have saved audio
      // for this voice. If they're all already saved, there's nothing to do.
      let target: MeditationRef | undefined;
      let targetTextVersion = "";
      for (const m of freeMeditations) {
        const tv = TEXT_VERSIONS[m.id] ?? hashText(m.text);
        const ck = audioCacheKey(m.id, "custom", tv, voiceId);
        const saved = await getSavedAudio(ck);
        if (!saved) {
          target = m;
          targetTextVersion = tv;
          break;
        }
      }

      if (!target) {
        console.log(`[AudioGen] Batch skipped: all meditations already saved`);
        return;
      }

      setIsBatchGenerating(true);
      setBatchProgress(`Generating "${target.title}"…`);
      console.log(
        `Generating meditation: "${target.id}" in custom voice (one-time free generation)`
      );

      try {
        const data = await generateAudioFromAPI(
          target.id,
          "custom",
          voiceId,
          BASE_URL
        );
        if (data) {
          const ck = audioCacheKey(target.id, "custom", targetTextVersion, voiceId);
          const uri = await saveGeneratedAudio(ck, data);
          await setFreeVoiceGenerationUsed(true);
          await addGeneratedAudioRecord(target.id, voiceId);
          setAudioCache((prev) => ({ ...prev, [ck]: uri }));
          console.log(`[AudioGen] Audio generated and cached: "${target.id}"`);
        } else {
          console.warn(`[AudioGen] Batch generation failed for "${target.id}"`);
        }
      } catch (err) {
        console.warn(`[AudioGen] Batch generation error for "${target.id}":`, err);
      }

      setIsBatchGenerating(false);
      setBatchProgress("");
    },
    []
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
        import("expo-av").then(({ Audio }) => {
          Audio.setAudioModeAsync({
            playsInSilentModeIOS: true,
            staysActiveInBackground: true,
            shouldDuckAndroid: false,
          })
            .then(() => {
              if (audioRef.current) {
                audioRef.current.unloadAsync?.().catch(() => {});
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
            .catch(reject);
        }).catch(() => setTimeout(resolve, 3000));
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
    console.log("[Player] Playback stopped");
  }, []);

  const pause = useCallback(() => {
    if (!isPlaying || isPaused) return;
    setIsPaused(true);
    if (Platform.OS === "web" && audioRef.current instanceof Audio) {
      audioRef.current.pause();
    } else if (audioRef.current?.pauseAsync) {
      audioRef.current.pauseAsync().catch(() => {});
    }
    console.log("[Player] Playback paused");
  }, [isPlaying, isPaused]);

  const resume = useCallback(() => {
    if (!isPlaying || !isPaused) return;
    setIsPaused(false);
    if (Platform.OS === "web" && audioRef.current instanceof Audio) {
      audioRef.current.play().catch(() => {});
    } else if (audioRef.current?.playAsync) {
      audioRef.current.playAsync().catch(() => {});
    }
    console.log("[Player] Playback resumed");
  }, [isPlaying, isPaused]);

  // ─── Queue engine ─────────────────────────────────────────────────────────

  const sleepGuarded = useCallback((ms: number): Promise<void> => {
    return new Promise((resolve) => {
      pauseTimerRef.current = setTimeout(() => {
        pauseTimerRef.current = null;
        resolve();
      }, ms);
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

      const vt = selectedVoiceTypeRef.current;
      const cv = customVoiceRef.current;
      const cacheKey = audioCacheKey(meditation.id, vt, meditation.textVersion, cv?.voiceId);

      // Check mem-cache first for instant play
      let audioUrl: string | null = _memCache[cacheKey] ?? null;

      if (!audioUrl) {
        // Playback-safe path: only loads saved audio or falls back to default.
        // It NEVER calls the ElevenLabs /generate endpoint, satisfying the
        // free-version rule that pressing play must not trigger generation.
        setGenerationProgress(`Preparing "${meditation.title}"…`);
        setIsGenerating(true);
        const { uri, source } = await getPlaybackAudioForMeditation(
          meditation.id,
          vt,
          meditation.textVersion,
          cv?.voiceId,
          BASE_URL
        );
        audioUrl = uri;
        if (uri) {
          if (source === "saved") {
            console.log(`Using saved audio: "${meditation.id}"`);
          } else if (source === "default") {
            console.log(`Using default audio: "${meditation.id}"`);
          }
          setAudioCache((prev) => ({ ...prev, [cacheKey]: uri }));
        }
        setIsGenerating(false);
        setGenerationProgress("");
      } else {
        console.log(`Using saved audio: "${meditation.id}" (mem-cache)`);
      }

      if (stoppedRef.current) return;

      const nextPos = queuePos + 1;

      if (stoppedRef.current) return;

      if (!audioUrl) {
        const newConsecutive = consecutiveFailures + 1;

        if (newConsecutive >= queue.length) {
          showPlaybackError(
            "Audio generation failed for all meditations. Check your connection and try again."
          );
          setIsPlaying(false);
          setCurrentMeditationIndex(-1);
          currentIndexRef.current = -1;
          queuePosRef.current = -1;
          return;
        }

        console.log(`[Player] Skipping "${meditation.title}" — audio unavailable`);
        showPlaybackError(
          `"${meditation.title}" was skipped — audio unavailable. Check your connection.`
        );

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
        console.error("[Player] Queue playback error:", err);
      }

      if (stoppedRef.current) return;

      const mode = loopModeRef.current;

      if (mode === "one") {
        console.log(`[Player] Track ended. Looping one: "${meditation.title}"`);
        runQueueFrom(queuePos, 0);
      } else if (nextPos < queue.length) {
        const nextMeditation = MEDITATIONS[queue[nextPos]];
        console.log(
          `[Player] Track ended. Pausing before next: "${nextMeditation?.title ?? "unknown"}"`
        );
        await sleepGuarded(BETWEEN_TRACK_PAUSE_MS);
        if (stoppedRef.current) return;
        console.log(`[Player] Playing next: "${nextMeditation?.title ?? "unknown"}"`);
        runQueueFrom(nextPos, 0);
      } else if (mode === "queue") {
        console.log(`[Player] Track ended. Pausing before looping queue from start`);
        await sleepGuarded(BETWEEN_TRACK_PAUSE_MS);
        if (stoppedRef.current) return;
        console.log(`[Player] Looping queue from start`);
        runQueueFrom(0, 0);
      } else {
        console.log(`[Player] Track ended. Queue complete.`);
        setIsPlaying(false);
        setCurrentMeditationIndex(-1);
        currentIndexRef.current = -1;
        queuePosRef.current = -1;
      }
    },
    [playAudioUrl, showPlaybackError, sleepGuarded]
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

      const firstTitle = MEDITATIONS[indices[0]]?.title ?? "";
      console.log(
        `[Player] Queue started: ${indices.length} track(s), loopMode="${mode}", first="${firstTitle}"`
      );

      runQueueFrom(0);
    },
    [stopPlayback, runQueueFrom]
  );

  // Seek to specific queue position
  const seekToQueuePos = useCallback(
    (pos: number) => {
      const queue = queueRef.current;
      if (pos < 0 || pos >= queue.length) return;

      // Stop current audio then re-enter the queue at new position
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
    [runQueueFrom]
  );

  const nextTrack_action = useCallback(() => {
    const queue = queueRef.current;
    const nextPos = queuePosRef.current + 1;
    if (nextPos < queue.length) {
      console.log(`[Player] User skipped to next track`);
      seekToQueuePos(nextPos);
    } else if (loopModeRef.current === "queue") {
      seekToQueuePos(0);
    }
  }, [seekToQueuePos]);

  const previousTrack = useCallback(() => {
    const prevPos = queuePosRef.current - 1;
    if (prevPos >= 0) {
      console.log(`[Player] User skipped to previous track`);
      seekToQueuePos(prevPos);
    }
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
      // Do NOT override loopMode — preserve what the user configured
      setCurrentQueue([index]);
      setCurrentMeditationIndex(index);
      currentIndexRef.current = index;
      setIsPlaying(true);

      const vt = selectedVoiceTypeRef.current;
      const cv = customVoiceRef.current;
      const cacheKey = audioCacheKey(meditation.id, vt, meditation.textVersion, cv?.voiceId);

      let audioUrl: string | null = _memCache[cacheKey] ?? null;

      if (!audioUrl) {
        // Playback-safe: never triggers ElevenLabs /generate.
        setGenerationProgress(`Preparing "${meditation.title}"…`);
        setIsGenerating(true);
        const { uri, source } = await getPlaybackAudioForMeditation(
          meditation.id,
          vt,
          meditation.textVersion,
          cv?.voiceId,
          BASE_URL
        );
        audioUrl = uri;
        if (uri) {
          if (source === "saved") {
            console.log(`Using saved audio: "${meditation.id}"`);
          } else if (source === "default") {
            console.log(`Using default audio: "${meditation.id}"`);
          }
          setAudioCache((prev) => ({ ...prev, [cacheKey]: uri }));
        }
        setIsGenerating(false);
        setGenerationProgress("");
      } else {
        console.log(`Using saved audio: "${meditation.id}" (mem-cache)`);
      }

      if (!audioUrl || stoppedRef.current) {
        if (!audioUrl) {
          console.log(`[Player] Single play failed for "${meditation.title}"`);
          showSinglePlayError(
            `Could not generate audio for "${meditation.title}". Check your connection and try again.`
          );
        }
        setIsPlaying(false);
        setCurrentMeditationIndex(-1);
        currentIndexRef.current = -1;
        return;
      }

      // Play loop: respects loop-one mode — keeps playing until stopped or loop mode changes
      while (!stoppedRef.current) {
        try {
          await playAudioUrl(audioUrl);
        } catch (err) {
          console.error("[Player] Single play error:", err);
          break;
        }
        if (stoppedRef.current) break;
        if (loopModeRef.current === "one") {
          console.log(`[Player] Track ended. Looping one.`);
          continue;
        }
        break;
      }

      if (!stoppedRef.current) {
        console.log(`[Player] Track ended. Queue complete.`);
        setIsPlaying(false);
        setCurrentMeditationIndex(-1);
        currentIndexRef.current = -1;
      }
    },
    [stopPlayback, playAudioUrl, showSinglePlayError]
  );

  const loopMeditation = useCallback(
    (index: number) => {
      // Set loopModeRef synchronously so playMeditation picks it up immediately
      loopModeRef.current = "one";
      setLoopModeState("one");
      playMeditation(index);
      console.log(`[Player] loopMeditation: index=${index} — loop-one started`);
    },
    [playMeditation]
  );

  const addToQueue = useCallback(
    (index: number) => {
      if (index < 0 || index >= MEDITATIONS.length) return;
      const queue = queueRef.current;
      if (queue.length === 0 || !isPlaying) {
        // No active queue — start a new single-item queue
        stoppedRef.current = false;
        const newQueue = [index];
        queueRef.current = newQueue;
        queuePosRef.current = 0;
        setCurrentQueue(newQueue);
        runQueueFrom(0);
        console.log(`[Player] addToQueue: started new queue with index=${index}`);
      } else {
        // Append to end of existing queue
        const newQueue = [...queue, index];
        queueRef.current = newQueue;
        setCurrentQueue(newQueue);
        console.log(
          `[Player] addToQueue: appended index=${index}, queue length=${newQueue.length}`
        );
      }
    },
    [isPlaying, runQueueFrom]
  );

  const clearQueue = useCallback(() => {
    stopPlayback();
    console.log("[Player] Queue cleared");
  }, [stopPlayback]);

  const removeFromQueue = useCallback(
    (meditationIndex: number) => {
      const queue = [...queueRef.current];
      const pos = queue.indexOf(meditationIndex);
      if (pos === -1) return;

      const currentQueuePos = queuePosRef.current;
      const newQueue = queue.filter((_, i) => i !== pos);

      if (pos === currentQueuePos) {
        // Removing the currently playing track — advance to next or stop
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
      console.log(
        `[Player] removeFromQueue: removed meditationIndex=${meditationIndex}, queue length=${newQueue.length}`
      );
    },
    [seekToQueuePos, stopPlayback]
  );

  const playAll = useCallback(() => {
    const allIndices = MEDITATIONS.map((_, i) => i);
    startQueue(allIndices, false);
  }, [startQueue]);

  const loopAll = useCallback(() => {
    const allIndices = MEDITATIONS.map((_, i) => i);
    startQueue(allIndices, true);
  }, [startQueue]);

  const playCategory = useCallback(
    (category: MeditationCategory) => {
      const indices = MEDITATIONS.map((m, i) =>
        m.category === category ? i : -1
      ).filter((i) => i !== -1);
      startQueue(indices, false);
    },
    [startQueue]
  );

  const loopCategory = useCallback(
    (category: MeditationCategory) => {
      const indices = MEDITATIONS.map((m, i) =>
        m.category === category ? i : -1
      ).filter((i) => i !== -1);
      startQueue(indices, true);
    },
    [startQueue]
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

  // ─── Provider ─────────────────────────────────────────────────────────────

  return (
    <MeditationContext.Provider
      value={{
        meditations: MEDITATIONS,
        selectedVoiceType,
        setSelectedVoiceType,
        customVoice,
        setCustomVoice,
        currentMeditationIndex,
        currentTrack,
        nextTrack,
        isPlaying,
        isPaused,
        loopMode,
        setLoopMode,
        isGenerating,
        generationProgress,
        isBatchGenerating,
        batchProgress,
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
        toggleLoopMode,
        nextTrack_action,
        previousTrack,
        audioCache,
        generateAudio,
        generateMissingAudiosForUser,
        playbackError,
        singlePlayError,
        staleAudioIds,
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
