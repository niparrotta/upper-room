// ============================================================
// PushNotificationIOS deprecation crash polyfill — KEEP AT TOP.
// In React Native 0.79+ the legacy PushNotificationIOS module was
// removed but `react-native`'s exports still expose a deprecation
// getter. When any library does `import * as RN from "react-native"`
// (notably expo-av on cold start), Metro's wildcard importer fires
// every getter, including this one. The getter then tries to construct
// `new NativeEventEmitter(NativeModules.PushNotificationManager)` —
// but PushNotificationManager is null, so the constructor throws
// `Invariant Violation: new NativeEventEmitter() requires a non-null
// argument` and crashes the JS thread before React even mounts.
// We replace the getter with a no-op stub so the wildcard import
// succeeds. Anything that actually USES PushNotificationIOS (we don't,
// and shouldn't — push goes through expo-notifications) gets a no-op
// shim. Must run before ANY import that touches react-native via *.
// ============================================================
// eslint-disable-next-line @typescript-eslint/no-var-requires
const _RN_FOR_PUSH_STUB = require("react-native");
try {
  Object.defineProperty(_RN_FOR_PUSH_STUB, "PushNotificationIOS", {
    configurable: true,
    get: () => ({
      addEventListener: () => {},
      removeEventListener: () => {},
      requestPermissions: () =>
        Promise.resolve({ alert: false, badge: false, sound: false }),
      abandonPermissions: () => {},
      checkPermissions: (cb: (p: unknown) => void) =>
        cb({ alert: false, badge: false, sound: false }),
      getInitialNotification: () => Promise.resolve(null),
      getDeliveredNotifications: (cb: (n: unknown[]) => void) => cb([]),
      removeAllDeliveredNotifications: () => {},
      removeDeliveredNotifications: () => {},
      setApplicationIconBadgeNumber: () => {},
      getApplicationIconBadgeNumber: (cb: (n: number) => void) => cb(0),
      cancelLocalNotifications: () => {},
      cancelAllLocalNotifications: () => {},
      getScheduledLocalNotifications: (cb: (n: unknown[]) => void) => cb([]),
      presentLocalNotification: () => {},
      scheduleLocalNotification: () => {},
      getAuthorizationStatus: (cb: (s: number) => void) => cb(0),
    }),
  });
} catch {
  // Property may already be non-configurable on some RN versions;
  // safe to ignore — we only need this polyfill on RN >=0.79.
}

import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  useFonts,
} from "@expo-google-fonts/inter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Stack, useRouter, useSegments } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import React, { useEffect } from "react";
import { AppState, Platform, type AppStateStatus } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { ErrorBoundary } from "@/components/ErrorBoundary";
import { AuthProvider, useAuth } from "@/context/AuthContext";
import { MeditationProvider, useMeditation } from "@/context/MeditationContext";
import {
  OnboardingProvider,
  useOnboarding,
} from "@/context/OnboardingContext";
import { PlaylistsProvider } from "@/context/PlaylistsContext";
import { FavoritesProvider } from "@/context/FavoritesContext";
import { initializeRevenueCat, SubscriptionProvider } from "@/lib/revenuecat";
import { isPremiumUser } from "@/services/access";
import { registerPremiumRecovery } from "@/services/api";
import { prefetchAllDefaultAudio } from "@/services/defaultAudioPrefetch";
import { initAnalytics } from "@/services/analyticsBoot";
import { ENABLE_STARTUP_SERVICES } from "@/constants/featureFlags";
import { logActivateApp } from "@/services/metaAnalytics";
import {
  addNotificationListeners,
  registerForPushNotifications,
  scheduleNextSmartReminder,
} from "@/services/notifications";

SplashScreen.preventAutoHideAsync();

// NOTE: PostHog (`initAnalytics`) and RevenueCat (`initializeRevenueCat`)
// USED to be invoked here at module load. Both call into native
// TurboModules that aren't guaranteed to be ready before React mounts,
// which on iOS new architecture caused a Hermes-side memory corruption
// crash inside `addOp_RJS` (TestFlight build 6). They are now invoked
// from a `useEffect` inside `RootLayout` so the JS bridge is fully up
// before any TurboModule call happens. Both are idempotent so the
// "after first render" wiring keeps `track()` and the subscription
// context working unchanged.

const queryClient = new QueryClient();

