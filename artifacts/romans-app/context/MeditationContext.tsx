import AsyncStorage from "@react-native-async-storage/async-storage";
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Animated, Platform, StyleSheet, Text, View } from "react-native";

export type MeditationCategory = "Peace" | "Anxiety" | "Grief" | "Confidence";

export interface Meditation {
  id: string;
  title: string;
  scripture: string;
  text: string;
  category: MeditationCategory;
}

export const CATEGORY_META: Record<MeditationCategory, { subtitle: string }> = {
  Peace:      { subtitle: "Find stillness and rest" },
  Anxiety:    { subtitle: "Release worry, receive peace" },
  Grief:      { subtitle: "Heal and let go" },
  Confidence: { subtitle: "Walk in strength and wisdom" },
};

export const MEDITATIONS: Meditation[] = [
  {
    id: "peace",
    title: "Peace Guards My Mind",
    scripture: "Psalm 46:10",
    text: "I am still because God is with me. I am anxious for nothing. My Father provides everything I need. I lack nothing. and my mind rests in peace.",
    category: "Peace",
  },
  {
    id: "perfect-love",
    title: "Perfect Love Casts Out Fear",
    scripture: "1 John 4:18",
    text: "There is no fear in perfect love. because perfect love casts out all my fear. and I live fearless because I am in perfect love. free from torment and fear. There is no fear in perfect love because perfect love casts out all my fear.",
    category: "Anxiety",
  },
  {
    id: "yesterday",
    title: "Yesterday Is Gone",
    scripture: "2 Peter 3:8",
    text: "One day with the Lord is as a thousand years. and a thousand years are as one day. so yesterday is gone. I forgive and forget. and I walk forward in peace. Yesterday is gone and I forgive and forget.",
    category: "Grief",
  },
  {
    id: "strength",
    title: "Strength in Christ",
    scripture: "Philippians 4:13",
    text: "I have strength in Christ. because Jesus has suffered through every tribulation for me. conquered the darkness for me. and strengthens me from within. so I do not break. I do not quit. I have strength in Christ.",
    category: "Confidence",
  },
];

export type VoiceType = "female" | "male" | "custom";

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
  isPlaying: boolean;
  isLooping: boolean;
  setIsLooping: (v: boolean) => void;
  isGenerating: boolean;
  generationProgress: string;

  currentQueue: number[];
  isLoopingQueue: boolean;

  startQueue: (indices: number[], loop: boolean) => void;
  stopPlayback: () => void;
  playMeditation: (index: number) => void;
  playAll: () => void;
  loopAll: () => void;
  playCategory: (category: MeditationCategory) => void;
  loopCategory: (category: MeditationCategory) => void;

  audioCache: Record<string, string>;
  generateAudio: (meditationId: string) => Promise<string | null>;
  playbackError: string;
}

const MeditationContext = createContext<MeditationContextType | null>(null);

const BASE_URL = `https://${process.env.EXPO_PUBLIC_DOMAIN}`;
const STORAGE_KEY_VOICE = "romans_custom_voice";
const WEB_AUDIO_PREFIX = "romans_audio_";

const _memCache: Record<string, string> = {};

/**
 * Simple deterministic 32-bit hash of a string (djb2-style).
 * Used to derive a content-based cache key from each meditation's text so that
 * cached audio is automatically invalidated whenever the text changes — no
 * manual version bump required.
 */
function hashText(text: string): string {
  let h = 0;
  for (let i = 0; i < text.length; i++) {
    h = (Math.imul(31, h) + text.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(16);
}

/**
 * Pre-computed map of meditationId → hash of its text content.
 * Recomputed from source at every app launch; no manual maintenance needed.
 */
const MEDITATION_TEXT_HASHES: Record<string, string> = Object.fromEntries(
  MEDITATIONS.map((m) => [m.id, hashText(m.text)])
);

/**
 * Returns true if a raw cache key (without the WEB_AUDIO_PREFIX) belongs to
 * a current meditation with its current text hash.  Any key that fails this
 * check is stale and should be evicted.
 */
function isValidCacheKey(cacheKey: string): boolean {
  for (const m of MEDITATIONS) {
    if (
      cacheKey.startsWith(`${m.id}_`) &&
      cacheKey.endsWith(`_${MEDITATION_TEXT_HASHES[m.id]}`)
    ) {
      return true;
    }
  }
  return false;
}

function audioCacheKey(meditationId: string, voiceType: VoiceType, customVoiceId?: string) {
  const voiceKey = voiceType === "custom" && customVoiceId ? customVoiceId : voiceType;
  const textHash = MEDITATION_TEXT_HASHES[meditationId] ?? hashText(meditationId);
  return `${meditationId}_${voiceKey}_${textHash}`;
}

async function purgeStaleCache(): Promise<void> {
  if (Platform.OS === "web") {
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key || !key.startsWith(WEB_AUDIO_PREFIX)) continue;
        const cacheKey = key.slice(WEB_AUDIO_PREFIX.length);
        if (!isValidCacheKey(cacheKey)) {
          keysToRemove.push(key);
        }
      }
      for (const key of keysToRemove) {
        localStorage.removeItem(key);
      }
    } catch {}
  } else {
    try {
      const FileSystem = await import("expo-file-system");
      const dir = FileSystem.documentDirectory + "romans_audio/";
      const info = await FileSystem.getInfoAsync(dir);
      if (!info.exists) return;
      const files = await FileSystem.readDirectoryAsync(dir);
      for (const file of files) {
        if (!file.endsWith(".mp3")) continue;
        const cacheKey = file.slice(0, -4); // strip .mp3
        if (!isValidCacheKey(cacheKey)) {
          await FileSystem.deleteAsync(dir + file, { idempotent: true });
        }
      }
    } catch {}
  }
}

