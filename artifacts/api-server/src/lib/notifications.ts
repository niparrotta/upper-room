/**
 * Push notifications service.
 *
 * Wraps `expo-server-sdk` with the project-specific concerns:
 *   - chunking messages so we never exceed Expo's per-request size limit
 *   - sending the chunks and aggregating tickets
 *   - cleaning up `DeviceNotRegistered` tokens by nulling them out on the
 *     users table so we stop trying to push to dead installs
 *
 * Higher-level callers (route handlers, scheduled jobs) only see
 * `sendPushToUser` / `sendPushToTokens`. Receipt polling — needed to
 * surface deferred errors like `DeviceNotRegistered` that arrive minutes
 * after the initial ticket — is handled here too via `processTickets`.
 */

import {
  Expo,
  type ExpoPushMessage,
  type ExpoPushTicket,
} from "expo-server-sdk";
import { db, usersTable } from "@workspace/db";
import { eq, inArray } from "drizzle-orm";
import type { Logger } from "pino";

const expo = new Expo();

export interface SendPushOptions {
  title: string;
  body: string;
  data?: Record<string, unknown>;
  sound?: "default" | null;
  badge?: number;
}

export interface SendPushResult {
  sent: number;
  invalidTokens: string[];
  errorTickets: { token: string; message: string }[];
}

/**
 * Validate one or many tokens with Expo's helper. Centralized so callers
 * never have to import the SDK directly.
 */
export function isExpoPushToken(token: unknown): token is string {
  return typeof token === "string" && Expo.isExpoPushToken(token);
}

/**
 * Send a single notification to a list of tokens. Filters obviously
 * malformed tokens up front, chunks the rest, and processes tickets so
 * stale tokens are removed from the database.
 */
export async function sendPushToTokens(
  tokens: string[],
  message: SendPushOptions,
  log: Logger,
): Promise<SendPushResult> {
  const result: SendPushResult = {
    sent: 0,
    invalidTokens: [],
    errorTickets: [],
  };

  const validTokens: string[] = [];
  for (const t of tokens) {
    if (isExpoPushToken(t)) {
      validTokens.push(t);
    } else {
      result.invalidTokens.push(t);
    }
  }

  if (validTokens.length === 0) {
    if (result.invalidTokens.length > 0) {
      await clearTokens(result.invalidTokens, log);
    }
    return result;
  }

  const messages: ExpoPushMessage[] = validTokens.map((to) => ({
    to,
    title: message.title,
    body: message.body,
    data: message.data,
    sound: message.sound === undefined ? "default" : message.sound,
    badge: message.badge,
  }));

  const chunks = expo.chunkPushNotifications(messages);
  const tickets: ExpoPushTicket[] = [];
  // Keep a parallel array of the token each ticket maps to so we can
  // act on per-ticket errors without re-walking the message list.
  const ticketTokens: string[] = [];

  for (const chunk of chunks) {
    try {
      const chunkTickets = await expo.sendPushNotificationsAsync(chunk);
      tickets.push(...chunkTickets);
      for (const m of chunk) {
        // m.to is `string | string[]` per the SDK type; we only ever
        // pass a single token per message, so coerce here.
        const to = Array.isArray(m.to) ? m.to[0]! : m.to;
        ticketTokens.push(to);
      }
    } catch (err) {
      log.error({ err }, "[notifications] sendPushNotificationsAsync threw");
    }
  }

  for (let i = 0; i < tickets.length; i++) {
    const ticket = tickets[i]!;
    const token = ticketTokens[i]!;
    if (ticket.status === "ok") {
      result.sent += 1;
    } else {
      result.errorTickets.push({
        token,
        message: ticket.message ?? "unknown push error",
      });
      const code = ticket.details?.error;
      if (code === "DeviceNotRegistered") {
        result.invalidTokens.push(token);
      }
    }
  }

  if (result.invalidTokens.length > 0) {
    await clearTokens(result.invalidTokens, log);
  }

  // Best-effort: schedule receipt polling for the successful tickets so
  // deferred errors (e.g. DeviceNotRegistered surfacing later) also clean
  // up stale tokens. We don't await it — the response shouldn't block.
  // Build a (ticketId -> token) map up front so deferred receipt errors
  // can be mapped back to the originating token (Expo's receipts only
  // echo the ticket id).
  const ticketIdToToken = new Map<string, string>();
  for (let i = 0; i < tickets.length; i++) {
    const t = tickets[i]!;
    if (t.status === "ok") {
      ticketIdToToken.set(t.id, ticketTokens[i]!);
    }
  }
  if (ticketIdToToken.size > 0) {
    void processTickets(ticketIdToToken, log).catch((err) => {
      log.warn({ err }, "[notifications] receipt polling failed");
    });
  }

  return result;
}

