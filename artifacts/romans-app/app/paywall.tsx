/**
 * Premium subscription paywall.
 *
 * Single screen the rest of the app routes to whenever a user needs to
 * upgrade their plan — locked premium meditations, profile "Upgrade"
 * button, free upsell card, etc. Pricing, product names, and package
 * details are pulled live from the RevenueCat offering so we never
 * hard-code dollar amounts.
 *
 * Test-mode purchase confirmation: when the active RC API key is the
 * test-store key (Expo Go, web preview, dev builds), the App Store /
 * Play Store sheet does not appear, so we render a custom in-app
 * confirmation modal instead. Production builds rely on the platform
 * sheet exclusively.
 *
 * On successful purchase the screen refetches `customerInfo` (which
 * RevenueCat now reports the entitlement on), then refreshes the
 * server-side `tier` field via `useAuth().refresh()` so the rest of
 * the app re-renders without needing a manual reload.
 */

import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { GlassCard } from "@/components/ui/GlassCard";
import { GoldButton } from "@/components/ui/GoldButton";
import { PremiumBackground } from "@/components/ui/PremiumBackground";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  AppState,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { PurchasesPackage } from "react-native-purchases";

import { useAuth } from "@/context/AuthContext";
import { useColors } from "@/hooks/useColors";
import { fireBackHaptic, useSafeBack } from "@/hooks/useSafeBack";
import { shadows } from "@/constants/theme";
import {
  LEGAL_PRIVACY_URL,
  LEGAL_TERMS_URL,
  openLegalUrl,
} from "@/lib/legal";
import {
  classifyRevenueCatError,
  convergeServerTierInBackground,
  extractRevenueCatErrorDetails,
  getRevenueCatApiKeyMode,
  getRevenueCatDiagnostics,
  isRevenueCatTestMode,
  useSubscription,
} from "@/lib/revenuecat";
import { pickTrustLine } from "@/services/socialProof";

const PREMIUM_FEATURES: { icon: keyof typeof Feather.glyphMap; text: string }[] =
  [
    { icon: "headphones", text: "Unlock all 60 meditations" },
    { icon: "mic", text: "Generate every meditation in your own voice" },
    { icon: "repeat", text: "Listen to scripture as often as you like" },
    { icon: "heart", text: "Support the Romans 12:2 mission" },
  ];

