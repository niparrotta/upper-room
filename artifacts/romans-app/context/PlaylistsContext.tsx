/**
 * PlaylistsContext
 * ────────────────
 * User-created meditation playlists, persisted across app restarts via
 * AsyncStorage. A playlist is just a named, ordered list of meditation
 * IDs — no audio is owned here. Playback is delegated to MeditationContext.
 */

import AsyncStorage from "@react-native-async-storage/async-storage";
import { ENABLE_STARTUP_SERVICES } from "@/constants/featureFlags";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

const STORAGE_KEY = "romans:playlists:v1";

export interface Playlist {
  id: string;
  name: string;
  meditationIds: string[];
  createdAt: number;
  updatedAt: number;
}

interface PlaylistsContextType {
  playlists: Playlist[];
  ready: boolean;
  getPlaylist: (id: string) => Playlist | null;
  createPlaylist: (
    name: string,
    initialMeditationIds?: string[],
  ) => Promise<Playlist>;
  renamePlaylist: (id: string, name: string) => Promise<void>;
  deletePlaylist: (id: string) => Promise<void>;
  addMeditationToPlaylist: (
    playlistId: string,
    meditationId: string,
  ) => Promise<void>;
  removeMeditationFromPlaylist: (
    playlistId: string,
    meditationId: string,
  ) => Promise<void>;
  reorderMeditationInPlaylist: (
    playlistId: string,
    fromIndex: number,
    toIndex: number,
  ) => Promise<void>;
  /**
   * Replace the playlist's ordered ID list wholesale. Used by the drag-to-
   * reorder UI which already knows the full new order after a drop. Ignored
   * if the new array doesn't contain exactly the same IDs as the current
   * one (i.e. it's a pure reordering, not an add/remove).
   */
  setPlaylistOrder: (
    playlistId: string,
    meditationIds: string[],
  ) => Promise<void>;
}

const PlaylistsContext = createContext<PlaylistsContextType | null>(null);