/**
 * Convenience wrapper: look up the user's stored token and push to it.
 * Returns `null` when the user has no token registered.
 */
export async function sendPushToUser(
  userId: string,
  message: SendPushOptions,
  log: Logger,
): Promise<SendPushResult | null> {
  const [user] = await db
    .select({
      id: usersTable.id,
      expoPushToken: usersTable.expoPushToken,
    })
    .from(usersTable)
    .where(eq(usersTable.id, userId))
    .limit(1);
  if (!user || !user.expoPushToken) return null;
  return sendPushToTokens([user.expoPushToken], message, log);
}

/**
 * Poll Expo for receipts on the supplied tickets and remove any tokens
 * tied to a `DeviceNotRegistered` receipt. Tickets are batched the same
 * way as outgoing chunks. The caller passes a (ticketId -> token) map so
 * deferred receipt errors can be mapped back to the originating token —
 * Expo's receipt response only echoes ticket ids.
 */
async function processTickets(
  ticketIdToToken: Map<string, string>,
  log: Logger,
): Promise<void> {
  const ticketIds = Array.from(ticketIdToToken.keys());
  const chunks = expo.chunkPushNotificationReceiptIds(ticketIds);
  const tokensToClear: string[] = [];
  for (const chunk of chunks) {
    try {
      const receipts = await expo.getPushNotificationReceiptsAsync(chunk);
      for (const [ticketId, receipt] of Object.entries(receipts)) {
        if (receipt.status === "error") {
          const code = receipt.details?.error;
          const token = ticketIdToToken.get(ticketId);
          if (code === "DeviceNotRegistered") {
            if (token) {
              tokensToClear.push(token);
            } else {
              log.warn(
                { ticketId },
                "[notifications] DeviceNotRegistered receipt for unknown ticket id (cannot map to token)",
              );
            }
          } else if (code) {
            log.warn(
              { code, message: receipt.message, ticketId },
              "[notifications] receipt error",
            );
          }
        }
      }
    } catch (err) {
      log.warn({ err }, "[notifications] getPushNotificationReceiptsAsync failed");
    }
  }
  if (tokensToClear.length > 0) {
    await clearTokens(tokensToClear, log);
  }
}

/**
 * Null out any user rows currently holding one of the supplied stale
 * tokens. We match on the token string itself rather than user id so
 * we never accidentally clear a token that's been re-registered to a
 * different account between send and cleanup.
 */
async function clearTokens(tokens: string[], log: Logger): Promise<void> {
  if (tokens.length === 0) return;
  try {
    const result = await db
      .update(usersTable)
      .set({ expoPushToken: null, pushTokenUpdatedAt: new Date() })
      .where(inArray(usersTable.expoPushToken, tokens))
      .returning({ id: usersTable.id });
    if (result.length > 0) {
      log.info(
        { cleared: result.length, tokens: tokens.length },
        "[notifications] cleared stale push tokens",
      );
    }
  } catch (err) {
    log.warn({ err }, "[notifications] failed to clear stale tokens");
  }
}
