/**
 * Owner-only Meditation Library Manager (Task #347).
 *
 * Reached from the "Meditation Library" row in Profile, which only
 * renders for the owner email. The screen itself re-checks owner
 * status and politely backs out for anyone else who somehow lands
 * here, so this never leaks even if a future deep link forgets to
 * gate.
 *
 * Capabilities:
 *   - List every meditation in the master library, with badges for
 *     free/premium, active/inactive, and per-default-voice cloud
 *     audio status.
 *   - Add a new meditation (auto-derives a stable id from the title
 *     unless one is provided).
 *   - Edit an existing meditation. Editing the body text invalidates
 *     both default-voice renders (server-side) — the screen surfaces
 *     a banner so the owner knows audio is now stale.
 *   - Delete with a confirmation step.
 *   - Regenerate per-row (Sarah female + Josh male) and a top-level
 *     "Regenerate all" with a polled progress bar.
 *   - Pick + upload a cover image for a meditation.
 *
 * After every mutating action we call `refreshMeditations()` from
 * MeditationContext so the rest of the app picks up the new list
 * without a cold start. The mobile context maintains array identity
 * for `MEDITATIONS`, so this is safe even mid-playback.
 */

import { Feather } from "@expo/vector-icons";
import * as FileSystem from "expo-file-system/legacy";
import * as Haptics from "expo-haptics";
import * as ImagePicker from "expo-image-picker";
import { useRouter } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Image,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useAuth } from "@/context/AuthContext";
import { useMeditation } from "@/context/MeditationContext";
import { useColors } from "@/hooks/useColors";
import { isOwnerEmail } from "@/services/access";
import {
  apiAdminCreateMeditation,
  apiAdminDeleteMeditation,
  apiAdminImageUploadUrl,
  apiAdminListMeditations,
  apiAdminRegenerateAll,
  apiAdminRegenerateAllStatus,
  apiAdminRegenerateMeditation,
  apiAdminResetUserGenerations,
  apiAdminUpdateMeditation,
  apiPutImageBytes,
  meditationImageAbsoluteUrl,
  type AdminBatchJob,
  type AdminMeditation,
  type AdminMeditationInput,
  type AdminResetUserGenerationsResult,
  type DefaultVoiceType,
} from "@/services/api";

const CATEGORY_OPTIONS = ["Peace", "Anxiety", "Grief", "Confidence"] as const;
type CategoryOption = (typeof CATEGORY_OPTIONS)[number];

interface DraftState {
  /** When set, we're editing this id (PATCH). Otherwise it's a CREATE. */
  editingId: string | null;
  id: string;
  title: string;
  scripture: string;
  text: string;
  category: CategoryOption;
  isFree: boolean;
  isActive: boolean;
  /** Storage key the server should attach. `null` = clear; `undefined` = unchanged. */
  imageStorageKey: string | null | undefined;
  /** Local preview shown above the picker — either a remote URL or a file:// URI. */
  imagePreview: string | null;
}

const EMPTY_DRAFT: DraftState = {
  editingId: null,
  id: "",
  title: "",
  scripture: "",
  text: "",
  category: "Peace",
  isFree: false,
  isActive: true,
  imageStorageKey: undefined,
  imagePreview: null,
};

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  } catch {
    return iso;
  }
}