function GatedNav() {
  const {
    ready: onboardingReady,
    firstLaunchPermissionsCompleted,
  } = useOnboarding();
  const { ready: authReady, token, user } = useAuth();
  const router = useRouter();
  const segments = useSegments();

  const { refreshNeedsUpdate } = useMeditation();

  // Wire up notification listeners once per (router, refresh) identity.
  // Two product hooks live here:
  //   • Foreground RECEIVED → re-fetch the needs-update list so the
  //     Profile banner reflects the new server state without waiting
  //     for the next app-foreground transition.
  //   • Background TAP RESPONSE → route the user to Profile when the
  //     push was a "meditations updated" nudge (Task #385). Other
  //     `data.kind` values are ignored here for now.
  useEffect(() => {
    if (!ENABLE_STARTUP_SERVICES) return;
    const cleanup = addNotificationListeners({
      onReceived: (data) => {
        if (data && data.kind === "meditations_to_update") {
          void refreshNeedsUpdate();
        }
      },
      onResponse: (data) => {
        if (data && data.kind === "meditations_to_update") {
          void refreshNeedsUpdate();
          router.push("/(tabs)/profile");
        }
      },
    });
    return cleanup;
  }, [router, refreshNeedsUpdate]);

  // Re-fire Meta's `activateApp` beacon every time the app returns to
  // the foreground so each session shows up in Meta Ads Manager. The
  // first call already happened inside `initMetaAnalytics()` at boot;
  // here we only need to handle subsequent foregrounds. Safe no-op when
  // Meta tracking is not configured.
  //
  // Also recompute the smart-reminder schedule on every foreground
  // transition. This keeps the next reminder accurate across day
  // boundaries (e.g. user backgrounds the app at 11pm, opens it at
  // 8am the next day — without this the previously-queued reminder
  // could fire even though they're already engaged) and after the
  // user toggles the OS-level notification permission from system
  // Settings without coming back through the in-app prompt.
  useEffect(() => {
    if (!ENABLE_STARTUP_SERVICES) return;
    let lastState: AppStateStatus = AppState.currentState;
    const sub = AppState.addEventListener("change", (next) => {
      if (lastState !== "active" && next === "active") {
        logActivateApp();
        void scheduleNextSmartReminder({
          hasOwnVoice: Boolean(user?.customVoiceId),
        });
        // Re-pull needs-update so the Profile banner is current the
        // moment the user comes back into the app — covers the case
        // where the admin edited a meditation while the app was
        // backgrounded and the push either failed to deliver or was
        // suppressed by the per-user cooldown.
        void refreshNeedsUpdate();
      }
      lastState = next;
    });
    return () => sub.remove();
  }, [user?.customVoiceId, refreshNeedsUpdate]);

  // Register / re-register the device's push token whenever the auth
  // token changes (sign-in, token refresh, account swap). The
  // registration helper internally dedupes against AsyncStorage so this
  // is cheap on cold-starts where the same user signs back in.
  //
  // Also (re)compute the smart-reminder schedule on the same trigger
  // so a fresh sign-in immediately picks up the new user's
  // hasOwnVoice profile and the device's stored reminder preference.
  // Since Task #485 (default-on for new users), the scheduler will
  // fire for any account whose preference is `unset` or `on` and
  // whose OS notification permission is granted — explicit opt-outs
  // (`off`) are still respected and remain a no-op.
  useEffect(() => {
    if (!ENABLE_STARTUP_SERVICES) return;
    if (!authReady) return;
    if (!token) return;
    void registerForPushNotifications(token);
    void scheduleNextSmartReminder({
      hasOwnVoice: Boolean(user?.customVoiceId),
    });
  }, [authReady, token, user?.customVoiceId]);

  useEffect(() => {
    if (!onboardingReady || !authReady) return;
    const inOnboarding = segments[0] === "onboarding";
    // On the very first launch of a fresh install (mobile only), route
    // the user into the 6-screen first-launch flow:
    //   /onboarding/welcome → /onboarding/why → /onboarding/practice
    //   → /onboarding/voice-permission → /onboarding/notification-permission
    //   → /onboarding/get-started
    // The terminal screen (`get-started`) marks
    // `firstLaunchPermissionsCompleted` true regardless of which CTA
    // the user picks, then forwards the user into either `/` (Library)
    // or `/upgrade` (voice setup). Voice setup is still optional —
    // it's also reachable on demand from Profile and the Library
    // upsell card.
    //
    // The OS mic + notification popups are no longer fired from
    // Welcome / Practice. They live on the dedicated pre-permission
    // screens (Steps 4 + 5) which use the soft-ask pattern: explain
    // first, then only fire the OS prompt when the user opts in.
    //
    // Web is intentionally skipped — browsers don't support
    // pre-prompting and the existing in-page getUserMedia flow handles
    // inline.
    //
    // Voice-picker onboarding is temporarily disabled — every user
    // (fresh install or returning) lands directly in the Library
    // unless they're being routed into voice setup as above. A sensible
    // default voice is provided silently by OnboardingContext so the
    // rest of the app keeps working. To re-enable that onboarding
    // step, fold a `needsVoicePicker` check (using `selectedDefaultVoice`
    // and `user`) into `needsOnboarding` below.
    const needsFirstLaunchFlow =
      Platform.OS !== "web" && !firstLaunchPermissionsCompleted;
    const needsOnboarding = needsFirstLaunchFlow;
    if (needsOnboarding && !inOnboarding) {
      router.replace("/onboarding/welcome");
    }
    // No `bounce-out` branch on purpose. The 6-screen flow ends with
    // `get-started.tsx` marking the flag true and then explicitly
    // navigating to either `/` (Library) or `/upgrade` (voice setup).
    // A bounce-out branch here would race with that navigation: state
    // can flip to true a render before `segments` reflects the new
    // route, which would clobber the explicit forward navigation.
    // Each onboarding screen owns its own forward navigation.
  }, [
    onboardingReady,
    authReady,
    firstLaunchPermissionsCompleted,
    segments,
    router,
  ]);

  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen name="onboarding" options={{ headerShown: false }} />
      <Stack.Screen name="playlist" options={{ headerShown: false }} />
      <Stack.Screen
        name="player"
        options={{
          headerShown: false,
          presentation: "modal",
          // Make the tap-to-expand feel like a smooth, calm rise from the
          // mini-player rather than a hard navigation. iOS uses its native
          // modal slide; on Android / web we explicitly request a
          // slide-from-bottom + fade so the transition is consistent
          // across platforms.
          animation: "slide_from_bottom",
          animationDuration: 320,
          gestureEnabled: true,
        }}
      />
      <Stack.Screen
        name="upgrade"
        options={{ headerShown: false, presentation: "modal" }}
      />
      <Stack.Screen
        name="paywall"
        options={{ headerShown: false, presentation: "modal" }}
      />
      <Stack.Screen
        name="meditations-admin"
        options={{ headerShown: false, presentation: "modal" }}
      />
      <Stack.Screen
        name="support-admin"
        options={{ headerShown: false, presentation: "modal" }}
      />
      <Stack.Screen
        name="marketing-emails-admin"
        options={{ headerShown: false, presentation: "modal" }}
      />
      <Stack.Screen
        name="contact-support"
        options={{ headerShown: false, presentation: "modal" }}
      />
      <Stack.Screen name="try" options={{ headerShown: false }} />
      <Stack.Screen
        name="reset-password"
        options={{
          headerShown: false,
          // Modal so it sits cleanly above whatever the user happens
          // to be on when the deep link fires (signed in or out).
          presentation: "modal",
        }}
      />
    </Stack>
  );
}

