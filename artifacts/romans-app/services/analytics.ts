/**
 * Lightweight analytics stub.
 * ───────────────────────────
 * The app doesn't have a real analytics SDK wired in yet, so this module
 * provides a single `track(event, properties)` seam that callers can use
 * without caring whether a sink is plugged in. By default events are
 * logged to the console in dev builds and swallowed in production —
 * once we adopt PostHog / Amplitude / Segment / etc., the only thing
 * that needs to change is `setAnalyticsSink(...)` at app boot.
 *
 * Goals:
 *  - Never throw from a tracking call (analytics must not crash the app).
 *  - No-op by default so call sites can ship before a sink exists.
 *  - Stable event-name constants so there's a single source of truth
 *    when the dashboards are built.
 */
export type AnalyticsProperties = Record<
  string,
  string | number | boolean | null | undefined
>;

export type AnalyticsSink = (
  event: string,
  properties: AnalyticsProperties,
) => void;

let activeSink: AnalyticsSink | null = null;

/**
 * Install (or remove) the active analytics sink. Pass `null` to detach.
 * Intended to be called once during app startup with whatever transport
 * we end up choosing.
 */
export function setAnalyticsSink(sink: AnalyticsSink | null): void {
  activeSink = sink;
}

/**
 * Emit a single analytics event. Safe to call from any render path:
 * a missing sink is a no-op, and any sink errors are swallowed so a
 * busted analytics pipeline never breaks the UI.
 */
export function track(
  event: string,
  properties: AnalyticsProperties = {},
): void {
  try {
    activeSink?.(event, properties);
  } catch {
    // Intentionally silent — analytics must never throw into UI code.
  }
  if (__DEV__) {
    // Mirrors the console-tagged style used elsewhere (see
    // services/notifications.ts) so events are easy to scan in Metro.
    // eslint-disable-next-line no-console
    console.log(`[analytics] ${event}`, properties);
  }
}

/**
 * Source screen for the upgrade prompt. Tracked alongside the
 * meditation id + mood so we can see which surface drives the most
 * upgrade interest and reorder / re-copy accordingly.
 */
export type UpgradePromptSource =
  | "library"
  | "mood_playlist"
  | "user_playlist";

/**
 * How the upgrade prompt was dismissed. "maybe_later" is the explicit
 * secondary CTA; "backdrop" is a tap outside the sheet (also a dismiss,
 * but a softer signal of intent than tapping the labeled button).
 */
export type UpgradePromptDismissMethod = "maybe_later" | "backdrop";

/**
 * Stable event names. Centralised so dashboards / funnels reference
 * the same strings the app emits.
 */
export const AnalyticsEvents = {
  /** Free user tapped a locked premium meditation row anywhere in the app. */
  UPGRADE_PROMPT_SHOWN: "upgrade_prompt_shown",
  /** User tapped the "Upgrade" CTA on the prompt sheet. */
  UPGRADE_PROMPT_UPGRADE_TAPPED: "upgrade_prompt_upgrade_tapped",
  /** User dismissed the prompt without upgrading. */
  UPGRADE_PROMPT_DISMISSED: "upgrade_prompt_dismissed",
  /**
   * User landed in the upgrade flow's meditation picker — i.e. is
   * actually eligible to upgrade (not already locked / not already
   * Premium). Fired once per entry into the flow. When the entry came
   * from an upgrade prompt, the originating `meditation_id`, `mood`,
   * and `source` are forwarded so funnels can be sliced the same way
   * as the prompt-shown event.
   */
  UPGRADE_STARTED: "upgrade_started",
  /**
   * Voice clone + first custom meditation generation finished
   * successfully — i.e. the upgrade flow reached its terminal success
   * state. Carries the same originating `meditation_id` / `mood` /
   * `source` as `upgrade_started` so end-to-end conversion can be
   * attributed back to the prompt that triggered the flow.
   */
  UPGRADE_COMPLETED: "upgrade_completed",
  /**
   * The "Review Your Voice Sample" screen successfully rendered the
   * TTS preview clip in the user's just-cloned voice. Fired once per
   * mount of the screen, after the clone + preview round-trip
   * finishes. Carries `flow` so the funnel can be sliced by
   * free-upgrade vs Premium voice-only re-record.
   */
  VOICE_SAMPLE_REVIEWED: "voice_sample_reviewed",
  /**
   * User tapped Continue on the review screen — i.e. accepted the
   * first take of their cloned voice. Pairs with
   * `voice_sample_reviewed` for the accept-rate funnel.
   */
  VOICE_SAMPLE_ACCEPTED: "voice_sample_accepted",
  /**
   * User tapped Record Again on the review screen — i.e. rejected
   * the first take and went back to re-record. Pairs with
   * `voice_sample_reviewed` for the accept-rate funnel.
   */
  VOICE_SAMPLE_RERECORDED: "voice_sample_rerecorded",
} as const;

