/**
 * Owner-only marketing & product-update email campaign routes (Task #515).
 * ─────────────────────────────────────────────────────────────────────
 * Three endpoints, all gated on `isOwnerEmail` like the other admin
 * routes:
 *
 *   GET  /admin/marketing-emails/recipients?type=marketing|product
 *     Preview the list of users who would receive a campaign of the
 *     given type. Returns email + when they opted in. Useful for the
 *     operator to sanity-check the audience size before sending.
 *
 *   POST /admin/marketing-emails/send
 *     Send a campaign to every opted-in user. Body:
 *       { type: "marketing" | "product",
 *         subject, headline, body,
 *         ctaLabel?, ctaUrl?,        // product only
 *         dryRun?: boolean }
 *     With `dryRun: true` we walk the audience, render the email per
 *     user, and write `skipped` rows to `email_send_log` (reason
 *     `dry_run`) — but do NOT hand anything to Resend. Without
 *     `dryRun` (the default) we send for real and log the result.
 *
 *   GET  /admin/marketing-emails/log?limit=50
 *     The most recent send-log rows in reverse-chronological order
 *     so the operator can audit what went out and what was rejected.
 *
 *   POST /admin/marketing-emails/send-test
 *     Render the campaign with the same template builders used by the
 *     real send and deliver it to the owner's own email address only
 *     (the email on `req.user`, regardless of consent flags). Useful
 *     to eyeball what the message will actually look like in an inbox
 *     before committing to a real broadcast. We deliberately do NOT
 *     write to `email_send_log` here — preview-to-self is an operator
 *     workflow, not a campaign delivery, and polluting the audit trail
 *     would make "what did we send to subscribers?" harder to answer.
 *
 * Why owner-only and not a scheduled job? The encouragement / product
 * notes in this app are hand-crafted; a cron-fired auto-blast would
 * almost certainly say something untrue or off-brand. The owner
 * triggers each send by hand from Owner Tools, the route does the
 * audience selection + per-user logging.
 */

import { Router } from "express";
import {
  db,
  emailSendLogTable,
  marketingEmailDraftsTable,
  usersTable,
  type EmailSendLog,
  type MarketingEmailDraft,
  type User,
} from "@workspace/db";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";

import { requireAuth } from "../middlewares/requireAuth";
import { isOwnerEmail } from "../lib/access";
import { sendEmail } from "../lib/email";
import {
  EMAIL_KIND,
  buildMarketingEncouragementEmail,
  buildProductUpdateEmail,
  type BuiltEmail,
  type EmailKind,
} from "../lib/marketingEmails";

const router = Router();

function ensureOwner(user: User | undefined): user is User {
  return Boolean(user && isOwnerEmail(user.email));
}

// ─── Schemas ──────────────────────────────────────────────────────────────

const recipientsQuerySchema = z.object({
  type: z.enum(["marketing", "product"]),
});

/**
 * Composer fields shared by `/send` and `/send-test`. Kept in one
 * schema so a change to validation (max lengths, CTA gating, etc.)
 * applies to both routes automatically.
 */
const composerFieldsSchema = z
  .object({
    type: z.enum(["marketing", "product"]),
    subject: z.string().trim().min(1, "Subject is required").max(200),
    headline: z.string().trim().min(1, "Headline is required").max(200),
    body: z.string().trim().min(1, "Body is required").max(10_000),
    ctaLabel: z.string().trim().min(1).max(60).optional(),
    ctaUrl: z.string().trim().url("ctaUrl must be a URL").optional(),
  })
  .refine(
    (v) =>
      // ctaLabel only meaningful with a ctaUrl, and ctaUrl is only
      // wired into the product template — reject silently-confusing
      // combinations up front.
      !(v.type === "marketing" && (v.ctaUrl || v.ctaLabel)),
    {
      message:
        "marketing emails do not support a CTA — drop ctaUrl / ctaLabel",
      path: ["ctaUrl"],
    },
  );

