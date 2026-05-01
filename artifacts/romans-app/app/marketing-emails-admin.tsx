/**
 * Owner-only Marketing & Product-update emails (Task #519).
 *
 * Reached from the "Marketing emails" row in Profile → Owner Tools,
 * which only renders for the owner email. The screen itself re-checks
 * owner status and politely backs out for anyone else who somehow
 * lands here, so this never leaks even if a future deep link forgets
 * to gate.
 *
 * Capabilities:
 *   - Pick the campaign type (marketing encouragement OR product
 *     update). Switching the type re-fetches the audience preview,
 *     since the two consent toggles are independent.
 *   - See the live recipient count for the selected type.
 *   - Compose subject / headline / body. Product updates also accept
 *     an optional CTA label + URL; marketing sends do not (the server
 *     rejects them, and we hide the inputs to match).
 *   - Toggle "Dry run" — when on, the server walks every recipient,
 *     renders the email, and writes a `skipped` row to the audit log
 *     with reason `dry_run`, but no real email leaves the server.
 *   - Send (or dry-run) with a confirmation dialog. The result panel
 *     surfaces delivered / skipped / failed counts.
 *   - Pull-to-refresh "Recent sends" log. The most recent rows are
 *     newest-first so the operator can audit what just went out.
 *
 * Visual style mirrors `support-admin.tsx` and `users-admin.tsx` so
 * the four owner screens read as one tool.
 */

import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  ActivityIndicator,
  Alert,
  Modal,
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

import { PremiumBackground } from "@/components/ui/PremiumBackground";

import { KeyboardAwareScrollViewCompat } from "@/components/KeyboardAwareScrollViewCompat";
import { useAuth } from "@/context/AuthContext";
import { useColors } from "@/hooks/useColors";
import { useSafeBack } from "@/hooks/useSafeBack";
import { isOwnerEmail } from "@/services/access";
import {
  apiAdminMarketingDraftCreate,
  apiAdminMarketingDraftDelete,
  apiAdminMarketingDraftUpdate,
  apiAdminMarketingDraftsList,
  apiAdminMarketingLog,
  apiAdminMarketingRecipients,
  apiAdminMarketingSend,
  apiAdminMarketingSendTest,
  type MarketingEmailDraft,
  type MarketingEmailKind,
  type MarketingEmailType,
  type MarketingLogEntry,
  type MarketingLogStatus,
  type MarketingSendResponse,
  type MarketingSendTestResponse,
} from "@/services/api";

// ─── Type-picker config ──────────────────────────────────────────────────

interface CampaignTypeOption {
  value: MarketingEmailType;
  label: string;
  hint: string;
}

const CAMPAIGN_TYPES: readonly CampaignTypeOption[] = [
  {
    value: "marketing",
    label: "Encouragement",
    hint: 'Sent to users who opted in to "Encouragement & updates".',
  },
  {
    value: "product",
    label: "Product update",
    hint: 'Sent to users who opted in to "Account & app updates".',
  },
] as const;

const SUBJECT_MAX = 200;
const HEADLINE_MAX = 200;
const BODY_MAX = 10_000;
const CTA_LABEL_MAX = 60;

function describeKind(kind: MarketingEmailKind): string {
  return kind === "marketing_encouragement"
    ? "Encouragement"
    : "Product update";
}

function formatTimestamp(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString();
  } catch {
    return iso;
  }
}

// ─── Preview parity helpers ──────────────────────────────────────────────
// These mirror the defaults + paragraph splitting baked into the
// server template builders in `lib/marketingEmails.ts`. Keeping them
// in lock-step matters because the in-app preview pane re-renders the
// same fields from local state to avoid an extra round-trip — drift
// here would mean the preview lies about what subscribers will see.
const DEFAULT_SUBJECT: Record<MarketingEmailType, string> = {
  marketing: "A note from Romans 12:2",
  product: "Romans 12:2: what's new",
};
const DEFAULT_HEADLINE: Record<MarketingEmailType, string> = {
  marketing: "Thinking of you",
  product: "What's new",
};
const DEFAULT_CTA_LABEL = "Open the app";

const UNSUBSCRIBE_NOTE: Record<MarketingEmailType, string> = {
  marketing:
    'You\'re receiving this because you opted in to "Encouragement & updates" inside the Romans 12:2 app. ' +
    "You can turn these off any time on the Profile screen.",
  product:
    'You\'re receiving this because you opted in to "Account & app updates" inside the Romans 12:2 app. ' +
    "You can turn these off any time on the Profile screen.",
};

/** Same blank-line split the server applies before wrapping each
 *  chunk in a `<p>` tag for the rendered HTML email. */
