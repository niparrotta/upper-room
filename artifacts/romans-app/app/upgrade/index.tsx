import { Feather } from "@expo/vector-icons";
import { useLocalSearchParams, useRouter } from "expo-router";
import React from "react";
import {
  InteractionManager,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { MEDITATIONS, useMeditation } from "@/context/MeditationContext";
import { useUpgrade } from "@/context/UpgradeContext";
import { useAuth } from "@/context/AuthContext";
import { useColors } from "@/hooks/useColors";
import { isPremiumUser } from "@/services/access";
import {
  AnalyticsEvents,
  track,
  trackEvent,
  type UpgradePromptSource,
} from "@/services/analytics";
import { hasUsedFreeGeneration } from "@/services/api";
import { isMeditationVisibleToUser } from "@/services/meditationAccess";

/** Whitelist of `source` values forwarded by UpgradePromptSheet — anything
 * else (e.g. tampered URL) is treated as no source. Kept narrow so the
 * `mood` / `source` columns in analytics stay clean. */
const VALID_PROMPT_SOURCES: readonly UpgradePromptSource[] = [
  "library",
  "mood_playlist",
  "user_playlist",
];

function pickStringParam(
  raw: string | string[] | undefined,
): string | null {
  if (typeof raw === "string" && raw.length > 0) return raw;
  return null;
}

export default function UpgradePickMeditationScreen() {
  const colors = useColors();
  const router = useRouter();
  const { setChosenMeditationId, setOriginatingContext } = useUpgrade();
  const { user, token } = useAuth();
  const { playMeditation } = useMeditation();
  // Forwarded by UpgradePromptSheet so `upgrade_started` /
  // `upgrade_completed` carry the same originating context the
  // prompt-shown event used. Absent for non-prompt entries (Library
  // upsell card, Profile upgrade button) — those still fire
  // `upgrade_started` but with all-null fields.
  const promptParams = useLocalSearchParams<{
    prompt_meditation_id?: string;
    prompt_mood?: string;
    prompt_source?: string;
  }>();

  const isLocked = hasUsedFreeGeneration(user);
  const lockedMeditation = user?.chosenMeditationId
    ? MEDITATIONS.find((m) => m.id === user.chosenMeditationId) ?? null
    : null;
  // Premium users get a dedicated "you have Premium" view with a Close
  // button — no meditation picker, no locked-state messaging. This
  // branch is checked BEFORE the locked branch below because Premium
  // users may also have a chosenMeditationId from prior generations
  // and we don't want to surface "you've used your free upgrade"
  // copy to someone on the paid plan.
  const isPremium = isPremiumUser(user);

  // Signed-in free unlocked users land on a NEW intro screen first
  // (title + "Create in My Voice" CTA + "Upgrade to Premium"). Tapping
  // CIMV reveals the meditation picker inline so the rest of the
  // existing flow (record → generate) continues to work without a new
  // route. Signed-out users skip the intro and see the picker
  // immediately so their experience is unchanged from today.
  const isSignedInFreeUnlocked = !!user && !isPremium && !isLocked;
  const [pickerOpen, setPickerOpen] = React.useState<boolean>(
    !isSignedInFreeUnlocked,
  );

  // The free voice upgrade only covers ONE meditation, and only the 4
  // free meditations are eligible — premium meditations would be rejected
  // by the server's generation gate. Restrict the picker to the free set
  // for non-premium users (signed-in free and signed-out alike). Premium
  // users land on a different branch and don't reach this picker.
  // `isMeditationVisibleToUser` is intentionally still imported and used
  // by other consumers (e.g. Library); we apply the stricter free-only
  // filter locally here without changing the shared helper.
  const visibleMeditations = React.useMemo(
    () =>
      MEDITATIONS.filter(
        (m) => isMeditationVisibleToUser(m, user) && m.isFree,
      ),
    [user],
  );

  // Fire `upgrade_started` once per entry into the eligible-to-upgrade
  // view (intro screen for signed-in free unlocked, picker for
  // signed-out). Skipped for premium users and for any locked branch —
  // those are dead-ends that don't represent the start of an upgrade
  // attempt. Also persist the originating prompt context into
  // UpgradeContext so the generate screen can attach it to
  // `upgrade_completed` later. The ref guards against double-fire when
  // the screen re-renders or re-mounts after a back navigation from a
  // deeper upgrade screen.
  const startedRef = React.useRef(false);
  React.useEffect(() => {
    if (startedRef.current) return;
    if (isPremium) return;
    if (isLocked) return;
    startedRef.current = true;

    const sourceRaw = pickStringParam(promptParams.prompt_source);
    const source =
      sourceRaw && (VALID_PROMPT_SOURCES as readonly string[]).includes(sourceRaw)
        ? (sourceRaw as UpgradePromptSource)
        : null;
    const originating = {
      meditation_id: pickStringParam(promptParams.prompt_meditation_id),
      mood: pickStringParam(promptParams.prompt_mood),
      source,
    };
    setOriginatingContext(originating);
    track(AnalyticsEvents.UPGRADE_STARTED, originating);
    // Mirror to the server-side analytics table (task #549) so the
    // upgrade_started → upgrade_completed funnel is queryable from
    // the same dashboard as the voice-sample funnel. The screen is
    // only reachable for signed-in users in the eligible-to-upgrade
    // branch (signed-out users go through /upgrade/auth first), so
    // `token` is generally present; if it isn't, `trackEvent` no-ops.
    void trackEvent(token, AnalyticsEvents.UPGRADE_STARTED, originating);
  }, [
    isPremium,
    isLocked,
    promptParams.prompt_meditation_id,
    promptParams.prompt_mood,
    promptParams.prompt_source,
    setOriginatingContext,
    token,
  ]);

  const choose = (id: string) => {
    if (isLocked) return;
    setChosenMeditationId(id);
    if (user) {
      // Task #459: route every fresh recording entry through the
      // quiet-place "prepare" warning before landing on /upgrade/record.
      router.push("/upgrade/prepare");
    } else {
      router.push("/upgrade/auth");
    }
  };

  const handleOpenPaywall = () => {
    router.push("/paywall");
  };

  const handleCreateInMyVoice = () => {
    // Signed-in free unlocked users: reveal the existing meditation
    // picker inline so they can continue into the record/generate flow.
    setPickerOpen(true);
  };

  const handlePlayLocked = () => {
    if (!lockedMeditation) return;
    const idx = MEDITATIONS.findIndex((m) => m.id === lockedMeditation.id);
    if (idx < 0) return;
    // Smooth hand-off back to the Library tab — same pattern as the
    // voice-generation success screen:
    //   1. Dismiss the upgrade modal stack FIRST. While the modal is
    //      still mounted, router.navigate targets the modal's own
    //      stack — not the tabs underneath — so any tab switch issued
    //      before dismissAll() is silently a no-op against the tabs.
    //   2. Then explicitly switch to the Library tab (the index route
    //      inside the tabs group, not just the group as a whole) so
    //      the user always lands on Library — regardless of which tab
    //      was active when the upgrade flow was opened.
    //   3. Defer playback until after the dismissal animation settles
    //      so audio doesn't begin while the modal is still visible.
    router.dismissAll();
    router.navigate("/");
    InteractionManager.runAfterInteractions(() => {
      playMeditation(idx);
    });
  };

  // Premium users who land here (e.g. "Generate in my voice" tapped
  // mid-upgrade race, paywall flow that resolved to entitled, or any
  // residual deeplink) used to see a dead-end "You have Premium"
  // card with no path to actually generate anything. Forward them to
  // the Profile bulk-generate flow with the deep-link param so the
  // run kicks off automatically (task-483). The static UI below
  // remains as a one-frame fallback in case the redirect is delayed.
  const premiumRedirectRef = React.useRef(false);
  React.useEffect(() => {
    if (!isPremium) return;
    if (premiumRedirectRef.current) return;
    premiumRedirectRef.current = true;
    router.dismissAll();
    router.replace("/(tabs)/profile?action=bulk-generate");
  }, [isPremium, router]);

  if (isPremium) {
    // Both Close affordances use the same deterministic dismiss-to-Library
    // pattern that the locked branch's "Play in the library" CTA uses
    // (`dismissAll` + `navigate("/")`). Premium users land here when they
    // tap the upsell card on Library or the Upgrade button on Profile —
    // either way the natural "back" target is the Library tab, and we
    // don't want `router.back()` to leak them into a stale modal stack
    // depending on entry path.
    const handlePremiumClose = () => {
      router.dismissAll();
      router.navigate("/(tabs)/profile?action=bulk-generate");
    };
    return (
      <SafeAreaView style={styles.safe}>
        <ScrollView contentContainerStyle={styles.scroll}>
          <Pressable
            onPress={handlePremiumClose}
            hitSlop={12}
            style={styles.backRow}
          >
            <Feather name="x" size={22} color={colors.creamMuted} />
            <Text
              style={[
                styles.backText,
                {
                  color: colors.creamMuted,
                  fontFamily: "Inter_500Medium",
                },
              ]}
            >
              Close
            </Text>
          </Pressable>

          <View
            style={[
              styles.readyBadge,
              { backgroundColor: colors.gold },
            ]}
          >
            <Feather name="star" size={22} color={colors.deepNavy} />
          </View>

          <Text
            style={[
              styles.title,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            You have Premium
          </Text>
          <Text
            style={[
              styles.subtitle,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            You have access to all 60 meditations in your own voice.
          </Text>

          <Pressable
            onPress={handlePremiumClose}
            style={({ pressed }) => [
              styles.cta,
              { backgroundColor: colors.gold, opacity: pressed ? 0.85 : 1 },
            ]}
          >
            <Feather name="check" size={18} color={colors.deepNavy} />
            <Text
              style={[
                styles.ctaText,
                { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Close
            </Text>
          </Pressable>
        </ScrollView>
      </SafeAreaView>
    );
  }

  if (isLocked) {
    // Signed-in free user has already used their free voice generation.
    // The primary action is always "Upgrade to Premium" (routes to the
    // paywall). When we can resolve the user's saved custom-voice
    // meditation we surface a secondary "Listen to My Voice Meditation"
    // affordance that hands off to the Library and starts playback;
    // when we can't (deleted voice / cleared chosen meditation), we
    // hide the secondary CTA and surface the clarifying line per spec
    // while keeping the upgrade button as the primary action.
    const canListen = !!lockedMeditation;
    return (
      <SafeAreaView style={styles.safe}>
        <ScrollView contentContainerStyle={styles.scroll}>
          <Pressable
            onPress={() => router.back()}
            hitSlop={12}
            style={styles.backRow}
          >
            <Feather name="x" size={22} color={colors.creamMuted} />
            <Text
              style={[
                styles.backText,
                {
                  color: colors.creamMuted,
                  fontFamily: "Inter_500Medium",
                },
              ]}
            >
              Close
            </Text>
          </Pressable>

          <View
            style={[
              styles.readyBadge,
              { backgroundColor: colors.gold },
            ]}
          >
            <Feather name="check" size={20} color={colors.deepNavy} />
          </View>

          <Text
            style={[
              styles.title,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Your free voice meditation is ready
          </Text>
          <Text
            style={[
              styles.subtitle,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Upgrade to create more meditations in your own voice.
          </Text>

          {canListen ? (
            <View
              style={[
                styles.savedCard,
                {
                  backgroundColor: "rgba(255,255,255,0.025)",
                  borderColor: "rgba(212,176,113,0.40)",
                },
              ]}
            >
              <Text
                style={[
                  styles.savedEyebrow,
                  { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                SAVED IN YOUR VOICE
              </Text>
              <Text
                style={[
                  styles.savedTitle,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {lockedMeditation!.title}
              </Text>
              <Text
                style={[
                  styles.savedMeta,
                  { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
                ]}
              >
                {lockedMeditation!.scripture} · {lockedMeditation!.category}
              </Text>
            </View>
          ) : (
            <Text
              style={[
                styles.lockedFallback,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              Your free voice generation has already been used.
            </Text>
          )}

          <Pressable
            onPress={handleOpenPaywall}
            accessibilityRole="button"
            accessibilityLabel="Upgrade to Premium"
            style={({ pressed }) => [
              styles.cta,
              { backgroundColor: colors.gold, opacity: pressed ? 0.85 : 1 },
            ]}
          >
            <Feather name="star" size={18} color={colors.deepNavy} />
            <Text
              style={[
                styles.ctaText,
                { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Upgrade to Premium
            </Text>
          </Pressable>

          {canListen ? (
            <Pressable
              onPress={handlePlayLocked}
              accessibilityRole="button"
              accessibilityLabel="Listen to My Voice Meditation"
              style={({ pressed }) => [
                styles.ctaSecondary,
                {
                  borderColor: "rgba(212,176,113,0.55)",
                  opacity: pressed ? 0.7 : 1,
                },
              ]}
            >
              <Feather name="play" size={16} color={colors.gold} />
              <Text
                style={[
                  styles.ctaSecondaryText,
                  { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Listen to My Voice Meditation
              </Text>
            </Pressable>
          ) : null}
        </ScrollView>
      </SafeAreaView>
    );
  }

  // Signed-in free unlocked users see a new intro screen until they
  // tap "Create in My Voice", at which point the picker is revealed
  // inline and the rest of the flow (record → generate) continues
  // unchanged. Signed-out users open straight to the picker (their
  // experience is unchanged per the spec).
  if (isSignedInFreeUnlocked && !pickerOpen) {
    return (
      <SafeAreaView style={styles.safe}>
        <ScrollView contentContainerStyle={styles.scroll}>
          <Pressable
            onPress={() => router.back()}
            hitSlop={12}
            style={styles.backRow}
          >
            <Feather name="x" size={22} color={colors.creamMuted} />
            <Text
              style={[
                styles.backText,
                { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
              ]}
            >
              Close
            </Text>
          </Pressable>

          <View
            style={[
              styles.readyBadge,
              {
                backgroundColor: "rgba(212,176,113,0.18)",
                borderWidth: 1,
                borderColor: "rgba(212,176,113,0.55)",
              },
            ]}
          >
            <Feather name="mic" size={22} color={colors.gold} />
          </View>

          <Text
            style={[
              styles.title,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Create your first voice meditation
          </Text>
          <Text
            style={[
              styles.subtitle,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            You have 1 free voice generation included.
          </Text>

          <Pressable
            onPress={handleCreateInMyVoice}
            accessibilityRole="button"
            accessibilityLabel="Create in My Voice"
            style={({ pressed }) => [
              styles.cta,
              { backgroundColor: colors.gold, opacity: pressed ? 0.85 : 1 },
            ]}
          >
            <Feather name="mic" size={18} color={colors.deepNavy} />
            <Text
              style={[
                styles.ctaText,
                { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Create in My Voice
            </Text>
          </Pressable>

          <Text
            style={[
              styles.upgradePitch,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Want more? Premium unlocks all 60 meditations in your own voice.
          </Text>

          <Pressable
            onPress={handleOpenPaywall}
            accessibilityRole="button"
            accessibilityLabel="Upgrade to Premium"
            style={({ pressed }) => [
              styles.ctaSecondary,
              {
                borderColor: "rgba(212,176,113,0.55)",
                opacity: pressed ? 0.7 : 1,
              },
            ]}
          >
            <Feather name="star" size={16} color={colors.gold} />
            <Text
              style={[
                styles.ctaSecondaryText,
                { color: colors.gold, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Upgrade to Premium
            </Text>
          </Pressable>
        </ScrollView>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <Pressable
          onPress={() => {
            // Signed-in free unlocked users back out to the intro
            // first (so the back button matches the visual "step"
            // they see). Everyone else closes the upgrade flow.
            if (isSignedInFreeUnlocked && pickerOpen) {
              setPickerOpen(false);
              return;
            }
            router.back();
          }}
          hitSlop={12}
          style={styles.backRow}
        >
          <Feather name="x" size={22} color={colors.creamMuted} />
          <Text
            style={[
              styles.backText,
              { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
            ]}
          >
            Close
          </Text>
        </Pressable>

        <Text
          style={[
            styles.eyebrow,
            { color: colors.gold, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          STEP 1 OF 4
        </Text>
        <Text
          style={[
            styles.title,
            { color: colors.cream, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          Pick the meditation you want in your own voice
        </Text>
        <Text
          style={[
            styles.subtitle,
            { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
          ]}
        >
          Free upgrade covers one meditation. The other three keep playing in
          the default voice you chose.
        </Text>

        <View style={styles.list}>
          {visibleMeditations.map((m) => (
            <Pressable
              key={m.id}
              onPress={() => choose(m.id)}
              style={({ pressed }) => [
                styles.row,
                {
                  backgroundColor: "rgba(255,255,255,0.025)",
                  borderColor: pressed
                    ? "rgba(212,176,113,0.55)"
                    : "rgba(212,176,113,0.28)",
                },
              ]}
            >
              <View style={styles.rowText}>
                <Text
                  style={[
                    styles.rowTitle,
                    { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  {m.title}
                </Text>
                <Text
                  style={[
                    styles.rowMeta,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_400Regular",
                    },
                  ]}
                >
                  {m.scripture} · {m.category}
                </Text>
              </View>
              <Feather name="chevron-right" size={22} color={colors.gold} />
            </Pressable>
          ))}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "transparent" },
  scroll: { padding: 24, paddingBottom: 60 },
  backRow: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 24 },
  backText: { fontSize: 14 },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 2,
    textTransform: "uppercase",
    marginBottom: 12,
  },
  title: { fontSize: 26, lineHeight: 32, letterSpacing: -0.3, marginBottom: 12 },
  subtitle: { fontSize: 15, lineHeight: 22, marginBottom: 24 },
  readyBadge: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 20,
  },
  savedCard: {
    padding: 18,
    borderRadius: 18,
    borderWidth: 1,
    marginBottom: 24,
    gap: 6,
  },
  savedEyebrow: { fontSize: 11, letterSpacing: 1.6 },
  savedTitle: { fontSize: 18, letterSpacing: -0.2 },
  savedMeta: { fontSize: 13 },
  lockedFallback: {
    fontSize: 14,
    lineHeight: 20,
    marginBottom: 24,
  },
  cta: {
    paddingVertical: 16,
    borderRadius: 14,
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "center",
    gap: 10,
  },
  ctaText: { fontSize: 16, letterSpacing: 0.2 },
  ctaSecondary: {
    paddingVertical: 14,
    borderRadius: 14,
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "center",
    gap: 10,
    borderWidth: 1,
    marginTop: 12,
    backgroundColor: "transparent",
  },
  ctaSecondaryText: { fontSize: 15, letterSpacing: 0.2 },
  upgradePitch: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
    marginTop: 18,
    marginBottom: 4,
    paddingHorizontal: 8,
  },
  list: { gap: 12 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    padding: 18,
    borderRadius: 18,
    borderWidth: 1,
    gap: 12,
  },
  rowText: { flex: 1 },
  rowTitle: { fontSize: 16, letterSpacing: -0.2, marginBottom: 4 },
  rowMeta: { fontSize: 12 },
});