const sendBodySchema = z
  .object({
    type: z.enum(["marketing", "product"]),
    subject: z.string().trim().min(1, "Subject is required").max(200),
    headline: z.string().trim().min(1, "Headline is required").max(200),
    body: z.string().trim().min(1, "Body is required").max(10_000),
    ctaLabel: z.string().trim().min(1).max(60).optional(),
    ctaUrl: z.string().trim().url("ctaUrl must be a URL").optional(),
    dryRun: z.boolean().optional().default(false),
  })
  .refine(
    (v) => !(v.type === "marketing" && (v.ctaUrl || v.ctaLabel)),
    {
      message:
        "marketing emails do not support a CTA — drop ctaUrl / ctaLabel",
      path: ["ctaUrl"],
    },
  );

const logQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

// Saved-draft endpoints — see `marketing_email_drafts` table for the
// audit-log rationale. Validation is lenient (subject / headline /
// body trimmed-min(1) only) because a draft is by definition a
// half-finished campaign; the strict server-side checks live on
// /send, not here.
const draftBodySchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(120),
  type: z.enum(["marketing", "product"]),
  subject: z.string().max(200).default(""),
  headline: z.string().max(200).default(""),
  body: z.string().max(10_000).default(""),
  ctaLabel: z.string().max(60).optional().nullable(),
  ctaUrl: z.string().max(2_000).optional().nullable(),
});

const draftIdParamSchema = z.object({
  id: z.string().uuid("Invalid draft id"),
});

// ─── Audience selection ───────────────────────────────────────────────────

/**
 * Every user who has the matching consent column set to `true`. The
 * matching `*UpdatedAt` column is always populated by the PATCH
 * preferences route at the same moment the boolean flips, so we can
 * pull both in one pass and snapshot the consent moment into the
 * send-log row without a follow-up query.
 *
 * The defensive `ts ?` filter below catches any historical row where
 * the boolean was set without a timestamp (shouldn't happen via the
 * PATCH route, but cheap insurance).
 */
async function loadAudience(type: "marketing" | "product"): Promise<
  Array<{ user: User; consentChangedAt: Date }>
> {
  const consentCol =
    type === "marketing"
      ? usersTable.marketingEmailConsent
      : usersTable.productEmailConsent;

  const rows = await db
    .select()
    .from(usersTable)
    .where(eq(consentCol, true));

  return rows
    .map((u) => {
      const ts =
        type === "marketing"
          ? u.marketingEmailConsentUpdatedAt
          : u.productEmailConsentUpdatedAt;
      return ts ? { user: u, consentChangedAt: ts } : null;
    })
    .filter((row): row is { user: User; consentChangedAt: Date } =>
      row !== null,
    );
}

/**
 * Single rendering entry point shared by `/send` (one render per
 * audience member) and `/send-test` (one render scoped to the owner).
 * Keeps the type → template-builder mapping in one place so a future
 * additional campaign type only has to be wired in here.
 */
function renderCampaign(opts: {
  type: "marketing" | "product";
  subject: string;
  headline: string;
  body: string;
  ctaLabel?: string;
  ctaUrl?: string;
}): BuiltEmail {
  if (opts.type === "marketing") {
    return buildMarketingEncouragementEmail({
      subject: opts.subject,
      headline: opts.headline,
      body: opts.body,
    });
  }
  return buildProductUpdateEmail({
    subject: opts.subject,
    headline: opts.headline,
    body: opts.body,
    ctaLabel: opts.ctaLabel,
    ctaUrl: opts.ctaUrl,
  });
}

// ─── Routes ───────────────────────────────────────────────────────────────

