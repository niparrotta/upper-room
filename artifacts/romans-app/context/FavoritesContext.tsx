/**
 * FavoritesContext (Task #529, server-sync added in Task #536)
 * ────────────────────────────────────────────────────────────
 * Thin React context over `services/favoritesService` so screens can
 * read the current favorites set and toggle individual meditations
 * without importing the storage layer directly.
 *
 * Sync responsibilities:
 *   • Re-bind on AuthContext changes (sign-in, sign-out, token swap):
 *     hydrate the local cache for the active user, then pull the
 *     canonical list from the server so a fresh sign-in immediately
 *     reflects favorites added on another device.
 *   • Re-sync from the server on AppState foreground transitions so
 *     a long-running session catches up to changes made elsewhere.
 *
 * Signed-out usage is supported via an "anon" bucket so the heart
 * toggle keeps working before sign-in (favorites then stay on device
 * under the anon bucket; we do NOT migrate them on sign-in to avoid
 * leaking a borrowed device's favorites into a fresh account).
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
import { Platform } from "react-native";

import { useAuth } from "@/context/AuthContext";
import {
  getFavoritesSync,
  loadFavorites,
  subscribeToFavorites,
  syncFavoritesFromServer,
  toggleFavorite as toggleFavoriteSvc,
} from "@/services/favoritesService";

interface FavoritesContextType {
  /** Stable array (sorted alphabetically by id for diff stability) of favorited meditation ids. */
  favoriteIds: string[];
  /** O(1) lookup convenience. */
  isFavorite: (meditationId: string) => boolean;
  /** Toggle a meditation's favorited state. Resolves to the new value. */
  toggleFavorite: (meditationId: string) => Promise<boolean>;
  /** True once the per-user bucket has been hydrated from disk. */
  ready: boolean;
}

const FavoritesContext = createContext<FavoritesContextType | null>(null);

export function FavoritesProvider({ children }: { children: React.ReactNode }) {
  const { user, token } = useAuth();
  const userId = user?.id ?? null;

  // Snapshot of the current bucket. We sort the array on every emit so
  // referential equality changes are deterministic (and components that
  // render in id order don't see ghost reorderings).
  const [favoriteIds, setFavoriteIds] = useState<string[]>([]);
  const [ready, setReady] = useState(false);

  // Hold the latest userId/token in refs so the AppState listener
  // (registered once) can read them without re-binding on every change.
  const userIdRef = useRef<string | null>(userId);
  const tokenRef = useRef<string | null>(token);
  useEffect(() => {
    userIdRef.current = userId;
  }, [userId]);
  useEffect(() => {
    tokenRef.current = token;
  }, [token]);

  useEffect(() => {
    let cancelled = false;
    setReady(false);
    setFavoriteIds([]);
    void (async () => {
      const ids = await loadFavorites(userId);
      if (cancelled) return;
      setFavoriteIds([...ids].sort());
      setReady(true);
      // Server reconcile runs after the local hydrate so the UI never
      // blocks on the network. The pub/sub listener below will pick up
      // the resulting cache replacement and re-emit a sorted snapshot.
      if (userId && token) {
        await syncFavoritesFromServer(userId, token);
      }
    })();
    const unsubscribe = subscribeToFavorites(() => {
      if (cancelled) return;
      // Re-read the current user's bucket; mutations in another user's
      // bucket are irrelevant to this provider instance.
      const next = getFavoritesSync(userId);
      setFavoriteIds([...next].sort());
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [userId, token]);

  // AppState foreground re-sync. Fires a fresh server pull whenever
  // the app comes back to the foreground so a favorite added on
  // another device shows up here without requiring a sign-out / sign-
  // in. Skipped on web (no AppState lifecycle to react to). Mirrors
  // the rehydrate pattern already used in MeditationContext so
  // behaviour is consistent across cross-device sync paths.
  useEffect(() => {
    if (Platform.OS === "web") return;
    let active = true;
    let sub: { remove: () => void } | null = null;
    void (async () => {
      const { AppState } = await import("react-native");
      if (!active) return;
      sub = AppState.addEventListener("change", (state) => {
        if (state !== "active") return;
        const id = userIdRef.current;
        const t = tokenRef.current;
        if (!id || !t) return;
        void syncFavoritesFromServer(id, t);
      });
    })();
    return () => {
      active = false;
      sub?.remove();
    };
  }, []);

  // Build a Set on every emit so `isFavorite` is O(1) and stable.
  const favoriteSet = useMemo(() => new Set(favoriteIds), [favoriteIds]);
  const isFavorite = useCallback(
    (meditationId: string) => favoriteSet.has(meditationId),
    [favoriteSet],
  );

  const toggleFavorite = useCallback(
    (meditationId: string) => toggleFavoriteSvc(userId, meditationId, token),
    [userId, token],
  );

  const value = useMemo<FavoritesContextType>(
    () => ({ favoriteIds, isFavorite, toggleFavorite, ready }),
    [favoriteIds, isFavorite, toggleFavorite, ready],
  );

  return (
    <FavoritesContext.Provider value={value}>
      {children}
    </FavoritesContext.Provider>
  );
}

export function useFavorites(): FavoritesContextType {
  const ctx = useContext(FavoritesContext);
  if (!ctx) {
    throw new Error("useFavorites must be used within a FavoritesProvider");
  }
  return ctx;
}
