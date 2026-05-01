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
  apiCompletePendingSignIn,
  apiDeleteAccount,
  apiMe,
  apiSignIn,
  apiSignOut,
  apiSignUp,
  // (analytics tracker imported separately just below)
  type PublicUser,
} from "@/services/api";
import { wipeAllLocalAudio } from "@/services/audioGenerationService";
import {
  cancelSmartReminders,
  unregisterPushNotifications,
} from "@/services/notifications";
import { getDeviceInfo } from "@/services/deviceIdentity";
import { secureDelete, secureGet, secureSet } from "@/services/secureStorage";
import { ENABLE_STARTUP_SERVICES } from "@/constants/featureFlags";
import { trackEvent } from "@/services/analytics";

const STORAGE_KEY_TOKEN = "romans_auth_token";

interface AuthContextValue {
  /**
   * Public-facing user — folds in the optimistic "RevenueCat says
   * premium" override (Task #461) so every consumer of `useAuth().user`
   * (Library locks, paywall gates, MeditationContext etc.) flips to
   * Premium the instant the SDK confirms the entitlement, without
   * waiting on the server `/me` round-trip. The raw server payload is
   * still preserved on `user` for everything except `tier`.
   */
  user: PublicUser | null;
  token: string | null;
  ready: boolean;
  /**
   * Push the "RevenueCat SDK confirmed Premium entitlement" signal
   * into the auth layer (Task #461). When `true` the publicly
   * exposed `user.tier` is overridden to `"premium"` for as long as
   * the user stays signed in, regardless of the server-stamped tier.
   * The `SubscriptionProvider` keeps this in sync with
   * `customerInfo.entitlements.active.premium`; the paywall /
   * Profile restore flows also call it directly so the unlock is
   * immediate and not gated on a re-render of the RC query.
   *
   * Has no effect when no user is signed in — we never want an
   * anonymous RC session on a fresh install to flip a signed-out
   * device into "Premium" state.
   */
  setRcPremiumActive: (active: boolean) => void;
  /**
   * Create the account, persist the bearer, and return the freshly
   * issued user payload (Task #350). Callers that need to branch on
   * the just-signed-in user's server-side state — e.g. the upgrade
   * flow checking for an existing custom voice — should consume this
   * return value rather than the still-stale `user` from context,
   * which only updates after React re-renders.
   */
  signUp: (
    email: string,
    password: string,
    name: string,
  ) => Promise<PublicUser>;
  /**
   * Sign in, persist the bearer, and return the freshly fetched user
   * payload (Task #350). See `signUp` above for why callers should
   * use the return value instead of the not-yet-updated context.
   */
  signIn: (email: string, password: string) => Promise<PublicUser>;
  /**
   * Retry a sign-in that previously hit the device cap (Task #427) by
   * revoking one of the user's existing devices. Persists the freshly
   * issued bearer just like the regular `signIn` path, so on success
   * the user is fully signed in. Throws if the cap is somehow still
   * full (e.g. another device signed in while the user was choosing).
   */
  completePendingSignIn: (args: {
    email: string;
    password: string;
    revokeDeviceId: string;
  }) => Promise<PublicUser>;
  signOut: () => Promise<void>;
  /**
   * Permanently delete the signed-in user's account on the server and
   * tear down all local auth state on the device (Task #377 — App
   * Store Guideline 5.1.1(v)). Mirrors `signOut()` for the local
   * cleanup so a user who deletes their account is left in the same
   * "no account on this device" state as a fresh install: token
   * removed from secure storage, smart-reminder local notifications
   * cancelled, push token best-effort unregistered, and the in-memory
   * user/token cleared so user-keyed contexts (MeditationContext,
   * SubscriptionProvider) react and reset.
   *
   * Does NOT cancel any active App Store / Google Play subscription —
   * the storefront forbids that. The Profile screen's confirmation
   * dialog warns the user before this method is ever called.
   *
   * Throws if the server delete fails for any reason other than 401
   * (the API client treats 401 as benign — see `apiDeleteAccount`).
   */
  deleteAccount: () => Promise<void>;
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
  /**
   * Optimistic "RevenueCat SDK confirmed Premium" flag (Task #461).
   * Folded into the publicly exposed `user.tier` below so a successful
   * purchase or restore unlocks the app instantly, before the server
   * `tier` cache catches up. Cleared whenever local auth state is
   * torn down (sign-out, account delete) so a future signed-out
   * device never carries the override forward.
   */
  const [rcPremiumActive, setRcPremiumActiveState] = useState(false);

