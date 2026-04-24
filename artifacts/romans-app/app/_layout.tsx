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
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { ErrorBoundary } from "@/components/ErrorBoundary";
import { AuthProvider, useAuth } from "@/context/AuthContext";
import { MeditationProvider } from "@/context/MeditationContext";
import {
  OnboardingProvider,
  useOnboarding,
} from "@/context/OnboardingContext";

SplashScreen.preventAutoHideAsync();

const queryClient = new QueryClient();

function GatedNav() {
  const { ready: onboardingReady, selectedDefaultVoice } = useOnboarding();
  const { ready: authReady, user } = useAuth();
  const router = useRouter();
  const segments = useSegments();

  useEffect(() => {
    if (!onboardingReady || !authReady) return;
    const inOnboarding = segments[0] === "onboarding";
    // A signed-in user is by definition a returning user — skip the voice
    // picker and drop them straight into the Library, even on a fresh
    // install where the local "did you pick a voice" flag is missing.
    // Only first-time anonymous users should ever see onboarding.
    const needsOnboarding = !user && !selectedDefaultVoice;
    if (needsOnboarding && !inOnboarding) {
      router.replace("/onboarding/voice-picker");
    } else if (!needsOnboarding && inOnboarding) {
      router.replace("/(tabs)");
    }
  }, [onboardingReady, authReady, user, selectedDefaultVoice, segments, router]);

  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen name="onboarding" options={{ headerShown: false }} />
      <Stack.Screen
        name="upgrade"
        options={{ headerShown: false, presentation: "modal" }}
      />
    </Stack>
  );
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

  if (!fontsLoaded && !fontError) return null;

  return (
    <SafeAreaProvider>
      <ErrorBoundary>
        <QueryClientProvider client={queryClient}>
          <GestureHandlerRootView>
            <KeyboardProvider>
              <AuthProvider>
                <OnboardingProvider>
                  <MeditationProvider>
                    <GatedNav />
                  </MeditationProvider>
                </OnboardingProvider>
              </AuthProvider>
            </KeyboardProvider>
          </GestureHandlerRootView>
        </QueryClientProvider>
      </ErrorBoundary>
    </SafeAreaProvider>
  );
}
