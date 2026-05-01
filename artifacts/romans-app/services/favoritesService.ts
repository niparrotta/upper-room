/**
 * Favorites service (Task #529, server-sync added in Task #536)
 * ──────────────────────────────────────────────────────────────
 * Per-user persistence of the user's favorited meditations.
 *
 * Storage layers:
 *   • Server (`/api/favorites`) — canonical source of truth for any
 *     signed-in user. Lets the heart toggle survive a reinstall and
 *     show up on every device the user signs into.
 *   • AsyncStorage — offline cache so the UI is instant on cold start
 *     and toggles still work without a network connection. The server
 *     reconciles into this cache on sign-in / app foreground.
 *   • Anon bucket (`anon`) — signed-out users still get a working
 *     heart toggle, kept only on this device. We do NOT migrate the
 *     anon bucket into a fresh account on sign-in (would leak a
 *     borrowed-device's favorites into a brand-new account); the anon
 *     bucket is simply ignored once a user signs in and re-emerges
 *     untouched on sign-out.
 *
 * Optimistic writes: a tap on the heart updates the in-memory cache
 * (and re-renders) IMMEDIATELY, then fires the server PUT/DELETE
 * in the background. If the server call fails we revert the in-
 * memory state and notify, so a 401 / 500 doesn't leave the UI lying
 * to the user about what's saved to their account.
 *
 * Favorites are intentionally not gated by subscription tier, voice
 * generation, or any other access rule. The heart toggle is a pure
 * UI affordance.
 */

import AsyncStorage from "@react-native-async-storage/async-storage";

import {
  apiAddFavorite,
  apiListFavorites,
  apiRemoveFavorite,
  isApiHttpError,
} from "./api";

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
 *
 * Server reconciliation is a separate step (`syncFavoritesFromServer`)
 * fired by the context once a token is available — keeping it out of
 * the path here means a) the cache hydrate is synchronous-ish and never
 * blocks on the network, and b) the anon bucket has no business
 * touching the server.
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
 * Replace the in-memory bucket with the supplied id set, persist to
 * disk, and notify listeners. Used by the server-sync paths and the
 * optimistic-toggle revert path.
 */
function replaceBucket(userId: string | null, ids: Iterable<string>): void {
  const key = bucketKey(userId);
  const next = new Set<string>();
  for (const id of ids) {
    if (typeof id === "string" && id.length > 0) next.add(id);
  }
  cache.set(key, next);
  hydrated.set(key, true);
  notify();
  void persist(userId);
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
 *
 * Optimistically updates the in-memory cache (so the UI flips
 * instantly), persists to disk, then mirrors the change to the
 * server when a token is provided. If the server call fails the
 * local state is reverted and listeners are re-notified so the heart
 * snaps back to the truth.
 *
 * Anon callers (no userId, no token) keep the previous local-only
 * behavior — no network call is made.
 */
export async function toggleFavorite(
  userId: string | null,
  meditationId: string,
  token?: string | null,
): Promise<boolean> {
  await ensureHydrated(userId);
  const key = bucketKey(userId);
  let set = cache.get(key);
  if (!set) {
    set = new Set<string>();
    cache.set(key, set);
  }
  const wasFavorited = set.has(meditationId);
  let nowFavorited: boolean;
  if (wasFavorited) {
    set.delete(meditationId);
    nowFavorited = false;
  } else {
    set.add(meditationId);
    nowFavorited = true;
  }
  notify();
  void persist(userId);

  // Mirror to the server if we're signed in. Anon bucket (or a
  // pre-token toggle right after sign-up) stays local-only.
  if (userId && token) {
    try {
      if (nowFavorited) {
        await apiAddFavorite(token, meditationId);
      } else {
        await apiRemoveFavorite(token, meditationId);
      }
    } catch (err) {
      // 401 means the bearer is dead — AuthContext will catch up
      // and sign the user out; either way the local state is the
      // best truth we have right now, so don't revert in that case.
      const isAuthError = isApiHttpError(err) && err.status === 401;
      if (!isAuthError) {
        // Revert the optimistic flip so the heart matches what the
        // server actually has.
        const live = cache.get(key);
        if (live) {
          if (wasFavorited) live.add(meditationId);
          else live.delete(meditationId);
          notify();
          void persist(userId);
        }
        if (__DEV__) {
          console.warn(
            "[favoritesService] server toggle failed, reverted",
            err,
          );
        }
      }
    }
  }

  return nowFavorited;
}

/**
 * Pull the canonical favorites list from the server and reconcile
 * into the local cache. Called by FavoritesContext on sign-in / token
 * change and on app-foreground transitions so a favorite added on
 * another device shows up here, and a remove there clears the heart
 * here.
 *
 * Server is the source of truth: the response replaces the local
 * bucket wholesale. We deliberately do NOT merge the local set into
 * the server (e.g. push pre-existing local favorites up) because:
 *   • A signed-in user toggling favorites already writes through to
 *     the server in `toggleFavorite`, so the local cache should never
 *     hold ids the server doesn't already know about for this user.
 *   • Merging would resurrect favorites the user removed on another
 *     device, which is the opposite of what cross-device sync should
 *     feel like.
 *
 * Network failures are swallowed — the local cache stays as-is so
 * the offline UI keeps working.
 */
export async function syncFavoritesFromServer(
  userId: string,
  token: string,
): Promise<void> {
  try {
    const ids = await apiListFavorites(token);
    replaceBucket(userId, ids);
  } catch (err) {
    if (__DEV__) {
      console.warn("[favoritesService] server sync failed", err);
    }
  }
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

/**
 * Test-only helper: drop every cached bucket and listener so each
 * suite starts from a clean slate.
 */
export function __resetFavoritesForTests(): void {
  cache.clear();
  hydrated.clear();
  listeners.clear();
}