/**
 * Drives the RevenueCat customer identity from the AuthContext user.
 * Lives inside `AuthProvider` so it can read `user.id`; lives above the
 * rest of the providers so `useSubscription()` is available everywhere.
 */
function AuthAwareSubscriptionProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const { user, ready, refresh } = useAuth();
  const userId = ready && user ? user.id : null;

  /**
   * Premium-recovery hook (Task #461). When a premium-gated server
   * call answers `403 premium_required` despite the client believing
   * the signed-in user is Premium (RC SDK confirmed → AuthContext
   * tier override active), we kick `/me?refresh=1` so the server
   * busts its 60s tier cache, then let `services/api.ts` retry the
   * original request once. Returns `false` for free users so a
   * legitimate paywall block still surfaces immediately.
   */
  useEffect(() => {
    registerPremiumRecovery(async () => {
      if (!isPremiumUser(user)) return false;
      // RevenueCat sandbox can take 5–30s after a successful test
      // purchase before `listCustomerActiveEntitlements` reflects the
      // new entitlement. Try a small handful of refreshes spread over
      // ~30s before giving up so the user doesn't see a "Premium not
      // yet recognised" banner that would auto-resolve a few seconds
      // later. Each attempt force-busts the server's per-user 60s
      // tier cache, so we're guaranteed a fresh RC round-trip every
      // time. Stop the moment the server agrees premium.
      const ATTEMPTS = 6;
      const DELAY_MS = 5000;
      for (let i = 0; i < ATTEMPTS; i++) {
        try {
          const me = await refresh({ force: true });
          if (me?.tier === "premium") return true;
        } catch {
          // Non-fatal — the next attempt may still succeed.
        }
        if (i < ATTEMPTS - 1) {
          await new Promise<void>((resolve) =>
            setTimeout(resolve, DELAY_MS),
          );
        }
      }
      return false;
    });
    return () => {
      registerPremiumRecovery(null);
    };
  }, [user, refresh]);

  return (
    <SubscriptionProvider userId={userId}>{children}</SubscriptionProvider>
  );
}

