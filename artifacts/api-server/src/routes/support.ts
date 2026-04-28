/**
 * Support intake + owner inbox (Task #409).
 * ──────────────────────────────────────────
 *
 * Replaces the old "open the user's mail app" flow with a real
 * server-side inbox. Two routes live here:
 *
 *   ▸ POST /api/support
 *     Public (no auth required). Accepts the in-app contact form,
 *     stores one row in `support_requests`, and returns 200. Any
 *     bearer token on the request is best-effort resolved to a user
 *     so the row can be matched back to an account, but a missing /
 *     invalid token never fails the submission — signed-out users
 *     can still file a request.
 *
 *   ▸ GET /api/admin/support
 *     Owner-only (gated on `isOwnerEmail` exactly like the other
 *     admin routes). Returns recent submissions newest-first so the
 *     owner can read them and reach out via the user's reply email.
 *
 * Rate-limited per IP (hourly + daily) so a bot can't flood the
 * inbox or use the field as a relay to harass the owner. Limits live
 * in `lib/abuseLimits.ts` next to every other ceiling.
 */

import { Router } from "express";
import {
  db,
  supportRequestsTable,
  type SupportRequest,
  type User,
} from "@workspace/db";
import { desc } from "drizzle-orm";
import { z } from "zod";

import { OWNER_EMAIL, isOwnerEmail } from "../lib/access";
import {
  RATE_LIMIT_SUPPORT_PER_IP_DAY,
  RATE_LIMIT_SUPPORT_PER_IP_HOUR,
} from "../lib/abuseLimits";
import { sendEmail } from "../lib/email";
import { extractBearerToken, loadUserFromToken, requireAuth } from "../middlewares/requireAuth";
import { ipRateLimiter } from "../middlewares/rateLimiter";

const router = Router();

// ─── Public submission ─────────────────────────────────────────────────────

const submitSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Please tell us your name")
    .max(120, "Name is too long"),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .min(3, "Please leave us an email to reply to")
    .max(254, "Email is too long")
    .email("Enter a valid email"),
  message: z
    .string()
    .trim()
    .min(1, "Please type a message")
    // Generous ceiling — the form's character counter caps at the same
    // value so the user knows when they're approaching the limit. Set
    // well above any plausible support email but tight enough to keep
    // a single row to a reasonable size.
    .max(4_000, "Message is too long"),
  appVersion: z.string().trim().max(40).optional(),
  platform: z.string().trim().max(40).optional(),
});

interface PublicSupportAck {
  ok: true;
  id: string;
}

// ─── Owner notification email ──────────────────────────────────────────────
//
// Fired off after a successful insert so the owner can reply quickly
// without polling the in-app inbox. Failures are intentionally
// swallowed (and logged): the user has already had their submission
// saved, and the owner can still find it in the inbox UI even if the
// email delivery hiccuped.

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

interface OwnerNotificationInput {
  name: string;
  replyEmail: string;
  message: string;
  appVersion: string;
  platform: string;
  userId: string | null;
}