/**
 * Which entry into the Review Your Voice Sample screen the user is
 * in. `free_upgrade` is the new-Premium flow that ends in a generated
 * meditation; `voice_only` is the Premium voice-only re-record flow
 * launched from Profile.
 */
export type VoiceSampleFlow = "free_upgrade" | "voice_only";

// ─── Server-side analytics tracker ─────────────────────────────────────────
//
// In addition to the existing pluggable `track()` sink above (which is
// intended for a future client-side analytics SDK), this app also
// fires a small set of events directly to its own backend at
// `/api/analytics/events`. The server appends one row per event to
// the `analytics_events` table for ad-hoc product / funnel queries.
//
// `trackEvent()` is fire-and-forget on purpose: callers should `void`
// the return and never await it. Network / 4xx / 5xx are swallowed so
// analytics can never degrade the UX.

import { BASE_URL } from "./api";

/** Allowlisted server event names — must stay in sync with the
 *  ALLOWED_EVENTS list in `artifacts/api-server/src/routes/analytics.ts`. */
export type AnalyticsEvent =
  | "meditation_started"
  | "meditation_completed"
  | "user_signed_up"
  | "subscription_started"
  // Voice-sample review funnel (task #545 / #548). Tracked server-side
  // so the accept-vs-rerecord funnel is queryable in the
  // `analytics_events` table; sliced by the `flow` property.
  | "voice_sample_reviewed"
  | "voice_sample_accepted"
  | "voice_sample_rerecorded"
  // Upgrade-prompt → conversion funnel (task #549). Mirrors the
  // existing client-only `track()` calls so the prompt-to-paid
  // funnel is queryable from the same `analytics_events` table,
  // sliced by the `source` / `mood` / `meditation_id` properties
  // already attached to the prompt-shown event.
  | "upgrade_prompt_shown"
  | "upgrade_prompt_upgrade_tapped"
  | "upgrade_prompt_dismissed"
  | "upgrade_started"
  | "upgrade_completed";

/**
 * Send one server-side analytics event. Never throws, never returns
 * a meaningful value.
 *
 * - Returns immediately if the user has no auth token (the route is
 *   auth-gated; without a token the server would 401 anyway).
 * - Network / 4xx / 5xx are caught and logged in dev only.
 * - Caller MUST NOT `await` this in any UI-blocking path. Use:
 *     `void trackEvent(token, "meditation_started", {…});`
 */
export function trackEvent(
  token: string | null | undefined,
  event: AnalyticsEvent,
  properties?: AnalyticsProperties,
): void {
  if (!token) return;

  let cleanProps: Record<string, unknown> | undefined;
  if (properties) {
    cleanProps = {};
    for (const [k, v] of Object.entries(properties)) {
      if (v !== undefined) cleanProps[k] = v;
    }
    if (Object.keys(cleanProps).length === 0) cleanProps = undefined;
  }

  fetch(`${BASE_URL}/api/analytics/events`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ event, properties: cleanProps }),
  }).catch((err) => {
    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.warn("[analytics] event failed:", event, err);
    }
  });
}
