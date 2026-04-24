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

  // Playback
  currentMeditationIndex: number;
  isPlaying: boolean;
  isLooping: boolean;
  setIsLooping: (v: boolean) => void;
  isGenerating: boolean;
  generationProgress: string;

  playAll: () => void;
  stopPlayback: () => void;
  playMeditation: (index: number) => void;

  audioCache: Record<string, string>; // meditationId -> base64 audio
  generateAudio: (meditationId: string) => Promise<string | null>;
}

const MeditationContext = createContext<MeditationContextType | null>(null);

const BASE_URL = `https://${process.env.EXPO_PUBLIC_DOMAIN}`;
const STORAGE_KEY = "romans_custom_voice";

export function MeditationProvider({ children }: { children: React.ReactNode }) {
  const [selectedVoiceType, setSelectedVoiceTypeState] = useState<VoiceType>("female");
  const [customVoice, setCustomVoiceState] = useState<CustomVoice | null>(null);
  const [currentMeditationIndex, setCurrentMeditationIndex] = useState(-1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLooping, setIsLooping] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [generationProgress, setGenerationProgress] = useState("");
  const [audioCache, setAudioCache] = useState<Record<string, string>>({});

  const audioRef = useRef<any>(null);
  const loopingRef = useRef(false);
  const stoppedRef = useRef(false);
  const currentIndexRef = useRef(-1);

  useEffect(() => {
    loopingRef.current = isLooping;
  }, [isLooping]);

  // Load saved voice from storage
  useEffect(() => {
    AsyncStorage.getItem(STORAGE_KEY).then((val) => {
      if (val) {
        try {
          const parsed = JSON.parse(val);
          setCustomVoiceState(parsed);
        } catch {}
      }
    });
  }, []);

  const setCustomVoice = useCallback((v: CustomVoice | null) => {
    setCustomVoiceState(v);
    if (v) {
      AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(v));
    } else {
      AsyncStorage.removeItem(STORAGE_KEY);
    }
  }, []);

  const setSelectedVoiceType = useCallback((v: VoiceType) => {
    setSelectedVoiceTypeState(v);
    // Clear cache when voice type changes so we regenerate
    setAudioCache({});
  }, []);

  const generateAudio = useCallback(async (meditationId: string): Promise<string | null> => {
    const voiceId = selectedVoiceType === "custom" && customVoice ? customVoice.voiceId : undefined;
    const voiceType = selectedVoiceType === "custom" ? "female" : selectedVoiceType;

    try {
      const response = await fetch(`${BASE_URL}/api/meditations/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ meditationId, voiceId, voiceType }),
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const arrayBuffer = await response.arrayBuffer();
      const uint8Array = new Uint8Array(arrayBuffer);
      let binary = "";
      for (let i = 0; i < uint8Array.length; i++) {
        binary += String.fromCharCode(uint8Array[i]);
      }
      const base64 = btoa(binary);
      const dataUri = `data:audio/mpeg;base64,${base64}`;

      setAudioCache((prev) => ({ ...prev, [meditationId]: dataUri }));
      return dataUri;
    } catch (err) {
      console.error("generateAudio error", err);
      return null;
    }
  }, [selectedVoiceType, customVoice]);

  const playAudioUrl = useCallback((url: string): Promise<void> => {
    return new Promise((resolve, reject) => {
      if (Platform.OS === "web") {
        const audio = new Audio(url);
        audioRef.current = audio;
        audio.onended = () => resolve();
        audio.onerror = () => reject(new Error("Audio playback error"));
        audio.play().catch(reject);
      } else {
        // For native, use expo-av if available, else resolve immediately
        // We'll dynamically import it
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
        }).catch(() => {
          // expo-av not available, resolve after a delay
          setTimeout(resolve, 3000);
        });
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

    setGenerationProgress(`Preparing "${meditation.title}"...`);

    let audioUrl = audioCache[meditation.id];
    if (!audioUrl) {
      setIsGenerating(true);
      audioUrl = await generateAudio(meditation.id) ?? "";
      setIsGenerating(false);
    }

    setGenerationProgress("");

    if (!audioUrl || stoppedRef.current) return;

    try {
      await playAudioUrl(audioUrl);
    } catch (err) {
      console.error("Playback error", err);
    }

    if (stoppedRef.current) return;

    // Move to next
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

    // Pre-generate all audio
    setIsGenerating(true);
    for (let i = 0; i < MEDITATIONS.length; i++) {
      if (stoppedRef.current) break;
      const m = MEDITATIONS[i];
      if (!audioCache[m.id]) {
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