function generateId(): string {
  return `pl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function PlaylistsProvider({ children }: { children: React.ReactNode }) {
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [ready, setReady] = useState(false);
  const playlistsRef = useRef<Playlist[]>([]);

  useEffect(() => {
    playlistsRef.current = playlists;
  }, [playlists]);

  // Hydrate from disk once.
  useEffect(() => {
    if (!ENABLE_STARTUP_SERVICES) {
      // Crash-isolation: skip AsyncStorage hydration. App starts with
      // no playlists; user can create them mid-session.
      setReady(true);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(STORAGE_KEY);
        if (cancelled) return;
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            // Defensive: drop entries that aren't well-formed.
            const valid = parsed.filter(
              (p): p is Playlist =>
                p &&
                typeof p.id === "string" &&
                typeof p.name === "string" &&
                Array.isArray(p.meditationIds),
            );
            setPlaylists(valid);
          }
        }
      } catch (err) {
        console.warn("[Playlists] hydrate failed:", err);
      } finally {
        if (!cancelled) setReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const persist = useCallback(async (next: Playlist[]) => {
    try {
      await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch (err) {
      console.warn("[Playlists] persist failed:", err);
    }
  }, []);

  const update = useCallback(
    async (mutator: (prev: Playlist[]) => Playlist[]) => {
      const next = mutator(playlistsRef.current);
      playlistsRef.current = next;
      setPlaylists(next);
      await persist(next);
    },
    [persist],
  );

  const getPlaylist = useCallback(
    (id: string) => playlistsRef.current.find((p) => p.id === id) ?? null,
    [],
  );

  const createPlaylist = useCallback(
    async (
      name: string,
      initialMeditationIds: string[] = [],
    ): Promise<Playlist> => {
      const trimmed = name.trim() || "New Playlist";
      const now = Date.now();
      const playlist: Playlist = {
        id: generateId(),
        name: trimmed,
        meditationIds: [...initialMeditationIds],
        createdAt: now,
        updatedAt: now,
      };
      await update((prev) => [playlist, ...prev]);
      return playlist;
    },
    [update],
  );

  const renamePlaylist = useCallback(
    async (id: string, name: string) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      await update((prev) =>
        prev.map((p) =>
          p.id === id ? { ...p, name: trimmed, updatedAt: Date.now() } : p,
        ),
      );
    },
    [update],
  );

  const deletePlaylist = useCallback(
    async (id: string) => {
      await update((prev) => prev.filter((p) => p.id !== id));
    },
    [update],
  );

  const addMeditationToPlaylist = useCallback(
    async (playlistId: string, meditationId: string) => {
      await update((prev) =>
        prev.map((p) => {
          if (p.id !== playlistId) return p;
          if (p.meditationIds.includes(meditationId)) return p;
          return {
            ...p,
            meditationIds: [...p.meditationIds, meditationId],
            updatedAt: Date.now(),
          };
        }),
      );
    },
    [update],
  );

  const removeMeditationFromPlaylist = useCallback(
    async (playlistId: string, meditationId: string) => {
      await update((prev) =>
        prev.map((p) => {
          if (p.id !== playlistId) return p;
          if (!p.meditationIds.includes(meditationId)) return p;
          return {
            ...p,
            meditationIds: p.meditationIds.filter((id) => id !== meditationId),
            updatedAt: Date.now(),
          };
        }),
      );
    },
    [update],
  );

  const reorderMeditationInPlaylist = useCallback(
    async (playlistId: string, fromIndex: number, toIndex: number) => {
      await update((prev) =>
        prev.map((p) => {
          if (p.id !== playlistId) return p;
          if (
            fromIndex < 0 ||
            fromIndex >= p.meditationIds.length ||
            toIndex < 0 ||
            toIndex >= p.meditationIds.length ||
            fromIndex === toIndex
          ) {
            return p;
          }
          const next = [...p.meditationIds];
          const [moved] = next.splice(fromIndex, 1);
          next.splice(toIndex, 0, moved);
          return { ...p, meditationIds: next, updatedAt: Date.now() };
        }),
      );
    },
    [update],
  );

  const setPlaylistOrder = useCallback(
    async (playlistId: string, meditationIds: string[]) => {
      await update((prev) =>
        prev.map((p) => {
          if (p.id !== playlistId) return p;
          // Guard: only accept a pure reordering of the existing IDs.
          if (meditationIds.length !== p.meditationIds.length) return p;
          const before = [...p.meditationIds].sort();
          const after = [...meditationIds].sort();
          for (let i = 0; i < before.length; i++) {
            if (before[i] !== after[i]) return p;
          }
          // No-op if the order didn't actually change.
          let changed = false;
          for (let i = 0; i < meditationIds.length; i++) {
            if (meditationIds[i] !== p.meditationIds[i]) {
              changed = true;
              break;
            }
          }
          if (!changed) return p;
          return {
            ...p,
            meditationIds: [...meditationIds],
            updatedAt: Date.now(),
          };
        }),
      );
    },
    [update],
  );

  const value = useMemo<PlaylistsContextType>(
    () => ({
      playlists,
      ready,
      getPlaylist,
      createPlaylist,
      renamePlaylist,
      deletePlaylist,
      addMeditationToPlaylist,
      removeMeditationFromPlaylist,
      reorderMeditationInPlaylist,
      setPlaylistOrder,
    }),
    [
      playlists,
      ready,
      getPlaylist,
      createPlaylist,
      renamePlaylist,
      deletePlaylist,
      addMeditationToPlaylist,
      removeMeditationFromPlaylist,
      reorderMeditationInPlaylist,
      setPlaylistOrder,
    ],
  );

  return (
    <PlaylistsContext.Provider value={value}>
      {children}
    </PlaylistsContext.Provider>
  );
}

export function usePlaylists() {
  const ctx = useContext(PlaylistsContext);
  if (!ctx) throw new Error("usePlaylists must be used inside PlaylistsProvider");
  return ctx;
}
