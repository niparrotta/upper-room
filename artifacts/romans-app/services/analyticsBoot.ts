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
import { initMetaAnalytics } from "./metaAnalytics";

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
 * Compose two optional sinks into a single sink that fans events out to
 * both. Either side may be `null` (e.g. PostHog disabled but Meta
 * enabled, or vice versa). Each side is invoked inside a try/catch so a
 * busted destination can never take the other one down with it.
 */
function composeSinks(
  ...sinks: Array<AnalyticsSink | null>
): AnalyticsSink | null {
  const active = sinks.filter((sink): sink is AnalyticsSink => sink !== null);
  if (active.length === 0) return null;
  return (event, properties) => {
    for (const sink of active) {
      try {
        sink(event, properties);
      } catch {
        // Sinks already self-protect, but belt-and-braces — analytics
        // must never take the UI down.
      }
    }
  };
}

/**
 * Build the PostHog sink (when configured). Idempotent — `client` is
 * the module-scoped singleton shared with `getAnalyticsClient()`.
 */
function buildPostHogSink(): AnalyticsSink | null {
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

    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.log(`[analytics] PostHog initialised (host=${host}).`);
    }

    return (event, properties) => {
      // `capture()` is fire-and-forget — PostHog batches events
      // internally and flushes on a timer / when the app backgrounds.
      client?.capture(event, normaliseProps(properties));
    };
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
 * Initialise the analytics destinations and wire them to the in-app
 * `track()` seam. Idempotent and never throws.
 *
 * Two parallel sinks are supported:
 *   - PostHog       — primary product analytics (existing).
 *   - Meta App Events — ad attribution + audience signals (new).
 *
 * Each is silently skipped when its env vars are missing, so local dev
 * and PR previews keep working with no Meta or PostHog configuration.
 *
 * Returns the PostHog client when PostHog initialisation succeeded
 * (useful for tests), or `null` otherwise. Meta init is fire-and-forget
 * because it is async (waits on the iOS ATT prompt) — its sink is
 * attached to the `track()` seam as soon as the SDK reports ready.
 */
export function initAnalytics(): PostHog | null {
  if (initialized) return client;
  initialized = true;

  const postHogSink = buildPostHogSink();
  // Wire whatever sinks we have *now* immediately — we don't want the
  // PostHog stream to wait on the (possibly slow) ATT prompt.
  setAnalyticsSink(composeSinks(postHogSink));

  // Meta init is async (it awaits the iOS ATT prompt). Re-set the sink
  // once it resolves so events that fire after init also land on Meta.
  void initMetaAnalytics()
    .then((metaSink) => {
      if (!metaSink) return;
      setAnalyticsSink(composeSinks(postHogSink, metaSink));
    })
    .catch((err) => {
      if (__DEV__) {
        // eslint-disable-next-line no-console
        console.warn("[analytics] Meta sink not installed:", err);
      }
    });

  return client;
}

/**
 * Test / debug helper — exposes the underlying client so callers can,
 * for example, force a flush before assertions in integration tests.
 */
export function getAnalyticsClient(): PostHog | null {
  return client;
}