  const setRcPremiumActive = useCallback((active: boolean) => {
    setRcPremiumActiveState(active);
  }, []);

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
    async (
      email: string,
      password: string,
      name: string,
    ): Promise<PublicUser> => {
      const device = await getDeviceInfo();
      const { token: t, user: u } = await apiSignUp(
        email,
        password,
        name,
        device,
      );
      await secureSet(STORAGE_KEY_TOKEN, t);
      setToken(t);
      setUserState(u);
      // Fire-and-forget analytics — never blocks the signup flow and
      // any failure is silently swallowed by the tracker.
      trackEvent(t, "user_signed_up", { userId: u.id });
      return u;
    },
    [],
  );

  const signIn = useCallback(
    async (email: string, password: string): Promise<PublicUser> => {
      const device = await getDeviceInfo();
      const { token: t, user: u } = await apiSignIn(email, password, device);
      await secureSet(STORAGE_KEY_TOKEN, t);
      setToken(t);
      setUserState(u);
      return u;
    },
    [],
  );

  const completePendingSignIn = useCallback(
    async (args: {
      email: string;
      password: string;
      revokeDeviceId: string;
    }): Promise<PublicUser> => {
      const device = await getDeviceInfo();
      const { token: t, user: u } = await apiCompletePendingSignIn({
        email: args.email,
        password: args.password,
        deviceId: device.deviceId,
        deviceLabel: device.deviceLabel,
        revokeDeviceId: args.revokeDeviceId,
      });
      await secureSet(STORAGE_KEY_TOKEN, t);
      setToken(t);
      setUserState(u);
      return u;
    },
    [],
  );

  const applySession = useCallback(
    async (t: string, u: PublicUser) => {
      await secureSet(STORAGE_KEY_TOKEN, t);
      setToken(t);
      setUserState(u);
    },
    [],
  );

  /**
   * Tear down all device-local auth state. Shared by `signOut` and
   * `deleteAccount` — the on-device wipe is identical (smart reminders,
   * push token, secure-store bearer, in-memory user/token); only the
   * server-side step before it differs.
   */
  const clearLocalAuthState = useCallback(async (): Promise<void> => {
    try {
      await cancelSmartReminders();
    } catch (err) {
      console.warn("[Auth] cancelSmartReminders error:", err);
    }
    if (token) {
      try {
        await unregisterPushNotifications(token);
      } catch (err) {
        console.warn("[Auth] push-unregister error:", err);
      }
    }
    await secureDelete(STORAGE_KEY_TOKEN);
    setToken(null);
    setUserState(null);
    // Drop any optimistic RC premium override — the next signed-in
    // user starts from "server tier wins" again.
    setRcPremiumActiveState(false);
  }, [token]);

  const signOut = useCallback(async () => {
    // Cancel any pending smart-reminder local notifications BEFORE we
    // revoke the bearer. These are device-local (not server-state),
    // so we don't need a network round-trip — but we do want to make
    // sure a signed-out device doesn't keep nudging the user with
    // copy that assumes they're logged in.
    try {
      await cancelSmartReminders();
    } catch (err) {
      console.warn("[Auth] cancelSmartReminders error:", err);
    }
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
    // Drop the optimistic RC premium override (Task #461) so a fresh
    // sign-in on the same device starts from a clean tier slate.
    setRcPremiumActiveState(false);
  }, [token]);

  const deleteAccount = useCallback(async (): Promise<void> => {
    if (!token) {
      // No bearer means there is no signed-in account on this device
      // to delete. Throwing here (rather than silently wiping local
      // state and returning success) keeps the contract consistent
      // with the App Store guideline: the action either deletes a
      // real server-side account or it errors — never both.
      throw new Error(
        "You're not signed in. Sign in again to delete your account.",
      );
    }
    // Hit the server FIRST. `apiDeleteAccount` throws on ANY non-2xx
    // (including 401) — we explicitly do NOT clear local state when
    // the row was not actually deleted, otherwise we'd lie to the user
    // and the auditor that their account was gone when it still exists.
    await apiDeleteAccount(token);
    // Server delete confirmed succeeded. Wipe every cached meditation
    // audio file on disk BEFORE we drop the bearer — once `clearLocal
    // AuthState` runs, MeditationContext rehydration will not run
    // again for this user (no token, no userId), so this is the only
    // chance to clean up downloaded MP3s. Mirrors the server-side
    // `deleteUserAudioCache` step so a future sign-up on the same
    // device starts with a fresh `romans_audio/` directory.
    try {
      await wipeAllLocalAudio();
    } catch (err) {
      console.warn("[Auth] wipeAllLocalAudio error:", err);
    }
    // Now tear down the device-local auth state so every user-keyed
    // context (MeditationContext, SubscriptionProvider) resets — same
    // on-device cleanup signOut performs, except we skip the network
    // signout (the session was already dropped server-side as part of
    // the row delete cascade).
    await clearLocalAuthState();
  }, [token, clearLocalAuthState]);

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

  /**
   * Public-facing user object (Task #461). When the RevenueCat SDK
   * has reported the premium entitlement (`rcPremiumActive`) and there
   * is a signed-in user, override the tier to "premium" so every
   * `isPremiumUser(user)` / `isMeditationLockedForUser(...)` call site
   * reflects the unlocked state immediately. The raw server payload is
   * left untouched on every other field — this is purely a tier
   * override for display/gating purposes; the server remains the
   * source of truth for actual premium-gated API calls.
   *
   * Falls back to the unmodified `user` whenever:
   *   - no one is signed in (don't flip an anonymous device to premium)
   *   - the server already says premium (override is a no-op)
   *   - RC has not confirmed premium (override is inactive)
   */
  const publicUser = useMemo<PublicUser | null>(() => {
    if (!user) return null;
    if (!rcPremiumActive) return user;
    if (user.tier === "premium") return user;
    // Server still says "free" but RevenueCat has confirmed premium on
    // device. Override the tier so every gating helper unlocks, AND
    // override the cycle quota fields so the Profile counter line
    // doesn't keep showing the stale free-tier "You've used your free
    // generation" copy after a successful purchase. A mid-flow upgrade
    // ALWAYS lands the user inside their first paid billing cycle —
    // Task #530 grants 3 generations there before stepping down to
    // 1/cycle thereafter. We recompute remaining from the server-
    // reported `used` count (preferring the new `*ThisCycle` field,
    // falling back to the legacy `*ThisMonth` alias). Once
    // `convergeServerTierInBackground` lands and the next /me returns
    // tier=premium with `firstPaidCycleKey` stamped, this override
    // becomes a no-op and the server-stamped fields take over again.
    const PAID_CAP = 3;
    const used =
      typeof user.generationsUsedThisCycle === "number"
        ? user.generationsUsedThisCycle
        : typeof user.generationsUsedThisMonth === "number"
          ? user.generationsUsedThisMonth
          : 0;
    const remaining = Math.max(0, PAID_CAP - used);
    return {
      ...user,
      tier: "premium",
      // New canonical fields (Task #530).
      generationsCapThisCycle: PAID_CAP,
      generationsRemainingThisCycle: remaining,
      // Legacy aliases — older copy of the Profile UI keys off these.
      generationsCapThisMonth: PAID_CAP,
      generationsRemainingThisMonth: remaining,
      // Free-tier flags — explicitly clear so the premium CTA renders
      // even if the server payload still had the free-locked state.
      freeGenerationUsed: remaining <= 0 ? true : false,
      freeGenerationUsedForever: false,
    };
  }, [user, rcPremiumActive]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user: publicUser,
      token,
      ready,
      setRcPremiumActive,
      signUp,
      signIn,
      completePendingSignIn,
      signOut,
      deleteAccount,
      setUser,
      refresh,
      applySession,
    }),
    [
      publicUser,
      token,
      ready,
      setRcPremiumActive,
      signUp,
      signIn,
      completePendingSignIn,
      signOut,
      deleteAccount,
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
