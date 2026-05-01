/**
 * Favorites service (Task #529)
 * ─────────────────────────────
 * Local-only persistence of the user's favorited meditations. Favorites
 * are scoped per signed-in user (and an "anon" bucket for signed-out
 * usage so the toggle still works without an account). Stored in
 * AsyncStorage as a JSON-serialized array of meditation ids.
 *
 * Favorites are intentionally:
 *   • Not synced to the server (out of scope for this task — the spec
 *     allows local-only when no trivial endpoint already exists).
 *   • Not gated by subscription tier, voice generation, or any other
 *     access rule. The heart toggle is a pure UI affordance.
 *
 * A tiny pub/sub keeps every screen showing the same set of favorites
 * without prop-drilling: the React context layer in
 * `context/FavoritesContext.tsx` subscribes once at mount and re-emits
 * the latest snapshot whenever any consumer mutates the set.
 */

import AsyncStorage from "@react-native-async-storage/async-storage";

const STORAGE_PREFIX = "romans:favorites:v1:";
const ANON_KEY = "anon";

/** Per-user in-memory cache, keyed by user id (or `ANON_KEY`). */
const cache = new Map<string, Set<string>>();
/** Whether we've hydrated the per-user set from disk yet. */
const hydrated = new Map<string, boolean>();
/** Listeners for cross-screen pub/sub. */
const listeners = new Set<() => void>();

function storageKey(userId: string | null): string {
  return STORAGE_PREFIX + (userId ?? ANON_KEY);
}

function bucketKey(userId: string | null): string {
  return userId ?? ANON_KEY;
}

function notify(): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // Defensive — a listener error must not poison the rest.
    }
  }
}

/**
 * Hydrate the per-user favorites set from disk on first access. Safe
 * to call repeatedly; only the first call per user does the read.
 */
async function ensureHydrated(userId: string | null): Promise<void> {
  const key = bucketKey(userId);
  if (hydrated.get(key)) return;
  hydrated.set(key, true);
  try {
    const raw = await AsyncStorage.getItem(storageKey(userId));
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const ids = new Set<string>();
        for (const id of parsed) {
          if (typeof id === "string" && id.length > 0) ids.add(id);
        }
        cache.set(key, ids);
        notify();
        return;
      }
    }
  } catch {
    // Defensive — corrupt or missing data falls through to empty.
  }
  if (!cache.has(key)) cache.set(key, new Set<string>());
}

async function persist(userId: string | null): Promise<void> {
  const key = bucketKey(userId);
  const ids = cache.get(key);
  const arr = ids ? Array.from(ids) : [];
  try {
    await AsyncStorage.setItem(storageKey(userId), JSON.stringify(arr));
  } catch {
    // Defensive — storage failures must not block the UI.
  }
}

/**
 * Read the current favorites snapshot (synchronous, after hydration).
 * Returns an empty array if the user's bucket has not been hydrated
 * yet — call `loadFavorites` to ensure a fresh read from disk.
 */
export function getFavoritesSync(userId: string | null): string[] {
  const ids = cache.get(bucketKey(userId));
  return ids ? Array.from(ids) : [];
}

/** Hydrate (if necessary) then return the favorites array. */
export async function loadFavorites(userId: string | null): Promise<string[]> {
  await ensureHydrated(userId);
  return getFavoritesSync(userId);
}

/** Whether the meditation id is currently favorited. */
export function isFavoriteSync(
  userId: string | null,
  meditationId: string,
): boolean {
  const ids = cache.get(bucketKey(userId));
  return !!ids && ids.has(meditationId);
}

/**
 * Toggle the favorite state of a meditation. Resolves to the new
 * favorited boolean (`true` after toggle = now favorited).
 */
export async function toggleFavorite(
  userId: string | null,
  meditationId: string,
): Promise<boolean> {
  await ensureHydrated(userId);
  const key = bucketKey(userId);
  let set = cache.get(key);
  if (!set) {
    set = new Set<string>();
    cache.set(key, set);
  }
  let nowFavorited: boolean;
  if (set.has(meditationId)) {
    set.delete(meditationId);
    nowFavorited = false;
  } else {
    set.add(meditationId);
    nowFavorited = true;
  }
  notify();
  void persist(userId);
  return nowFavorited;
}

/**
 * Subscribe to favorites changes (across all users). Returns an
 * unsubscribe function. The listener fires synchronously after each
 * mutation; it should re-read whichever bucket(s) it cares about.
 */
export function subscribeToFavorites(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
