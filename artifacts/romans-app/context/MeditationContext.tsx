import AsyncStorage from "@react-native-async-storage/async-storage";
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Platform } from "react-native";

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
    text: "I am still because I know God is with me, I am anxious for nothing, my Father provides everything I need, I lack nothing, and my mind rests in peace. I am still because I know God is with me.",
    category: "Peace",
  },
  {
    id: "forgive",
    title: "I Forgive Everyone",
    scripture: "Mark 11:25",
    text: "I forgive all, I forgive everyone for everything, I release every offense, my heart becomes light and free, and compassion fills me completely. I forgive all and I let it go.",
    category: "Grief",
  },
  {
    id: "anger",
    title: "I Am Slow to Anger",
    scripture: "Proverbs 15:18",
    text: "I am slow to anger, I do not stir up strife, I choose peace, I respond with wisdom, and calmness guides my reactions. I am slow to anger and peace leads me.",
    category: "Confidence",
  },
  {
    id: "anxiety",
    title: "I Cast My Cares on God",
    scripture: "1 Peter 5:7",
    text: "I cast every worry on God because He cares for me deeply, I release anxiety and receive His peace, my mind is calm and my heart is settled in His care.",
    category: "Anxiety",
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
}

const MeditationContext = createContext<MeditationContextType | null>(null);

const BASE_URL = `https://${process.env.EXPO_PUBLIC_DOMAIN}`;
const STORAGE_KEY_VOICE = "romans_custom_voice";
const WEB_AUDIO_PREFIX = "romans_audio_";

const _memCache: Record<string, string> = {};

function audioCacheKey(meditationId: string, voiceType: VoiceType, customVoiceId?: string) {
  const voiceKey = voiceType === "custom" && customVoiceId ? customVoiceId : voiceType;
  return `${meditationId}_${voiceKey}`;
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

  useEffect(() => {
    AsyncStorage.getItem(STORAGE_KEY_VOICE).then((val) => {
      if (val) {
        try { setCustomVoiceState(JSON.parse(val)); } catch {}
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

      if (!response.ok) throw new Error(`HTTP ${response.status}`);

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
      console.error("generateAudio error", err);
      return null;
    }
  }, []);

  // For queue playback: use user voice if cached, otherwise fall back to default voice.
  // Never auto-generates the custom voice.
  const getQueueAudioUri = useCallback(async (meditationId: string): Promise<string | null> => {
    const vt = selectedVoiceTypeRef.current;
    const cv = customVoiceRef.current;

    if (vt === "custom" && cv) {
      const customKey = audioCacheKey(meditationId, "custom", cv.voiceId);

      // Check memory cache
      if (_memCache[customKey]) return _memCache[customKey];

      // Check persistent storage
      if (Platform.OS !== "web") {
        const cached = await nativeReadCached(customKey);
        if (cached) {
          _memCache[customKey] = cached;
          setAudioCache((prev) => ({ ...prev, [customKey]: cached }));
          return cached;
        }
      } else {
        try {
          const stored = localStorage.getItem(WEB_AUDIO_PREFIX + customKey);
          if (stored) {
            _memCache[customKey] = stored;
            setAudioCache((prev) => ({ ...prev, [customKey]: stored }));
            return stored;
          }
        } catch {}
      }

      // Custom not cached — fall back to default female voice
      const fallbackKey = audioCacheKey(meditationId, "female");
      if (_memCache[fallbackKey]) return _memCache[fallbackKey];

      // Generate default voice on demand
      try {
        const response = await fetch(`${BASE_URL}/api/meditations/generate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ meditationId, voiceType: "female" }),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const arrayBuffer = await response.arrayBuffer();
        const uint8Array = new Uint8Array(arrayBuffer);
        let binary = "";
        for (let i = 0; i < uint8Array.length; i++) binary += String.fromCharCode(uint8Array[i]);
        const base64 = btoa(binary);
        let uri: string;
        if (Platform.OS !== "web") {
          uri = await nativeSaveAudio(fallbackKey, base64);
        } else {
          uri = `data:audio/mpeg;base64,${base64}`;
          try { localStorage.setItem(WEB_AUDIO_PREFIX + fallbackKey, uri); } catch {}
        }
        _memCache[fallbackKey] = uri;
        setAudioCache((prev) => ({ ...prev, [fallbackKey]: uri }));
        return uri;
      } catch (err) {
        console.error("getQueueAudioUri fallback error", err);
        return null;
      }
    }

    // female or male: use generateAudio as normal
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

  // Internal: run through the queue starting at queuePos
  const runQueueFrom = useCallback(async (queuePos: number) => {
    const queue = queueRef.current;
    if (queuePos < 0 || queuePos >= queue.length || stoppedRef.current) return;

    const meditationIndex = queue[queuePos];
    const meditation = MEDITATIONS[meditationIndex];
    if (!meditation) return;

    queuePosRef.current = queuePos;
    setCurrentMeditationIndex(meditationIndex);
    currentIndexRef.current = meditationIndex;
    setIsPlaying(true);

    let audioUrl = await getQueueAudioUri(meditation.id);

    if (stoppedRef.current) return;

    if (!audioUrl) {
      setGenerationProgress(`Preparing "${meditation.title}"...`);
      setIsGenerating(true);
      audioUrl = await generateAudio(meditation.id);
      setIsGenerating(false);
      setGenerationProgress("");
    }

    if (!audioUrl || stoppedRef.current) return;

    try {
      await playAudioUrl(audioUrl);
    } catch (err) {
      console.error("Queue playback error", err);
    }

    if (stoppedRef.current) return;

    const nextPos = queuePos + 1;
    if (nextPos < queue.length) {
      runQueueFrom(nextPos);
    } else if (isLoopingQueueRef.current) {
      runQueueFrom(0);
    } else {
      setIsPlaying(false);
      setCurrentMeditationIndex(-1);
      currentIndexRef.current = -1;
      queuePosRef.current = -1;
    }
  }, [getQueueAudioUri, generateAudio, playAudioUrl]);

  const startQueue = useCallback((indices: number[], loop: boolean) => {
    stopPlayback();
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
      }}
    >
      {children}
    </MeditationContext.Provider>
  );
}

export function useMeditation() {
  const ctx = useContext(MeditationContext);
  if (!ctx) throw new Error("useMeditation must be used inside MeditationProvider");
  return ctx;
}
