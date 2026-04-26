/**
 * Transactional email helper (Task #292).
 *
 * Uses the Replit Resend connector when it is wired up, falling back
 * to a safe no-op (with a logged warning) when it is not so dev /
 * test environments keep working without a one-time OAuth dance.
 *
 * The connector exchange follows the exact same shape as
 * `revenuecatClient.ts`: hit the connectors proxy for fresh
 * credentials on every call so we never operate on an expired token.
 */

import type { Logger } from "pino";

interface ResendConnectionSettings {
  settings?: {
    expires_at?: string;
    api_key?: string;
    access_token?: string;
    oauth?: { credentials?: { access_token?: string } };
  };
}

let cachedSettings: ResendConnectionSettings | undefined;

async function fetchResendCredential(): Promise<string | null> {
  // Plain env var takes precedence — useful for local dev where the
  // operator can paste a Resend test key without going through the
  // connector flow.
  const envKey = process.env.RESEND_API_KEY?.trim();
  if (envKey) return envKey;

  if (
    cachedSettings?.settings?.expires_at &&
    new Date(cachedSettings.settings.expires_at).getTime() > Date.now()
  ) {
    const cached =
      cachedSettings.settings?.api_key ??
      cachedSettings.settings?.access_token ??
      cachedSettings.settings?.oauth?.credentials?.access_token;
    if (cached) return cached;
  }

  const hostname = process.env.REPLIT_CONNECTORS_HOSTNAME;
  const xReplitToken = process.env.REPL_IDENTITY
    ? "repl " + process.env.REPL_IDENTITY
    : process.env.WEB_REPL_RENEWAL
      ? "depl " + process.env.WEB_REPL_RENEWAL
      : null;

  if (!hostname || !xReplitToken) {
    return null;
  }

  try {
    const response = await fetch(
      `https://${hostname}/api/v2/connection?include_secrets=true&connector_names=resend`,
      {
        headers: {
          Accept: "application/json",
          "X-Replit-Token": xReplitToken,
        },
      },
    );
    if (!response.ok) return null;
    const payload = (await response.json()) as {
      items?: ResendConnectionSettings[];
    };
    cachedSettings = payload.items?.[0];
    const credential =
      cachedSettings?.settings?.api_key ??
      cachedSettings?.settings?.access_token ??
      cachedSettings?.settings?.oauth?.credentials?.access_token ??
      null;
    return credential;
  } catch {
    return null;
  }
}

export interface SendEmailParams {
  to: string;
  subject: string;
  html: string;
  text: string;
}

export interface SendEmailResult {
  ok: boolean;
  /**
   * `true` when the email was actually handed off to Resend. `false`
   * when the helper fell back to a logged no-op (Resend not wired,
   * or the API replied with an error). Callers always succeed
   * regardless — the response shape is deliberately neutral so a
   * forgot-password endpoint never leaks "we tried to email you"
   * back to the requester.
   */
  delivered: boolean;
  reason?: string;
}

/**
 * From address. Kept overridable so test environments / staging can
 * point at a verified sandbox sender without code changes. Resend
 * requires the domain to be verified on the account; dev installs
 * can use Resend's `onboarding@resend.dev` sender out of the box.
 */
function getFromAddress(): string {
  return (
    process.env.EMAIL_FROM_ADDRESS?.trim() ||
    "Romans 12:2 <onboarding@resend.dev>"
  );
}

export async function sendEmail(
  log: Pick<Logger, "info" | "warn"> | Console,
  params: SendEmailParams,
): Promise<SendEmailResult> {
  const apiKey = await fetchResendCredential();
  if (!apiKey) {
    log.warn(
      {
        to: params.to,
        subject: params.subject,
      },
      "[email] Resend not configured — skipping send (no-op fallback)",
    );
    // Surface the body in dev logs so a developer can copy the reset
    // link out of the console without needing email plumbing.
    log.info(
      { textBody: params.text },
      "[email] would-have-sent body (no-op)",
    );
    return { ok: true, delivered: false, reason: "not_configured" };
  }

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: getFromAddress(),
        to: [params.to],
        subject: params.subject,
        html: params.html,
        text: params.text,
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      log.warn(
        { status: res.status, body: body.slice(0, 300), to: params.to },
        "[email] Resend rejected the send",
      );
      return { ok: true, delivered: false, reason: `resend_${res.status}` };
    }
    log.info({ to: params.to, subject: params.subject }, "[email] sent");
    return { ok: true, delivered: true };
  } catch (err) {
    log.warn({ err, to: params.to }, "[email] Resend fetch threw");
    return { ok: true, delivered: false, reason: "network_error" };
  }
}

/** Test-only helper: clears the in-process token cache. */
export function _clearEmailCredentialCache(): void {
  cachedSettings = undefined;
}