router.get("/recipients", requireAuth, async (req, res) => {
  if (!ensureOwner(req.user)) {
    res.status(403).json({ error: "forbidden", message: "Owner only" });
    return;
  }
  const parsed = recipientsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation_failed",
      message:
        parsed.error.issues[0]?.message ?? "Invalid recipients query",
    });
    return;
  }
  try {
    const audience = await loadAudience(parsed.data.type);
    res.json({
      type: parsed.data.type,
      total: audience.length,
      recipients: audience.map(({ user, consentChangedAt }) => ({
        userId: user.id,
        email: user.email,
        consentChangedAt: consentChangedAt.toISOString(),
      })),
    });
  } catch (err) {
    req.log.error({ err }, "marketing recipients error");
    res.status(500).json({
      error: "internal_error",
      message: "Could not load recipients",
    });
  }
});

router.post("/send", requireAuth, async (req, res) => {
  if (!ensureOwner(req.user)) {
    res.status(403).json({ error: "forbidden", message: "Owner only" });
    return;
  }
  const parsed = sendBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation_failed",
      message: parsed.error.issues[0]?.message ?? "Invalid send payload",
    });
    return;
  }
  const { type, subject, headline, body, ctaLabel, ctaUrl, dryRun } =
    parsed.data;

  try {
    const audience = await loadAudience(type);

    const kind: EmailKind =
      type === "marketing"
        ? EMAIL_KIND.marketingEncouragement
        : EMAIL_KIND.productUpdate;

    let delivered = 0;
    let skipped = 0;
    let failed = 0;

    for (const { user, consentChangedAt } of audience) {
      const built: BuiltEmail = renderCampaign({
        type,
        subject,
        headline,
        body,
        ctaLabel,
        ctaUrl,
      });

      let status: "delivered" | "skipped" | "failed" = "skipped";
      let reason: string | null = null;

      if (dryRun) {
        status = "skipped";
        reason = "dry_run";
        skipped += 1;
      } else {
        const result = await sendEmail(req.log, {
          to: user.email,
          subject: built.subject,
          html: built.html,
          text: built.text,
        });
        if (result.delivered) {
          status = "delivered";
          delivered += 1;
        } else if (result.reason === "not_configured") {
          status = "skipped";
          reason = result.reason ?? null;
          skipped += 1;
        } else {
          status = "failed";
          reason = result.reason ?? "unknown";
          failed += 1;
        }
      }

      // One row per (user, send attempt). Always insert — even on
      // `failed` / `skipped` — so the audit trail captures intent,
      // not just successful deliveries.
      //
      // Snapshotting the full composer payload (headline / body / CTA)
      // in addition to the rendered subject lets the admin UI offer
      // "tap a recent send to repopulate the composer" without having
      // to keep a separate campaign table — see Task #524.
      await db.insert(emailSendLogTable).values({
        userId: user.id,
        email: user.email,
        kind,
        subject: built.subject,
        headline,
        body,
        ctaLabel: type === "product" && ctaLabel ? ctaLabel : null,
        ctaUrl: type === "product" && ctaUrl ? ctaUrl : null,
        status,
        reason,
        consentChangedAt,
      });
    }

    req.log.info(
      { type, dryRun, delivered, skipped, failed, total: audience.length },
      "[marketing] campaign send complete",
    );

    res.json({
      type,
      dryRun,
      total: audience.length,
      delivered,
      skipped,
      failed,
    });
  } catch (err) {
    req.log.error({ err }, "marketing send error");
    res.status(500).json({
      error: "internal_error",
      message: "Could not send the campaign",
    });
  }
});

/**
 * Operator-only "send a copy to me" preview. Uses the exact same
 * template builder + Resend hop the real campaign would use, but
 * delivers to the owner's own email instead of walking the consent
 * audience. We do NOT touch `email_send_log` here — that table is
 * the audit trail of what subscribers received, and a preview-to-
 * self is operator workflow, not a campaign delivery.
 */