function detectImageMime(uri: string, fallback: string | null): string {
  if (fallback && /^image\//.test(fallback)) return fallback;
  const lower = uri.toLowerCase().split("?")[0];
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  return "image/jpeg";
}

export default function MeditationsAdminScreen() {
  const colors = useColors();
  const router = useRouter();
  const { token, user, ready } = useAuth();
  const { refreshMeditations } = useMeditation();

  const [items, setItems] = useState<AdminMeditation[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [draft, setDraft] = useState<DraftState>(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [busyRowId, setBusyRowId] = useState<string | null>(null);
  const [batchJob, setBatchJob] = useState<AdminBatchJob | null>(null);
  const [batchKickoffError, setBatchKickoffError] = useState<string | null>(
    null,
  );

  // ─── User quota reset (owner-only) ────────────────────────────────
  // Lets the owner type any user's email and zero out their free +
  // paid generation counters so they can render fresh audio without
  // the owner having to mint a promo code or hit the database.
  const [resetEmail, setResetEmail] = useState("");
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetResult, setResetResult] =
    useState<AdminResetUserGenerationsResult | null>(null);

  const isOwner = isOwnerEmail(user?.email);

  // If a non-owner somehow lands here, bounce them.
  useEffect(() => {
    if (!ready) return;
    if (!isOwner) router.replace("/(tabs)/profile");
  }, [ready, isOwner, router]);

  const load = useCallback(async () => {
    if (!token) return;
    setLoadError(null);
    try {
      const list = await apiAdminListMeditations(token);
      setItems(list);
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : "Could not load meditations.",
      );
    }
  }, [token]);

  useEffect(() => {
    if (!ready || !isOwner || !token) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      await load();
      if (!cancelled) setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, isOwner, token, load]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  // ─── Draft / edit form ──────────────────────────────────────────────
  const startEdit = (m: AdminMeditation) => {
    Haptics.selectionAsync().catch(() => {});
    setDraft({
      editingId: m.id,
      id: m.id,
      title: m.title,
      scripture: m.scripture,
      text: m.text,
      category: (CATEGORY_OPTIONS as readonly string[]).includes(m.category)
        ? (m.category as CategoryOption)
        : "Peace",
      isFree: m.isFree,
      isActive: m.isActive,
      imageStorageKey: undefined,
      imagePreview: meditationImageAbsoluteUrl(m.imageUrl),
    });
    setSaveError(null);
  };

  const cancelDraft = () => {
    setDraft(EMPTY_DRAFT);
    setSaveError(null);
  };

  const handlePickImage = async () => {
    if (!token) return;
    try {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        Alert.alert(
          "Permission needed",
          "Allow photo library access in Settings so you can pick a cover image.",
        );
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsEditing: true,
        aspect: [4, 3],
        quality: 0.85,
      });
      if (result.canceled || result.assets.length === 0) return;
      const asset = result.assets[0];
      const mime = detectImageMime(asset.uri, asset.mimeType ?? null);

      // We need a meditation id to scope the storage key. For NEW
      // meditations we let the user fill in the id field first;
      // for EDIT we already have one.
      const meditationId = draft.editingId ?? draft.id.trim();
      if (!meditationId) {
        Alert.alert(
          "Add an id first",
          "Type a slug (e.g. \"new-peace\") in the ID field so the cover image can be tagged to this meditation. We'll auto-fill it from the title if you leave it blank — just tap Save once first, then come back to add an image.",
        );
        return;
      }

      const { uploadUrl, storageKey, contentType } = await apiAdminImageUploadUrl(
        token,
        meditationId,
        mime,
      );

      // Read file as base64 then convert to bytes for the PUT.
      // expo-file-system/legacy works on both iOS and Android without
      // SAF detours.
      let body: ArrayBuffer | Blob;
      if (Platform.OS === "web") {
        const res = await fetch(asset.uri);
        body = await res.blob();
      } else {
        const base64 = await FileSystem.readAsStringAsync(asset.uri, {
          encoding: FileSystem.EncodingType.Base64,
        });
        const binary = atob(base64);
        const buf = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) buf[i] = binary.charCodeAt(i);
        body = buf.buffer;
      }
      await apiPutImageBytes(uploadUrl, body, contentType);

      setDraft((d) => ({
        ...d,
        imageStorageKey: storageKey,
        imagePreview: asset.uri,
      }));
      try {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      } catch {}
    } catch (err) {
      Alert.alert(
        "Couldn't upload image",
        err instanceof Error
          ? err.message
          : "Something went wrong while uploading the cover image.",
      );
    }
  };

  const handleClearImage = () => {
    setDraft((d) => ({
      ...d,
      imageStorageKey: null,
      imagePreview: null,
    }));
  };

  const handleSave = async () => {
    if (!token || saving) return;
    const title = draft.title.trim();
    const scripture = draft.scripture.trim();
    const text = draft.text.trim();
    if (!title || !scripture || !text) {
      setSaveError("Title, scripture, and body text are all required.");
      return;
    }
    if (text.length > 4000) {
      setSaveError("Body text is too long (max 4000 characters).");
      return;
    }

    setSaving(true);
    setSaveError(null);
    try {
      if (draft.editingId) {
        const patch: Partial<AdminMeditationInput> = {
          title,
          scripture,
          text,
          category: draft.category,
          isFree: draft.isFree,
          isPremium: !draft.isFree,
          isActive: draft.isActive,
        };
        if (draft.imageStorageKey !== undefined) {
          patch.imageStorageKey = draft.imageStorageKey;
        }
        const result = await apiAdminUpdateMeditation(
          token,
          draft.editingId,
          patch,
        );
        setItems((prev) =>
          prev.map((it) => (it.id === result.meditation.id ? result.meditation : it)),
        );
        if (result.audioInvalidated) {
          Alert.alert(
            "Audio invalidated",
            "The body text changed, so both default-voice renders were dropped. Tap Regenerate on this row to render fresh audio.",
          );
        }
      } else {
        const input: AdminMeditationInput = {
          id: draft.id.trim() || undefined,
          title,
          scripture,
          text,
          category: draft.category,
          isFree: draft.isFree,
          isPremium: !draft.isFree,
          isActive: draft.isActive,
        };
        if (draft.imageStorageKey !== undefined) {
          input.imageStorageKey = draft.imageStorageKey;
        }
        const created = await apiAdminCreateMeditation(token, input);
        setItems((prev) => [...prev, created]);
      }
      void refreshMeditations();
      try {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      } catch {}
      setDraft(EMPTY_DRAFT);
    } catch (err) {
      try {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      } catch {}
      setSaveError(
        err instanceof Error ? err.message : "Could not save meditation.",
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = (m: AdminMeditation) => {
    if (busyRowId) return;
    Alert.alert(
      "Delete this meditation?",
      `"${m.title}" will be removed from every user's library on their next sync. Cloud audio + cover image will also be deleted. This can't be undone.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: async () => {
            if (!token) return;
            setBusyRowId(m.id);
            try {
              await apiAdminDeleteMeditation(token, m.id);
              setItems((prev) => prev.filter((it) => it.id !== m.id));
              void refreshMeditations();
              try {
                Haptics.notificationAsync(
                  Haptics.NotificationFeedbackType.Success,
                );
              } catch {}
            } catch (err) {
              Alert.alert(
                "Couldn't delete",
                err instanceof Error
                  ? err.message
                  : "Something went wrong while deleting that meditation.",
              );
            } finally {
              setBusyRowId(null);
            }
          },
        },
      ],
    );
  };

  const handleRegenerateRow = async (m: AdminMeditation) => {
    if (!token || busyRowId) return;
    setBusyRowId(m.id);
    try {
      const res = await apiAdminRegenerateMeditation(token, m.id);
      const failed = (Object.entries(res.results) as [
        DefaultVoiceType,
        { ok: boolean; reason?: string },
      ][])
        .filter(([, r]) => !r.ok)
        .map(([v, r]) => `${v}: ${r.reason ?? "unknown"}`);
      if (failed.length > 0) {
        Alert.alert(
          "Partial regenerate",
          `Some voices failed:\n${failed.join("\n")}`,
        );
      } else {
        try {
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        } catch {}
      }
      // Reload that row's audio status from the server.
      await load();
      void refreshMeditations();
    } catch (err) {
      Alert.alert(
        "Couldn't regenerate",
        err instanceof Error
          ? err.message
          : "Something went wrong while regenerating audio.",
      );
    } finally {
      setBusyRowId(null);
    }
  };

  // ─── Batch regenerate-all ─────────────────────────────────────────
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const startPolling = useCallback(() => {
    if (!token || pollTimerRef.current) return;
    pollTimerRef.current = setInterval(async () => {
      try {
        const job = await apiAdminRegenerateAllStatus(token);
        setBatchJob(job);
        if (job.status === "complete" || job.status === "failed") {
          stopPolling();
          // Refresh per-row audio badges + master library.
          await load();
          void refreshMeditations();
        }
      } catch {
        // Transient — let the next tick retry.
      }
    }, 2000);
  }, [token, stopPolling, load, refreshMeditations]);

  // Tear down on unmount.
  useEffect(() => () => stopPolling(), [stopPolling]);

  // On mount, peek at the existing batch job so a screen re-open
  // mid-run lands directly on the running progress bar.
  useEffect(() => {
    if (!token || !isOwner) return;
    let cancelled = false;
    (async () => {
      try {
        const job = await apiAdminRegenerateAllStatus(token);
        if (cancelled) return;
        setBatchJob(job);
        if (job.status === "running") startPolling();
      } catch {}
    })();
    return () => {
      cancelled = true;
    };
  }, [token, isOwner, startPolling]);

  const handleResetUserGenerations = async () => {
    if (!token || resetting) return;
    const email = resetEmail.trim();
    if (!email) {
      setResetError("Enter the user's email first.");
      return;
    }
    setResetting(true);
    setResetError(null);
    setResetResult(null);
    try {
      const result = await apiAdminResetUserGenerations(token, email);
      setResetResult(result);
      setResetEmail("");
      try {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      } catch {}
    } catch (err) {
      try {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      } catch {}
      setResetError(
        err instanceof Error
          ? err.message
          : "Could not reset that user's counters.",
      );
    } finally {
      setResetting(false);
    }
  };

  const handleRegenerateAll = async () => {
    if (!token) return;
    setBatchKickoffError(null);
    try {
      const job = await apiAdminRegenerateAll(token);
      setBatchJob(job);
      startPolling();
      try {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      } catch {}
    } catch (err) {
      setBatchKickoffError(
        err instanceof Error
          ? err.message
          : "Could not start batch regenerate.",
      );
    }
  };

  // ─── Derived view state ────────────────────────────────────────────
  const sortedItems = useMemo(
    () => [...items].sort((a, b) => a.sortOrder - b.sortOrder),
    [items],
  );

  const charCount = draft.text.length;

  if (!ready || !isOwner) {
    return (
      <SafeAreaView
        style={[styles.container, { backgroundColor: colors.deepNavy }]}
      >
        <ActivityIndicator color={colors.gold} style={{ marginTop: 32 }} />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView
      style={[styles.container, { backgroundColor: colors.deepNavy }]}
      edges={["top", "left", "right"]}
    >
      <View style={styles.header}>
        <Pressable
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel="Close"
          hitSlop={12}
          style={({ pressed }) => [
            styles.headerBtn,
            { opacity: pressed ? 0.6 : 1 },
          ]}
        >
          <Feather name="x" size={20} color={colors.cream} />
        </Pressable>
        <Text
          style={[
            styles.headerTitle,
            { color: colors.cream, fontFamily: "Inter_600SemiBold" },
          ]}
        >
          Meditation Library
        </Text>
        <View style={styles.headerBtn} />
      </View>

      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={colors.gold}
          />
        }
        keyboardShouldPersistTaps="handled"
      >
        {/* ── Add / edit form ──────────────────────────────────── */}
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.midNavy,
              borderColor: "rgba(212,175,55,0.30)",
            },
          ]}
        >
          <Text
            style={[
              styles.eyebrow,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            {draft.editingId ? "EDIT MEDITATION" : "ADD MEDITATION"}
          </Text>
          <Text
            style={[
              styles.cardTitle,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            {draft.editingId ? draft.title || "Editing…" : "New entry"}
          </Text>

          {!draft.editingId ? (
            <>
              <Text
                style={[
                  styles.fieldLabel,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_500Medium",
                  },
                ]}
              >
                ID (slug, optional — auto-derived from title)
              </Text>
              <TextInput
                value={draft.id}
                onChangeText={(v) =>
                  setDraft((d) => ({
                    ...d,
                    id: v.toLowerCase().replace(/[^a-z0-9-]/g, "-"),
                  }))
                }
                placeholder="my-new-meditation"
                placeholderTextColor={colors.mutedForeground}
                editable={!saving}
                autoCapitalize="none"
                style={[
                  styles.input,
                  {
                    color: colors.cream,
                    backgroundColor: "rgba(255,255,255,0.04)",
                    borderColor: "rgba(212,175,55,0.30)",
                    fontFamily: "Inter_500Medium",
                  },
                ]}
                maxLength={64}
              />
            </>
          ) : null}

          <Text
            style={[
              styles.fieldLabel,
              { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
            ]}
          >
            Title
          </Text>
          <TextInput
            value={draft.title}
            onChangeText={(v) => setDraft((d) => ({ ...d, title: v }))}
            placeholder="Peace Guards My Mind"
            placeholderTextColor={colors.mutedForeground}
            editable={!saving}
            style={[
              styles.input,
              {
                color: colors.cream,
                backgroundColor: "rgba(255,255,255,0.04)",
                borderColor: "rgba(212,175,55,0.30)",
                fontFamily: "Inter_500Medium",
              },
            ]}
            maxLength={120}
          />

          <Text
            style={[
              styles.fieldLabel,
              { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
            ]}
          >
            Scripture
          </Text>
          <TextInput
            value={draft.scripture}
            onChangeText={(v) => setDraft((d) => ({ ...d, scripture: v }))}
            placeholder="Psalm 46:10"
            placeholderTextColor={colors.mutedForeground}
            editable={!saving}
            style={[
              styles.input,
              {
                color: colors.cream,
                backgroundColor: "rgba(255,255,255,0.04)",
                borderColor: "rgba(212,175,55,0.30)",
                fontFamily: "Inter_500Medium",
              },
            ]}
            maxLength={120}
          />

          <Text
            style={[
              styles.fieldLabel,
              { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
            ]}
          >
            Body text
          </Text>
          <TextInput
            value={draft.text}
            onChangeText={(v) => setDraft((d) => ({ ...d, text: v }))}
            placeholder="I am still because I know God is with me…"
            placeholderTextColor={colors.mutedForeground}
            editable={!saving}
            multiline
            style={[
              styles.input,
              styles.inputMultiline,
              {
                color: colors.cream,
                backgroundColor: "rgba(255,255,255,0.04)",
                borderColor: "rgba(212,175,55,0.30)",
                fontFamily: "Inter_400Regular",
              },
            ]}
            maxLength={4000}
          />
          <Text
            style={[
              styles.charCount,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            {charCount} / 4000
          </Text>

          <Text
            style={[
              styles.fieldLabel,
              { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
            ]}
          >
            Category
          </Text>
          <View style={styles.chipRow}>
            {CATEGORY_OPTIONS.map((opt) => {
              const selected = draft.category === opt;
              return (
                <Pressable
                  key={opt}
                  onPress={() => {
                    Haptics.selectionAsync().catch(() => {});
                    setDraft((d) => ({ ...d, category: opt }));
                  }}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  style={({ pressed }) => [
                    styles.chip,
                    {
                      borderColor: selected
                        ? colors.gold
                        : "rgba(212,175,55,0.30)",
                      backgroundColor: selected
                        ? "rgba(212,175,55,0.18)"
                        : "transparent",
                      opacity: pressed ? 0.75 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.chipText,
                      {
                        color: selected ? colors.gold : colors.cream,
                        fontFamily: selected
                          ? "Inter_600SemiBold"
                          : "Inter_500Medium",
                      },
                    ]}
                  >
                    {opt}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View style={styles.toggleRow}>
            <View style={{ flex: 1 }}>
              <Text
                style={[
                  styles.toggleLabel,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Free tier
              </Text>
              <Text
                style={[
                  styles.toggleHint,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_400Regular",
                  },
                ]}
              >
                When off, this entry is premium-only.
              </Text>
            </View>
            <Switch
              value={draft.isFree}
              onValueChange={(v) =>
                setDraft((d) => ({ ...d, isFree: v }))
              }
              disabled={saving}
              trackColor={{
                false: "rgba(184,168,152,0.25)",
                true: colors.gold,
              }}
              thumbColor={colors.cream}
            />
          </View>

          <View style={styles.toggleRow}>
            <View style={{ flex: 1 }}>
              <Text
                style={[
                  styles.toggleLabel,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Active
              </Text>
              <Text
                style={[
                  styles.toggleHint,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_400Regular",
                  },
                ]}
              >
                Soft-disable; hidden from every list when off.
              </Text>
            </View>
            <Switch
              value={draft.isActive}
              onValueChange={(v) =>
                setDraft((d) => ({ ...d, isActive: v }))
              }
              disabled={saving}
              trackColor={{
                false: "rgba(184,168,152,0.25)",
                true: colors.gold,
              }}
              thumbColor={colors.cream}
            />
          </View>

          <Text
            style={[
              styles.fieldLabel,
              { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
            ]}
          >
            Cover image
          </Text>
          {draft.imagePreview ? (
            <Image
              source={{ uri: draft.imagePreview }}
              style={styles.imagePreview}
              resizeMode="cover"
            />
          ) : (
            <View
              style={[
                styles.imagePreview,
                styles.imagePreviewEmpty,
                { borderColor: "rgba(212,175,55,0.30)" },
              ]}
            >
              <Feather name="image" size={28} color={colors.creamMuted} />
              <Text
                style={[
                  styles.imageEmptyText,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_500Medium",
                  },
                ]}
              >
                No image attached
              </Text>
            </View>
          )}
          <View style={styles.imageActionsRow}>
            <Pressable
              onPress={handlePickImage}
              disabled={saving}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.actionBtn,
                {
                  borderColor: "rgba(212,175,55,0.40)",
                  opacity: saving ? 0.5 : pressed ? 0.7 : 1,
                },
              ]}
            >
              <Feather name="upload" size={14} color={colors.gold} />
              <Text
                style={[
                  styles.actionBtnText,
                  { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {draft.imagePreview ? "Replace image" : "Pick image"}
              </Text>
            </Pressable>
            {draft.imagePreview ? (
              <Pressable
                onPress={handleClearImage}
                disabled={saving}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.actionBtn,
                  {
                    borderColor: colors.destructive,
                    opacity: saving ? 0.5 : pressed ? 0.7 : 1,
                  },
                ]}
              >
                <Feather name="x" size={14} color={colors.destructive} />
                <Text
                  style={[
                    styles.actionBtnText,
                    {
                      color: colors.destructive,
                      fontFamily: "Inter_600SemiBold",
                    },
                  ]}
                >
                  Remove
                </Text>
              </Pressable>
            ) : null}
          </View>

          {saveError ? (
            <Text
              style={[
                styles.errorText,
                { color: colors.destructive, fontFamily: "Inter_500Medium" },
              ]}
            >
              {saveError}
            </Text>
          ) : null}

          <View style={styles.formCtaRow}>
            <Pressable
              onPress={handleSave}
              disabled={saving}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.cta,
                {
                  backgroundColor: colors.gold,
                  opacity: saving ? 0.7 : pressed ? 0.85 : 1,
                  flex: 1,
                },
              ]}
            >
              {saving ? (
                <ActivityIndicator size="small" color={colors.deepNavy} />
              ) : (
                <Feather
                  name={draft.editingId ? "check" : "plus"}
                  size={16}
                  color={colors.deepNavy}
                />
              )}
              <Text
                style={[
                  styles.ctaText,
                  { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {saving
                  ? "Saving…"
                  : draft.editingId
                    ? "Save changes"
                    : "Create meditation"}
              </Text>
            </Pressable>
            {draft.editingId || draft.title || draft.text ? (
              <Pressable
                onPress={cancelDraft}
                disabled={saving}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.actionBtn,
                  {
                    borderColor: "rgba(212,175,55,0.40)",
                    opacity: saving ? 0.5 : pressed ? 0.7 : 1,
                    paddingVertical: 12,
                  },
                ]}
              >
                <Feather name="rotate-ccw" size={14} color={colors.gold} />
                <Text
                  style={[
                    styles.actionBtnText,
                    {
                      color: colors.gold,
                      fontFamily: "Inter_600SemiBold",
                    },
                  ]}
                >
                  {draft.editingId ? "Cancel edit" : "Reset form"}
                </Text>
              </Pressable>
            ) : null}
          </View>
        </View>

        {/* ── Batch regenerate-all ───────────────────────────── */}
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.midNavy,
              borderColor: "rgba(212,175,55,0.20)",
            },
          ]}
        >
          <Text
            style={[
              styles.eyebrow,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            BATCH REGENERATE
          </Text>
          <Text
            style={[
              styles.cardBody,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Re-renders the female (Sarah) and male (Josh) default voices
            for every active meditation. Slow + costs ElevenLabs credits
            — only run after a bulk text edit.
          </Text>
          {batchJob && batchJob.status === "running" ? (
            <View style={{ gap: 8, marginTop: 8 }}>
              <Text
                style={[
                  styles.batchStatus,
                  { color: colors.cream, fontFamily: "Inter_500Medium" },
                ]}
              >
                Running… {batchJob.completed}/{batchJob.total} (generated
                {" "}
                {batchJob.generated}, failed {batchJob.failed})
              </Text>
              <View
                style={[
                  styles.progressTrack,
                  { backgroundColor: "rgba(255,255,255,0.10)" },
                ]}
              >
                <View
                  style={[
                    styles.progressFill,
                    {
                      backgroundColor: colors.gold,
                      width: `${
                        batchJob.total > 0
                          ? Math.min(
                              100,
                              Math.round(
                                (batchJob.completed / batchJob.total) * 100,
                              ),
                            )
                          : 0
                      }%`,
                    },
                  ]}
                />
              </View>
            </View>
          ) : null}
          {batchJob &&
          (batchJob.status === "complete" || batchJob.status === "failed") ? (
            <Text
              style={[
                styles.batchStatus,
                {
                  color:
                    batchJob.failed === 0 ? colors.gold : colors.destructive,
                  fontFamily: "Inter_500Medium",
                },
              ]}
            >
              {batchJob.status === "complete"
                ? `Done — ${batchJob.generated} generated, ${batchJob.failed} failed.`
                : `Failed — ${batchJob.generated} generated, ${batchJob.failed} failed.`}
            </Text>
          ) : null}
          {batchKickoffError ? (
            <Text
              style={[
                styles.errorText,
                { color: colors.destructive, fontFamily: "Inter_500Medium" },
              ]}
            >
              {batchKickoffError}
            </Text>
          ) : null}
          <Pressable
            onPress={handleRegenerateAll}
            disabled={batchJob?.status === "running"}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.cta,
              {
                backgroundColor: "rgba(212,175,55,0.18)",
                borderWidth: 1,
                borderColor: colors.gold,
                opacity:
                  batchJob?.status === "running"
                    ? 0.5
                    : pressed
                      ? 0.85
                      : 1,
                marginTop: 12,
              },
            ]}
          >
            <Feather name="refresh-cw" size={16} color={colors.gold} />
            <Text
              style={[
                styles.ctaText,
                { color: colors.gold, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              {batchJob?.status === "running"
                ? "Running…"
                : "Regenerate all default audio"}
            </Text>
          </Pressable>
        </View>

        {/* ── Reset a user's generation tokens ─────────────────── */}
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.midNavy,
              borderColor: "rgba(212,175,55,0.20)",
            },
          ]}
        >
          <Text
            style={[
              styles.eyebrow,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            RESET USER QUOTA
          </Text>
          <Text
            style={[
              styles.cardTitle,
              { color: colors.cream, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            Give someone more generations
          </Text>
          <Text
            style={[
              styles.cardBody,
              { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
            ]}
          >
            Zeros out a user's free + paid generation counters so they
            can render fresh meditation audio again. Use this when a
            user has hit their cap and you want to gift them more
            generations without minting a promo code.
          </Text>

          <Text
            style={[
              styles.fieldLabel,
              { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
            ]}
          >
            User email
          </Text>
          <TextInput
            value={resetEmail}
            onChangeText={setResetEmail}
            placeholder="user@example.com"
            placeholderTextColor={colors.mutedForeground}
            editable={!resetting}
            autoCapitalize="none"
            keyboardType="email-address"
            autoCorrect={false}
            style={[
              styles.input,
              {
                color: colors.cream,
                backgroundColor: "rgba(255,255,255,0.04)",
                borderColor: "rgba(212,175,55,0.30)",
                fontFamily: "Inter_500Medium",
              },
            ]}
            maxLength={254}
          />

          {resetError ? (
            <Text
              style={[
                styles.errorText,
                {
                  color: colors.destructive,
                  fontFamily: "Inter_500Medium",
                },
              ]}
            >
              {resetError}
            </Text>
          ) : null}

          {resetResult ? (
            <View
              style={[
                styles.resetResultBox,
                {
                  borderColor: colors.gold,
                  backgroundColor: "rgba(212,175,55,0.10)",
                },
              ]}
            >
              <Feather name="check-circle" size={14} color={colors.gold} />
              <View style={{ flex: 1 }}>
                <Text
                  style={[
                    styles.resetResultTitle,
                    {
                      color: colors.cream,
                      fontFamily: "Inter_600SemiBold",
                    },
                  ]}
                >
                  Reset {resetResult.user.email}
                </Text>
                <Text
                  style={[
                    styles.resetResultBody,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_400Regular",
                    },
                  ]}
                >
                  Free counter: {resetResult.user.freeGenerationsUsed} ·
                  This-month paid:{" "}
                  {resetResult.user.paidGenerationsCount}
                </Text>
              </View>
            </View>
          ) : null}

          <Pressable
            onPress={handleResetUserGenerations}
            disabled={resetting}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.cta,
              {
                backgroundColor: "rgba(212,175,55,0.18)",
                borderWidth: 1,
                borderColor: colors.gold,
                opacity: resetting ? 0.5 : pressed ? 0.85 : 1,
                marginTop: 12,
              },
            ]}
          >
            {resetting ? (
              <ActivityIndicator size="small" color={colors.gold} />
            ) : (
              <Feather name="rotate-ccw" size={16} color={colors.gold} />
            )}
            <Text
              style={[
                styles.ctaText,
                { color: colors.gold, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              {resetting ? "Resetting…" : "Reset generation tokens"}
            </Text>
          </Pressable>
        </View>

        {/* ── List ───────────────────────────────────────────── */}
        <View style={styles.listHeader}>
          <Text
            style={[
              styles.eyebrow,
              { color: colors.gold, fontFamily: "Inter_600SemiBold" },
            ]}
          >
            LIBRARY
          </Text>
          <Text
            style={[
              styles.listCount,
              { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
            ]}
          >
            {loading ? "Loading…" : `${sortedItems.length} total`}
          </Text>
        </View>

        {loadError ? (
          <View
            style={[
              styles.card,
              {
                backgroundColor: colors.midNavy,
                borderColor: colors.destructive,
              },
            ]}
          >
            <Text
              style={[
                styles.errorText,
                { color: colors.destructive, fontFamily: "Inter_500Medium" },
              ]}
            >
              {loadError}
            </Text>
            <Pressable
              onPress={load}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.retryBtn,
                { opacity: pressed ? 0.6 : 1 },
              ]}
            >
              <Feather name="refresh-ccw" size={14} color={colors.gold} />
              <Text
                style={[
                  styles.retryText,
                  { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Retry
              </Text>
            </Pressable>
          </View>
        ) : null}

        {loading && sortedItems.length === 0 && !loadError ? (
          <ActivityIndicator color={colors.gold} style={{ marginTop: 24 }} />
        ) : null}

        {sortedItems.map((m) => {
          const isBusy = busyRowId === m.id;
          const imageUri = meditationImageAbsoluteUrl(m.imageUrl);
          const isEditing = draft.editingId === m.id;
          return (
            <View
              key={m.id}
              style={[
                styles.itemCard,
                {
                  backgroundColor: colors.midNavy,
                  borderColor: isEditing
                    ? colors.gold
                    : "rgba(212,175,55,0.20)",
                  borderWidth: isEditing ? 2 : 1,
                },
              ]}
            >
              <View style={styles.itemHeader}>
                {imageUri ? (
                  <Image
                    source={{ uri: imageUri }}
                    style={styles.itemThumb}
                    resizeMode="cover"
                  />
                ) : (
                  <View
                    style={[
                      styles.itemThumb,
                      {
                        backgroundColor: "rgba(255,255,255,0.05)",
                        alignItems: "center",
                        justifyContent: "center",
                      },
                    ]}
                  >
                    <Feather
                      name="image"
                      size={20}
                      color={colors.creamMuted}
                    />
                  </View>
                )}
                <View style={{ flex: 1 }}>
                  <Text
                    style={[
                      styles.itemTitle,
                      { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                    ]}
                    numberOfLines={2}
                  >
                    {m.title}
                  </Text>
                  <Text
                    style={[
                      styles.itemSubtitle,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_500Medium",
                      },
                    ]}
                  >
                    {m.scripture} • {m.category}
                  </Text>
                  <Text
                    style={[
                      styles.itemId,
                      {
                        color: colors.mutedForeground,
                        fontFamily: "Inter_400Regular",
                      },
                    ]}
                    numberOfLines={1}
                  >
                    id: {m.id}
                  </Text>
                </View>
              </View>

              <View style={styles.badgeRow}>
                <Badge
                  label={m.isFree ? "Free" : "Premium"}
                  color={m.isFree ? colors.gold : colors.cream}
                  bg={
                    m.isFree
                      ? "rgba(212,175,55,0.18)"
                      : "rgba(255,255,255,0.06)"
                  }
                />
                {!m.isActive ? (
                  <Badge
                    label="Inactive"
                    color={colors.creamMuted}
                    bg="rgba(184,168,152,0.18)"
                  />
                ) : null}
                <Badge
                  label={m.audio.female ? "♀ Sarah ✓" : "♀ Sarah —"}
                  color={m.audio.female ? colors.gold : colors.creamMuted}
                  bg={
                    m.audio.female
                      ? "rgba(212,175,55,0.18)"
                      : "rgba(184,168,152,0.18)"
                  }
                />
                <Badge
                  label={m.audio.male ? "♂ Josh ✓" : "♂ Josh —"}
                  color={m.audio.male ? colors.gold : colors.creamMuted}
                  bg={
                    m.audio.male
                      ? "rgba(212,175,55,0.18)"
                      : "rgba(184,168,152,0.18)"
                  }
                />
              </View>

              <Text
                style={[
                  styles.itemBody,
                  { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
                ]}
                numberOfLines={3}
              >
                {m.text}
              </Text>

              <Text
                style={[
                  styles.itemUpdated,
                  {
                    color: colors.mutedForeground,
                    fontFamily: "Inter_400Regular",
                  },
                ]}
              >
                Updated {formatDate(m.updatedAt)}
              </Text>

              <View style={styles.actionRow}>
                <Pressable
                  onPress={() => startEdit(m)}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.actionBtn,
                    {
                      borderColor: "rgba(212,175,55,0.40)",
                      opacity: pressed ? 0.7 : 1,
                    },
                  ]}
                >
                  <Feather name="edit-2" size={14} color={colors.gold} />
                  <Text
                    style={[
                      styles.actionBtnText,
                      { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                    ]}
                  >
                    Edit
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => handleRegenerateRow(m)}
                  disabled={isBusy}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.actionBtn,
                    {
                      borderColor: "rgba(212,175,55,0.40)",
                      opacity: isBusy ? 0.5 : pressed ? 0.7 : 1,
                    },
                  ]}
                >
                  {isBusy ? (
                    <ActivityIndicator size="small" color={colors.gold} />
                  ) : (
                    <Feather name="refresh-cw" size={14} color={colors.gold} />
                  )}
                  <Text
                    style={[
                      styles.actionBtnText,
                      { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                    ]}
                  >
                    {isBusy ? "Working…" : "Regenerate"}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => handleDelete(m)}
                  disabled={isBusy}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.actionBtn,
                    {
                      borderColor: colors.destructive,
                      opacity: isBusy ? 0.5 : pressed ? 0.7 : 1,
                    },
                  ]}
                >
                  <Feather name="trash-2" size={14} color={colors.destructive} />
                  <Text
                    style={[
                      styles.actionBtnText,
                      {
                        color: colors.destructive,
                        fontFamily: "Inter_600SemiBold",
                      },
                    ]}
                  >
                    Delete
                  </Text>
                </Pressable>
              </View>
            </View>
          );
        })}

        <View style={{ height: 32 }} />
      </ScrollView>
    </SafeAreaView>
  );
}

function Badge({
  label,
  color,
  bg,
}: {
  label: string;
  color: string;
  bg: string;
}) {
  return (
    <View
      style={[styles.badge, { backgroundColor: bg, borderColor: color }]}
    >
      <Text
        style={[
          styles.badgeText,
          { color, fontFamily: "Inter_600SemiBold" },
        ]}
      >
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  headerBtn: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitle: { fontSize: 17, letterSpacing: 0.2 },
  scroll: {
    paddingHorizontal: 16,
    paddingBottom: 24,
    gap: 16,
  },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
    gap: 6,
  },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 1.6,
    textTransform: "uppercase",
  },
  cardTitle: { fontSize: 18, lineHeight: 24, marginTop: 2 },
  cardBody: { fontSize: 13, lineHeight: 19, marginBottom: 4 },
  fieldLabel: {
    fontSize: 12,
    letterSpacing: 0.4,
    textTransform: "uppercase",
    marginTop: 8,
    marginBottom: 6,
  },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
  },
  inputMultiline: {
    minHeight: 110,
    textAlignVertical: "top",
  },
  charCount: {
    fontSize: 11,
    marginTop: 4,
    textAlign: "right",
  },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
  },
  chipText: { fontSize: 13, letterSpacing: 0.2 },
  toggleRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 10,
    gap: 12,
  },
  toggleLabel: { fontSize: 14 },
  toggleHint: { fontSize: 12, marginTop: 2 },
  imagePreview: {
    width: "100%",
    height: 160,
    borderRadius: 12,
    backgroundColor: "rgba(255,255,255,0.05)",
  },
  imagePreviewEmpty: {
    borderWidth: 1,
    borderStyle: "dashed",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  imageEmptyText: { fontSize: 12, letterSpacing: 0.2 },
  imageActionsRow: { flexDirection: "row", gap: 8, marginTop: 8 },
  errorText: { fontSize: 13, lineHeight: 18, marginTop: 4 },
  formCtaRow: {
    flexDirection: "row",
    gap: 8,
    marginTop: 14,
    alignItems: "center",
  },
  cta: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 14,
    borderRadius: 14,
  },
  ctaText: { fontSize: 15, letterSpacing: 0.2 },
  listHeader: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    marginTop: 4,
    marginBottom: -6,
  },
  listCount: { fontSize: 12, letterSpacing: 0.4 },
  retryBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    alignSelf: "flex-start",
    marginTop: 8,
  },
  retryText: { fontSize: 13, letterSpacing: 0.2 },
  itemCard: {
    borderRadius: 16,
    padding: 14,
    gap: 8,
  },
  itemHeader: { flexDirection: "row", gap: 12, alignItems: "flex-start" },
  itemThumb: {
    width: 64,
    height: 64,
    borderRadius: 10,
  },
  itemTitle: { fontSize: 16, lineHeight: 21 },
  itemSubtitle: { fontSize: 12, marginTop: 2 },
  itemId: { fontSize: 11, marginTop: 2 },
  badgeRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
  },
  badgeText: {
    fontSize: 10,
    letterSpacing: 0.4,
    textTransform: "uppercase",
  },
  itemBody: { fontSize: 13, lineHeight: 19, marginTop: 4 },
  itemUpdated: { fontSize: 11, marginTop: 2 },
  actionRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 4 },
  actionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
  },
  actionBtnText: { fontSize: 13, letterSpacing: 0.2 },
  batchStatus: { fontSize: 13, marginTop: 4 },
  progressTrack: {
    height: 6,
    borderRadius: 999,
    overflow: "hidden",
  },
  progressFill: { height: "100%", borderRadius: 999 },
  resetResultBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    padding: 10,
    borderRadius: 12,
    borderWidth: 1,
    marginTop: 10,
  },
  resetResultTitle: { fontSize: 13, lineHeight: 18 },
  resetResultBody: { fontSize: 12, lineHeight: 17, marginTop: 2 },
});