export default function PaywallScreen() {
  const colors = useColors();
  const router = useRouter();
  const { goBack } = useSafeBack();
  const insets = useSafeAreaInsets();
  const { refresh } = useAuth();
  const {
    currentOffering,
    offerings,
    offeringsError,
    isSubscribed,
    isLoading,
    isFetching,
    purchase,
    restore,
    isPurchasing,
    isRestoring,
    refreshCustomerInfo,
    refreshOfferings,
  } = useSubscription();

  const params = useLocalSearchParams<{
    next?: string;
  }>();
  const nextRoute = typeof params.next === "string" ? params.next : null;

  const [confirmingPackage, setConfirmingPackage] =
    useState<PurchasesPackage | null>(null);
  const [purchaseError, setPurchaseError] = useState<string | null>(null);
  const [restoreNotice, setRestoreNotice] = useState<string | null>(null);

  const monthlyPackage: PurchasesPackage | null = useMemo(() => {
    if (!currentOffering) return null;
    return (
      currentOffering.monthly ??
      currentOffering.availablePackages?.[0] ??
      null
    );
  }, [currentOffering]);

  const priceString =
    monthlyPackage?.product.priceString ?? null;
  const productTitle =
    monthlyPackage?.product.title ??
    currentOffering?.serverDescription ??
    "Premium";

  const dismissToNext = () => {
    if (nextRoute) {
      router.replace(nextRoute as never);
      return;
    }
    goBack();
  };

  /**
   * If the user is already subscribed when this screen mounts (e.g. they
   * opened it via a deep link or the entitlement was already active),
   * dismiss right back to wherever they came from. Re-runs on
   * subscription changes so a successful purchase also auto-dismisses.
   */
  useEffect(() => {
    if (!isLoading && isSubscribed) {
      dismissToNext();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoading, isSubscribed]);

  const completePurchase = async (pkg: PurchasesPackage) => {
    setPurchaseError(null);
    try {
      await purchase(pkg);
      try {
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      } catch {}
      // Unlock immediately on the strength of the RevenueCat client
      // confirmation (Task #461). Refreshing customerInfo lets the
      // SubscriptionProvider effect push the entitlement into
      // AuthContext as the optimistic tier override, so the rest of
      // the app re-renders unlocked the moment we dismiss — no need
      // to wait on the server's per-user tier cache to flip. The
      // background convergence loop keeps the server-stamped `tier`
      // in sync silently for cold reads.
      await refreshCustomerInfo();
      convergeServerTierInBackground(refresh);
      dismissToNext();
    } catch (err) {
      const classification = classifyRevenueCatError(err);
      if (classification.userCancelled) {
        // User backed out of the platform sheet — silent.
        return;
      }
      // Always show the friendly message rather than the raw SDK
      // string — the original "Invalid API Key" / "credentials issue"
      // text is alarming and meaningless to a user. Diagnostic
      // long-press still surfaces the underlying details.
      setPurchaseError(classification.friendlyMessage);
    }
  };

  const handleSubscribePress = async () => {
    if (!monthlyPackage) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (isRevenueCatTestMode()) {
      // Test-store purchases don't surface a system confirmation sheet;
      // render a custom modal so testers see what they're agreeing to.
      setConfirmingPackage(monthlyPackage);
      return;
    }
    await completePurchase(monthlyPackage);
  };

  const handleConfirmTestPurchase = async () => {
    const pkg = confirmingPackage;
    setConfirmingPackage(null);
    if (pkg) await completePurchase(pkg);
  };

  const handleCancelTestPurchase = () => {
    setConfirmingPackage(null);
  };

  const handleRestore = async () => {
    setRestoreNotice(null);
    setPurchaseError(null);
    try {
      const info = await restore();
      const hasPremium = Boolean(info.entitlements.active.premium);
      await refreshCustomerInfo();
      if (hasPremium) {
        // Unlock immediately on the strength of the RevenueCat client
        // confirmation (Task #461). The SubscriptionProvider effect
        // picks up the refreshed customerInfo and flips AuthContext's
        // optimistic tier override, so the library / profile re-render
        // unlocked the instant we dismiss. Background convergence
        // takes care of the server-stamped `tier` silently.
        try {
          await Haptics.notificationAsync(
            Haptics.NotificationFeedbackType.Success,
          );
        } catch {}
        convergeServerTierInBackground(refresh);
        dismissToNext();
      } else {
        await refresh();
        setRestoreNotice(
          "We couldn't find an active Premium subscription on this account.",
        );
      }
    } catch (err) {
      const classification = classifyRevenueCatError(err);
      if (classification.userCancelled) return;
      setRestoreNotice(classification.friendlyMessage);
    }
  };

  const handleClose = () => {
    // Fire the shared back/close haptic exactly once. When `nextRoute`
    // is set, `dismissToNext` does its own `router.replace` (no haptic
    // of its own), so we trigger the helper here. When it falls
    // through to `goBack()`, that already fires the same shared
    // haptic via `useSafeBack`, so firing again here would double-tap
    // — see task #611.
    if (nextRoute) {
      fireBackHaptic();
    }
    dismissToNext();
  };

  const showLoading = isLoading && !currentOffering;
  const showOfferingError = Boolean(
    !showLoading && (!monthlyPackage || offeringsError),
  );

  /**
   * Plain-English explanation of *why* the paywall couldn't load,
   * derived from whatever the SDK returned. Keep wording calm and
   * non-technical — the friendly headline above already covers tone.
   */
  const errorReason = useMemo<string | null>(() => {
    if (!showOfferingError) return null;
    if (offeringsError) {
      // Translate via the shared classifier so credentials / network /
      // unknown errors all get a consistent friendly string. The full
      // SDK text is preserved for the diagnostic long-press below.
      return classifyRevenueCatError(offeringsError).friendlyMessage;
    }
    if (!offerings) {
      return "We couldn't reach the subscription service. Check your connection and try again.";
    }
    if (!currentOffering) {
      return "No subscription plans are available on this account yet.";
    }
    if (!currentOffering.availablePackages?.length) {
      return "No subscription plans are available right now. Please try again shortly.";
    }
    if (!monthlyPackage) {
      return "The Monthly plan isn't available right now. Please try again shortly.";
    }
    return null;
  }, [
    showOfferingError,
    offeringsError,
    offerings,
    currentOffering,
    monthlyPackage,
  ]);

  /**
   * Structured breadcrumb every time we land on the error state.
   * Resets the "already logged" flag whenever a new fetch starts,
   * so each failed retry / focus re-fetch produces a fresh log line
   * we can pull from device or TestFlight logs.
   *
   * The full RC error shape (code, readableErrorCode, underlying
   * message) is included so a TestFlight tester can grab the device
   * log and tell us *why* `getOfferings()` failed without us guessing
   * — the original "store didn't respond" symptom hid all of this.
   */
  const errorDetails = useMemo(
    () => extractRevenueCatErrorDetails(offeringsError),
    [offeringsError],
  );
  const diagnostics = useMemo(() => getRevenueCatDiagnostics(), []);

  // Light social proof trust line (Task #517). Pinned for the
  // lifetime of this mount via `useMemo` so the line never flickers
  // between renders triggered by purchase / restore / error state.
  // The picker is also deterministic by local date, so the same
  // line is shown for the rest of the day.
  const trustLine = useMemo(() => pickTrustLine({ context: "paywall" }), []);

  const errorLoggedRef = useRef(false);
  useEffect(() => {
    if (isFetching) {
      errorLoggedRef.current = false;
      return;
    }
    if (showLoading) return;
    if (!showOfferingError) {
      errorLoggedRef.current = false;
      return;
    }
    if (errorLoggedRef.current) return;
    errorLoggedRef.current = true;
    console.warn("[Paywall] offerings unavailable", {
      offeringsReturned: offerings !== null,
      hasCurrentOffering: Boolean(currentOffering),
      availablePackagesCount: currentOffering?.availablePackages?.length ?? 0,
      hasMonthlyPackage: Boolean(currentOffering?.monthly),
      apiKeyMode: getRevenueCatApiKeyMode(),
      diagnostics,
      errorCode: errorDetails.code,
      readableErrorCode: errorDetails.readableErrorCode,
      underlyingErrorMessage: errorDetails.underlyingErrorMessage,
      offeringsErrorMessage: errorDetails.message,
    });
  }, [
    showOfferingError,
    showLoading,
    isFetching,
    offerings,
    currentOffering,
    errorDetails,
    diagnostics,
  ]);

  /**
   * Long-press on the error card to dump the raw RC + config snapshot
   * into a system Alert. Lets a TestFlight tester surface the actual
   * SDK error code/message without needing a tethered device — they
   * can screenshot the alert and send it. Kept on the error state
   * only so production users in the happy path never see it.
   */
  const handleErrorLongPress = useCallback(() => {
    Haptics.selectionAsync();
    const lines = [
      `mode: ${diagnostics.mode}`,
      `platform: ${diagnostics.platform}`,
      `executionEnvironment: ${diagnostics.executionEnvironment}`,
      `apiKeyPresent: ${diagnostics.apiKeyPresent}`,
      `apiKeyPrefix: ${diagnostics.apiKeyPrefix ?? "(none)"}`,
      `apiKeyLooksValid: ${diagnostics.apiKeyLooksValid}`,
      `initialised: ${diagnostics.initialised}`,
      `bundleId: ${diagnostics.bundleId ?? "(unknown)"}`,
      `appVersion: ${diagnostics.appVersion ?? "(unknown)"}`,
      `offeringsReturned: ${offerings !== null}`,
      `hasCurrentOffering: ${Boolean(currentOffering)}`,
      `packages: ${currentOffering?.availablePackages?.length ?? 0}`,
      `errorCode: ${errorDetails.code ?? "(none)"}`,
      `readableErrorCode: ${errorDetails.readableErrorCode ?? "(none)"}`,
      `underlying: ${errorDetails.underlyingErrorMessage ?? "(none)"}`,
      `message: ${errorDetails.message ?? "(none)"}`,
    ].join("\n");
    Alert.alert("Premium diagnostic", lines, [{ text: "OK" }]);
  }, [diagnostics, offerings, currentOffering, errorDetails]);

  /** One-tap retry from the error card. Re-fetches both queries and
   *  shows a spinner on the button while the refetch is in flight
   *  (`isFetching` from the subscription context). */
  const handleRetry = useCallback(async () => {
    Haptics.selectionAsync();
    await Promise.all([refreshOfferings(), refreshCustomerInfo()]);
  }, [refreshOfferings, refreshCustomerInfo]);

  /**
   * Self-heal transient failures. Whenever this screen regains focus
   * (mount, navigate-back, or app foregrounding) trigger a re-fetch so
   * the user doesn't have to manually retry a stale error.
   */
  useFocusEffect(
    useCallback(() => {
      void refreshOfferings();
      void refreshCustomerInfo();

      const sub = AppState.addEventListener("change", (state) => {
        if (state === "active") {
          void refreshOfferings();
          void refreshCustomerInfo();
        }
      });
      return () => {
        sub.remove();
      };
    }, [refreshOfferings, refreshCustomerInfo]),
  );

  return (
    <View style={[styles.container, { backgroundColor: colors.deepNavy }]}>
      <PremiumBackground glowStrength="strong" />

      <ScrollView
        contentContainerStyle={[
          styles.scroll,
          {
            paddingTop: insets.top + 16,
            paddingBottom: insets.bottom + 32,
          },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <Pressable
          onPress={handleClose}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel="Close"
          style={styles.closeRow}
        >
          <Feather name="x" size={22} color={colors.creamMuted} />
          <Text
            style={[
              styles.closeText,
              { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
            ]}
          >
            Close
          </Text>
        </Pressable>

        <View style={styles.heroBadgeWrap}>
          <LinearGradient
            colors={[
              "rgba(212,176,113,0.28)",
              "rgba(212,176,113,0)",
            ]}
            style={styles.heroBadgeHalo}
            pointerEvents="none"
          />
          <View
            style={[
              styles.heroBadge,
              shadows.goldGlowSoft,
              {
                backgroundColor: "rgba(212,176,113,0.20)",
                borderColor: "rgba(212,176,113,0.60)",
              },
            ]}
          >
            <Feather name="star" size={22} color={colors.gold} />
          </View>
        </View>

        <Text
          style={[
            styles.eyebrow,
            { color: colors.gold, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          ROMANS 12:2 PREMIUM
        </Text>
        <Text
          style={[
            styles.title,
            { color: colors.cream, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          Hear God&apos;s word{"\n"}in your own voice.
        </Text>
        <Text
          style={[
            styles.subtitle,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          Unlock all 60 meditations and let Scripture speak through you,
          on every commute, walk, and quiet morning.
        </Text>

        <GlassCard emphasis padded lifted style={styles.featureCard}>
          {PREMIUM_FEATURES.map((feature) => (
            <View key={feature.text} style={styles.featureRow}>
              <View
                style={[
                  styles.featureIcon,
                  {
                    backgroundColor: "rgba(212,176,113,0.18)",
                    borderColor: "rgba(212,176,113,0.45)",
                  },
                ]}
              >
                <Feather name={feature.icon} size={14} color={colors.gold} />
              </View>
              <Text
                style={[
                  styles.featureText,
                  { color: colors.cream, fontFamily: "Inter_500Medium" },
                ]}
              >
                {feature.text}
              </Text>
            </View>
          ))}
        </GlassCard>

        {showLoading ? (
          <View style={styles.statusRow}>
            <ActivityIndicator color={colors.gold} />
            <Text
              style={[
                styles.statusText,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              Loading subscription details…
            </Text>
          </View>
        ) : showOfferingError ? (
          <Pressable
            onLongPress={handleErrorLongPress}
            delayLongPress={600}
            accessibilityRole="alert"
            accessibilityLabel="Premium failed to load — long-press for diagnostic details"
            accessibilityHint="Long-press to see diagnostic details for support"
            style={[
              styles.errorCard,
              {
                backgroundColor: "rgba(220,80,80,0.10)",
                borderColor: "rgba(220,80,80,0.45)",
              },
            ]}
          >
            <View style={styles.errorHeader}>
              <Feather name="alert-circle" size={16} color="#F2A6A6" />
              <Text
                style={[
                  styles.errorText,
                  { color: colors.cream, fontFamily: "Inter_500Medium" },
                ]}
              >
                We couldn&apos;t load Premium right now. Please try again in a
                moment.
              </Text>
            </View>
            {errorReason ? (
              <Text
                style={[
                  styles.errorReason,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_400Regular",
                  },
                ]}
              >
                {errorReason}
              </Text>
            ) : null}
            <Pressable
              onPress={handleRetry}
              disabled={isFetching}
              accessibilityRole="button"
              accessibilityLabel="Try loading Premium again"
              style={({ pressed }) => [
                styles.retryButton,
                {
                  backgroundColor: colors.gold,
                  opacity: pressed || isFetching ? 0.85 : 1,
                },
              ]}
            >
              {isFetching ? (
                <ActivityIndicator color={colors.deepNavy} />
              ) : (
                <>
                  <Feather
                    name="refresh-cw"
                    size={14}
                    color={colors.deepNavy}
                  />
                  <Text
                    style={[
                      styles.retryButtonText,
                      {
                        color: colors.deepNavy,
                        fontFamily: "Inter_600SemiBold",
                      },
                    ]}
                  >
                    Try again
                  </Text>
                </>
              )}
            </Pressable>
          </Pressable>
        ) : (
          <>
            <View style={styles.priceBlock}>
              <Text
                style={[
                  styles.priceLabel,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_500Medium",
                  },
                ]}
              >
                Monthly subscription
              </Text>
              <Text
                style={[
                  styles.priceValue,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {priceString ?? "$9.99"}
                <Text
                  style={[
                    styles.priceCadence,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_400Regular",
                    },
                  ]}
                >
                  {" "}
                  / month
                </Text>
              </Text>
              <Text
                style={[
                  styles.priceCancel,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_400Regular",
                  },
                ]}
              >
                Cancel anytime.
              </Text>
            </View>

            <View style={styles.trustMicroRow}>
              <View style={styles.trustMicroItem}>
                <Feather
                  name="shield"
                  size={11}
                  color={colors.creamMuted}
                />
                <Text
                  style={[
                    styles.trustMicroText,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_500Medium",
                    },
                  ]}
                >
                  Cancel anytime
                </Text>
              </View>
              <View style={styles.trustMicroDot} />
              <View style={styles.trustMicroItem}>
                <Feather
                  name="lock"
                  size={11}
                  color={colors.creamMuted}
                />
                <Text
                  style={[
                    styles.trustMicroText,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_500Medium",
                    },
                  ]}
                >
                  Private &amp; secure
                </Text>
              </View>
              <View style={styles.trustMicroDot} />
              <View style={styles.trustMicroItem}>
                <Feather
                  name="zap"
                  size={11}
                  color={colors.creamMuted}
                />
                <Text
                  style={[
                    styles.trustMicroText,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_500Medium",
                    },
                  ]}
                >
                  Instant access
                </Text>
              </View>
            </View>

            <GoldButton
              label={`Subscribe — ${priceString ?? "$9.99"} / month`}
              onPress={handleSubscribePress}
              busy={isPurchasing}
              disabled={!monthlyPackage}
              icon="star"
              accessibilityLabel="Subscribe to Premium"
            />

            {purchaseError ? (
              <Text
                style={[
                  styles.errorInline,
                  { color: "#F2A6A6", fontFamily: "Inter_400Regular" },
                ]}
              >
                {purchaseError}
              </Text>
            ) : null}
          </>
        )}

        <Pressable
          onPress={handleRestore}
          disabled={isRestoring}
          accessibilityRole="button"
          accessibilityLabel="Restore purchases"
          hitSlop={6}
          style={({ pressed }) => [
            styles.restore,
            { opacity: pressed || isRestoring ? 0.6 : 1 },
          ]}
        >
          {isRestoring ? (
            <ActivityIndicator color={colors.creamMuted} />
          ) : (
            <Text
              style={[
                styles.restoreText,
                { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
              ]}
            >
              Restore purchases
            </Text>
          )}
        </Pressable>

        {restoreNotice ? (
          <Text
            style={[
              styles.errorInline,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            {restoreNotice}
          </Text>
        ) : null}

        {/* Light social proof trust line (Task #517). Sourced from
            `services/socialProof.ts` so a single edit there updates
            this surface and the UpgradePromptSheet at the same time.
            Reuses the existing `creamMuted` Inter treatment — no
            new tokens, no badges — and `useMemo`'d so the same line
            persists across the screen's many state-driven re-renders
            (purchase flow, restore tap, etc.). */}
        <Text
          style={[
            styles.trustLine,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
          accessibilityRole="text"
        >
          {trustLine.text}
        </Text>

        <Text
          style={[
            styles.fineprint,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          Subscriptions auto-renew until cancelled. Manage or cancel anytime
          in your device&apos;s subscription settings.
        </Text>

        {/*
          Legal links — required by App Store Guideline 3.1.2(c) for
          auto-renewable subscriptions. Sit immediately under the
          fineprint so they're visible alongside the Subscribe button
          on a typical iPhone screen and stay reachable on iPad.
        */}
        <View style={styles.legalRow}>
          <Pressable
            onPress={() => openLegalUrl(LEGAL_TERMS_URL)}
            accessibilityRole="link"
            accessibilityLabel="Terms of Use"
            hitSlop={10}
            style={({ pressed }) => [
              styles.legalLinkPressable,
              { opacity: pressed ? 0.6 : 1 },
            ]}
          >
            <Text
              style={[
                styles.legalLinkText,
                {
                  color: colors.creamMuted,
                  fontFamily: "Inter_400Regular",
                },
              ]}
            >
              Terms of Use (EULA)
            </Text>
          </Pressable>
          <Text
            style={[
              styles.legalSeparator,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            ·
          </Text>
          <Pressable
            onPress={() => openLegalUrl(LEGAL_PRIVACY_URL)}
            accessibilityRole="link"
            accessibilityLabel="Privacy Policy"
            hitSlop={10}
            style={({ pressed }) => [
              styles.legalLinkPressable,
              { opacity: pressed ? 0.6 : 1 },
            ]}
          >
            <Text
              style={[
                styles.legalLinkText,
                {
                  color: colors.creamMuted,
                  fontFamily: "Inter_400Regular",
                },
              ]}
            >
              Privacy Policy
            </Text>
          </Pressable>
        </View>
      </ScrollView>

      <Modal
        visible={confirmingPackage !== null}
        transparent
        animationType="fade"
        onRequestClose={handleCancelTestPurchase}
      >
        <Pressable
          style={styles.confirmBackdrop}
          onPress={handleCancelTestPurchase}
        >
          <Pressable
            onPress={() => {}}
            style={[
              styles.confirmCard,
              {
                backgroundColor: colors.midNavy,
                borderColor: "rgba(212,176,113,0.45)",
              },
            ]}
          >
            <Text
              style={[
                styles.confirmTitle,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Confirm test purchase
            </Text>
            <Text
              style={[
                styles.confirmBody,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              You&apos;re about to subscribe to{" "}
              <Text
                style={[
                  styles.confirmEmphasis,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {productTitle}
              </Text>{" "}
              for{" "}
              <Text
                style={[
                  styles.confirmEmphasis,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {priceString ?? "$9.99"} / month
              </Text>
              . This is the RevenueCat Test Store — no real money will be
              charged.
            </Text>
            <View style={styles.confirmActions}>
              <Pressable
                onPress={handleCancelTestPurchase}
                accessibilityRole="button"
                accessibilityLabel="Cancel"
                style={({ pressed }) => [
                  styles.confirmButtonSecondary,
                  {
                    borderColor: "rgba(212,176,113,0.40)",
                    opacity: pressed ? 0.7 : 1,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.confirmButtonSecondaryText,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_600SemiBold",
                    },
                  ]}
                >
                  Cancel
                </Text>
              </Pressable>
              <Pressable
                onPress={handleConfirmTestPurchase}
                accessibilityRole="button"
                accessibilityLabel="Confirm purchase"
                style={({ pressed }) => [
                  styles.confirmButtonPrimary,
                  {
                    backgroundColor: colors.gold,
                    opacity: pressed ? 0.85 : 1,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.confirmButtonPrimaryText,
                    {
                      color: colors.deepNavy,
                      fontFamily: "Inter_600SemiBold",
                    },
                  ]}
                >
                  Confirm
                </Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scroll: {
    paddingHorizontal: 24,
    gap: 12,
  },
  closeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginBottom: 12,
    alignSelf: "flex-start",
  },
  closeText: { fontSize: 14 },
  heroBadgeWrap: {
    width: 56,
    height: 56,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 14,
  },
  heroBadgeHalo: {
    position: "absolute",
    width: 120,
    height: 120,
    borderRadius: 60,
    top: -32,
    left: -32,
  },
  heroBadge: {
    width: 56,
    height: 56,
    borderRadius: 28,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 1.8,
    textTransform: "uppercase",
    marginBottom: 10,
  },
  title: {
    fontSize: 32,
    lineHeight: 38,
    letterSpacing: -0.6,
    marginBottom: 12,
  },
  subtitle: { fontSize: 15, lineHeight: 23, marginBottom: 22 },
  featureCard: {
    gap: 14,
    marginBottom: 20,
  },
  trustMicroRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    flexWrap: "wrap",
    columnGap: 10,
    rowGap: 6,
    marginBottom: 12,
    paddingHorizontal: 8,
  },
  trustMicroItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  trustMicroText: {
    fontSize: 11.5,
    letterSpacing: 0.2,
  },
  trustMicroDot: {
    width: 3,
    height: 3,
    borderRadius: 1.5,
    backgroundColor: "rgba(212,176,113,0.55)",
  },
  featureRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  featureIcon: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  featureText: { fontSize: 14, flex: 1, lineHeight: 20 },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 24,
  },
  statusText: { fontSize: 14 },
  errorCard: {
    flexDirection: "column",
    alignItems: "stretch",
    gap: 10,
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
    marginVertical: 12,
  },
  errorHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  errorText: { fontSize: 13, flex: 1, lineHeight: 18 },
  errorReason: { fontSize: 13, lineHeight: 18, paddingLeft: 26 },
  retryButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 12,
    minHeight: 44,
    marginTop: 4,
  },
  retryButtonText: { fontSize: 14, letterSpacing: 0.2 },
  priceBlock: {
    paddingVertical: 8,
    marginBottom: 12,
  },
  priceLabel: { fontSize: 12, letterSpacing: 1.2, textTransform: "uppercase" },
  priceValue: { fontSize: 32, lineHeight: 38, marginTop: 4 },
  priceCadence: { fontSize: 16, lineHeight: 22 },
  priceCancel: { fontSize: 13, marginTop: 6, lineHeight: 18 },
  errorInline: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: 8,
    textAlign: "center",
  },
  restore: {
    alignSelf: "center",
    paddingVertical: 14,
    paddingHorizontal: 18,
    marginTop: 4,
  },
  restoreText: { fontSize: 14, letterSpacing: 0.2 },
  fineprint: {
    fontSize: 12,
    lineHeight: 18,
    textAlign: "center",
    marginTop: 12,
    paddingHorizontal: 8,
  },
  trustLine: {
    fontSize: 13,
    lineHeight: 18,
    textAlign: "center",
    marginTop: 14,
    paddingHorizontal: 8,
  },
  legalRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    flexWrap: "wrap",
    marginTop: 8,
    paddingHorizontal: 8,
    columnGap: 8,
    rowGap: 4,
  },
  legalLinkPressable: {
    paddingVertical: 4,
  },
  legalLinkText: {
    fontSize: 12,
    lineHeight: 18,
    textDecorationLine: "underline",
  },
  legalSeparator: {
    fontSize: 12,
    lineHeight: 18,
  },
  confirmBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.6)",
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  confirmCard: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 22,
    gap: 12,
    width: "100%",
    maxWidth: 380,
  },
  confirmTitle: { fontSize: 18, letterSpacing: -0.2 },
  confirmBody: { fontSize: 14, lineHeight: 20 },
  confirmEmphasis: { fontSize: 14 },
  confirmActions: {
    flexDirection: "row",
    gap: 10,
    marginTop: 8,
    ...Platform.select({
      web: { justifyContent: "flex-end" },
      default: {},
    }),
  },
  confirmButtonSecondary: {
    paddingVertical: 12,
    paddingHorizontal: 18,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    flex: 1,
  },
  confirmButtonSecondaryText: { fontSize: 14 },
  confirmButtonPrimary: {
    paddingVertical: 12,
    paddingHorizontal: 18,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    flex: 1,
  },
  confirmButtonPrimaryText: { fontSize: 14 },
});
