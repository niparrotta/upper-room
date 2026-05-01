/**
 * Analytics events ingestion route.
 * ─────────────────────────────────
 * Single endpoint, single insert. The mobile app fires fire-and-forget
 * POSTs from a handful of well-known hook points (meditation start /
 * complete, signup, first paid purchase). We validate the event name
 * against an allowlist so junk traffic — accidental or otherwise —
 * can't pollute the table, then store one row.
 *
 * Errors are logged but not surfaced to the caller in detail; the
 * client doesn't act on the response, and we don't want timing /
 * shape signals leaking. The route is auth-gated because every event
 * we currently track is performed by a signed-in user (signup
 * tracking happens AFTER the new account's token is in hand).
 */

import { Router } from "express";
import { db, analyticsEventsTable } from "@workspace/db";
import { z } from "zod";

import { requireAuth } from "../middlewares/requireAuth";

const router = Router();

const ALLOWED_EVENTS = [
  "meditation_started",
  "meditation_completed",
  "user_signed_up",
  "subscription_started",
  // Voice-sample review funnel (task #545 / #548). Each event carries
  // a `flow` property — "free_upgrade" or "voice_only" — so the
  // accept-vs-rerecord funnel can be sliced by entry path.
  "voice_sample_reviewed",
  "voice_sample_accepted",
  "voice_sample_rerecorded",
  // Upgrade-prompt → conversion funnel (task #549). Mirrors the
  // existing client-only `track()` events from UpgradePromptSheet,
  // /upgrade/index, and /upgrade/generate so the prompt-to-paid
  // funnel is queryable here. Events carry `source` / `mood` /
  // `meditation_id` (and `dismiss_method` on the dismissed event)
  // so funnels can be sliced by surface.
  "upgrade_prompt_shown",
  "upgrade_prompt_upgrade_tapped",
  "upgrade_prompt_dismissed",
  "upgrade_started",
  "upgrade_completed",
] as const;

type AllowedEvent = (typeof ALLOWED_EVENTS)[number];
const ALLOWED_EVENT_SET = new Set<string>(ALLOWED_EVENTS);

const eventBodySchema = z.object({
  event: z.string().refine((v): v is AllowedEvent => ALLOWED_EVENT_SET.has(v), {
    message: "unknown event",
  }),
  // Properties payload kept loose on purpose — every event has its
  // own optional shape (meditationId, packageId, etc.). Cap the
  // serialized size as a basic abuse guard.
  properties: z.record(z.string(), z.unknown()).optional(),
});

router.post("/events", requireAuth, async (req, res) => {
  if (!req.user) {
    return res.status(401).json({ error: "unauthorized" });
  }

  const parsed = eventBodySchema.safeParse(req.body);
  if (!parsed.success) {
    return res
      .status(400)
      .json({ error: "validation_failed", issues: parsed.error.issues });
  }

  const { event, properties } = parsed.data;

  // 8 KB cap on the JSON payload — events should be tiny tags, not
  // documents. Anything larger is almost certainly a client bug.
  if (properties) {
    try {
      const size = Buffer.byteLength(JSON.stringify(properties), "utf8");
      if (size > 8 * 1024) {
        return res.status(413).json({ error: "payload_too_large" });
      }
    } catch {
      return res.status(400).json({ error: "invalid_properties" });
    }
  }

  try {
    await db.insert(analyticsEventsTable).values({
      userId: req.user.id,
      eventType: event,
      properties: properties ?? null,
    });
    return res.status(204).end();
  } catch (err) {
    req.log.error({ err, event }, "analytics event insert failed");
    return res.status(500).json({ error: "internal_error" });
  }
});

export default router;
