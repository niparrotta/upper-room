/**
 * Authenticated RevenueCat client for the API server.
 *
 * Uses the Replit RevenueCat connector — the OAuth access token is
 * fetched from the connectors proxy each call so we never operate on
 * an expired credential. Mirrors the helper in `scripts/src/` so both
 * codepaths share the same auth shape.
 */

import { createClient } from "@replit/revenuecat-sdk/client";

interface ConnectionSettings {
  settings?: {
    expires_at?: string;
    access_token?: string;
    oauth?: { credentials?: { access_token?: string } };
  };
}

let connectionSettings: ConnectionSettings | undefined;

async function getApiKey(): Promise<string> {
  if (
    connectionSettings?.settings?.expires_at &&
    new Date(connectionSettings.settings.expires_at).getTime() > Date.now() &&
    connectionSettings.settings.access_token
  ) {
    return connectionSettings.settings.access_token;
  }

  const hostname = process.env.REPLIT_CONNECTORS_HOSTNAME;
  const xReplitToken = process.env.REPL_IDENTITY
    ? "repl " + process.env.REPL_IDENTITY
    : process.env.WEB_REPL_RENEWAL
      ? "depl " + process.env.WEB_REPL_RENEWAL
      : null;

  if (!hostname || !xReplitToken) {
    throw new Error("Replit connector credentials not available");
  }

  const response = await fetch(
    "https://" +
      hostname +
      "/api/v2/connection?include_secrets=true&connector_names=revenuecat",
    {
      headers: {
        Accept: "application/json",
        "X-Replit-Token": xReplitToken,
      },
    },
  );
  const payload = (await response.json()) as {
    items?: ConnectionSettings[];
  };
  connectionSettings = payload.items?.[0];

  const accessToken =
    connectionSettings?.settings?.access_token ||
    connectionSettings?.settings?.oauth?.credentials?.access_token;

  if (!connectionSettings || !accessToken) {
    throw new Error("RevenueCat not connected");
  }
  return accessToken;
}

/**
 * Build a fresh RevenueCat client. The Replit connector token expires;
 * never cache the client itself — call this each time a fresh token is
 * needed.
 */
export async function getUncachableRevenueCatClient() {
  const apiKey = await getApiKey();
  return createClient({
    baseUrl: "https://api.revenuecat.com/v2",
    headers: { Authorization: "Bearer " + apiKey },
  });
}
