/**
 * Analytics boot wiring.
 * ──────────────────────
 * Lives next to `services/analytics.ts` (the in-app `track()` seam) and
 * is responsible for initialising the real analytics destination —
 * PostHog — and attaching it via `setAnalyticsSink(...)` so that every
 * existing `track(event, props)` call lands on the dashboard the team
 * watches.
 *
 * The destination is configured through two env vars, read at bundle
 * time by Expo:
 *
 *  - `EXPO_PUBLIC_POSTHOG_API_KEY` — PostHog project API key (the
 *    public, write-only key meant for client SDKs).
 *  - `EXPO_PUBLIC_POSTHOG_HOST`    — Region host, e.g.
 *    `https://us.i.posthog.com` or `https://eu.i.posthog.com`.
 *    Defaults to the US host when unset.
 *
 * Design contract:
 *  - This module must NEVER throw. If env vars are missing, or the SDK
 *    fails to construct, the sink simply stays unset and `track()`
 *    keeps no-op'ing (with a dev-console mirror), exactly as before.
 *  - It must be safe to call `initAnalytics()` more than once — the
 *    second call is a no-op so React Strict Mode / fast refresh don't
 *    spawn duplicate PostHog clients.
 */
import PostHog from "posthog-react-native";

import {
  setAnalyticsSink,
  type AnalyticsProperties,
  type AnalyticsSink,
} from "./analytics";

// Borrow PostHog's own properties type from its `capture()` signature
// so we don't have to import internal `@posthog/core` types directly
// (those aren't resolvable through pnpm without an explicit dep).
type PostHogProperties = NonNullable<Parameters<PostHog["capture"]>[1]>;

const DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com";

let initialized = false;
let client: PostHog | null = null;

/**
 * Translate an `AnalyticsProperties` payload (which allows `null` /
 * `undefined`) into a plain object PostHog will accept. PostHog tolerates
 * arbitrary JSON-serialisable values, but stripping `undefined` keeps
 * the dashboard event payloads tidy and avoids surprise `"undefined"`
 * strings in some clients.
 */
function normaliseProps(
  properties: AnalyticsProperties,
): PostHogProperties {
  const out: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (value === undefined) continue;
    out[key] = value;
  }
  return out as PostHogProperties;
}

/**
 * Initialise the analytics destination and wire it to the in-app
 * `track()` seam. Idempotent and never throws.
 *
 * Returns the PostHog client when initialisation succeeded (useful for
 * tests), or `null` when env vars were missing / construction failed —
 * in which case the app keeps running with the no-op sink.
 */
export function initAnalytics(): PostHog | null {
  if (initialized) return client;
  initialized = true;

  const apiKey = process.env.EXPO_PUBLIC_POSTHOG_API_KEY;
  const host = process.env.EXPO_PUBLIC_POSTHOG_HOST || DEFAULT_POSTHOG_HOST;

  if (!apiKey) {
    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.log(
        "[analytics] EXPO_PUBLIC_POSTHOG_API_KEY is not set — events will only be logged to the console.",
      );
    }
    return null;
  }

  try {
    client = new PostHog(apiKey, {
      host,
      // Lifecycle events (Application Installed / Opened / Backgrounded)
      // are useful baseline context for the upgrade-prompt funnel even
      // though the upgrade events themselves are explicit `capture()`s.
      captureAppLifecycleEvents: true,
      // We don't use feature flags or session replay yet, so keep the
      // boot path lean and avoid extra network chatter.
      disabled: false,
      enableSessionReplay: false,
    });

    const sink: AnalyticsSink = (event, properties) => {
      // `capture()` is fire-and-forget — PostHog batches events
      // internally and flushes on a timer / when the app backgrounds.
      client?.capture(event, normaliseProps(properties));
    };

    setAnalyticsSink(sink);

    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.log(`[analytics] PostHog initialised (host=${host}).`);
    }

    return client;
  } catch (error) {
    // Construction should not realistically throw, but if it does we
    // must not take the app down with us. Surface in dev for visibility
    // and leave the no-op sink in place.
    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.warn("[analytics] Failed to initialise PostHog:", error);
    }
    client = null;
    return null;
  }
}

/**
 * Test / debug helper — exposes the underlying client so callers can,
 * for example, force a flush before assertions in integration tests.
 */
export function getAnalyticsClient(): PostHog | null {
  return client;
}
