/**
 * Contact Support helper
 * ──────────────────────
 * Opens the user's mail app with a `mailto:` link pre-addressed to
 * the support inbox. Includes a short body template with auto-filled
 * context (app version, platform, and — when signed in — the user's
 * email and name) so support can reply with full context.
 *
 * If the platform can't open the mail link (rare, mostly web in
 * sandboxed iframes), an Alert surfaces the support email so the
 * user can copy it manually.
 *
 * Backend-free by design: a `mailto:` link routes straight to the
 * inbox without a transactional-email vendor. See task #294 for the
 * tradeoff.
 */

import Constants from "expo-constants";
import { Alert, Linking, Platform } from "react-native";

import type { PublicUser } from "@/services/api";

export const SUPPORT_EMAIL = "niparrotta@gmail.com";

const SUBJECT = "Romans 12:2 Support";

function getPlatformLabel(): string {
  if (Platform.OS === "ios") return "iOS";
  if (Platform.OS === "android") return "Android";
  if (Platform.OS === "web") return "Web";
  return Platform.OS;
}

function getAppVersion(): string {
  // `expoConfig.version` matches `app.json` -> `expo.version`. Falls back
  // to the (deprecated) `manifest` shape and finally a literal "unknown"
  // so the email body never reads "version: undefined".
  const fromExpoConfig = Constants.expoConfig?.version;
  if (fromExpoConfig) return fromExpoConfig;
  const legacy = (Constants as { manifest?: { version?: string } }).manifest
    ?.version;
  if (legacy) return legacy;
  return "unknown";
}

function buildBody(user: PublicUser | null): string {
  const lines: string[] = [
    "Hi Romans 12:2 team,",
    "",
    "(Describe what you need help with here.)",
    "",
    "—",
    "Sent from the Romans 12:2 app — please keep the lines below so we can help faster:",
    `App version: ${getAppVersion()}`,
    `Platform: ${getPlatformLabel()}`,
  ];
  if (user) {
    if (user.name) lines.push(`Name: ${user.name}`);
    lines.push(`Account email: ${user.email}`);
  } else {
    lines.push("Account: signed out");
  }
  return lines.join("\n");
}

function buildMailtoUrl(user: PublicUser | null): string {
  const params = new URLSearchParams({
    subject: SUBJECT,
    body: buildBody(user),
  });
  // URLSearchParams encodes spaces as `+`, but `mailto:` clients expect
  // `%20`. Swap them so the body renders as plain text rather than
  // littered with plus signs.
  const query = params.toString().replace(/\+/g, "%20");
  return `mailto:${SUPPORT_EMAIL}?${query}`;
}

function showFallbackAlert(): void {
  Alert.alert(
    "Contact Support",
    `We couldn't open your mail app. Please email us at ${SUPPORT_EMAIL}.`,
  );
}

/**
 * Opens the user's default mail app composing a pre-filled support
 * message. When signed in, the body includes the account email and
 * name so support can match the message to an account.
 */
export async function openContactSupport(
  user: PublicUser | null,
): Promise<void> {
  const url = buildMailtoUrl(user);
  try {
    // On web, `canOpenURL` is unreliable — some browsers return false
    // for `mailto:` even when the OS handler is registered — so we try
    // to open directly and only fall back when openURL itself rejects.
    if (Platform.OS === "web") {
      await Linking.openURL(url);
      return;
    }
    const supported = await Linking.canOpenURL(url);
    if (!supported) {
      showFallbackAlert();
      return;
    }
    await Linking.openURL(url);
  } catch (err) {
    console.warn("[contactSupport] openURL failed:", err);
    showFallbackAlert();
  }
}