router.post("/send-test", requireAuth, async (req, res) => {
  if (!ensureOwner(req.user)) {
    res.status(403).json({ error: "forbidden", message: "Owner only" });
    return;
  }
  const parsed = composerFieldsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation_failed",
      message:
        parsed.error.issues[0]?.message ?? "Invalid send-test payload",
    });
    return;
  }
  const { type, subject, headline, body, ctaLabel, ctaUrl } = parsed.data;
  const to = req.user.email;

  try {
    const built = renderCampaign({
      type,
      subject,
      headline,
      body,
      ctaLabel,
      ctaUrl,
    });
    const result = await sendEmail(req.log, {
      to,
      subject: built.subject,
      html: built.html,
      text: built.text,
    });
    req.log.info(
      { type, to, delivered: result.delivered, reason: result.reason },
      "[marketing] preview send-test complete",
    );
    res.json({
      to,
      subject: built.subject,
      delivered: result.delivered,
      reason: result.reason ?? null,
    });
  } catch (err) {
    req.log.error({ err }, "marketing send-test error");
    res.status(500).json({
      error: "internal_error",
      message: "Could not send the preview email",
    });
  }
});

router.get("/log", requireAuth, async (req, res) => {
  if (!ensureOwner(req.user)) {
    res.status(403).json({ error: "forbidden", message: "Owner only" });
    return;
  }
  const parsed = logQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation_failed",
      message: parsed.error.issues[0]?.message ?? "Invalid log query",
    });
    return;
  }
  try {
    const rows = await db
      .select()
      .from(emailSendLogTable)
      .orderBy(desc(emailSendLogTable.sentAt))
      .limit(parsed.data.limit);
    res.json({
      total: rows.length,
      entries: rows.map((r: EmailSendLog) => ({
        id: r.id,
        userId: r.userId,
        email: r.email,
        kind: r.kind,
        subject: r.subject,
        headline: r.headline,
        body: r.body,
        ctaLabel: r.ctaLabel,
        ctaUrl: r.ctaUrl,
        status: r.status,
        reason: r.reason,
        consentChangedAt: r.consentChangedAt
          ? r.consentChangedAt.toISOString()
          : null,
        sentAt: r.sentAt.toISOString(),
      })),
    });
  } catch (err) {
    req.log.error({ err }, "marketing log error");
    res.status(500).json({
      error: "internal_error",
      message: "Could not load the send log",
    });
  }
});

// ─── Drafts (Task #524) ──────────────────────────────────────────────────
// Owner-scoped saved composer state. Drafts are filtered to the
// requesting owner's `userId` so an account swap doesn't expose
// previous drafts. Rows whose `created_by_user_id` is null (the user
// was deleted) are intentionally hidden — the row stays for auditing
// but is no longer surfaced.

function serializeDraft(d: MarketingEmailDraft) {
  return {
    id: d.id,
    name: d.name,
    type: d.type,
    subject: d.subject,
    headline: d.headline,
    body: d.body,
    ctaLabel: d.ctaLabel,
    ctaUrl: d.ctaUrl,
    createdAt: d.createdAt.toISOString(),
    updatedAt: d.updatedAt.toISOString(),
  };
}

router.get("/drafts", requireAuth, async (req, res) => {
  if (!ensureOwner(req.user)) {
    res.status(403).json({ error: "forbidden", message: "Owner only" });
    return;
  }
  try {
    const rows = await db
      .select()
      .from(marketingEmailDraftsTable)
      .where(eq(marketingEmailDraftsTable.createdByUserId, req.user.id))
      .orderBy(desc(marketingEmailDraftsTable.updatedAt));
    res.json({
      total: rows.length,
      drafts: rows.map(serializeDraft),
    });
  } catch (err) {
    req.log.error({ err }, "marketing drafts list error");
    res.status(500).json({
      error: "internal_error",
      message: "Could not load saved drafts",
    });
  }
});