function splitParagraphs(body: string): string[] {
  return body
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

function statusTone(
  status: MarketingLogStatus,
): { color: string; label: string; icon: keyof typeof Feather.glyphMap } {
  switch (status) {
    case "delivered":
      return { color: "#7BD389", label: "Delivered", icon: "check-circle" };
    case "skipped":
      return { color: "#E8CC99", label: "Skipped", icon: "minus-circle" };
    case "failed":
      return { color: "#E08484", label: "Failed", icon: "alert-circle" };
  }
}

export default function MarketingEmailsAdminScreen() {
  const colors = useColors();
  const router = useRouter();
  const { goBack } = useSafeBack();
  const { token, user, ready } = useAuth();
  const isOwner = isOwnerEmail(user?.email);

  // ─── Composer state ──────────────────────────────────────────────
  const [type, setType] = useState<MarketingEmailType>("marketing");
  const [subject, setSubject] = useState("");
  const [headline, setHeadline] = useState("");
  const [body, setBody] = useState("");
  const [ctaLabel, setCtaLabel] = useState("");
  const [ctaUrl, setCtaUrl] = useState("");
  const [dryRun, setDryRun] = useState(true);

  // ─── Recipient preview state ─────────────────────────────────────
  const [recipientsTotal, setRecipientsTotal] = useState<number | null>(null);
  const [recipientsLoading, setRecipientsLoading] = useState(false);
  const [recipientsError, setRecipientsError] = useState<string | null>(null);

  // ─── Send state ──────────────────────────────────────────────────
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<MarketingSendResponse | null>(
    null,
  );

  // ─── Log state ───────────────────────────────────────────────────
  const [logEntries, setLogEntries] = useState<MarketingLogEntry[]>([]);
  const [logLoading, setLogLoading] = useState(false);
  const [logRefreshing, setLogRefreshing] = useState(false);
  const [logError, setLogError] = useState<string | null>(null);

  // ─── Preview state ───────────────────────────────────────────────
  const [previewOpen, setPreviewOpen] = useState(false);
  const [testSending, setTestSending] = useState(false);
  const [testResult, setTestResult] = useState<MarketingSendTestResponse | null>(
    null,
  );
  const [testError, setTestError] = useState<string | null>(null);

  // ─── Draft state (Task #524) ─────────────────────────────────────
  // Server-side persistence so a draft saved on one device shows up
  // on another and survives the app being killed.
  const [drafts, setDrafts] = useState<MarketingEmailDraft[]>([]);
  const [draftsLoading, setDraftsLoading] = useState(false);
  const [draftsError, setDraftsError] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftSaveError, setDraftSaveError] = useState<string | null>(null);
  const [deletingDraftId, setDeletingDraftId] = useState<string | null>(null);

  // Tapping a draft pops a Load/Edit/Cancel chooser (Task #527). The
  // chooser feeds either applyComposerState (Load) or the inline edit
  // modal (Edit). Kept in this file because nothing else opens it.
  const [chooserDraft, setChooserDraft] = useState<MarketingEmailDraft | null>(
    null,
  );
  const [editingDraft, setEditingDraft] = useState<MarketingEmailDraft | null>(
    null,
  );
  const [editName, setEditName] = useState("");
  const [editType, setEditType] = useState<MarketingEmailType>("marketing");
  const [editSubject, setEditSubject] = useState("");
  const [editHeadline, setEditHeadline] = useState("");
  const [editBody, setEditBody] = useState("");
  const [editCtaLabel, setEditCtaLabel] = useState("");
  const [editCtaUrl, setEditCtaUrl] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  // Bounce non-owners as a defence-in-depth measure. The Profile entry
  // row already gates owner-only, but a deep link could land someone
  // here directly.
  useEffect(() => {
    if (!ready) return;
    if (!isOwner) router.replace("/(tabs)/profile");
  }, [ready, isOwner, router]);

  // ─── Recipient preview ───────────────────────────────────────────
  const loadRecipients = useCallback(
    async (nextType: MarketingEmailType) => {
      if (!token) return;
      setRecipientsLoading(true);
      setRecipientsError(null);
      try {
        const res = await apiAdminMarketingRecipients(token, nextType);
        setRecipientsTotal(res.total);
      } catch (err) {
        setRecipientsTotal(null);
        setRecipientsError(
          err instanceof Error
            ? err.message
            : "Could not load recipient count.",
        );
      } finally {
        setRecipientsLoading(false);
      }
    },
    [token],
  );

  // ─── Recent sends log ────────────────────────────────────────────
  const loadLog = useCallback(
    async (mode: "initial" | "refresh") => {
      if (!token) return;
      if (mode === "initial") setLogLoading(true);
      else setLogRefreshing(true);
      setLogError(null);
      try {
        const rows = await apiAdminMarketingLog(token, 50);
        setLogEntries(rows);
      } catch (err) {
        setLogError(
          err instanceof Error
            ? err.message
            : "Could not load recent sends.",
        );
      } finally {
        if (mode === "initial") setLogLoading(false);
        else setLogRefreshing(false);
      }
    },
    [token],
  );

  // ─── Drafts loader ───────────────────────────────────────────────
  const loadDrafts = useCallback(async () => {
    if (!token) return;
    setDraftsLoading(true);
    setDraftsError(null);
    try {
      const rows = await apiAdminMarketingDraftsList(token);
      setDrafts(rows);
    } catch (err) {
      setDraftsError(
        err instanceof Error ? err.message : "Could not load saved drafts.",
      );
    } finally {
      setDraftsLoading(false);
    }
  }, [token]);

  // Initial fetch + refetch whenever the type chip changes.
  useEffect(() => {
    if (!ready || !isOwner) return;
    void loadRecipients(type);
  }, [ready, isOwner, type, loadRecipients]);

  useEffect(() => {
    if (!ready || !isOwner) return;
    void loadLog("initial");
    void loadDrafts();
  }, [ready, isOwner, loadLog, loadDrafts]);

  // ─── Validation ──────────────────────────────────────────────────
  const trimmedSubject = subject.trim();
  const trimmedHeadline = headline.trim();
  const trimmedBody = body.trim();
  const trimmedCtaLabel = ctaLabel.trim();
  const trimmedCtaUrl = ctaUrl.trim();
  const isProduct = type === "product";

  const validationError: string | null = useMemo(() => {
    if (!trimmedSubject) return "Add a subject line.";
    if (trimmedSubject.length > SUBJECT_MAX)
      return `Subject must be ${SUBJECT_MAX} characters or fewer.`;
    if (!trimmedHeadline) return "Add a headline.";
    if (trimmedHeadline.length > HEADLINE_MAX)
      return `Headline must be ${HEADLINE_MAX} characters or fewer.`;
    if (!trimmedBody) return "Write the email body.";
    if (trimmedBody.length > BODY_MAX)
      return `Body must be ${BODY_MAX} characters or fewer.`;
    if (isProduct) {
      // CTA is optional but if either field is present the other
      // becomes required — the server's URL validation would 400
      // otherwise.
      if (trimmedCtaLabel && !trimmedCtaUrl)
        return "Add a CTA URL or remove the CTA label.";
      if (trimmedCtaUrl && !trimmedCtaLabel)
        return "Add a CTA label or remove the CTA URL.";
      if (trimmedCtaLabel.length > CTA_LABEL_MAX)
        return `CTA label must be ${CTA_LABEL_MAX} characters or fewer.`;
      if (trimmedCtaUrl) {
        try {
          // Use URL constructor as a cheap mirror of the server's
          // `z.string().url()` check so the user gets feedback before
          // the round-trip fails.
          // eslint-disable-next-line no-new
          new URL(trimmedCtaUrl);
        } catch {
          return "CTA URL must be a valid URL (https://…).";
        }
      }
    }
    return null;
  }, [
    trimmedSubject,
    trimmedHeadline,
    trimmedBody,
    isProduct,
    trimmedCtaLabel,
    trimmedCtaUrl,
  ]);

  const canSend =
    !sending && !validationError && (recipientsTotal ?? 0) > 0;

  // ─── Type switch ─────────────────────────────────────────────────
  // Clear the result panel + any CTA fields that wouldn't apply to
  // the new type. Composer text is left intact so the operator can
  // re-use copy across types if they want.
  const handleSelectType = (next: MarketingEmailType) => {
    if (next === type) return;
    Haptics.selectionAsync().catch(() => {});
    setType(next);
    setLastResult(null);
    setSendError(null);
    if (next === "marketing") {
      setCtaLabel("");
      setCtaUrl("");
    }
  };

  // ─── Preview derivation ──────────────────────────────────────────
  // Mirrors the server template builders so the inline preview shows
  // exactly what subscribers will see — same default subject /
  // headline fallbacks, same paragraph splitting, same CTA gating.
  const previewSubject = trimmedSubject || DEFAULT_SUBJECT[type];
  const previewHeadline = trimmedHeadline || DEFAULT_HEADLINE[type];
  const previewParagraphs = useMemo(
    () => splitParagraphs(trimmedBody),
    [trimmedBody],
  );
  const previewCta =
    isProduct && trimmedCtaUrl
      ? {
          label: (trimmedCtaLabel || DEFAULT_CTA_LABEL).slice(0, CTA_LABEL_MAX),
          url: trimmedCtaUrl,
        }
      : null;
  const previewEyebrow =
    type === "marketing" ? "Romans 12:2" : "Romans 12:2 — update";
  const previewUnsubscribeNote = UNSUBSCRIBE_NOTE[type];

  // ─── Preview / test-send handlers ────────────────────────────────
  const handleOpenPreview = () => {
    if (validationError) return;
    Haptics.selectionAsync().catch(() => {});
    setTestError(null);
    setTestResult(null);
    setPreviewOpen(true);
  };

  const performSendTest = useCallback(async () => {
    if (!token) return;
    if (validationError) return;
    setTestSending(true);
    setTestError(null);
    setTestResult(null);
    try {
      const res = await apiAdminMarketingSendTest(token, {
        type,
        subject: trimmedSubject,
        headline: trimmedHeadline,
        body: trimmedBody,
        ctaLabel: isProduct && trimmedCtaLabel ? trimmedCtaLabel : undefined,
        ctaUrl: isProduct && trimmedCtaUrl ? trimmedCtaUrl : undefined,
      });
      setTestResult(res);
      Haptics.notificationAsync(
        res.delivered
          ? Haptics.NotificationFeedbackType.Success
          : Haptics.NotificationFeedbackType.Warning,
      ).catch(() => {});
    } catch (err) {
      setTestError(
        err instanceof Error
          ? err.message
          : "Could not send the preview email.",
      );
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(
        () => {},
      );
    } finally {
      setTestSending(false);
    }
  }, [
    token,
    validationError,
    type,
    trimmedSubject,
    trimmedHeadline,
    trimmedBody,
    isProduct,
    trimmedCtaLabel,
    trimmedCtaUrl,
  ]);

  // ─── Composer load (Task #524) ───────────────────────────────────
  // Shared between "load saved draft" and "duplicate from last
  // send". `confirmIfDirty` only prompts when the composer has
  // unsaved content the user might lose; an empty composer loads
  // immediately.
  const composerHasContent =
    trimmedSubject.length > 0 ||
    trimmedHeadline.length > 0 ||
    trimmedBody.length > 0 ||
    trimmedCtaLabel.length > 0 ||
    trimmedCtaUrl.length > 0;

  const applyComposerState = useCallback(
    (next: {
      type: MarketingEmailType;
      subject: string;
      headline: string;
      body: string;
      ctaLabel: string;
      ctaUrl: string;
    }) => {
      setType(next.type);
      setSubject(next.subject);
      setHeadline(next.headline);
      setBody(next.body);
      setCtaLabel(next.type === "product" ? next.ctaLabel : "");
      setCtaUrl(next.type === "product" ? next.ctaUrl : "");
      setLastResult(null);
      setSendError(null);
      Haptics.selectionAsync().catch(() => {});
    },
    [],
  );

  const requestLoad = useCallback(
    (
      label: string,
      next: {
        type: MarketingEmailType;
        subject: string;
        headline: string;
        body: string;
        ctaLabel: string;
        ctaUrl: string;
      },
    ) => {
      const apply = () => applyComposerState(next);
      if (!composerHasContent) {
        apply();
        return;
      }
      const title = "Replace composer contents?";
      const message = `Loading "${label}" will replace the current composer contents. This can't be undone.`;
      if (Platform.OS === "web") {
        // eslint-disable-next-line no-alert
        if (window.confirm(`${title}\n\n${message}`)) apply();
        return;
      }
      Alert.alert(title, message, [
        { text: "Cancel", style: "cancel" },
        {
          text: "Replace",
          style: "destructive",
          onPress: apply,
        },
      ]);
    },
    [applyComposerState, composerHasContent],
  );

  const handleLoadDraft = (draft: MarketingEmailDraft) => {
    requestLoad(draft.name, {
      type: draft.type,
      subject: draft.subject,
      headline: draft.headline,
      body: draft.body,
      ctaLabel: draft.ctaLabel ?? "",
      ctaUrl: draft.ctaUrl ?? "",
    });
  };

  // ─── Edit draft (Task #527) ──────────────────────────────────────
  // Tapping a saved draft now pops a Load / Edit / Cancel chooser
  // rather than loading immediately. Keeping the chooser in this
  // file (rather than as a separate sheet component) because the
  // wiring is dead simple — set state, render a Modal in the JSX
  // tree below.
  const openDraftChooser = (draft: MarketingEmailDraft) => {
    Haptics.selectionAsync().catch(() => {});
    setChooserDraft(draft);
  };

  const closeDraftChooser = () => {
    setChooserDraft(null);
  };

  const handleChooserLoad = () => {
    if (!chooserDraft) return;
    const target = chooserDraft;
    setChooserDraft(null);
    handleLoadDraft(target);
  };

  const handleChooserEdit = () => {
    if (!chooserDraft) return;
    const target = chooserDraft;
    setChooserDraft(null);
    setEditingDraft(target);
    setEditName(target.name);
    setEditType(target.type);
    setEditSubject(target.subject);
    setEditHeadline(target.headline);
    setEditBody(target.body);
    setEditCtaLabel(target.ctaLabel ?? "");
    setEditCtaUrl(target.ctaUrl ?? "");
    setEditError(null);
    Haptics.selectionAsync().catch(() => {});
  };

  const closeEditModal = () => {
    if (savingEdit) return;
    setEditingDraft(null);
    setEditError(null);
  };

  const trimmedEditName = editName.trim();
  const trimmedEditCtaLabel = editCtaLabel.trim();
  const trimmedEditCtaUrl = editCtaUrl.trim();
  const editIsProduct = editType === "product";

  // Drafts are intentionally permissive — by definition a half-
  // finished campaign — so we only enforce the name-required rule
  // and the field length caps that match the server's draft schema.
  // Strict CTA pairing / required-field checks live on /send, not
  // here, so the operator can save partial work without fighting
  // the form.
  const editValidationError: string | null = useMemo(() => {
    if (!trimmedEditName) return "Give the draft a name.";
    if (trimmedEditName.length > 120)
      return "Draft name must be 120 characters or fewer.";
    if (editSubject.length > SUBJECT_MAX)
      return `Subject must be ${SUBJECT_MAX} characters or fewer.`;
    if (editHeadline.length > HEADLINE_MAX)
      return `Headline must be ${HEADLINE_MAX} characters or fewer.`;
    if (editBody.length > BODY_MAX)
      return `Body must be ${BODY_MAX} characters or fewer.`;
    if (editIsProduct) {
      if (trimmedEditCtaLabel.length > CTA_LABEL_MAX)
        return `CTA label must be ${CTA_LABEL_MAX} characters or fewer.`;
      if (trimmedEditCtaUrl) {
        try {
          // eslint-disable-next-line no-new
          new URL(trimmedEditCtaUrl);
        } catch {
          return "CTA URL must be a valid URL (https://…).";
        }
      }
    }
    return null;
  }, [
    trimmedEditName,
    editSubject,
    editHeadline,
    editBody,
    editIsProduct,
    trimmedEditCtaLabel,
    trimmedEditCtaUrl,
  ]);

  const performEditSave = useCallback(async () => {
    if (!token || !editingDraft) return;
    if (editValidationError) return;
    setSavingEdit(true);
    setEditError(null);
    try {
      const updated = await apiAdminMarketingDraftUpdate(token, editingDraft.id, {
        name: trimmedEditName,
        type: editType,
        subject: editSubject,
        headline: editHeadline,
        body: editBody,
        ctaLabel:
          editIsProduct && trimmedEditCtaLabel ? trimmedEditCtaLabel : null,
        ctaUrl:
          editIsProduct && trimmedEditCtaUrl ? trimmedEditCtaUrl : null,
      });
      // Move the updated row to the top — the API also re-sorts by
      // updatedAt, but doing it client-side avoids a refetch and
      // keeps the UI in sync immediately. Also de-dup by id in case
      // the same draft appears twice for any reason.
      setDrafts((prev) => [
        updated,
        ...prev.filter((d) => d.id !== updated.id),
      ]);
      setEditingDraft(null);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(
        () => {},
      );
    } catch (err) {
      setEditError(
        err instanceof Error ? err.message : "Could not update draft.",
      );
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(
        () => {},
      );
    } finally {
      setSavingEdit(false);
    }
  }, [
    token,
    editingDraft,
    editValidationError,
    trimmedEditName,
    editType,
    editSubject,
    editHeadline,
    editBody,
    editIsProduct,
    trimmedEditCtaLabel,
    trimmedEditCtaUrl,
  ]);

  const handleLoadFromSend = (entry: MarketingLogEntry) => {
    // Map the `email_send_log.kind` discriminator back to the
    // composer's `type` so a tapped product send re-opens the CTA
    // fields automatically.
    const nextType: MarketingEmailType =
      entry.kind === "product_update" ? "product" : "marketing";
    requestLoad(`send from ${formatTimestamp(entry.sentAt)}`, {
      type: nextType,
      subject: entry.subject ?? "",
      headline: entry.headline ?? "",
      body: entry.body ?? "",
      ctaLabel: entry.ctaLabel ?? "",
      ctaUrl: entry.ctaUrl ?? "",
    });
  };

  // ─── Save draft ──────────────────────────────────────────────────
  const trimmedDraftName = draftName.trim();
  const canSaveDraft =
    !savingDraft &&
    trimmedDraftName.length > 0 &&
    composerHasContent;

  const handleSaveDraft = useCallback(async () => {
    if (!token || !canSaveDraft) return;
    setSavingDraft(true);
    setDraftSaveError(null);
    try {
      const created = await apiAdminMarketingDraftCreate(token, {
        name: trimmedDraftName,
        type,
        subject,
        headline,
        body,
        ctaLabel: isProduct && trimmedCtaLabel ? trimmedCtaLabel : null,
        ctaUrl: isProduct && trimmedCtaUrl ? trimmedCtaUrl : null,
      });
      // Optimistic prepend; the next loadDrafts() call will re-sort
      // by updatedAt regardless. Avoids a round-trip just to refresh
      // the list after a save.
      setDrafts((prev) => [created, ...prev]);
      setDraftName("");
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(
        () => {},
      );
    } catch (err) {
      setDraftSaveError(
        err instanceof Error ? err.message : "Could not save draft.",
      );
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(
        () => {},
      );
    } finally {
      setSavingDraft(false);
    }
  }, [
    token,
    canSaveDraft,
    trimmedDraftName,
    type,
    subject,
    headline,
    body,
    isProduct,
    trimmedCtaLabel,
    trimmedCtaUrl,
  ]);

  const performDeleteDraft = useCallback(
    async (id: string) => {
      if (!token) return;
      setDeletingDraftId(id);
      try {
        await apiAdminMarketingDraftDelete(token, id);
        setDrafts((prev) => prev.filter((d) => d.id !== id));
      } catch (err) {
        setDraftsError(
          err instanceof Error ? err.message : "Could not delete draft.",
        );
      } finally {
        setDeletingDraftId(null);
      }
    },
    [token],
  );

  const handleDeleteDraft = (draft: MarketingEmailDraft) => {
    const title = "Delete draft?";
    const message = `Delete "${draft.name}" — this can't be undone.`;
    if (Platform.OS === "web") {
      // eslint-disable-next-line no-alert
      if (window.confirm(`${title}\n\n${message}`)) {
        void performDeleteDraft(draft.id);
      }
      return;
    }
    Alert.alert(title, message, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => void performDeleteDraft(draft.id),
      },
    ]);
  };

  // ─── Send ────────────────────────────────────────────────────────
  const performSend = useCallback(async () => {
    if (!token) return;
    setSending(true);
    setSendError(null);
    try {
      const res = await apiAdminMarketingSend(token, {
        type,
        subject: trimmedSubject,
        headline: trimmedHeadline,
        body: trimmedBody,
        ctaLabel: isProduct && trimmedCtaLabel ? trimmedCtaLabel : undefined,
        ctaUrl: isProduct && trimmedCtaUrl ? trimmedCtaUrl : undefined,
        dryRun,
      });
      setLastResult(res);
      // Refresh the audit log so the freshly-written rows appear at
      // the top without the operator having to pull-to-refresh.
      void loadLog("refresh");
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(
        () => {},
      );
    } catch (err) {
      setSendError(
        err instanceof Error ? err.message : "Could not send the campaign.",
      );
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(
        () => {},
      );
    } finally {
      setSending(false);
    }
  }, [
    token,
    type,
    trimmedSubject,
    trimmedHeadline,
    trimmedBody,
    isProduct,
    trimmedCtaLabel,
    trimmedCtaUrl,
    dryRun,
    loadLog,
  ]);

  const handleSendPressed = () => {
    if (!canSend) return;
    const audience = recipientsTotal ?? 0;
    const audienceWord = audience === 1 ? "user" : "users";
    const title = dryRun ? "Run dry send?" : "Send the campaign?";
    const confirmBody = dryRun
      ? `We'll render the email for ${audience} ${audienceWord} and write a "skipped" row to the audit log — no real email will be sent.`
      : `This will send a real email to ${audience} opted-in ${audienceWord}. This cannot be undone.`;
    const confirmLabel = dryRun ? "Run dry send" : "Send for real";

    if (Platform.OS === "web") {
      // eslint-disable-next-line no-alert
      if (window.confirm(`${title}\n\n${confirmBody}`)) void performSend();
      return;
    }
    Alert.alert(title, confirmBody, [
      { text: "Cancel", style: "cancel" },
      {
        text: confirmLabel,
        style: dryRun ? "default" : "destructive",
        onPress: () => void performSend(),
      },
    ]);
  };

  // Safe close: when this screen is opened cold (deep link, fresh
  // launch) there's nothing on the back stack, so the shared
  // `goBack` helper falls back to the Library tab.
  const close = () => {
    goBack();
  };

  // Suppress the protected body until we're sure the viewer is the
  // owner. Without this, a non-owner who deep-links here would briefly
  // see the composer/log shell before the redirect effect above kicks
  // them back to Profile. Render a calm placeholder instead so the
  // bounce is silent.
  if (!ready || !isOwner) {
    return (
      <View style={[styles.host, { backgroundColor: colors.deepNavy }]}>
        <PremiumBackground showPhoto={false} glowStrength="calm" />
        <SafeAreaView style={styles.safe} edges={["top", "left", "right"]}>
          <View
            style={{
              flex: 1,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <ActivityIndicator size="large" color={colors.gold} />
          </View>
        </SafeAreaView>
      </View>
    );
  }

  // ─── Render ──────────────────────────────────────────────────────
  return (
    <View style={[styles.host, { backgroundColor: colors.deepNavy }]}>
      <PremiumBackground showPhoto={false} glowStrength="calm" />
      <SafeAreaView style={styles.safe} edges={["top", "left", "right"]}>
        <View style={styles.header}>
          <Pressable
            onPress={close}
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
          <View style={styles.headerTitleWrap}>
            <Text
              style={[
                styles.headerTitle,
                { color: colors.cream, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              Marketing emails
            </Text>
            <Text
              style={[
                styles.headerSubtitle,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              Compose, dry-run, and send to opted-in users
            </Text>
          </View>
          <View style={styles.headerBtn} />
        </View>

        <KeyboardAwareScrollViewCompat
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={logRefreshing}
              onRefresh={() => {
                void loadRecipients(type);
                void loadLog("refresh");
                void loadDrafts();
              }}
              tintColor={colors.gold}
            />
          }
        >
          {/* ── Type picker + audience preview ─────────────────── */}
          <View
            style={[
              styles.card,
              {
                backgroundColor: "rgba(255,255,255,0.04)",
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
              CAMPAIGN TYPE
            </Text>
            <View style={styles.chipRow}>
              {CAMPAIGN_TYPES.map((opt) => {
                const selected = opt.value === type;
                return (
                  <Pressable
                    key={opt.value}
                    onPress={() => handleSelectType(opt.value)}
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
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <Text
              style={[
                styles.cardBody,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              {CAMPAIGN_TYPES.find((c) => c.value === type)?.hint}
            </Text>

            <View
              style={[
                styles.audienceRow,
                {
                  backgroundColor: "rgba(212,175,55,0.08)",
                  borderColor: "rgba(212,175,55,0.30)",
                },
              ]}
            >
              <Feather name="users" size={16} color={colors.gold} />
              <View style={{ flex: 1 }}>
                {recipientsLoading ? (
                  <Text
                    style={[
                      styles.audienceText,
                      { color: colors.cream, fontFamily: "Inter_500Medium" },
                    ]}
                  >
                    Loading recipients…
                  </Text>
                ) : recipientsError ? (
                  <Text
                    style={[
                      styles.audienceText,
                      {
                        color: colors.destructive,
                        fontFamily: "Inter_500Medium",
                      },
                    ]}
                  >
                    {recipientsError}
                  </Text>
                ) : (
                  <Text
                    style={[
                      styles.audienceText,
                      { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                    ]}
                  >
                    {recipientsTotal ?? 0} opted-in{" "}
                    {(recipientsTotal ?? 0) === 1 ? "recipient" : "recipients"}
                  </Text>
                )}
              </View>
              <Pressable
                onPress={() => void loadRecipients(type)}
                accessibilityRole="button"
                accessibilityLabel="Refresh recipient count"
                hitSlop={8}
                style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
              >
                <Feather name="refresh-cw" size={14} color={colors.gold} />
              </Pressable>
            </View>
          </View>

          {/* ── Composer ───────────────────────────────────────── */}
          <View
            style={[
              styles.card,
              {
                backgroundColor: "rgba(255,255,255,0.04)",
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
              COMPOSE
            </Text>

            <Text
              style={[
                styles.fieldLabel,
                { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
              ]}
            >
              Subject
            </Text>
            <TextInput
              value={subject}
              onChangeText={setSubject}
              placeholder={
                isProduct
                  ? "Romans 12:2: what's new"
                  : "A note from Romans 12:2"
              }
              placeholderTextColor={colors.mutedForeground}
              editable={!sending}
              style={[
                styles.input,
                {
                  color: colors.cream,
                  backgroundColor: "rgba(255,255,255,0.04)",
                  borderColor: "rgba(212,175,55,0.30)",
                  fontFamily: "Inter_500Medium",
                },
              ]}
              maxLength={SUBJECT_MAX}
            />

            <Text
              style={[
                styles.fieldLabel,
                { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
              ]}
            >
              Headline
            </Text>
            <TextInput
              value={headline}
              onChangeText={setHeadline}
              placeholder={isProduct ? "What's new" : "Thinking of you"}
              placeholderTextColor={colors.mutedForeground}
              editable={!sending}
              style={[
                styles.input,
                {
                  color: colors.cream,
                  backgroundColor: "rgba(255,255,255,0.04)",
                  borderColor: "rgba(212,175,55,0.30)",
                  fontFamily: "Inter_500Medium",
                },
              ]}
              maxLength={HEADLINE_MAX}
            />

            <Text
              style={[
                styles.fieldLabel,
                { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
              ]}
            >
              Body
            </Text>
            <TextInput
              value={body}
              onChangeText={setBody}
              placeholder="Write the email body. Blank lines become paragraphs."
              placeholderTextColor={colors.mutedForeground}
              editable={!sending}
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
              maxLength={BODY_MAX}
            />
            <Text
              style={[
                styles.charCount,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              {trimmedBody.length} / {BODY_MAX}
            </Text>

            {isProduct ? (
              <>
                <Text
                  style={[
                    styles.subEyebrow,
                    { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  CALL TO ACTION (OPTIONAL)
                </Text>
                <Text
                  style={[
                    styles.fieldLabel,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_500Medium",
                    },
                  ]}
                >
                  Button label
                </Text>
                <TextInput
                  value={ctaLabel}
                  onChangeText={setCtaLabel}
                  placeholder="Open the app"
                  placeholderTextColor={colors.mutedForeground}
                  editable={!sending}
                  style={[
                    styles.input,
                    {
                      color: colors.cream,
                      backgroundColor: "rgba(255,255,255,0.04)",
                      borderColor: "rgba(212,175,55,0.30)",
                      fontFamily: "Inter_500Medium",
                    },
                  ]}
                  maxLength={CTA_LABEL_MAX}
                />
                <Text
                  style={[
                    styles.fieldLabel,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_500Medium",
                    },
                  ]}
                >
                  Button URL
                </Text>
                <TextInput
                  value={ctaUrl}
                  onChangeText={setCtaUrl}
                  placeholder="https://example.com"
                  placeholderTextColor={colors.mutedForeground}
                  editable={!sending}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                  style={[
                    styles.input,
                    {
                      color: colors.cream,
                      backgroundColor: "rgba(255,255,255,0.04)",
                      borderColor: "rgba(212,175,55,0.30)",
                      fontFamily: "Inter_500Medium",
                    },
                  ]}
                />
              </>
            ) : null}

            <View style={styles.toggleRow}>
              <View style={{ flex: 1 }}>
                <Text
                  style={[
                    styles.toggleLabel,
                    { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  Dry run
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
                  Walks every recipient + writes audit rows, but no real
                  email is sent.
                </Text>
              </View>
              <Switch
                value={dryRun}
                onValueChange={setDryRun}
                disabled={sending}
                trackColor={{
                  false: "rgba(184,168,152,0.25)",
                  true: colors.gold,
                }}
                thumbColor={colors.cream}
              />
            </View>

            {validationError ? (
              <Text
                style={[
                  styles.errorText,
                  {
                    color: colors.destructive,
                    fontFamily: "Inter_500Medium",
                  },
                ]}
              >
                {validationError}
              </Text>
            ) : null}

            <Pressable
              onPress={handleOpenPreview}
              disabled={Boolean(validationError) || sending}
              accessibilityRole="button"
              accessibilityLabel="Preview email"
              style={({ pressed }) => [
                styles.previewBtn,
                {
                  borderColor: validationError
                    ? "rgba(212,175,55,0.20)"
                    : "rgba(212,175,55,0.55)",
                  backgroundColor: pressed
                    ? "rgba(212,175,55,0.10)"
                    : "transparent",
                  opacity: validationError || sending ? 0.5 : 1,
                },
              ]}
            >
              <Feather name="eye" size={15} color={colors.gold} />
              <Text
                style={[
                  styles.previewBtnText,
                  { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                Preview email
              </Text>
            </Pressable>

            <Pressable
              onPress={handleSendPressed}
              disabled={!canSend}
              accessibilityRole="button"
              accessibilityLabel={
                dryRun ? "Run dry send" : "Send campaign for real"
              }
              style={({ pressed }) => [
                styles.cta,
                {
                  backgroundColor: canSend
                    ? colors.gold
                    : "rgba(212,175,55,0.25)",
                  opacity: pressed && canSend ? 0.85 : 1,
                },
              ]}
            >
              {sending ? (
                <ActivityIndicator size="small" color={colors.deepNavy} />
              ) : (
                <Feather
                  name={dryRun ? "play" : "send"}
                  size={15}
                  color={colors.deepNavy}
                />
              )}
              <Text
                style={[
                  styles.ctaText,
                  { color: colors.deepNavy, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {sending
                  ? dryRun
                    ? "Running dry send…"
                    : "Sending…"
                  : dryRun
                    ? "Run dry send"
                    : "Send for real"}
              </Text>
            </Pressable>

            {sendError ? (
              <Text
                style={[
                  styles.errorText,
                  {
                    color: colors.destructive,
                    fontFamily: "Inter_500Medium",
                  },
                ]}
              >
                {sendError}
              </Text>
            ) : null}

            {lastResult ? (
              <View
                style={[
                  styles.resultBlock,
                  {
                    backgroundColor: lastResult.dryRun
                      ? "rgba(232,204,153,0.10)"
                      : "rgba(123,211,137,0.10)",
                    borderColor: lastResult.dryRun
                      ? "rgba(232,204,153,0.40)"
                      : "rgba(123,211,137,0.40)",
                  },
                ]}
              >
                <View style={styles.resultHeader}>
                  <Feather
                    name={lastResult.dryRun ? "play-circle" : "check-circle"}
                    size={16}
                    color={lastResult.dryRun ? "#E8CC99" : "#7BD389"}
                  />
                  <Text
                    style={[
                      styles.resultTitle,
                      {
                        color: colors.cream,
                        fontFamily: "Inter_600SemiBold",
                      },
                    ]}
                  >
                    {lastResult.dryRun
                      ? "Dry run complete"
                      : "Campaign sent"}
                  </Text>
                </View>
                <View style={styles.resultStats}>
                  <ResultStat
                    label="Total"
                    value={lastResult.total}
                    colors={colors}
                  />
                  <ResultStat
                    label="Delivered"
                    value={lastResult.delivered}
                    colors={colors}
                    accent="#7BD389"
                  />
                  <ResultStat
                    label="Skipped"
                    value={lastResult.skipped}
                    colors={colors}
                    accent="#E8CC99"
                  />
                  <ResultStat
                    label="Failed"
                    value={lastResult.failed}
                    colors={colors}
                    accent={
                      lastResult.failed > 0 ? colors.destructive : undefined
                    }
                  />
                </View>
              </View>
            ) : null}
          </View>

          {/* ── Saved drafts (Task #524) ───────────────────────── */}
          <View
            style={[
              styles.card,
              {
                backgroundColor: "rgba(255,255,255,0.04)",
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
              SAVED DRAFTS
            </Text>
            <Text
              style={[
                styles.cardBody,
                { color: colors.creamMuted, fontFamily: "Inter_400Regular" },
              ]}
            >
              Save the current composer state under a name and reload it
              later — handy for recurring sends like the weekly
              encouragement note.
            </Text>

            <Text
              style={[
                styles.fieldLabel,
                { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
              ]}
            >
              Draft name
            </Text>
            <TextInput
              value={draftName}
              onChangeText={setDraftName}
              placeholder="Weekly encouragement"
              placeholderTextColor={colors.mutedForeground}
              editable={!savingDraft}
              maxLength={120}
              style={[
                styles.input,
                {
                  color: colors.cream,
                  backgroundColor: "rgba(255,255,255,0.04)",
                  borderColor: "rgba(212,175,55,0.30)",
                  fontFamily: "Inter_500Medium",
                },
              ]}
            />

            <Pressable
              onPress={() => void handleSaveDraft()}
              disabled={!canSaveDraft}
              accessibilityRole="button"
              accessibilityLabel="Save composer as draft"
              style={({ pressed }) => [
                styles.secondaryCta,
                {
                  borderColor: canSaveDraft
                    ? colors.gold
                    : "rgba(212,175,55,0.25)",
                  opacity: pressed && canSaveDraft ? 0.75 : 1,
                },
              ]}
            >
              {savingDraft ? (
                <ActivityIndicator size="small" color={colors.gold} />
              ) : (
                <Feather name="bookmark" size={14} color={colors.gold} />
              )}
              <Text
                style={[
                  styles.secondaryCtaText,
                  { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                ]}
              >
                {savingDraft ? "Saving…" : "Save as draft"}
              </Text>
            </Pressable>

            {!composerHasContent ? (
              <Text
                style={[
                  styles.toggleHint,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_400Regular",
                  },
                ]}
              >
                Add some composer content above before saving a draft.
              </Text>
            ) : !trimmedDraftName ? (
              <Text
                style={[
                  styles.toggleHint,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_400Regular",
                  },
                ]}
              >
                Give the draft a name so you can find it later.
              </Text>
            ) : null}

            {draftSaveError ? (
              <Text
                style={[
                  styles.errorText,
                  { color: colors.destructive, fontFamily: "Inter_500Medium" },
                ]}
              >
                {draftSaveError}
              </Text>
            ) : null}

            <Text
              style={[
                styles.subEyebrow,
                { color: colors.gold, fontFamily: "Inter_600SemiBold" },
              ]}
            >
              YOUR DRAFTS
            </Text>

            {draftsLoading ? (
              <View style={styles.loadingWrap}>
                <ActivityIndicator size="small" color={colors.gold} />
              </View>
            ) : draftsError ? (
              <Text
                style={[
                  styles.errorText,
                  {
                    color: colors.destructive,
                    fontFamily: "Inter_500Medium",
                  },
                ]}
              >
                {draftsError}
              </Text>
            ) : drafts.length === 0 ? (
              <Text
                style={[
                  styles.emptyText,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_400Regular",
                  },
                ]}
              >
                No saved drafts yet — your saved campaigns will appear here.
              </Text>
            ) : (
              <View style={{ gap: 8 }}>
                {drafts.map((draft) => {
                  const deleting = deletingDraftId === draft.id;
                  const kindLabel =
                    draft.type === "product"
                      ? "Product update"
                      : "Encouragement";
                  return (
                    <View
                      key={draft.id}
                      style={[
                        styles.draftRow,
                        {
                          backgroundColor: "rgba(255,255,255,0.03)",
                          borderColor: "rgba(212,175,55,0.18)",
                        },
                      ]}
                    >
                      <Pressable
                        onPress={() => openDraftChooser(draft)}
                        accessibilityRole="button"
                        accessibilityLabel={`Open actions for draft "${draft.name}"`}
                        accessibilityHint="Choose to load or edit this draft"
                        style={({ pressed }) => [
                          styles.draftRowMain,
                          { opacity: pressed ? 0.7 : 1 },
                        ]}
                      >
                        <Text
                          style={[
                            styles.draftName,
                            {
                              color: colors.cream,
                              fontFamily: "Inter_600SemiBold",
                            },
                          ]}
                          numberOfLines={1}
                        >
                          {draft.name}
                        </Text>
                        <Text
                          style={[
                            styles.draftMeta,
                            {
                              color: colors.creamMuted,
                              fontFamily: "Inter_400Regular",
                            },
                          ]}
                          numberOfLines={1}
                        >
                          {kindLabel} · updated{" "}
                          {formatTimestamp(draft.updatedAt)}
                        </Text>
                        {draft.subject ? (
                          <Text
                            style={[
                              styles.draftSubject,
                              {
                                color: colors.creamMuted,
                                fontFamily: "Inter_400Regular",
                              },
                            ]}
                            numberOfLines={2}
                          >
                            {draft.subject}
                          </Text>
                        ) : null}
                      </Pressable>
                      <Pressable
                        onPress={() => handleDeleteDraft(draft)}
                        accessibilityRole="button"
                        accessibilityLabel={`Delete draft "${draft.name}"`}
                        hitSlop={8}
                        disabled={deleting}
                        style={({ pressed }) => [
                          styles.draftDelete,
                          { opacity: pressed || deleting ? 0.5 : 1 },
                        ]}
                      >
                        {deleting ? (
                          <ActivityIndicator
                            size="small"
                            color={colors.destructive}
                          />
                        ) : (
                          <Feather
                            name="trash-2"
                            size={16}
                            color={colors.destructive}
                          />
                        )}
                      </Pressable>
                    </View>
                  );
                })}
              </View>
            )}
          </View>

          {/* ── Recent sends ───────────────────────────────────── */}
          <View
            style={[
              styles.card,
              {
                backgroundColor: "rgba(255,255,255,0.04)",
                borderColor: "rgba(212,175,55,0.30)",
              },
            ]}
          >
            <View style={styles.recentHeader}>
              <View style={{ flex: 1 }}>
                <Text
                  style={[
                    styles.eyebrow,
                    {
                      color: colors.gold,
                      fontFamily: "Inter_600SemiBold",
                    },
                  ]}
                >
                  RECENT SENDS
                </Text>
                <Text
                  style={[
                    styles.cardBody,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_400Regular",
                    },
                  ]}
                >
                  Newest first — pull to refresh.
                </Text>
              </View>
              <Pressable
                onPress={() => void loadLog("refresh")}
                accessibilityRole="button"
                accessibilityLabel="Refresh recent sends"
                hitSlop={8}
                style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
              >
                <Feather name="refresh-cw" size={14} color={colors.gold} />
              </Pressable>
            </View>

            {logLoading ? (
              <View style={styles.loadingWrap}>
                <ActivityIndicator size="small" color={colors.gold} />
              </View>
            ) : logError ? (
              <Text
                style={[
                  styles.errorText,
                  {
                    color: colors.destructive,
                    fontFamily: "Inter_500Medium",
                  },
                ]}
              >
                {logError}
              </Text>
            ) : logEntries.length === 0 ? (
              <Text
                style={[
                  styles.emptyText,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_400Regular",
                  },
                ]}
              >
                No campaigns yet — your first send will appear here.
              </Text>
            ) : (
              <View style={{ gap: 8 }}>
                {logEntries.map((entry) => {
                  const tone = statusTone(entry.status);
                  // Tap-to-load was added in Task #524. Older rows
                  // pre-date the body/headline columns, so they read
                  // null and there's nothing to load — disable the
                  // press for those rows so it doesn't silently wipe
                  // the composer.
                  const canReuse = Boolean(
                    entry.body || entry.headline || entry.subject,
                  );
                  return (
                    <Pressable
                      key={entry.id}
                      onPress={() =>
                        canReuse ? handleLoadFromSend(entry) : undefined
                      }
                      disabled={!canReuse}
                      accessibilityRole="button"
                      accessibilityLabel={
                        canReuse
                          ? `Load "${entry.subject}" into the composer`
                          : `${entry.subject} (older send — content not saved)`
                      }
                      style={({ pressed }) => [
                        styles.logRow,
                        {
                          backgroundColor: "rgba(255,255,255,0.03)",
                          borderColor: "rgba(212,175,55,0.18)",
                          opacity: pressed && canReuse ? 0.7 : 1,
                        },
                      ]}
                    >
                      <View style={styles.logRowTopLine}>
                        <Feather
                          name={tone.icon}
                          size={12}
                          color={tone.color}
                        />
                        <Text
                          style={[
                            styles.logStatusText,
                            {
                              color: tone.color,
                              fontFamily: "Inter_600SemiBold",
                            },
                          ]}
                        >
                          {tone.label}
                          {entry.reason ? ` · ${entry.reason}` : ""}
                        </Text>
                        <Text
                          style={[
                            styles.logKindBadge,
                            {
                              color: colors.creamMuted,
                              fontFamily: "Inter_500Medium",
                            },
                          ]}
                        >
                          {describeKind(entry.kind)}
                        </Text>
                      </View>
                      <Text
                        style={[
                          styles.logEmail,
                          { color: colors.cream, fontFamily: "Inter_500Medium" },
                        ]}
                        numberOfLines={1}
                      >
                        {entry.email}
                      </Text>
                      <Text
                        style={[
                          styles.logSubject,
                          {
                            color: colors.creamMuted,
                            fontFamily: "Inter_400Regular",
                          },
                        ]}
                        numberOfLines={2}
                      >
                        {entry.subject}
                      </Text>
                      <View style={styles.logFooterRow}>
                        <Text
                          style={[
                            styles.logTimestamp,
                            {
                              color: colors.creamMuted,
                              fontFamily: "Inter_400Regular",
                            },
                          ]}
                        >
                          {formatTimestamp(entry.sentAt)}
                        </Text>
                        {canReuse ? (
                          <View style={styles.logReuseHint}>
                            <Feather
                              name="copy"
                              size={11}
                              color={colors.gold}
                            />
                            <Text
                              style={[
                                styles.logReuseHintText,
                                {
                                  color: colors.gold,
                                  fontFamily: "Inter_600SemiBold",
                                },
                              ]}
                            >
                              Tap to reuse
                            </Text>
                          </View>
                        ) : null}
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            )}
          </View>
        </KeyboardAwareScrollViewCompat>

        <Modal
          visible={previewOpen}
          animationType="slide"
          presentationStyle="pageSheet"
          onRequestClose={() => setPreviewOpen(false)}
        >
          <View
            style={[styles.previewModalHost, { backgroundColor: colors.deepNavy }]}
          >
            <SafeAreaView style={styles.safe} edges={["top", "left", "right"]}>
              <View style={styles.header}>
                <Pressable
                  onPress={() => setPreviewOpen(false)}
                  accessibilityRole="button"
                  accessibilityLabel="Close preview"
                  hitSlop={12}
                  style={({ pressed }) => [
                    styles.headerBtn,
                    { opacity: pressed ? 0.6 : 1 },
                  ]}
                >
                  <Feather name="x" size={20} color={colors.cream} />
                </Pressable>
                <View style={styles.headerTitleWrap}>
                  <Text
                    style={[
                      styles.headerTitle,
                      { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                    ]}
                  >
                    Email preview
                  </Text>
                  <Text
                    style={[
                      styles.headerSubtitle,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_400Regular",
                      },
                    ]}
                  >
                    What subscribers will see in their inbox
                  </Text>
                </View>
                <View style={styles.headerBtn} />
              </View>

              <ScrollView
                contentContainerStyle={styles.previewScroll}
                keyboardShouldPersistTaps="handled"
              >
                {/* Inbox-meta block — From / Subject lines as they'd
                    appear in a mail client header. */}
                <View
                  style={[
                    styles.previewMeta,
                    {
                      backgroundColor: "rgba(255,255,255,0.04)",
                      borderColor: "rgba(212,175,55,0.30)",
                    },
                  ]}
                >
                  <View style={styles.previewMetaRow}>
                    <Text
                      style={[
                        styles.previewMetaLabel,
                        {
                          color: colors.creamMuted,
                          fontFamily: "Inter_500Medium",
                        },
                      ]}
                    >
                      From
                    </Text>
                    <Text
                      style={[
                        styles.previewMetaValue,
                        { color: colors.cream, fontFamily: "Inter_500Medium" },
                      ]}
                      numberOfLines={1}
                    >
                      Romans 12:2
                    </Text>
                  </View>
                  <View style={styles.previewMetaRow}>
                    <Text
                      style={[
                        styles.previewMetaLabel,
                        {
                          color: colors.creamMuted,
                          fontFamily: "Inter_500Medium",
                        },
                      ]}
                    >
                      To
                    </Text>
                    <Text
                      style={[
                        styles.previewMetaValue,
                        { color: colors.cream, fontFamily: "Inter_500Medium" },
                      ]}
                      numberOfLines={1}
                    >
                      {user?.email ?? "you@example.com"}
                    </Text>
                  </View>
                  <View style={styles.previewMetaRow}>
                    <Text
                      style={[
                        styles.previewMetaLabel,
                        {
                          color: colors.creamMuted,
                          fontFamily: "Inter_500Medium",
                        },
                      ]}
                    >
                      Subject
                    </Text>
                    <Text
                      style={[
                        styles.previewMetaSubject,
                        { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                      ]}
                    >
                      {previewSubject}
                    </Text>
                  </View>
                </View>

                {/* Email-card render — mirrors the deep-navy / gold
                    palette of `brandShellHtml` in `marketingEmails.ts`. */}
                <View
                  style={[
                    styles.previewEmailCard,
                    {
                      backgroundColor: "#0F1428",
                      borderColor: "rgba(212,175,55,0.18)",
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.previewEyebrow,
                      { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                    ]}
                  >
                    {previewEyebrow.toUpperCase()}
                  </Text>
                  <Text
                    style={[
                      styles.previewHeadline,
                      { color: "#F5EFE0", fontFamily: "Inter_600SemiBold" },
                    ]}
                  >
                    {previewHeadline}
                  </Text>
                  {previewParagraphs.length === 0 ? (
                    <Text
                      style={[
                        styles.previewParagraph,
                        {
                          color: "rgba(245,239,224,0.45)",
                          fontFamily: "Inter_400Regular",
                          fontStyle: "italic",
                        },
                      ]}
                    >
                      Add a body to see it rendered here.
                    </Text>
                  ) : (
                    previewParagraphs.map((p, idx) => (
                      <Text
                        key={`p-${idx}`}
                        style={[
                          styles.previewParagraph,
                          {
                            color: "rgba(245,239,224,0.85)",
                            fontFamily: "Inter_400Regular",
                          },
                        ]}
                      >
                        {p}
                      </Text>
                    ))
                  )}

                  {previewCta ? (
                    <View style={styles.previewCtaWrap}>
                      <View
                        style={[
                          styles.previewCtaBtn,
                          { backgroundColor: "#D4AF37" },
                        ]}
                      >
                        <Text
                          style={[
                            styles.previewCtaText,
                            {
                              color: "#0A0E1A",
                              fontFamily: "Inter_600SemiBold",
                            },
                          ]}
                        >
                          {previewCta.label}
                        </Text>
                      </View>
                      <Text
                        style={[
                          styles.previewCtaUrl,
                          {
                            color: "rgba(245,239,224,0.55)",
                            fontFamily: "Inter_400Regular",
                          },
                        ]}
                        numberOfLines={1}
                      >
                        → {previewCta.url}
                      </Text>
                    </View>
                  ) : null}

                  <View
                    style={[
                      styles.previewFooter,
                      { borderTopColor: "rgba(212,175,55,0.12)" },
                    ]}
                  >
                    <Text
                      style={[
                        styles.previewFooterText,
                        {
                          color: "rgba(245,239,224,0.45)",
                          fontFamily: "Inter_400Regular",
                        },
                      ]}
                    >
                      {previewUnsubscribeNote}
                    </Text>
                  </View>
                </View>

                {/* Send-to-self panel */}
                <View
                  style={[
                    styles.previewSendBlock,
                    {
                      backgroundColor: "rgba(255,255,255,0.04)",
                      borderColor: "rgba(212,175,55,0.30)",
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.previewSendTitle,
                      { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                    ]}
                  >
                    Send a test to yourself
                  </Text>
                  <Text
                    style={[
                      styles.previewSendHint,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_400Regular",
                      },
                    ]}
                  >
                    Delivers a real copy of this email to{" "}
                    <Text style={{ color: colors.cream }}>
                      {user?.email ?? "your account"}
                    </Text>
                    {" "}only. Subscribers receive nothing, and we don't write to
                    the audit log.
                  </Text>

                  <Pressable
                    onPress={() => void performSendTest()}
                    disabled={testSending || Boolean(validationError)}
                    accessibilityRole="button"
                    accessibilityLabel="Send preview to me"
                    style={({ pressed }) => [
                      styles.cta,
                      {
                        backgroundColor:
                          testSending || validationError
                            ? "rgba(212,175,55,0.25)"
                            : colors.gold,
                        opacity:
                          pressed && !testSending && !validationError
                            ? 0.85
                            : 1,
                      },
                    ]}
                  >
                    {testSending ? (
                      <ActivityIndicator size="small" color={colors.deepNavy} />
                    ) : (
                      <Feather name="mail" size={15} color={colors.deepNavy} />
                    )}
                    <Text
                      style={[
                        styles.ctaText,
                        {
                          color: colors.deepNavy,
                          fontFamily: "Inter_600SemiBold",
                        },
                      ]}
                    >
                      {testSending ? "Sending preview…" : "Send preview to me"}
                    </Text>
                  </Pressable>

                  {testError ? (
                    <Text
                      style={[
                        styles.errorText,
                        {
                          color: colors.destructive,
                          fontFamily: "Inter_500Medium",
                        },
                      ]}
                    >
                      {testError}
                    </Text>
                  ) : null}

                  {testResult ? (
                    <View
                      style={[
                        styles.previewTestResult,
                        {
                          backgroundColor: testResult.delivered
                            ? "rgba(123,211,137,0.10)"
                            : "rgba(232,204,153,0.10)",
                          borderColor: testResult.delivered
                            ? "rgba(123,211,137,0.40)"
                            : "rgba(232,204,153,0.40)",
                        },
                      ]}
                    >
                      <Feather
                        name={
                          testResult.delivered
                            ? "check-circle"
                            : "alert-circle"
                        }
                        size={16}
                        color={testResult.delivered ? "#7BD389" : "#E8CC99"}
                      />
                      <Text
                        style={[
                          styles.previewTestResultText,
                          {
                            color: colors.cream,
                            fontFamily: "Inter_500Medium",
                          },
                        ]}
                      >
                        {testResult.delivered
                          ? `Sent to ${testResult.to}. Check your inbox.`
                          : `Couldn't deliver${
                              testResult.reason ? ` · ${testResult.reason}` : ""
                            }. Check your email config and try again.`}
                      </Text>
                    </View>
                  ) : null}
                </View>
              </ScrollView>
            </SafeAreaView>
          </View>
        </Modal>

        {/* ── Draft action chooser (Task #527) ─────────────────── */}
        {/* Opens when the operator taps a saved draft row. Centered
            sheet rather than an OS Alert because Alert.alert is
            inconsistent on web with multiple action buttons, and
            keeping the same Modal pattern as the preview keeps the
            visual language consistent. */}
        <Modal
          visible={chooserDraft !== null}
          transparent
          animationType="fade"
          onRequestClose={closeDraftChooser}
        >
          <Pressable
            onPress={closeDraftChooser}
            accessibilityRole="button"
            accessibilityLabel="Dismiss draft actions"
            style={styles.chooserBackdrop}
          >
            {/* Inner pressable swallows the tap so tapping inside the
                sheet doesn't dismiss it. */}
            <Pressable
              onPress={() => {}}
              style={[
                styles.chooserSheet,
                {
                  backgroundColor: "#0F1428",
                  borderColor: "rgba(212,175,55,0.30)",
                },
              ]}
            >
              <Text
                style={[
                  styles.chooserTitle,
                  { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                ]}
                numberOfLines={2}
              >
                {chooserDraft?.name ?? ""}
              </Text>
              <Text
                style={[
                  styles.chooserHint,
                  {
                    color: colors.creamMuted,
                    fontFamily: "Inter_400Regular",
                  },
                ]}
              >
                Load this draft into the composer, or edit it in place.
              </Text>
              <Pressable
                onPress={handleChooserLoad}
                accessibilityRole="button"
                accessibilityLabel="Load draft into composer"
                style={({ pressed }) => [
                  styles.chooserPrimaryBtn,
                  {
                    backgroundColor: colors.gold,
                    opacity: pressed ? 0.85 : 1,
                  },
                ]}
              >
                <Feather name="upload" size={15} color={colors.deepNavy} />
                <Text
                  style={[
                    styles.chooserPrimaryBtnText,
                    {
                      color: colors.deepNavy,
                      fontFamily: "Inter_600SemiBold",
                    },
                  ]}
                >
                  Load
                </Text>
              </Pressable>
              <Pressable
                onPress={handleChooserEdit}
                accessibilityRole="button"
                accessibilityLabel="Edit draft"
                style={({ pressed }) => [
                  styles.chooserSecondaryBtn,
                  {
                    borderColor: colors.gold,
                    opacity: pressed ? 0.75 : 1,
                  },
                ]}
              >
                <Feather name="edit-2" size={14} color={colors.gold} />
                <Text
                  style={[
                    styles.chooserSecondaryBtnText,
                    { color: colors.gold, fontFamily: "Inter_600SemiBold" },
                  ]}
                >
                  Edit
                </Text>
              </Pressable>
              <Pressable
                onPress={closeDraftChooser}
                accessibilityRole="button"
                accessibilityLabel="Cancel"
                style={({ pressed }) => [
                  styles.chooserCancelBtn,
                  { opacity: pressed ? 0.6 : 1 },
                ]}
              >
                <Text
                  style={[
                    styles.chooserCancelBtnText,
                    {
                      color: colors.creamMuted,
                      fontFamily: "Inter_500Medium",
                    },
                  ]}
                >
                  Cancel
                </Text>
              </Pressable>
            </Pressable>
          </Pressable>
        </Modal>

        {/* ── Edit draft modal (Task #527) ─────────────────────── */}
        <Modal
          visible={editingDraft !== null}
          animationType="slide"
          onRequestClose={closeEditModal}
          presentationStyle="pageSheet"
        >
          <View
            style={[
              styles.previewModalHost,
              { backgroundColor: colors.deepNavy },
            ]}
          >
            <SafeAreaView style={styles.safe} edges={["top", "left", "right"]}>
              <View style={styles.header}>
                <Pressable
                  onPress={closeEditModal}
                  accessibilityRole="button"
                  accessibilityLabel="Close edit draft"
                  hitSlop={12}
                  disabled={savingEdit}
                  style={({ pressed }) => [
                    styles.headerBtn,
                    { opacity: pressed || savingEdit ? 0.5 : 1 },
                  ]}
                >
                  <Feather name="x" size={20} color={colors.cream} />
                </Pressable>
                <View style={styles.headerTitleWrap}>
                  <Text
                    style={[
                      styles.headerTitle,
                      { color: colors.cream, fontFamily: "Inter_600SemiBold" },
                    ]}
                  >
                    Edit draft
                  </Text>
                  <Text
                    style={[
                      styles.headerSubtitle,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_400Regular",
                      },
                    ]}
                    numberOfLines={1}
                  >
                    Rename or update content in place
                  </Text>
                </View>
                <View style={styles.headerBtn} />
              </View>

              <KeyboardAwareScrollViewCompat
                contentContainerStyle={styles.previewScroll}
                keyboardShouldPersistTaps="handled"
              >
                <View
                  style={[
                    styles.card,
                    {
                      backgroundColor: "rgba(255,255,255,0.04)",
                      borderColor: "rgba(212,175,55,0.30)",
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.fieldLabel,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_500Medium",
                      },
                    ]}
                  >
                    Draft name
                  </Text>
                  <TextInput
                    value={editName}
                    onChangeText={setEditName}
                    placeholder="Weekly encouragement"
                    placeholderTextColor={colors.mutedForeground}
                    editable={!savingEdit}
                    maxLength={120}
                    style={[
                      styles.input,
                      {
                        color: colors.cream,
                        backgroundColor: "rgba(255,255,255,0.04)",
                        borderColor: "rgba(212,175,55,0.30)",
                        fontFamily: "Inter_500Medium",
                      },
                    ]}
                  />

                  <Text
                    style={[
                      styles.fieldLabel,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_500Medium",
                      },
                    ]}
                  >
                    Type
                  </Text>
                  <View style={styles.chipRow}>
                    {CAMPAIGN_TYPES.map((opt) => {
                      const selected = opt.value === editType;
                      return (
                        <Pressable
                          key={opt.value}
                          onPress={() => {
                            if (savingEdit) return;
                            setEditType(opt.value);
                            if (opt.value === "marketing") {
                              setEditCtaLabel("");
                              setEditCtaUrl("");
                            }
                            Haptics.selectionAsync().catch(() => {});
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
                            {opt.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>

                  <Text
                    style={[
                      styles.fieldLabel,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_500Medium",
                      },
                    ]}
                  >
                    Subject
                  </Text>
                  <TextInput
                    value={editSubject}
                    onChangeText={setEditSubject}
                    placeholder={
                      editIsProduct
                        ? "Romans 12:2: what's new"
                        : "A note from Romans 12:2"
                    }
                    placeholderTextColor={colors.mutedForeground}
                    editable={!savingEdit}
                    maxLength={SUBJECT_MAX}
                    style={[
                      styles.input,
                      {
                        color: colors.cream,
                        backgroundColor: "rgba(255,255,255,0.04)",
                        borderColor: "rgba(212,175,55,0.30)",
                        fontFamily: "Inter_500Medium",
                      },
                    ]}
                  />

                  <Text
                    style={[
                      styles.fieldLabel,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_500Medium",
                      },
                    ]}
                  >
                    Headline
                  </Text>
                  <TextInput
                    value={editHeadline}
                    onChangeText={setEditHeadline}
                    placeholder={editIsProduct ? "What's new" : "Thinking of you"}
                    placeholderTextColor={colors.mutedForeground}
                    editable={!savingEdit}
                    maxLength={HEADLINE_MAX}
                    style={[
                      styles.input,
                      {
                        color: colors.cream,
                        backgroundColor: "rgba(255,255,255,0.04)",
                        borderColor: "rgba(212,175,55,0.30)",
                        fontFamily: "Inter_500Medium",
                      },
                    ]}
                  />

                  <Text
                    style={[
                      styles.fieldLabel,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_500Medium",
                      },
                    ]}
                  >
                    Body
                  </Text>
                  <TextInput
                    value={editBody}
                    onChangeText={setEditBody}
                    placeholder="Write the email body. Blank lines become paragraphs."
                    placeholderTextColor={colors.mutedForeground}
                    editable={!savingEdit}
                    multiline
                    maxLength={BODY_MAX}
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
                  />
                  <Text
                    style={[
                      styles.charCount,
                      {
                        color: colors.creamMuted,
                        fontFamily: "Inter_400Regular",
                      },
                    ]}
                  >
                    {editBody.trim().length} / {BODY_MAX}
                  </Text>

                  {editIsProduct ? (
                    <>
                      <Text
                        style={[
                          styles.subEyebrow,
                          {
                            color: colors.gold,
                            fontFamily: "Inter_600SemiBold",
                          },
                        ]}
                      >
                        CALL TO ACTION (OPTIONAL)
                      </Text>
                      <Text
                        style={[
                          styles.fieldLabel,
                          {
                            color: colors.creamMuted,
                            fontFamily: "Inter_500Medium",
                          },
                        ]}
                      >
                        Button label
                      </Text>
                      <TextInput
                        value={editCtaLabel}
                        onChangeText={setEditCtaLabel}
                        placeholder="Open the app"
                        placeholderTextColor={colors.mutedForeground}
                        editable={!savingEdit}
                        maxLength={CTA_LABEL_MAX}
                        style={[
                          styles.input,
                          {
                            color: colors.cream,
                            backgroundColor: "rgba(255,255,255,0.04)",
                            borderColor: "rgba(212,175,55,0.30)",
                            fontFamily: "Inter_500Medium",
                          },
                        ]}
                      />
                      <Text
                        style={[
                          styles.fieldLabel,
                          {
                            color: colors.creamMuted,
                            fontFamily: "Inter_500Medium",
                          },
                        ]}
                      >
                        Button URL
                      </Text>
                      <TextInput
                        value={editCtaUrl}
                        onChangeText={setEditCtaUrl}
                        placeholder="https://example.com"
                        placeholderTextColor={colors.mutedForeground}
                        editable={!savingEdit}
                        autoCapitalize="none"
                        autoCorrect={false}
                        keyboardType="url"
                        style={[
                          styles.input,
                          {
                            color: colors.cream,
                            backgroundColor: "rgba(255,255,255,0.04)",
                            borderColor: "rgba(212,175,55,0.30)",
                            fontFamily: "Inter_500Medium",
                          },
                        ]}
                      />
                    </>
                  ) : null}

                  {editValidationError ? (
                    <Text
                      style={[
                        styles.errorText,
                        {
                          color: colors.destructive,
                          fontFamily: "Inter_500Medium",
                        },
                      ]}
                    >
                      {editValidationError}
                    </Text>
                  ) : null}

                  {editError ? (
                    <Text
                      style={[
                        styles.errorText,
                        {
                          color: colors.destructive,
                          fontFamily: "Inter_500Medium",
                        },
                      ]}
                    >
                      {editError}
                    </Text>
                  ) : null}

                  <Pressable
                    onPress={() => void performEditSave()}
                    disabled={savingEdit || Boolean(editValidationError)}
                    accessibilityRole="button"
                    accessibilityLabel="Save draft changes"
                    style={({ pressed }) => [
                      styles.cta,
                      {
                        backgroundColor:
                          savingEdit || editValidationError
                            ? "rgba(212,175,55,0.25)"
                            : colors.gold,
                        opacity:
                          pressed && !savingEdit && !editValidationError
                            ? 0.85
                            : 1,
                      },
                    ]}
                  >
                    {savingEdit ? (
                      <ActivityIndicator
                        size="small"
                        color={colors.deepNavy}
                      />
                    ) : (
                      <Feather
                        name="check"
                        size={15}
                        color={colors.deepNavy}
                      />
                    )}
                    <Text
                      style={[
                        styles.ctaText,
                        {
                          color: colors.deepNavy,
                          fontFamily: "Inter_600SemiBold",
                        },
                      ]}
                    >
                      {savingEdit ? "Saving…" : "Save changes"}
                    </Text>
                  </Pressable>
                </View>
              </KeyboardAwareScrollViewCompat>
            </SafeAreaView>
          </View>
        </Modal>
      </SafeAreaView>
    </View>
  );
}

// ─── Result stat sub-component ───────────────────────────────────────────
// Tiny presentational helper used by the post-send summary panel. Lives
// in this file because it has no other consumers.

function ResultStat({
  label,
  value,
  colors,
  accent,
}: {
  label: string;
  value: number;
  colors: ReturnType<typeof useColors>;
  accent?: string;
}) {
  return (
    <View style={styles.resultStat}>
      <Text
        style={[
          styles.resultStatValue,
          {
            color: accent ?? colors.cream,
            fontFamily: "Inter_600SemiBold",
          },
        ]}
      >
        {value}
      </Text>
      <Text
        style={[
          styles.resultStatLabel,
          { color: colors.creamMuted, fontFamily: "Inter_500Medium" },
        ]}
      >
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  host: { flex: 1 },
  safe: { flex: 1 },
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
  headerTitleWrap: { flex: 1, alignItems: "center", gap: 2 },
  headerTitle: { fontSize: 17, letterSpacing: 0.2 },
  headerSubtitle: { fontSize: 11, letterSpacing: 0.2 },
  scroll: {
    paddingHorizontal: 16,
    paddingBottom: 48,
    paddingTop: 4,
    gap: 16,
  },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
    gap: 8,
  },
  eyebrow: {
    fontSize: 11,
    letterSpacing: 1.6,
    textTransform: "uppercase",
  },
  subEyebrow: {
    fontSize: 10,
    letterSpacing: 1.4,
    textTransform: "uppercase",
    marginTop: 14,
    marginBottom: 2,
    opacity: 0.85,
  },
  cardBody: { fontSize: 13, lineHeight: 19 },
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
    minHeight: 140,
    textAlignVertical: "top",
  },
  charCount: {
    fontSize: 11,
    marginTop: 2,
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
  audienceRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
    marginTop: 10,
  },
  audienceText: { fontSize: 13, lineHeight: 18 },
  toggleRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 10,
    gap: 12,
    marginTop: 8,
  },
  toggleLabel: { fontSize: 14 },
  toggleHint: { fontSize: 12, marginTop: 2, lineHeight: 17 },
  errorText: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: 6,
  },
  cta: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 14,
    borderRadius: 14,
    marginTop: 12,
  },
  ctaText: { fontSize: 15, letterSpacing: 0.2 },
  resultBlock: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
    gap: 10,
    marginTop: 12,
  },
  resultHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  resultTitle: { fontSize: 14, letterSpacing: 0.2 },
  resultStats: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
  },
  resultStat: {
    minWidth: 70,
    alignItems: "flex-start",
    gap: 2,
  },
  resultStatValue: { fontSize: 18, lineHeight: 22 },
  resultStatLabel: {
    fontSize: 10,
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  recentHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
  },
  loadingWrap: {
    paddingVertical: 28,
    alignItems: "center",
  },
  emptyText: {
    fontSize: 13,
    lineHeight: 18,
    paddingVertical: 8,
  },
  logRow: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 12,
    gap: 4,
  },
  logRowTopLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  logStatusText: {
    fontSize: 11,
    letterSpacing: 0.4,
    textTransform: "uppercase",
  },
  logKindBadge: {
    fontSize: 10,
    letterSpacing: 0.4,
    textTransform: "uppercase",
    marginLeft: "auto",
  },
  logEmail: { fontSize: 13, lineHeight: 18 },
  logSubject: { fontSize: 12, lineHeight: 17 },
  logTimestamp: { fontSize: 11, letterSpacing: 0.2, marginTop: 2 },
  logFooterRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginTop: 2,
  },
  logReuseHint: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  logReuseHintText: {
    fontSize: 10,
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },

  // ─── Preview button + modal ───────────────────────────────────────
  previewBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
    borderRadius: 14,
    borderWidth: 1,
    marginTop: 10,
  },
  previewBtnText: { fontSize: 14, letterSpacing: 0.2 },

  previewModalHost: { flex: 1 },
  previewScroll: {
    paddingHorizontal: 16,
    paddingBottom: 48,
    paddingTop: 4,
    gap: 16,
  },
  previewMeta: {
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 6,
  },
  previewMetaRow: { flexDirection: "row", gap: 12, alignItems: "flex-start" },
  previewMetaLabel: {
    fontSize: 11,
    letterSpacing: 0.6,
    textTransform: "uppercase",
    width: 56,
    paddingTop: 2,
  },
  previewMetaValue: { fontSize: 13, lineHeight: 18, flex: 1 },
  previewMetaSubject: { fontSize: 14, lineHeight: 20, flex: 1 },

  previewEmailCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 24,
    gap: 16,
  },
  previewEyebrow: {
    fontSize: 12,
    letterSpacing: 2,
    textTransform: "uppercase",
  },
  previewHeadline: { fontSize: 22, lineHeight: 30 },
  previewParagraph: { fontSize: 15, lineHeight: 22 },
  previewCtaWrap: { alignItems: "center", gap: 6, marginTop: 4 },
  previewCtaBtn: {
    paddingVertical: 14,
    paddingHorizontal: 28,
    borderRadius: 12,
  },
  previewCtaText: { fontSize: 15, letterSpacing: 0.2 },
  previewCtaUrl: { fontSize: 11, letterSpacing: 0.2 },
  previewFooter: {
    paddingTop: 16,
    borderTopWidth: 1,
  },
  previewFooterText: { fontSize: 12, lineHeight: 18 },

  previewSendBlock: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
    gap: 8,
  },
  previewSendTitle: { fontSize: 14, letterSpacing: 0.2 },
  previewSendHint: { fontSize: 13, lineHeight: 19 },
  previewTestResult: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    marginTop: 8,
  },
  previewTestResultText: { fontSize: 13, lineHeight: 18, flex: 1 },

  // Saved-drafts card additions (Task #524).
  secondaryCta: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
    borderRadius: 12,
    marginTop: 10,
    borderWidth: 1,
    backgroundColor: "rgba(212,175,55,0.08)",
  },
  secondaryCtaText: { fontSize: 14, letterSpacing: 0.2 },
  draftRow: {
    flexDirection: "row",
    alignItems: "stretch",
    borderRadius: 12,
    borderWidth: 1,
    overflow: "hidden",
  },
  draftRowMain: {
    flex: 1,
    padding: 12,
    gap: 2,
  },
  draftName: { fontSize: 14, lineHeight: 19 },
  draftMeta: { fontSize: 11, lineHeight: 15, marginTop: 2 },
  draftSubject: { fontSize: 12, lineHeight: 17, marginTop: 4 },
  draftDelete: {
    paddingHorizontal: 14,
    alignItems: "center",
    justifyContent: "center",
    borderLeftWidth: 1,
    borderLeftColor: "rgba(212,175,55,0.18)",
  },

  // Draft action chooser (Task #527).
  chooserBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.55)",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
  },
  chooserSheet: {
    width: "100%",
    maxWidth: 360,
    borderRadius: 16,
    borderWidth: 1,
    padding: 20,
    gap: 10,
  },
  chooserTitle: { fontSize: 16, lineHeight: 22 },
  chooserHint: { fontSize: 13, lineHeight: 18, marginBottom: 4 },
  chooserPrimaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
    borderRadius: 12,
  },
  chooserPrimaryBtnText: { fontSize: 14, letterSpacing: 0.2 },
  chooserSecondaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1,
    backgroundColor: "rgba(212,175,55,0.08)",
  },
  chooserSecondaryBtnText: { fontSize: 14, letterSpacing: 0.2 },
  chooserCancelBtn: {
    paddingVertical: 10,
    alignItems: "center",
  },
  chooserCancelBtnText: { fontSize: 13, letterSpacing: 0.2 },
});
