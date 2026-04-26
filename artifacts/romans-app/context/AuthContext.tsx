/**
 * AuthContext
 * ───────────
 * Owns the signed-in user (or absence thereof) and the bearer token
 * used to talk to the protected API endpoints.
 *
 * Token persistence: Keychain / KeyStore on native (via expo-secure-store);
 * AsyncStorage on web (which itself uses localStorage). See
 * `services/secureStorage.ts` for the wrapper.
 */

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  apiMe,
  apiSignIn,
  apiSignOut,
  apiSignUp,
  type PublicUser,
} from "@/services/api";
import { unregisterPushNotifications } from "@/services/notifications";
import { secureDelete, secureGet, secureSet } from "@/services/secureStorage";
import { ENABLE_STARTUP_SERVICES } from "@/constants/featureFlags";

const STORAGE_KEY_TOKEN = "romans_auth_token";

interface AuthContextValue {
  user: PublicUser | null;
  token: string | null;
  ready: boolean;
  signUp: (email: string, password: string, name: string) => Promise<void>;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  setUser: (u: PublicUser) => void;
  /**
   * Refetch the signed-in user's public payload from the API server
   * and update local state. Pass `{ force: true }` to also bust the
   * server's per-user tier cache (used by the post-purchase /
   * post-restore retry loop so the tier flip lands without waiting
   * out the 60-second TTL).
   */
  refresh: (opts?: { force?: boolean }) => Promise<PublicUser | null>;
  /**
   * Drop a pre-issued session into the auth state (Task #292). Used by
   * the password-reset flow: after `/api/auth/reset-password` returns
   * `{ token, user }` the caller can hand it straight to this method
   * and skip the redundant signin round-trip. Persists the token to
   * the same secure store the normal sign-in path uses so the user
   * stays signed in across cold starts.
   */
  applySession: (token: string, user: PublicUser) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUserState] = useState<PublicUser | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!ENABLE_STARTUP_SERVICES) {
      // Crash-isolation: skip SecureStore/AsyncStorage hydration entirely.
      // Auth starts unauthenticated; user can sign in normally.
      setReady(true);
      return;
    }
    let cancelled = false;
    secureGet(STORAGE_KEY_TOKEN).then(async (saved) => {
      if (cancelled) return;
      if (!saved) {
        setReady(true);
        return;
      }
      try {
        const me = await apiMe(saved);
        if (!cancelled) {
          setToken(saved);
          setUserState(me);
        }
      } catch (err) {
        console.warn("[Auth] Stored token rejected, clearing:", err);
        await secureDelete(STORAGE_KEY_TOKEN);
      } finally {
        if (!cancelled) setReady(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const signUp = useCallback(
    async (email: string, password: string, name: string) => {
      const { token: t, user: u } = await apiSignUp(email, password, name);
      await secureSet(STORAGE_KEY_TOKEN, t);
      setToken(t);
      setUserState(u);
    },
    [],
  );

  const signIn = useCallback(async (email: string, password: string) => {
    const { token: t, user: u } = await apiSignIn(email, password);
    await secureSet(STORAGE_KEY_TOKEN, t);
    setToken(t);
    setUserState(u);
  }, []);

  const applySession = useCallback(
    async (t: string, u: PublicUser) => {
      await secureSet(STORAGE_KEY_TOKEN, t);
      setToken(t);
      setUserState(u);
    },
    [],
  );

  const signOut = useCallback(async () => {
    if (token) {
      // Best effort: tell the server to forget this device's push token
      // BEFORE we revoke the bearer (the backend route requires auth).
      try {
        await unregisterPushNotifications(token);
      } catch (err) {
        console.warn("[Auth] push-unregister error:", err);
      }
      try {
        await apiSignOut(token);
      } catch (err) {
        console.warn("[Auth] sign-out network error:", err);
      }
    }
    await secureDelete(STORAGE_KEY_TOKEN);
    setToken(null);
    setUserState(null);
  }, [token]);

  const setUser = useCallback((u: PublicUser) => {
    setUserState(u);
  }, []);

  const refresh = useCallback(
    async (opts?: { force?: boolean }): Promise<PublicUser | null> => {
      if (!token) return null;
      try {
        const me = await apiMe(token, opts);
        setUserState(me);
        return me;
      } catch (err) {
        console.warn("[Auth] refresh failed:", err);
        return null;
      }
    },
    [token],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      token,
      ready,
      signUp,
      signIn,
      signOut,
      setUser,
      refresh,
      applySession,
    }),
    [
      user,
      token,
      ready,
      signUp,
      signIn,
      signOut,
      setUser,
      refresh,
      applySession,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