/**
 * Background warmer for the default-voice audio cache.
 * ───────────────────────────────────────────────────────
 * When the signed-in user is Premium and the meditation library is
 * loaded, this fires `prefetchAllDefaultAudio` to pull every (active
 * meditation × {female, male}) MP3 into the on-device cache so the
 * library is fully offline-ready without the user having to tap each
 * tile. Idempotent — repeated triggers (e.g. after the library
 * mutates in place from a server sync) skip anything already cached.
 *
 * Safe for free users: the prefetcher's caller-side guard short-
 * circuits unless `isPremiumUser(user)` is true. Free users only ever
 * play the 4 isFree meditations, whose default-voice MP3s are bundled
 * with the app binary and don't need warming.
 *
 * Cancelled on sign-out / tear-down via AbortController, so a flipped
 * tier or a logout never leaks an in-flight request.
 */
function DefaultAudioWarmer() {
  const { user, token, ready } = useAuth();
  const { meditations } = useMeditation();
  const isPremium = isPremiumUser(user);

  useEffect(() => {
    if (!ready) return;
    if (!isPremium) return;
    if (!token) return;
    if (!meditations || meditations.length === 0) return;

    const controller = new AbortController();

    // Snapshot only the (id, text) tuples we need — the meditations
    // array is mutated in place by the library sync and the tuples
    // are stable for the run's lifetime.
    const targets = meditations.map((m) => ({ id: m.id, text: m.text }));

    void prefetchAllDefaultAudio({
      token,
      meditations: targets,
      signal: controller.signal,
    }).catch(() => {
      // The prefetcher already swallows individual failures; this
      // catch just guards against the top-level promise rejecting
      // unexpectedly so we never see an unhandled-rejection warning.
    });

    return () => {
      controller.abort();
    };
    // We deliberately do NOT depend on `meditations` directly — the
    // array reference is stable across in-place mutations from the
    // server library sync, so depending on it would NOT re-trigger
    // when new meditations land. We instead key on `meditations.length`
    // so a sync that adds a new active meditation kicks off a fresh
    // (idempotent) warm-up.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, isPremium, token, meditations.length]);

  return null;
}

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
  });

  useEffect(() => {
    if (fontsLoaded || fontError) {
      SplashScreen.hideAsync();
    }
  }, [fontsLoaded, fontError]);

  // Initialise native-backed services AFTER first render so the JS
  // bridge / TurboModule manager is fully wired before we call into
  // PostHog or RevenueCat. Doing this at module-load time crashed
  // Hermes on iOS startup (TestFlight build 6, EXC_BAD_ACCESS in
  // `addOp_RJS`). Both initialisers are idempotent so this runs once
  // for the lifetime of the app process.
  useEffect(() => {
    if (!ENABLE_STARTUP_SERVICES) return;
    try {
      initAnalytics();
    } catch (err) {
      console.warn("[analytics] deferred init failed:", err);
    }
    try {
      initializeRevenueCat();
    } catch (err) {
      console.warn(
        "[RevenueCat] deferred init failed — paywall and subscription features will be unavailable:",
        err,
      );
    }
  }, []);

  if (!fontsLoaded && !fontError) return null;

  return (
    <SafeAreaProvider>
      <ErrorBoundary>
        <QueryClientProvider client={queryClient}>
          <GestureHandlerRootView>
            <KeyboardProvider>
              <AuthProvider>
                <AuthAwareSubscriptionProvider>
                  <OnboardingProvider>
                    <PlaylistsProvider>
                      <FavoritesProvider>
                        <MeditationProvider>
                          <DefaultAudioWarmer />
                          <GatedNav />
                        </MeditationProvider>
                      </FavoritesProvider>
                    </PlaylistsProvider>
                  </OnboardingProvider>
                </AuthAwareSubscriptionProvider>
              </AuthProvider>
            </KeyboardProvider>
          </GestureHandlerRootView>
        </QueryClientProvider>
      </ErrorBoundary>
    </SafeAreaProvider>
  );
}