function buildOwnerNotificationEmail(input: OwnerNotificationInput): {
  subject: string;
  text: string;
  html: string;
} {
  const subject = `New Romans 12:2 support message from ${input.name}`;
  const metaLines: string[] = [];
  if (input.platform) metaLines.push(`Platform: ${input.platform}`);
  if (input.appVersion) metaLines.push(`App version: ${input.appVersion}`);
  metaLines.push(`Account: ${input.userId ? input.userId : "(not signed in)"}`);

  const text = [
    `New support message from ${input.name} <${input.replyEmail}>:`,
    ``,
    input.message,
    ``,
    `—`,
    ...metaLines,
    ``,
    `Reply directly to ${input.replyEmail} to get back to them.`,
  ].join("\n");

  const messageHtml = escapeHtml(input.message).replace(/\n/g, "<br/>");
  const metaHtml = metaLines
    .map((line) => `<div>${escapeHtml(line)}</div>`)
    .join("");

  const html = `<!doctype html>
<html lang="en">
<body style="margin:0;padding:0;background:#0A0E1A;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#F5EFE0;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0A0E1A;padding:40px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#0F1428;border:1px solid rgba(212,175,55,0.18);border-radius:16px;padding:32px;">
          <tr>
            <td style="font-size:13px;letter-spacing:2px;color:#D4AF37;text-transform:uppercase;font-weight:600;padding-bottom:8px;">
              Romans 12:2 — Support Inbox
            </td>
          </tr>
          <tr>
            <td style="font-size:20px;line-height:28px;color:#F5EFE0;font-weight:600;padding-bottom:16px;">
              New message from ${escapeHtml(input.name)}
            </td>
          </tr>
          <tr>
            <td style="font-size:14px;line-height:20px;color:rgba(245,239,224,0.78);padding-bottom:20px;">
              Reply to: <a href="mailto:${escapeHtml(input.replyEmail)}" style="color:#D4AF37;text-decoration:none;">${escapeHtml(input.replyEmail)}</a>
            </td>
          </tr>
          <tr>
            <td style="font-size:15px;line-height:22px;color:#F5EFE0;background:rgba(212,175,55,0.06);border:1px solid rgba(212,175,55,0.12);border-radius:12px;padding:16px;white-space:pre-wrap;">
              ${messageHtml}
            </td>
          </tr>
          <tr>
            <td style="font-size:12px;line-height:18px;color:rgba(245,239,224,0.5);padding-top:20px;">
              ${metaHtml}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return { subject, text, html };
}

router.post(
  "/support",
  ipRateLimiter(RATE_LIMIT_SUPPORT_PER_IP_HOUR, "support-hourly"),
  ipRateLimiter(RATE_LIMIT_SUPPORT_PER_IP_DAY, "support-daily"),
  async (req, res) => {
    const parsed = submitSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: "validation_failed",
        message:
          parsed.error.issues[0]?.message ?? "Please check the form and try again",
      });
      return;
    }

    // Best-effort attach the signed-in user. If the bearer is missing or
    // invalid we silently treat the request as anonymous — the user
    // doesn't need an account to reach support.
    let resolvedUser: User | null = null;
    const token = extractBearerToken(req);
    if (token) {
      try {
        resolvedUser = await loadUserFromToken(token);
      } catch (err) {
        req.log.warn(
          { err },
          "[support] could not resolve bearer token; treating submission as anonymous",
        );
      }
    }

    try {
      const [row] = await db
        .insert(supportRequestsTable)
        .values({
          userId: resolvedUser?.id ?? null,
          name: parsed.data.name,
          replyEmail: parsed.data.email,
          message: parsed.data.message,
          appVersion: parsed.data.appVersion ?? "",
          platform: parsed.data.platform ?? "",
        })
        .returning();
      if (!row) {
        // Drizzle returns an empty array if the insert was no-op'd by
        // a future trigger; defensive fallback so the user doesn't
        // see a happy path with no actual row.
        throw new Error("insert returned no row");
      }
      req.log.info(
        {
          supportRequestId: row.id,
          userId: row.userId,
          replyEmail: row.replyEmail,
          platform: row.platform,
          appVersion: row.appVersion,
        },
        "[support] new submission",
      );

      // Best-effort owner notification. Email failures must NOT bubble
      // up — the row is already saved and the inbox UI is the source
      // of truth. `sendEmail` already swallows network errors and
      // returns a neutral result, but we wrap defensively in case a
      // future change throws synchronously while building the body.
      try {
        const built = buildOwnerNotificationEmail({
          name: row.name,
          replyEmail: row.replyEmail,
          message: row.message,
          appVersion: row.appVersion,
          platform: row.platform,
          userId: row.userId,
        });
        const result = await sendEmail(req.log, {
          to: OWNER_EMAIL,
          subject: built.subject,
          html: built.html,
          text: built.text,
        });
        if (!result.delivered) {
          req.log.warn(
            { supportRequestId: row.id, reason: result.reason },
            "[support] owner notification not delivered",
          );
        }
      } catch (notifyErr) {
        req.log.warn(
          { err: notifyErr, supportRequestId: row.id },
          "[support] owner notification threw; continuing",
        );
      }

      const ack: PublicSupportAck = { ok: true, id: row.id };
      res.json(ack);
    } catch (err) {
      req.log.error({ err }, "[support] insert failed");
      res.status(500).json({
        error: "internal_error",
        message: "Could not send your message. Please try again.",
      });
    }
  },
);

// ─── Owner inbox ───────────────────────────────────────────────────────────

interface AdminSupportRequestView {
  id: string;
  userId: string | null;
  name: string;
  replyEmail: string;
  message: string;
  appVersion: string;
  platform: string;
  createdAt: string;
}

function serialize(row: SupportRequest): AdminSupportRequestView {
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    replyEmail: row.replyEmail,
    message: row.message,
    appVersion: row.appVersion,
    platform: row.platform,
    createdAt: row.createdAt.toISOString(),
  };
}

const ADMIN_LIST_LIMIT = 100;

router.get("/admin/support", requireAuth, async (req, res) => {
  if (!req.user || !isOwnerEmail(req.user.email)) {
    res.status(403).json({ error: "forbidden", message: "Owner only" });
    return;
  }
  try {
    const rows = await db
      .select()
      .from(supportRequestsTable)
      .orderBy(desc(supportRequestsTable.createdAt))
      .limit(ADMIN_LIST_LIMIT);
    res.json({ requests: rows.map(serialize) });
  } catch (err) {
    req.log.error({ err }, "[support] admin list failed");
    res.status(500).json({
      error: "internal_error",
      message: "Could not load support submissions",
    });
  }
});

export default router;
