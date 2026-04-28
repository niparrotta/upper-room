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

import { isOwnerEmail } from "../lib/access";
import {
  RATE_LIMIT_SUPPORT_PER_IP_DAY,
  RATE_LIMIT_SUPPORT_PER_IP_HOUR,
} from "../lib/abuseLimits";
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
