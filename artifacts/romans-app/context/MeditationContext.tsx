import AsyncStorage from "@react-native-async-storage/async-storage";
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Alert, Platform } from "react-native";

export interface Meditation {
  id: string;
  title: string;
  scripture: string;
  text: string;
}

export const MEDITATIONS: Meditation[] = [
  {
    id: "peace",
    title: "Peace Guards My Mind",
    scripture: "Psalm 46:10",
    text: "I am still because I know God is with me, I am anxious for nothing, my Father provides everything I need, I lack nothing, and my mind rests in peace. I am still because I know God is with me.",
  },
  {
    id: "forgive",
    title: "I Forgive Everyone",
    scripture: "Mark 11:25",
    text: "I forgive all, I forgive everyone for everything, I release every offense, my heart becomes light and free, and compassion fills me completely. I forgive all and I let it go.",
  },
  {
    id: "anger",
    title: "I Am Slow to Anger",
    scripture: "Proverbs 15:18",
    text: "I am slow to anger, I do not stir up strife, I choose peace, I respond with wisdom, and calmness guides my reactions. I am slow to anger and peace leads me.",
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

  playAll: () => void;
  stopPlayback: () => void;
  playMeditation: (index: number) => void;

  audioCache: Record<string, string>;
  generateAudio: (meditationId: string) => Promise<string | null>;
}

const MeditationContext = createContext<MeditationContextType | null>(null);

const BASE_URL = `https://${process.env.EXPO_PUBLIC_DOMAIN}`;
const STORAGE_KEY_VOICE = "romans_custom_voice";
// Web: store base64 data URIs in localStorage keyed by cacheKey
const WEB_AUDIO_PREFIX = "romans_audio_";

// Build a stable cache key from voice selection
function audioCacheKey(meditationId: string, voiceType: VoiceType, customVoiceId?: string) {
  const voiceKey = voiceType === "custom" && customVoiceId ? customVoiceId : voiceType;
  return `${meditationId}_${voiceKey}`;
}

// Native: file path in document directory
async function nativeAudioPath(cacheKey: string): Promise<string> {
  const FileSystem = await import("expo-file-system");
  const dir = FileSystem.documentDirectory + "romans_audio/";
  // Ensure directory exists
  const info = await FileSystem.getInfoAsync(dir);
  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  }
  return dir + cacheKey + ".mp3";
}

// Native: read existing file if it exists, return file URI or null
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

// Native: save base64 audio to file, return file URI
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
  // In-memory map: cacheKey -> playable URI (file:// on native, data: on web)
  const [audioCache, setAudioCache] = useState<Record<string, string>>({});

  const audioRef = useRef<any>(null);
  const loopingRef = useRef(false);
  const stoppedRef = useRef(false);
  const currentIndexRef = useRef(-1);
  const selectedVoiceTypeRef = useRef<VoiceType>("female");
  const customVoiceRef = useRef<CustomVoice | null>(null);

  useEffect(() => { loopingRef.current = isLooping; }, [isLooping]);
  useEffect(() => { selectedVoiceTypeRef.current = selectedVoiceType; }, [selectedVoiceType]);
  useEffect(() => { customVoiceRef.current = customVoice; }, [customVoice]);

  // Load saved voice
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
    // Don't clear cache — we keep all generated audio across voice types
  }, []);

  // Return playable URI for a meditation, from disk/localStorage cache or generate fresh
  const generateAudio = useCallback(async (meditationId: string): Promise<string | null> => {
    const vt = selectedVoiceTypeRef.current;
    const cv = customVoiceRef.current;
    const voiceId = vt === "custom" && cv ? cv.voiceId : undefined;
    const voiceType = vt === "custom" ? "female" : vt;
    const cacheKey = audioCacheKey(meditationId, vt, cv?.voiceId);

    // 1. Already in memory
    if (audioCache[cacheKey]) return audioCache[cacheKey];

    // 2. Check persistent storage
    if (Platform.OS !== "web") {
      const cached = await nativeReadCached(cacheKey);
      if (cached) {
        setAudioCache((prev) => ({ ...prev, [cacheKey]: cached }));
        return cached;
      }
    } else {
      const stored = localStorage.getItem(WEB_AUDIO_PREFIX + cacheKey);
      if (stored) {
        setAudioCache((prev) => ({ ...prev, [cacheKey]: stored }));
        return stored;
      }
    }

    // 3. Generate via API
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

      if (Platform.OS !== "web") {
        // Save to device filesystem — returns a file:// URI
        const filePath = await nativeSaveAudio(cacheKey, base64);
        setAudioCache((prev) => ({ ...prev, [cacheKey]: filePath }));
        return filePath;
      } else {
        const dataUri = `data:audio/mpeg;base64,${base64}`;
        try { localStorage.setItem(WEB_AUDIO_PREFIX + cacheKey, dataUri); } catch {}
        setAudioCache((prev) => ({ ...prev, [cacheKey]: dataUri }));
        return dataUri;
      }
    } catch (err) {
      console.error("generateAudio error", err);
      return null;
    }
  }, [audioCache]);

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

    if (Platform.OS === "web" && audioRef.current instanceof Audio) {
      audioRef.current.pause();
      audioRef.current = null;
    } else if (audioRef.current?.unloadAsync) {
      audioRef.current.unloadAsync().catch(() => {});
      audioRef.current = null;
    }
  }, []);

  const playMeditation = useCallback(async (index: number) => {
    stoppedRef.current = false;
    const meditation = MEDITATIONS[index];
    if (!meditation) return;

    setCurrentMeditationIndex(index);
    currentIndexRef.current = index;
    setIsPlaying(true);

    const vt = selectedVoiceTypeRef.current;
    const cv = customVoiceRef.current;
    const cacheKey = audioCacheKey(meditation.id, vt, cv?.voiceId);

    let audioUrl = audioCache[cacheKey];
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

    if (stoppedRef.current) return;

    const nextIndex = index + 1;
    if (nextIndex < MEDITATIONS.length) {
      playMeditation(nextIndex);
    } else if (loopingRef.current) {
      playMeditation(0);
    } else {
      setIsPlaying(false);
      setCurrentMeditationIndex(-1);
      currentIndexRef.current = -1;
    }
  }, [audioCache, generateAudio, playAudioUrl]);

  const playAll = useCallback(async () => {
    if (isPlaying) {
      stopPlayback();
      return;
    }

    stoppedRef.current = false;
    setIsPlaying(true);

    // Pre-generate any missing audio (already-cached ones are instant)
    setIsGenerating(true);
    for (let i = 0; i < MEDITATIONS.length; i++) {
      if (stoppedRef.current) break;
      const m = MEDITATIONS[i];
      const vt = selectedVoiceTypeRef.current;
      const cv = customVoiceRef.current;
      const key = audioCacheKey(m.id, vt, cv?.voiceId);
      if (!audioCache[key]) {
        setGenerationProgress(`Generating ${i + 1} of ${MEDITATIONS.length}...`);
        await generateAudio(m.id);
      }
    }
    setIsGenerating(false);
    setGenerationProgress("");

    if (stoppedRef.current) return;
    playMeditation(0);
  }, [isPlaying, stopPlayback, audioCache, generateAudio, playMeditation]);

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
        playAll,
        stopPlayback,
        playMeditation,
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
