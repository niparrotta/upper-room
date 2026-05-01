/**
 * FavoritesContext (Task #529)
 * ────────────────────────────
 * Thin React context over `services/favoritesService` so screens can
 * read the current favorites set and toggle individual meditations
 * without importing the storage layer directly. The context auto-binds
 * to the signed-in user — when AuthContext flips, we re-hydrate and
 * re-emit. Signed-out usage is supported via an "anon" bucket so the
 * heart toggle keeps working before sign-in (favorites then stay on
 * device under the anon bucket; we do NOT migrate them on sign-in to
 * avoid leaking a borrowed device's favorites into a fresh account).
 */

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";

import { useAuth } from "@/context/AuthContext";
import {
  getFavoritesSync,
  loadFavorites,
  subscribeToFavorites,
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
  const { user } = useAuth();
  const userId = user?.id ?? null;

  // Snapshot of the current bucket. We sort the array on every emit so
  // referential equality changes are deterministic (and components that
  // render in id order don't see ghost reorderings).
  const [favoriteIds, setFavoriteIds] = useState<string[]>([]);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setReady(false);
    setFavoriteIds([]);
    void (async () => {
      const ids = await loadFavorites(userId);
      if (cancelled) return;
      setFavoriteIds([...ids].sort());
      setReady(true);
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
  }, [userId]);

  // Build a Set on every emit so `isFavorite` is O(1) and stable.
  const favoriteSet = useMemo(() => new Set(favoriteIds), [favoriteIds]);
  const isFavorite = useCallback(
    (meditationId: string) => favoriteSet.has(meditationId),
    [favoriteSet],
  );

  const toggleFavorite = useCallback(
    (meditationId: string) => toggleFavoriteSvc(userId, meditationId),
    [userId],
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