async function nativeAudioPath(cacheKey: string): Promise<string> {
  const FileSystem = await import("expo-file-system");
  const dir = FileSystem.documentDirectory + "romans_audio/";
  const info = await FileSystem.getInfoAsync(dir);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  }
  return dir + cacheKey + ".mp3";
}

async function nativeReadCached(cacheKey: string): Promise<string | null> {
  try {
    const FileSystem = await import("expo-file-system");
    const path = await nativeAudioPath(cacheKey);
    const info = await FileSystem.getInfoAsync(path);
    if (info.exists) return path;
    return null;
  } catch {
    return null;
  }
}

async function nativeSaveAudio(cacheKey: string, base64: string): Promise<string> {
  const FileSystem = await import("expo-file-system");
  const path = await nativeAudioPath(cacheKey);
  await FileSystem.writeAsStringAsync(path, base64, {
    encoding: FileSystem.EncodingType.Base64,
  });
  return path;
}

export function MeditationProvider({ children }: { children: React.ReactNode }) {
  const [selectedVoiceType, setSelectedVoiceTypeState] = useState<VoiceType>("female");
  const [customVoice, setCustomVoiceState] = useState<CustomVoice | null>(null);
  const [currentMeditationIndex, setCurrentMeditationIndex] = useState(-1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLooping, setIsLooping] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [generationProgress, setGenerationProgress] = useState("");
  const [audioCache, setAudioCache] = useState<Record<string, string>>({});
  const [currentQueue, setCurrentQueue] = useState<number[]>([]);
  const [isLoopingQueue, setIsLoopingQueue] = useState(false);
  const [playbackError, setPlaybackError] = useState("");

  const errorClearTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastOpacity = useRef(new Animated.Value(0)).current;

  const showPlaybackError = useCallback((msg: string) => {
    if (errorClearTimer.current) clearTimeout(errorClearTimer.current);
    setPlaybackError(msg);
    Animated.sequence([
      Animated.timing(toastOpacity, { toValue: 1, duration: 200, useNativeDriver: true }),
      Animated.delay(3800),
      Animated.timing(toastOpacity, { toValue: 0, duration: 300, useNativeDriver: true }),
    ]).start();
    errorClearTimer.current = setTimeout(() => setPlaybackError(""), 4300);
  }, [toastOpacity]);

  const audioRef = useRef<any>(null);
  const stoppedRef = useRef(false);
  const currentIndexRef = useRef(-1);
  const selectedVoiceTypeRef = useRef<VoiceType>("female");
  const customVoiceRef = useRef<CustomVoice | null>(null);
  const queueRef = useRef<number[]>([]);
  const queuePosRef = useRef(-1);
  const isLoopingQueueRef = useRef(false);
  const loopingRef = useRef(false);

  useEffect(() => { loopingRef.current = isLooping; }, [isLooping]);
  useEffect(() => { selectedVoiceTypeRef.current = selectedVoiceType; }, [selectedVoiceType]);
  useEffect(() => { customVoiceRef.current = customVoice; }, [customVoice]);

  // Clear error dismiss timer on unmount to prevent stale callbacks
  useEffect(() => {
    return () => {
      if (errorClearTimer.current) clearTimeout(errorClearTimer.current);
    };
  }, []);

  // Purge stale / old-version audio cache on first mount
  useEffect(() => {
    purgeStaleCache().catch(() => {});
  }, []);

  useEffect(() => {
    AsyncStorage.getItem(STORAGE_KEY_VOICE).then((val) => {
      if (val) {
        try {
          const v = JSON.parse(val);
          setCustomVoiceState(v);
          // Always activate custom voice on restore so playback uses it immediately
          setSelectedVoiceTypeState("custom");
          selectedVoiceTypeRef.current = "custom";
          customVoiceRef.current = v;
        } catch {}
      }
    });
  }, []);

  const setCustomVoice = useCallback((v: CustomVoice | null) => {
    setCustomVoiceState(v);
    if (v) AsyncStorage.setItem(STORAGE_KEY_VOICE, JSON.stringify(v));
    else AsyncStorage.removeItem(STORAGE_KEY_VOICE);
  }, []);

  const setSelectedVoiceType = useCallback((v: VoiceType) => {
    setSelectedVoiceTypeState(v);
  }, []);

  const generateAudio = useCallback(async (meditationId: string): Promise<string | null> => {
    const vt = selectedVoiceTypeRef.current;
    const cv = customVoiceRef.current;
    const voiceId = vt === "custom" && cv ? cv.voiceId : undefined;
    const voiceType = vt === "custom" ? "female" : vt;
    const cacheKey = audioCacheKey(meditationId, vt, cv?.voiceId);

    if (_memCache[cacheKey]) return _memCache[cacheKey];

    if (Platform.OS !== "web") {
      const cached = await nativeReadCached(cacheKey);
      if (cached) {
        _memCache[cacheKey] = cached;
        setAudioCache((prev) => ({ ...prev, [cacheKey]: cached }));
        return cached;
      }
    } else {
      try {
        const stored = localStorage.getItem(WEB_AUDIO_PREFIX + cacheKey);
        if (stored) {
          _memCache[cacheKey] = stored;
          setAudioCache((prev) => ({ ...prev, [cacheKey]: stored }));
          return stored;
        }
      } catch {}
    }

    try {
      const response = await fetch(`${BASE_URL}/api/meditations/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ meditationId, voiceId, voiceType }),
      });

      if (!response.ok) {
        let errBody = "";
        try { errBody = await response.text(); } catch {}
        console.error(
          `[generateAudio] meditationId="${meditationId}" HTTP ${response.status} — ${errBody.slice(0, 300)}`
        );
        throw new Error(`HTTP ${response.status}: ${errBody.slice(0, 100)}`);
      }

      const arrayBuffer = await response.arrayBuffer();
      const uint8Array = new Uint8Array(arrayBuffer);
      let binary = "";
      for (let i = 0; i < uint8Array.length; i++) binary += String.fromCharCode(uint8Array[i]);
      const base64 = btoa(binary);

      let uri: string;
      if (Platform.OS !== "web") {
        uri = await nativeSaveAudio(cacheKey, base64);
      } else {
        uri = `data:audio/mpeg;base64,${base64}`;
        try { localStorage.setItem(WEB_AUDIO_PREFIX + cacheKey, uri); } catch {}
      }

      _memCache[cacheKey] = uri;
      setAudioCache((prev) => ({ ...prev, [cacheKey]: uri }));
      return uri;
    } catch (err) {
      console.error(`[generateAudio] meditationId="${meditationId}" failed:`, err);
      return null;
    }
  }, []);

  // For queue playback: always honour the currently selected voice, including custom.
  const getQueueAudioUri = useCallback(async (meditationId: string): Promise<string | null> => {
    return generateAudio(meditationId);
  }, [generateAudio]);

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
          }).then(() => {
            if (audioRef.current) {
              audioRef.current.unloadAsync?.().catch(() => {});
            }
            Audio.Sound.createAsync({ uri: url }).then(({ sound }) => {
              audioRef.current = sound;
              sound.setOnPlaybackStatusUpdate((status: any) => {
                if (status.didJustFinish) {
                  sound.unloadAsync().catch(() => {});
                  resolve();
                }
              });
              sound.playAsync().catch(reject);
            }).catch(reject);
          }).catch(reject);
        }).catch(() => setTimeout(resolve, 3000));
      }
    });
  }, []);

  const stopPlayback = useCallback(() => {
    stoppedRef.current = true;
    setIsPlaying(false);
    setCurrentMeditationIndex(-1);
    currentIndexRef.current = -1;
    queuePosRef.current = -1;

    if (Platform.OS === "web" && audioRef.current instanceof Audio) {
      audioRef.current.pause();
      audioRef.current = null;
    } else if (audioRef.current?.unloadAsync) {
      audioRef.current.unloadAsync().catch(() => {});
      audioRef.current = null;
    }
  }, []);

  // Internal: run through the queue starting at queuePos.
  // consecutiveFailures tracks how many items in a row have failed to generate;
  // if it reaches queue.length the entire queue has failed and playback stops.
  const runQueueFrom = useCallback(async (queuePos: number, consecutiveFailures = 0) => {
    const queue = queueRef.current;
    if (queuePos < 0 || queuePos >= queue.length || stoppedRef.current) return;

    const meditationIndex = queue[queuePos];
    const meditation = MEDITATIONS[meditationIndex];
    if (!meditation) return;

    queuePosRef.current = queuePos;
    setCurrentMeditationIndex(meditationIndex);
    currentIndexRef.current = meditationIndex;
    setIsPlaying(true);

    // Attempt 1: cache hit or fresh generation
    let audioUrl = await getQueueAudioUri(meditation.id);

    if (stoppedRef.current) return;

    if (!audioUrl) {
      // Attempt 2: wait 2s then retry once (transient network/rate-limit recovery)
      setGenerationProgress(`Preparing "${meditation.title}"...`);
      setIsGenerating(true);
      await new Promise<void>((resolve) => setTimeout(resolve, 2000));
      if (!stoppedRef.current) {
        setGenerationProgress(`Retrying "${meditation.title}"...`);
        audioUrl = await generateAudio(meditation.id);
      }
      setIsGenerating(false);
      setGenerationProgress("");
    }

    if (stoppedRef.current) return;

    const nextPos = queuePos + 1;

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

      showPlaybackError(
        `Could not generate audio for "${meditation.title}". Check your connection.`
      );

      if (nextPos < queue.length) {
        runQueueFrom(nextPos, newConsecutive);
      } else if (isLoopingQueueRef.current) {
        runQueueFrom(0, newConsecutive);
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
      console.error("Queue playback error", err);
    }

    if (stoppedRef.current) return;

    if (nextPos < queue.length) {
      runQueueFrom(nextPos, 0);
    } else if (isLoopingQueueRef.current) {
      runQueueFrom(0, 0);
    } else {
      setIsPlaying(false);
      setCurrentMeditationIndex(-1);
      currentIndexRef.current = -1;
      queuePosRef.current = -1;
    }
  }, [getQueueAudioUri, generateAudio, playAudioUrl, showPlaybackError]);

  const startQueue = useCallback(async (indices: number[], loop: boolean) => {
    stopPlayback();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    if (indices.length === 0) return;

    stoppedRef.current = false;
    queueRef.current = indices;
    isLoopingQueueRef.current = loop;
    setCurrentQueue(indices);
    setIsLoopingQueue(loop);

    runQueueFrom(0);
  }, [stopPlayback, runQueueFrom]);

  // Individual meditation tap — plays just that one, no loop
  const playMeditation = useCallback(async (index: number) => {
    const meditation = MEDITATIONS[index];
    if (!meditation) return;

    stopPlayback();
    stoppedRef.current = false;

    queueRef.current = [index];
    queuePosRef.current = 0;
    isLoopingQueueRef.current = false;
    setCurrentQueue([index]);
    setIsLoopingQueue(false);

    setCurrentMeditationIndex(index);
    currentIndexRef.current = index;
    setIsPlaying(true);

    const vt = selectedVoiceTypeRef.current;
    const cv = customVoiceRef.current;
    const cacheKey = audioCacheKey(meditation.id, vt, cv?.voiceId);

    let audioUrl = _memCache[cacheKey];
    if (!audioUrl) {
      setGenerationProgress(`Preparing "${meditation.title}"...`);
      setIsGenerating(true);
      audioUrl = await generateAudio(meditation.id) ?? "";
      setIsGenerating(false);
      setGenerationProgress("");
    }

    if (!audioUrl || stoppedRef.current) return;

    try {
      await playAudioUrl(audioUrl);
    } catch (err) {
      console.error("Playback error", err);
    }

    if (!stoppedRef.current) {
      setIsPlaying(false);
      setCurrentMeditationIndex(-1);
      currentIndexRef.current = -1;
    }
  }, [stopPlayback, generateAudio, playAudioUrl]);

  const playAll = useCallback(() => {
    const allIndices = MEDITATIONS.map((_, i) => i);
    startQueue(allIndices, false);
  }, [startQueue]);

  const loopAll = useCallback(() => {
    const allIndices = MEDITATIONS.map((_, i) => i);
    startQueue(allIndices, true);
  }, [startQueue]);

  const playCategory = useCallback((category: MeditationCategory) => {
    const indices = MEDITATIONS
      .map((m, i) => (m.category === category ? i : -1))
      .filter((i) => i !== -1);
    startQueue(indices, false);
  }, [startQueue]);

  const loopCategory = useCallback((category: MeditationCategory) => {
    const indices = MEDITATIONS
      .map((m, i) => (m.category === category ? i : -1))
      .filter((i) => i !== -1);
    startQueue(indices, true);
  }, [startQueue]);

  return (
    <MeditationContext.Provider
      value={{
        meditations: MEDITATIONS,
        selectedVoiceType,
        setSelectedVoiceType,
        customVoice,
        setCustomVoice,
        currentMeditationIndex,
        isPlaying,
        isLooping,
        setIsLooping,
        isGenerating,
        generationProgress,
        currentQueue,
        isLoopingQueue,
        startQueue,
        stopPlayback,
        playMeditation,
        playAll,
        loopAll,
        playCategory,
        loopCategory,
        audioCache,
        generateAudio,
        playbackError,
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