router.post("/drafts", requireAuth, async (req, res) => {
  if (!ensureOwner(req.user)) {
    res.status(403).json({ error: "forbidden", message: "Owner only" });
    return;
  }
  const parsed = draftBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation_failed",
      message: parsed.error.issues[0]?.message ?? "Invalid draft payload",
    });
    return;
  }
  const { name, type, subject, headline, body, ctaLabel, ctaUrl } =
    parsed.data;
  try {
    const [row] = await db
      .insert(marketingEmailDraftsTable)
      .values({
        name: name.trim(),
        type,
        subject,
        headline,
        body,
        ctaLabel: ctaLabel?.trim() || null,
        ctaUrl: ctaUrl?.trim() || null,
        createdByUserId: req.user.id,
      })
      .returning();
    if (!row) {
      res.status(500).json({
        error: "internal_error",
        message: "Could not save draft",
      });
      return;
    }
    res.status(201).json({ draft: serializeDraft(row) });
  } catch (err) {
    req.log.error({ err }, "marketing draft create error");
    res.status(500).json({
      error: "internal_error",
      message: "Could not save draft",
    });
  }
});

router.put("/drafts/:id", requireAuth, async (req, res) => {
  if (!ensureOwner(req.user)) {
    res.status(403).json({ error: "forbidden", message: "Owner only" });
    return;
  }
  const params = draftIdParamSchema.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({
      error: "validation_failed",
      message: params.error.issues[0]?.message ?? "Invalid draft id",
    });
    return;
  }
  const parsed = draftBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation_failed",
      message: parsed.error.issues[0]?.message ?? "Invalid draft payload",
    });
    return;
  }
  const { name, type, subject, headline, body, ctaLabel, ctaUrl } =
    parsed.data;
  try {
    // Scope the update to the requesting owner so a future
    // multi-owner setup can't accidentally cross-edit. Drizzle's
    // `$onUpdate` callback on `updatedAt` bumps the timestamp for us
    // — that's what powers "updated drafts move to the top of the
    // list" on the client.
    const [row] = await db
      .update(marketingEmailDraftsTable)
      .set({
        name: name.trim(),
        type,
        subject,
        headline,
        body,
        ctaLabel: ctaLabel?.trim() || null,
        ctaUrl: ctaUrl?.trim() || null,
      })
      .where(
        and(
          eq(marketingEmailDraftsTable.id, params.data.id),
          eq(marketingEmailDraftsTable.createdByUserId, req.user.id),
        ),
      )
      .returning();
    if (!row) {
      res.status(404).json({
        error: "not_found",
        message: "Draft not found",
      });
      return;
    }
    res.json({ draft: serializeDraft(row) });
  } catch (err) {
    req.log.error({ err }, "marketing draft update error");
    res.status(500).json({
      error: "internal_error",
      message: "Could not update draft",
    });
  }
});

router.delete("/drafts/:id", requireAuth, async (req, res) => {
  if (!ensureOwner(req.user)) {
    res.status(403).json({ error: "forbidden", message: "Owner only" });
    return;
  }
  const parsed = draftIdParamSchema.safeParse(req.params);
  if (!parsed.success) {
    res.status(400).json({
      error: "validation_failed",
      message: parsed.error.issues[0]?.message ?? "Invalid draft id",
    });
    return;
  }
  try {
    const deleted = await db
      .delete(marketingEmailDraftsTable)
      .where(
        and(
          eq(marketingEmailDraftsTable.id, parsed.data.id),
          // Scope the delete to the requesting owner so a future
          // multi-owner setup can't accidentally cross-delete.
          eq(marketingEmailDraftsTable.createdByUserId, req.user.id),
        ),
      )
      .returning({ id: marketingEmailDraftsTable.id });
    if (deleted.length === 0) {
      res.status(404).json({
        error: "not_found",
        message: "Draft not found",
      });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ err }, "marketing draft delete error");
    res.status(500).json({
      error: "internal_error",
      message: "Could not delete draft",
    });
  }
});

export default router;
