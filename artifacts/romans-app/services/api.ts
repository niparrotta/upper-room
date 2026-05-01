/**
 * Shared API client constants for the Romans 12:2 mobile app.
 *
 * `EXPO_PUBLIC_DOMAIN` is baked into the JS bundle at build time:
 *   - Local dev (`pnpm dev`): set from `$REPLIT_DEV_DOMAIN` in package.json.
 *   - EAS preview/production builds: set in `eas.json` → `build.<profile>.env`,
 *     pointing at the always-on Replit deployment hostname.
 *
 * If it's missing we throw on first use rather than silently building
 * `https://undefined/api/...` and surfacing as "Network request failed"
 * deep in fetch. This makes the misconfiguration obvious in the sign-in
 * UI and in logs (Task #218).
 */

import {
  isValidWordTimingsPayload,
  type WordTimingsPayload,
} from "./wordTimings";

const RAW_DOMAIN = process.env.EXPO_PUBLIC_DOMAIN;

/**
 * Sentinel used as the exported `BASE_URL` when `EXPO_PUBLIC_DOMAIN`
 * was not baked into the bundle. We keep `BASE_URL` exported as a
 * plain string (lots of call sites template-string into it) and rely
 * on `apiFetch` below to refuse to make any HTTP call when the
 * sentinel is in play. The throw happens at fetch time so it surfaces
 * inside the sign-in / sign-up UI's error handler instead of crashing
 * the JS bundle on app start.
 */
const MISSING_DOMAIN_SENTINEL = "https://__expo_public_domain_missing__";

function buildBaseUrl(): string {
  if (!RAW_DOMAIN || RAW_DOMAIN === "undefined") {
    if (__DEV__) {
      console.error(
        "[api] EXPO_PUBLIC_DOMAIN is missing. In dev this comes from REPLIT_DEV_DOMAIN " +
          "(see artifacts/romans-app/package.json `dev` script). In EAS builds it comes " +
          "from eas.json's build.<profile>.env. Sign-in / sign-up will fail until this is set.",
      );
    }
    return MISSING_DOMAIN_SENTINEL;
  }
  // Strip any accidental scheme so the constant is always a clean origin.
  const host = RAW_DOMAIN.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  return `https://${host}`;
}

export const BASE_URL = buildBaseUrl();

/**
 * Wrap `fetch` so a misconfigured build surfaces as a clear, user-visible
 * error in the sign-in UI instead of `TypeError: Network request failed`
 * on `https://undefined/api/...`. All API helpers below go through this.
 */
async function apiFetch(input: string, init?: RequestInit): Promise<Response> {
  if (BASE_URL === MISSING_DOMAIN_SENTINEL) {
    throw new Error(
      "App is misconfigured: server URL was not set in this build. " +
        "Please reinstall the latest build — if the problem persists, contact support.",
    );
  }
  return fetch(input, init);
}

export type UserTier = "free" | "premium";

export interface PublicUser {
  id: string;
  email: string;
  /**
   * Optional display name shown on the profile card. New sign-ups always
   * provide a non-empty name; older accounts created before the column
   * existed may have `null` until the user sets one from Profile.
   */
  name: string | null;
  customVoiceId: string | null;
  customVoiceName: string | null;
  chosenMeditationId: string | null;
  /**
   * Timestamp of the user's one and only free TTS generation. This is the
   * single source of truth for "the user has used their free generation".
   * `customVoiceId` / `chosenMeditationId` alone are NOT a lock signal:
   * clone-voice writes them BEFORE the generation actually runs, so using
   * them would lock every brand-new user mid-flow.
   */
  meditationGeneratedAt: string | null;
  /**
   * Legacy "no remaining quota" flag. Under Task #530 it's true
   * whenever the user has zero generations remaining RIGHT NOW —
   * either a free user who burned their 1-forever slot or a paid
   * user who's exhausted the current cycle. Allowlisted "unlimited"
   * emails always read as `false`. Prefer
   * `freeGenerationUsedForever` (free) or
   * `generationsRemainingThisCycle` (paid) for new code.
   */
  freeGenerationUsed?: boolean;
  /**
   * Free-tier "have you used your one-and-only generation, ever?"
   * flag (Task #530). Always false for paid and unlimited accounts.
   * The Profile voice section uses this to render the locked-state
   * copy WITHOUT a "resets on …" sub-label (free has no reset).
   */
  freeGenerationUsedForever?: boolean;
  /**
   * Per-cycle generation snapshot (Task #530, formerly #441's
   * "monthly" snapshot). Free=1 lifetime / paid=3 in first paid
   * cycle then 1/cycle thereafter. Unlimited accounts get `null`
   * for cap+remaining so the UI renders "Unlimited".
   */
  generationsUsedThisCycle?: number;
  generationsRemainingThisCycle?: number | null;
  generationsCapThisCycle?: number | null;
  /**
   * Back-compat aliases (Task #530, kept for one release). Mirror
   * the `*ThisCycle` fields exactly. Older builds key off these;
   * new code should prefer `*ThisCycle`.
   */
  generationsUsedThisMonth?: number;
  generationsRemainingThisMonth?: number | null;
  generationsCapThisMonth?: number | null;
  /** ISO-8601 timestamp when the per-cycle counter resets. */
  generationsResetAt?: string;
  /**
   * Server-computed tier label. Drives every "Free" vs "Premium" indicator
   * across the app (Profile, Library, upgrade flow). Newer servers always
   * include it; client mirrors in services/access.ts remain as a defensive
   * fallback for older payloads and as the source for owner-only
   * affordances that intentionally key on the email allowlist (e.g.
   * letting the owner play any cached custom-voice file in the library
   * regardless of their chosen meditation).
   */
  tier?: UserTier;
  /**
   * Unified-profile aliases (Task #514). Both mirror `tier` exactly —
   * the server emits all three so the client's central
   * `services/userPreferences.ts` module sees one canonical shape
   * regardless of which alias future code keys on. Treated as
   * back-compat shims; callers should still prefer `tier` until the
   * unified profile fully replaces the existing access helpers.
   */
  subscriptionStatus?: UserTier;
  planType?: UserTier;
  /**
   * Communication-preferences (Task #514). Default to `true` on the
   * server when unset (Task #540 — every channel in the
   * Communication Preferences section starts ON, matching the
   * default-on push reminder posture); the client mirrors the same
   * fallback so the toggles render in the ON position immediately.
   */
  marketingEmailConsent?: boolean;
  productEmailConsent?: boolean;
  /**
   * First time the server saw this account. Defaults to the user's
   * `createdAt` for rows that pre-date the column.
   */
  onboardingDate?: string;
  /**
   * Bumped server-side on every authenticated request via
   * `requireAuth`. May be `null` for the brief window between the
   * column landing and the user's first authenticated hit.
   */
  lastActiveDate?: string | null;
  createdAt: string;
}

/**
 * "Has the user used their free generation?" (Task #530.) For free
 * users this answers the literal "1-forever cap" question via the
 * authoritative server flag `freeGenerationUsedForever` when
 * available. The helper name is kept for back-compat with the
 * upgrade-flow call sites that key on it.
 *
 * Resolution order (most → least authoritative):
 *   1. `freeGenerationUsedForever` — Task #530 server flag, free
 *      users only. True iff lifetime counter has hit the cap.
 *   2. `freeGenerationUsed`        — legacy "no remaining quota
 *      RIGHT NOW" flag; on paid users it flips when the cycle is
 *      exhausted, which is also the right answer for the "show
 *      upgrade CTA / hide generate button" call sites.
 *   3. `generationsRemainingThisCycle` / legacy `*ThisMonth`.
 *   4. Marker-based fallback for very old payloads.
 */
export function hasUsedFreeGeneration(user: PublicUser | null): boolean {
  if (!user) return false;
  if (typeof user.freeGenerationUsedForever === "boolean") {
    return user.freeGenerationUsedForever;
  }
  if (typeof user.freeGenerationUsed === "boolean") {
    return user.freeGenerationUsed;
  }
  if (typeof user.generationsRemainingThisCycle === "number") {
    return user.generationsRemainingThisCycle <= 0;
  }
  if (typeof user.generationsRemainingThisMonth === "number") {
    return user.generationsRemainingThisMonth <= 0;
  }
  return Boolean(user.meditationGeneratedAt);
}

export interface AuthResponse {
  token: string;
  user: PublicUser;
}

export interface ApiError {
  error: string;
  message?: string;
}

/**
 * Active device row returned by the server (Task #427). Drives both
 * the "Your devices" Profile section and the device-picker that
 * appears when a sign-in is rejected because the user is already at
 * the device cap.
 */
export interface DeviceInfo {
  deviceId: string;
  label: string;
  /** ISO-8601 timestamp the device first signed in. */
  createdAt: string;
  /** ISO-8601 timestamp of the most recent authenticated request. */
  lastUsedAt: string;
  /** True for the device the current bearer was issued for. */
  isCurrent: boolean;
}

/**
 * Response shape the server returns when sign-in is rejected because
 * the account is already at `MAX_SESSIONS_PER_USER` devices. The HTTP
 * status is 200 (so older clients that don't know about the cap fall
 * through to a generic "no token" error message); new clients must
 * key off the `error === "device_limit_reached"` discriminator and
 * render the device picker.
 */
export interface DeviceLimitReached {
  error: "device_limit_reached";
  message?: string;
  devices: DeviceInfo[];
}

/**
 * Thrown by `apiSignIn` / `apiSignUp` when the server rejects the
 * sign-in because the device cap is full. Carries the device list so
 * the catching screen can render the picker without an extra
 * round-trip. Distinguished from `ApiHttpError` by name + the
 * `devices` field — use `isDeviceLimitError` rather than `instanceof`.
 */
export class DeviceLimitError extends Error {
  readonly name = "DeviceLimitError";
  readonly devices: DeviceInfo[];
  constructor(message: string, devices: DeviceInfo[]) {
    super(message);
    this.devices = devices;
  }
}

export function isDeviceLimitError(err: unknown): err is DeviceLimitError {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: unknown; devices?: unknown };
  return e.name === "DeviceLimitError" && Array.isArray(e.devices);
}

/**
 * Typed HTTP error thrown by the api helpers below whenever the server
 * answers with a non-2xx response. Carrying the numeric `status` and
 * the server's machine-readable `code` (the body's `error` field, e.g.
 * "unauthorized", "premium_required") on the thrown object lets call
 * sites differentiate auth failures from entitlement failures from
 * generic per-item failures without resorting to fragile regex
 * matching on the human-readable message.
 *
 * Background: server returns the same body shape across endpoints —
 *   401: { error: "unauthorized",     message: "Invalid or expired session" }
 *   403: { error: "premium_required", message: "This meditation is part of Premium" }
 * — so by attaching `code = body.error` on the thrown error, the
 * MeditationContext bulk-generate loop can stop the batch early with a
 * "Sign in again" or "Restore Purchases" CTA instead of mass-failing.
 */
export class ApiHttpError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(status: number, code: string | null, message: string) {
    super(message);
    this.name = "ApiHttpError";
    this.status = status;
    this.code = code;
  }
}

/**
 * Type guard for `ApiHttpError`. Use this rather than `instanceof` at
 * call sites — `instanceof` fails across module boundaries / hot
 * reload, but a name + shape check is robust.
 */
export function isApiHttpError(err: unknown): err is ApiHttpError {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: unknown; status?: unknown };
  return e.name === "ApiHttpError" && typeof e.status === "number";
}

async function readJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  if (!text) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`Server returned non-JSON response: ${text.slice(0, 200)}`);
  }
}

/**
 * Helper to build an `ApiHttpError` from a non-2xx response. Reads the
 * standard `{ error, message }` body shape; falls back to the supplied
 * default message if the body is empty or the parser failed.
 *
 * When the body has no structured `error` / `message` (e.g. Express's
 * default HTML 404 from a route the deployed server doesn't know
 * about, or an opaque proxy error), we tack the HTTP status onto the
 * fallback so the user-visible string carries enough signal to
 * diagnose without digging into the network tab. This is what saves
 * us when production is running a stale build that's missing routes
 * the client thinks exist.
 */
async function httpErrorFromResponse(
  res: Response,
  fallbackMessage: string,
): Promise<ApiHttpError> {
  const body = await readJson<ApiError>(res).catch(
    () => ({}) as Partial<ApiError>,
  );
  const code = typeof body.error === "string" ? body.error : null;
  const serverMessage =
    typeof body.message === "string" && body.message.trim()
      ? body.message
      : typeof body.error === "string" && body.error.trim()
        ? body.error
        : null;
  const message = serverMessage ?? `${fallbackMessage} (HTTP ${res.status}).`;
  return new ApiHttpError(res.status, code, message);
}

/**
 * Premium-recovery hook (Task #461). When the client believes the
 * signed-in user is Premium (because the RevenueCat SDK confirmed
 * the entitlement and AuthContext is exposing the optimistic tier
 * override) but a premium-gated server endpoint still answers with
 * `403 premium_required`, we let the registered recovery callback
 * try to converge the server tier — typically by force-refreshing
 * `/me` so the server busts its tier cache. If the callback returns
 * `true`, the api helper retries the original request once.
 *
 * The registry is populated from `app/_layout.tsx` so we don't have
 * to import AuthContext from a low-level service module (which would
 * create a cycle: api.ts is imported by AuthContext indirectly).
 *
 * Returning `false` (or throwing) skips the retry; the original
 * `premium_required` error bubbles to the caller as before.
 */
export type PremiumRecoveryFn = () => Promise<boolean>;
let registeredPremiumRecovery: PremiumRecoveryFn | null = null;
export function registerPremiumRecovery(fn: PremiumRecoveryFn | null): void {
  registeredPremiumRecovery = fn;
}

/**
 * Returns `true` once if a premium-gated 403 from the server should
 * be retried because the client side believes the user is now
 * Premium. Each `Response` object is allowed exactly one recovery
 * attempt — repeated 403s in the same call site fall through.
 *
 * We key on both the HTTP status (403) and the server's
 * machine-readable code (`premium_required`) so a 403 triggered by
 * some other reason (e.g. `account_disabled`) isn't accidentally
 * routed through the premium-recovery path.
 */
async function shouldRetryAfterPremiumRecovery(
  res: Response,
  body: Partial<ApiError>,
): Promise<boolean> {
  if (res.status !== 403) return false;
  if (body.error !== "premium_required") return false;
  const recover = registeredPremiumRecovery;
  if (!recover) return false;
  try {
    return await recover();
  } catch {
    return false;
  }
}

export async function apiSignUp(
  email: string,
  password: string,
  name: string,
  device?: { deviceId: string; deviceLabel: string },
): Promise<AuthResponse> {
  const res = await apiFetch(`${BASE_URL}/api/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, name, ...device }),
  });
  const body = await readJson<
    AuthResponse & ApiError & Partial<DeviceLimitReached>
  >(res);
  if (!res.ok) {
    throw new Error(body.message || body.error || "Sign-up failed");
  }
  if (body.error === "device_limit_reached" && Array.isArray(body.devices)) {
    throw new DeviceLimitError(
      body.message || "You're signed in on too many devices.",
      body.devices,
    );
  }
  return body;
}

/**
 * Update the signed-in user's profile (currently just the display name).
 * Returns the freshly serialized public user so callers can swap their
 * in-memory copy without a follow-up `/me` round-trip.
 */
export async function apiUpdateProfile(
  token: string,
  patch: { name: string },
): Promise<PublicUser> {
  const res = await apiFetch(`${BASE_URL}/api/auth/me`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(patch),
  });
  const body = await readJson<{ user: PublicUser } & ApiError>(res);
  if (!res.ok) {
    throw new Error(body.message || body.error || "Could not update profile");
  }
  return body.user;
}

/**
 * Update the signed-in user's communication preferences (Task #514).
 * Accepts any subset of `{ marketingEmailConsent, productEmailConsent }`.
 * The server stamps a fresh `*UpdatedAt` timestamp for whichever
 * fields were supplied so a future export can prove the consent
 * moment. Returns the freshly serialized public user.
 */
export async function apiUpdatePreferences(
  token: string,
  patch: {
    marketingEmailConsent?: boolean;
    productEmailConsent?: boolean;
  },
): Promise<PublicUser> {
  const res = await apiFetch(`${BASE_URL}/api/auth/me/preferences`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(patch),
  });
  const body = await readJson<{ user: PublicUser } & ApiError>(res);
  if (!res.ok) {
    throw new Error(
      body.message || body.error || "Could not update preferences",
    );
  }
  return body.user;
}

export async function apiSignIn(
  email: string,
  password: string,
  device?: { deviceId: string; deviceLabel: string },
): Promise<AuthResponse> {
  const res = await apiFetch(`${BASE_URL}/api/auth/signin`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, ...device }),
  });
  const body = await readJson<
    AuthResponse & ApiError & Partial<DeviceLimitReached>
  >(res);
  if (!res.ok) {
    throw new Error(body.message || body.error || "Sign-in failed");
  }
  if (body.error === "device_limit_reached" && Array.isArray(body.devices)) {
    throw new DeviceLimitError(
      body.message || "You're signed in on too many devices.",
      body.devices,
    );
  }
  return body;
}

/**
 * Complete a sign-in that previously hit the device cap (Task #427).
 * The server revokes the chosen `revokeDeviceId`, then issues a new
 * session for the supplied device. Throws `DeviceLimitError` again if
 * something raced and the cap is still full.
 */
export async function apiCompletePendingSignIn(args: {
  email: string;
  password: string;
  deviceId: string;
  deviceLabel: string;
  revokeDeviceId: string;
}): Promise<AuthResponse> {
  const res = await apiFetch(`${BASE_URL}/api/auth/signin/complete-pending`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  const body = await readJson<
    AuthResponse & ApiError & Partial<DeviceLimitReached>
  >(res);
  if (!res.ok) {
    throw new Error(body.message || body.error || "Sign-in failed");
  }
  if (body.error === "device_limit_reached" && Array.isArray(body.devices)) {
    throw new DeviceLimitError(
      body.message || "You're still at the device limit.",
      body.devices,
    );
  }
  return body;
}

/**
 * Fetch the signed-in user's active devices (Task #427) for the
 * "Your devices" Profile section.
 */
export async function apiListDevices(token: string): Promise<DeviceInfo[]> {
  const res = await apiFetch(`${BASE_URL}/api/auth/devices`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not load devices");
  }
  const body = await readJson<{ devices: DeviceInfo[] }>(res);
  return body.devices ?? [];
}

/**
 * Revoke one of the signed-in user's other devices. Returns the fresh
 * device list so the caller doesn't need a follow-up `apiListDevices`.
 * The server rejects an attempt to revoke the current device with a
 * `cannot_revoke_current` 400 — surface that as a user-facing message.
 */
export async function apiRevokeDevice(
  token: string,
  deviceId: string,
): Promise<DeviceInfo[]> {
  const res = await apiFetch(
    `${BASE_URL}/api/auth/devices/${encodeURIComponent(deviceId)}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not revoke device");
  }
  const body = await readJson<{ devices: DeviceInfo[] }>(res);
  return body.devices ?? [];
}

/**
 * Reload the signed-in user's public payload from the API server.
 *
 * When `opts.force` is `true`, appends `?refresh=1` so the server
 * busts its per-user tier cache before recomputing the response.
 * Used by the post-purchase / post-restore retry loop in the paywall
 * so the server-stamped `tier` field flips to "premium" without the
 * client having to wait out the 60-second in-process TTL.
 */
export async function apiMe(
  token: string,
  opts?: { force?: boolean },
): Promise<PublicUser> {
  const url =
    opts?.force === true
      ? `${BASE_URL}/api/auth/me?refresh=1`
      : `${BASE_URL}/api/auth/me`;
  const res = await apiFetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const body = await readJson<{ user: PublicUser } & ApiError>(res);
  if (!res.ok) {
    throw new Error(body.message || body.error || "Could not load profile");
  }
  return body.user;
}

/**
 * Request a password-reset email (Task #292).
 *
 * The server intentionally always responds 200 — even for unknown
 * addresses — so we can't tell from the response whether the user
 * exists. Render a neutral confirmation message regardless.
 */
export async function apiForgotPassword(email: string): Promise<void> {
  const res = await apiFetch(`${BASE_URL}/api/auth/forgot-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
  if (!res.ok) {
    const body = await readJson<ApiError>(res).catch(() => ({}) as ApiError);
    throw new Error(
      body.message || body.error || "Could not start password reset",
    );
  }
}

/**
 * Complete the password reset with the raw token from the email
 * deep link. Returns the same shape as `/signin` so the client can
 * sign the user straight in. Throws an `ApiHttpError` on invalid /
 * expired / used tokens (status 400, code "invalid_token") so the
 * UI can render the dedicated "this link is no longer valid" state.
 */
export async function apiResetPassword(
  token: string,
  password: string,
): Promise<AuthResponse> {
  const res = await apiFetch(`${BASE_URL}/api/auth/reset-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, password }),
  });
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Password reset failed");
  }
  return readJson<AuthResponse>(res);
}

export async function apiSignOut(token: string): Promise<void> {
  const res = await apiFetch(`${BASE_URL}/api/auth/signout`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok && res.status !== 401) {
    const body = await readJson<ApiError>(res);
    throw new Error(body.message || body.error || "Sign-out failed");
  }
}

/**
 * Permanently delete the signed-in user's account (Task #377 — App
 * Store Guideline 5.1.1(v)). The server tears down the user row and
 * its dependent data (sessions, password resets, custom voice on
 * ElevenLabs, cloud audio renders, on-disk audio cache). Any active
 * App Store / Play Store subscription is NOT cancelled by this call —
 * the user has to do that from the storefront. The Profile screen's
 * confirmation dialog spells that out before this function is ever
 * reached.
 *
 * Any non-2xx — including 401 — is thrown as an `ApiHttpError`.
 * Unlike `apiSignOut`, we deliberately do NOT swallow 401 here:
 * if the bearer was rejected, the account row still exists on the
 * server, and clearing local state would falsely tell the user
 * their account had been deleted. The caller should surface the
 * error and ask the user to sign in again before retrying — that's
 * also what the App Store guideline expects (the in-app delete must
 * actually delete; "we signed you out, your data is still there"
 * is a rejection-worthy bait-and-switch).
 */
export async function apiDeleteAccount(token: string): Promise<void> {
  const res = await apiFetch(`${BASE_URL}/api/auth/account`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Account deletion failed");
  }
}

export interface CloneVoiceResponse {
  voice_id: string;
  voice_name: string;
  chosen_meditation_id: string | null;
}

export async function apiCloneVoice(
  token: string,
  audioBase64: string,
  /**
   * Meditation to attach as the user's chosen-meditation when the clone
   * succeeds. Required for the free-trial upgrade flow (the saved voice
   * is anchored to one specific meditation that's then generated for
   * free). Pass `null` for the Premium voice-record flow (Task #342),
   * where the user is just saving / replacing their voice — no
   * meditation gets stamped or generated as a side-effect.
   */
  meditationId: string | null,
  name?: string,
  /**
   * Mime type of the recorded sample (e.g. "audio/webm", "audio/mp4").
   * Forwarded to the server so the multipart upload to ElevenLabs is
   * labeled correctly instead of always being sent as audio/webm
   * (Task #74). Optional for back-compat with older callers; the server
   * defaults to audio/webm when missing.
   */
  audioMimeType?: string,
): Promise<CloneVoiceResponse> {
  const res = await apiFetch(`${BASE_URL}/api/meditations/clone-voice`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      name,
      description: "Custom voice for Romans 12:2 meditation app",
      audioBase64,
      // Server treats `meditationId` as optional — only stamps
      // `chosenMeditationId` when present (see clone-voice route).
      meditationId: meditationId ?? undefined,
      audioMimeType,
    }),
  });
  const body = await readJson<CloneVoiceResponse & ApiError>(res);
  if (!res.ok) {
    throw new Error(body.message || body.error || "Voice cloning failed");
  }
  return body;
}

export async function apiGenerateAudio(
  token: string,
  meditationId: string,
  runId?: string | null,
): Promise<ArrayBuffer> {
  const doFetch = () =>
    apiFetch(`${BASE_URL}/api/meditations/generate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(
        runId ? { meditationId, runId } : { meditationId },
      ),
    });
  let res = await doFetch();
  if (!res.ok) {
    // Premium-gated 403s get one shot at recovery (Task #461): if
    // the client believes the user is Premium (RC SDK confirmed),
    // we kick the server tier cache and retry once before
    // surfacing the failure to the bulk-generate loop. The bulk
    // loop already branches on status / code (401 → re-auth,
    // 403+premium_required → restore purchases) so anything that
    // survives the retry continues to flow through that path.
    const peek = await res.clone().json().catch(() => ({}));
    if (await shouldRetryAfterPremiumRecovery(res, peek)) {
      res = await doFetch();
    }
  }
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Audio generation failed");
  }
  return res.arrayBuffer();
}

export async function apiDeleteVoice(token: string): Promise<void> {
  const res = await apiFetch(`${BASE_URL}/api/meditations/voice`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const body = await readJson<ApiError>(res);
    throw new Error(body.message || body.error || "Voice removal failed");
  }
}

/**
 * Render a short TTS preview clip in the user's freshly-cloned voice
 * (Task #538). Used by the post-record review-sample screen so the
 * user can hear themselves before committing the voice to their
 * account / generating a meditation.
 *
 * The server requires that the supplied `voiceId` belongs to the
 * caller (the clone-voice route stamps the caller's user id into the
 * ElevenLabs voice metadata) so this is safe to expose under the
 * standard auth middleware. Returns the raw MP3 bytes.
 */
export async function apiPreviewClonedVoice(
  token: string,
  voiceId: string,
): Promise<ArrayBuffer> {
  const res = await apiFetch(`${BASE_URL}/api/meditations/preview-voice`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ voiceId }),
  });
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Voice preview failed");
  }
  return res.arrayBuffer();
}

/**
 * Delete a specific ElevenLabs voice by id (Task #538). Used by the
 * review-sample screen's "Record Again" path to clean up the orphan
 * clone we just created — without this call ElevenLabs would
 * accumulate one zombie voice per Record Again tap. The server only
 * allows deletion of voices that belong to the caller; failures are
 * deliberately swallowed by the client (the orphan is a billing /
 * housekeeping concern, not a user-blocking error).
 */
export async function apiDeleteVoiceById(
  token: string,
  voiceId: string,
): Promise<void> {
  const res = await apiFetch(
    `${BASE_URL}/api/meditations/voice/${encodeURIComponent(voiceId)}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  if (!res.ok) {
    const body = await readJson<ApiError>(res);
    throw new Error(body.message || body.error || "Voice removal failed");
  }
}

/**
 * One stored meditation render belonging to the signed-in user. Returned
 * by `apiListUserAudio` so the rehydrate flow can decide which tracks
 * are missing locally and need a download (vs. a full ElevenLabs
 * regeneration).
 */
export interface UserAudioAssetSummary {
  meditationId: string;
  voiceId: string;
  textHash: string;
  renderVersion: number;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
}

/**
 * One entry in the "needs-update" response. The server flags a
 * meditation as needing an update when its current text differs from
 * every render the user has under their CURRENT custom voice.
 */
export interface NeedsUpdateMeditation {
  id: string;
  title: string;
}

/**
 * Fetch the list of meditations whose text has changed since the
 * signed-in user last rendered them in their own voice. Returns an
 * empty list for free users, users without a custom voice, and users
 * whose library is fully up-to-date.
 *
 * Throws on network / 5xx so callers can quietly retry; treats 401 as
 * an empty list (the auth context will handle the redirect).
 */
export async function apiListNeedsUpdate(
  token: string,
): Promise<NeedsUpdateMeditation[]> {
  const res = await apiFetch(`${BASE_URL}/api/meditations/needs-update`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) return [];
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not load needs-update");
  }
  const body = await readJson<{ meditations: NeedsUpdateMeditation[] }>(res);
  return body.meditations ?? [];
}

export async function apiListUserAudio(
  token: string,
): Promise<UserAudioAssetSummary[]> {
  const res = await apiFetch(`${BASE_URL}/api/meditations/audio`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not list audio");
  }
  const body = await readJson<{ assets: UserAudioAssetSummary[] }>(res);
  return body.assets ?? [];
}

/**
 * Download the bytes for a single stored render. Used by the rehydrate
 * flow to populate the on-device cache without spending an ElevenLabs
 * credit. Throws on 404 / 500 so the caller can fall back gracefully
 * (e.g. silently skip and try again later).
 */
export async function apiFetchUserAudio(
  token: string,
  meditationId: string,
): Promise<ArrayBuffer> {
  const doFetch = () =>
    apiFetch(
      `${BASE_URL}/api/meditations/audio/${encodeURIComponent(meditationId)}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
  let res = await doFetch();
  if (!res.ok) {
    // Same one-shot premium recovery as `apiGenerateAudio` (Task
    // #461): the rehydrate flow can race a fresh upgrade and hit
    // the server before its tier cache has flipped — retry once
    // after the registered recovery callback bumps the cache.
    const peek = await res.clone().json().catch(() => ({}));
    if (await shouldRetryAfterPremiumRecovery(res, peek)) {
      res = await doFetch();
    }
  }
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not fetch audio");
  }
  return res.arrayBuffer();
}

// ─── Server-backed favorites (Task #536) ─────────────────────────────────

/**
 * Fetch the signed-in user's favorited meditation ids from the
 * server. Returns an empty list for users who have never favorited
 * anything. Treats 401 as an empty list — the auth context will
 * handle the redirect; the favorites layer treats it as "no server
 * truth available, fall back to local cache".
 */
export async function apiListFavorites(token: string): Promise<string[]> {
  const res = await apiFetch(`${BASE_URL}/api/favorites`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) return [];
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not load favorites");
  }
  const body = await readJson<{ favoriteIds: string[] }>(res);
  return Array.isArray(body.favoriteIds) ? body.favoriteIds : [];
}

/**
 * Idempotently mark a meditation as favorited on the server. Safe to
 * call repeatedly — the server uses ON CONFLICT DO NOTHING so a
 * double-tap on a flaky network never errors.
 */
export async function apiAddFavorite(
  token: string,
  meditationId: string,
): Promise<void> {
  const res = await apiFetch(
    `${BASE_URL}/api/favorites/${encodeURIComponent(meditationId)}`,
    {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not add favorite");
  }
}

/**
 * Idempotently remove a favorite on the server. Safe to call even if
 * the row doesn't exist — the server returns 200 either way so the
 * client doesn't need to pre-check.
 */
export async function apiRemoveFavorite(
  token: string,
  meditationId: string,
): Promise<void> {
  const res = await apiFetch(
    `${BASE_URL}/api/favorites/${encodeURIComponent(meditationId)}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not remove favorite");
  }
}

// ─── Read-along word timings (Task #537) ──────────────────────────────────
//
// Sibling JSON file persisted next to every rendered MP3. Both endpoints
// return 404 when the timings file is missing (e.g. the audio was
// rendered before the timings pipeline existed) — callers MUST treat
// that as "no timings available" and fall back to the proportional
// highlighter on the client. Network errors are surfaced as `null` for
// the same reason: the player must keep working when the only loss is
// the per-word highlight precision.

export async function apiFetchDefaultTimings(
  token: string,
  meditationId: string,
  voiceType: "female" | "male",
): Promise<WordTimingsPayload | null> {
  let res: Response;
  try {
    res = await apiFetch(
      `${BASE_URL}/api/meditations/${encodeURIComponent(meditationId)}/audio/${voiceType}/timings`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
  } catch {
    return null;
  }
  if (!res.ok) return null;
  const body = await readJson<unknown>(res).catch(() => null);
  return isValidWordTimingsPayload(body) ? body : null;
}

export async function apiFetchUserTimings(
  token: string,
  meditationId: string,
): Promise<WordTimingsPayload | null> {
  let res: Response;
  try {
    res = await apiFetch(
      `${BASE_URL}/api/meditations/audio/${encodeURIComponent(meditationId)}/timings`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
  } catch {
    return null;
  }
  if (!res.ok) return null;
  const body = await readJson<unknown>(res).catch(() => null);
  return isValidWordTimingsPayload(body) ? body : null;
}

// ─── Meditation library (Task #347) ───────────────────────────────────────

/**
 * Public-list shape returned by `GET /api/meditations`. The server is
 * the source of truth for the meditation library — we keep the
 * narrower set of fields here that the mobile app needs at read time
 * (admin-only fields like createdAt/sortOrder are exposed via the
 * separate admin endpoints below).
 */
export interface PublicMeditation {
  id: string;
  title: string;
  scripture: string;
  text: string;
  category: string;
  isFree: boolean;
  isPremium: boolean;
  isActive: boolean;
  sortOrder: number;
  imageUrl: string | null;
  textVersion: string;
}

/**
 * Fetch the master meditation list from the server. Public endpoint
 * — no token required. Returned items are already filtered to active
 * rows by the server, sorted by `sortOrder`.
 */
export async function apiListMeditations(): Promise<PublicMeditation[]> {
  const res = await apiFetch(`${BASE_URL}/api/meditations`);
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not load meditations");
  }
  const body = await readJson<{ meditations: PublicMeditation[] }>(res);
  return body.meditations ?? [];
}

/**
 * Resolve a server-relative imageUrl ("/api/meditations/image/...")
 * into an absolute URL the React Native `Image` component can load.
 * Returns null when there's no key.
 */
export function meditationImageAbsoluteUrl(
  imageUrl: string | null,
): string | null {
  if (!imageUrl) return null;
  if (imageUrl.startsWith("http://") || imageUrl.startsWith("https://")) {
    return imageUrl;
  }
  return `${BASE_URL}${imageUrl}`;
}

// ─── Admin meditation library (owner-only, Task #347) ─────────────────────

export type DefaultVoiceType = "female" | "male";

/**
 * Admin row — extends the public shape with the cloud-audio status
 * for both default voices (so the admin UI can render per-voice
 * badges) plus the raw storage key (so the admin can detect a
 * still-attached image after edit).
 */
export interface AdminMeditation extends PublicMeditation {
  imageStorageKey: string | null;
  audio: { female: boolean; male: boolean };
  createdAt: string;
  updatedAt: string;
}

export async function apiAdminListMeditations(
  token: string,
): Promise<AdminMeditation[]> {
  const res = await apiFetch(`${BASE_URL}/api/admin/meditations`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not load meditations");
  }
  const body = await readJson<{ meditations: AdminMeditation[] }>(res);
  return body.meditations ?? [];
}

export interface AdminMeditationInput {
  id?: string;
  title: string;
  scripture: string;
  text: string;
  category: string;
  isFree?: boolean;
  isPremium?: boolean;
  isActive?: boolean;
  sortOrder?: number;
  imageStorageKey?: string | null;
}

export async function apiAdminCreateMeditation(
  token: string,
  input: AdminMeditationInput,
): Promise<AdminMeditation> {
  const res = await apiFetch(`${BASE_URL}/api/admin/meditations`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not create meditation");
  }
  const body = await readJson<{ meditation: AdminMeditation }>(res);
  return body.meditation;
}

export type AdminMeditationPatch = Partial<Omit<AdminMeditationInput, "id">>;

export async function apiAdminUpdateMeditation(
  token: string,
  id: string,
  patch: AdminMeditationPatch,
): Promise<{ meditation: AdminMeditation; audioInvalidated: boolean }> {
  const res = await apiFetch(
    `${BASE_URL}/api/admin/meditations/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(patch),
    },
  );
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not update meditation");
  }
  return readJson<{
    meditation: AdminMeditation;
    audioInvalidated: boolean;
  }>(res);
}

export async function apiAdminDeleteMeditation(
  token: string,
  id: string,
): Promise<void> {
  const res = await apiFetch(
    `${BASE_URL}/api/admin/meditations/${encodeURIComponent(id)}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not delete meditation");
  }
}

export type AdminVoiceRegenerateResult = {
  ok: boolean;
  reason?: string;
};

export async function apiAdminRegenerateMeditation(
  token: string,
  id: string,
): Promise<{
  id: string;
  results: Record<DefaultVoiceType, AdminVoiceRegenerateResult>;
}> {
  const res = await apiFetch(
    `${BASE_URL}/api/admin/meditations/${encodeURIComponent(id)}/regenerate`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not regenerate audio");
  }
  return readJson<{
    id: string;
    results: Record<DefaultVoiceType, AdminVoiceRegenerateResult>;
  }>(res);
}

export interface AdminBatchJob {
  status: "idle" | "running" | "complete" | "failed";
  startedAt: string | null;
  finishedAt: string | null;
  total: number;
  completed: number;
  generated: number;
  failed: number;
  currentMeditationId: string | null;
  errors: { meditationId: string; voiceType: DefaultVoiceType; reason: string }[];
}

export async function apiAdminRegenerateAll(
  token: string,
): Promise<AdminBatchJob> {
  const res = await apiFetch(
    `${BASE_URL}/api/admin/meditations/regenerate-all`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  // 202 (kicked off) and 409 (already running) both carry the job state.
  if (!res.ok && res.status !== 409) {
    throw await httpErrorFromResponse(
      res,
      "Could not start batch regenerate",
    );
  }
  const body = await readJson<{ batchJob: AdminBatchJob }>(res);
  return body.batchJob;
}

export async function apiAdminRegenerateAllStatus(
  token: string,
): Promise<AdminBatchJob> {
  const res = await apiFetch(
    `${BASE_URL}/api/admin/meditations/regenerate-all/status`,
    {
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not load batch status");
  }
  const body = await readJson<{ batchJob: AdminBatchJob }>(res);
  return body.batchJob;
}

/**
 * Single-step server-side image upload: post the bytes (as base64)
 * along with the meditation id + content type. The server writes
 * them straight into App Storage and returns the storage key the
 * admin then attaches via create/update.
 *
 * (Originally this was a two-step "ask for a presigned PUT URL, then
 * PUT bytes there" flow, but the server cannot mint v4 signed URLs
 * with the Replit App Storage sidecar's external_account credentials.
 * One round-trip is also nicer on flaky networks.)
 */
export async function apiAdminUploadImage(
  token: string,
  meditationId: string,
  contentType: string,
  base64: string,
): Promise<{ storageKey: string; contentType: string }> {
  const res = await apiFetch(
    `${BASE_URL}/api/admin/meditations/image-upload`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ meditationId, contentType, base64 }),
    },
  );
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not upload image");
  }
  return readJson<{ storageKey: string; contentType: string }>(res);
}

/**
 * Owner-only: zero a user's free + paid generation counters by email.
 * Returns the updated counters so the admin UI can show "you reset
 * <email> — they now have 0/2 free and 0/50 paid this month".
 */
export interface AdminResetUserGenerationsResult {
  ok: true;
  user: {
    id: string;
    email: string;
    freeGenerationsUsed: number;
    paidGenerationsCount: number;
    paidGenerationsMonthKey: string | null;
  };
}

export async function apiAdminResetUserGenerations(
  token: string,
  email: string,
): Promise<AdminResetUserGenerationsResult> {
  const res = await apiFetch(
    `${BASE_URL}/api/admin/meditations/reset-user-generations`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ email }),
    },
  );
  if (!res.ok) {
    throw await httpErrorFromResponse(
      res,
      "Could not reset generation counters",
    );
  }
  return readJson<AdminResetUserGenerationsResult>(res);
}

// ─── Admin: manage users (Task #370) ──────────────────────────────────────
//
// Owner-only support tools for resetting a user's password and zeroing
// out their generation quotas. Both client functions mirror the same
// owner-gating contract the server enforces — non-owners get a 403
// from the server, and the mobile UI never surfaces the entry point
// to anyone but the owner.

export interface AdminUserView {
  id: string;
  email: string;
  name: string | null;
  tier: UserTier;
  freeGenerationsUsed: number;
  paidGenerationsCount: number;
  paidGenerationsMonthKey: string | null;
}

/**
 * Look a user up by exact email (case-insensitive). Returns the
 * minimal "result card" view the admin screen renders. Throws a 404
 * `ApiHttpError` when no row matches.
 */
export async function apiAdminLookupUser(
  token: string,
  email: string,
): Promise<AdminUserView> {
  const url = `${BASE_URL}/api/admin/users/lookup?email=${encodeURIComponent(
    email,
  )}`;
  const res = await apiFetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not look up user");
  }
  const body = await readJson<{ user: AdminUserView }>(res);
  return body.user;
}

/**
 * Reset the target user's password to a value the owner picks. The
 * server validates the new password against the same rules as signup,
 * hashes it with scrypt, writes the new hash, and revokes ALL existing
 * sessions belonging to that user. Response carries the refreshed
 * user view (never the password) so the screen can re-render the
 * "Looked up" card without a follow-up round-trip.
 */
export async function apiAdminSetUserPassword(
  token: string,
  email: string,
  newPassword: string,
): Promise<AdminUserView> {
  const res = await apiFetch(`${BASE_URL}/api/admin/users/set-password`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ email, password: newPassword }),
  });
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not reset password");
  }
  const body = await readJson<{ ok: true; user: AdminUserView }>(res);
  return body.user;
}

// Richer view used by the paginated list endpoint. Includes createdAt
// and a grouped `usage` object. Kept separate from `AdminUserView` so
// the existing lookup / set-password client contract stays untouched.
export interface AdminUserListItem {
  id: string;
  email: string;
  name: string | null;
  tier: UserTier;
  createdAt: string;
  usage: {
    freeGenerationsUsed: number;
    paidGenerationsCount: number;
    paidGenerationsMonthKey: string | null;
  };
}

export interface AdminUserListPage {
  users: AdminUserListItem[];
  hasMore: boolean;
  nextOffset: number | null;
}

/**
 * Owner-only paginated list of users, newest sign-ups first. Page size
 * is fixed server-side (50). Pass `offset` to advance; the response's
 * `nextOffset` is the value to pass next, or `null` when the list is
 * exhausted.
 */
export async function apiAdminListUsers(
  token: string,
  offset = 0,
): Promise<AdminUserListPage> {
  const url = `${BASE_URL}/api/admin/users?offset=${encodeURIComponent(
    String(offset),
  )}`;
  const res = await apiFetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not load users");
  }
  return readJson<AdminUserListPage>(res);
}

// ─── Owner-only analytics summary ─────────────────────────────────────────
//
// Flat snapshot of the headline counters surfaced on the admin
// screen. Backed by the existing `analytics_events` table plus a
// `users` count — see `artifacts/api-server/src/routes/adminAnalytics.ts`.

export interface AdminAnalyticsSummary {
  totalUsers: number;
  totalMeditationsStarted: number;
  totalMeditationsCompleted: number;
  /** Ratio in [0, 1]. `0` when no meditations have started yet. */
  completionRate: number;
  totalSubscriptionsStarted: number;
  /** Distinct signed-in users with any event in the last 24h. */
  activeUsers24h: number;
  /** Distinct signed-in users with any event in the last 7 days. */
  activeUsers7d: number;
}

export async function apiAdminAnalyticsSummary(
  token: string,
): Promise<AdminAnalyticsSummary> {
  const res = await apiFetch(`${BASE_URL}/api/admin/analytics/summary`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not load analytics");
  }
  return readJson<AdminAnalyticsSummary>(res);
}

// ─── Support intake (Task #409) ───────────────────────────────────────────
//
// Posts a contact-support form submission to the server. The request is
// open to anyone — the bearer is sent only when present so the server
// can stamp the row with the signed-in user's id, but a missing /
// expired token never blocks the submission.

export interface SupportSubmission {
  name: string;
  email: string;
  message: string;
  appVersion: string;
  platform: string;
}

export async function apiSubmitSupport(
  submission: SupportSubmission,
  token: string | null,
): Promise<{ id: string }> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await apiFetch(`${BASE_URL}/api/support`, {
    method: "POST",
    headers,
    body: JSON.stringify(submission),
  });
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not send your message");
  }
  const body = await readJson<{ ok: true; id: string }>(res);
  return { id: body.id };
}

/**
 * Owner-only: pull the most recent support submissions for review in
 * the in-app support inbox. Returns rows newest-first; the server caps
 * the response so this never has to paginate for the volume we expect.
 */
export interface AdminSupportRequestView {
  id: string;
  userId: string | null;
  name: string;
  replyEmail: string;
  message: string;
  appVersion: string;
  platform: string;
  createdAt: string;
}

export async function apiAdminListSupport(
  token: string,
): Promise<AdminSupportRequestView[]> {
  const res = await apiFetch(`${BASE_URL}/api/admin/support`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not load support inbox");
  }
  const body = await readJson<{ requests: AdminSupportRequestView[] }>(res);
  return body.requests ?? [];
}

// ─── Owner-only marketing & product-update emails (Task #519) ─────────────
//
// Backed by `routes/adminMarketingEmails.ts`. The owner-only "Marketing
// emails" screen under Profile → Owner Tools uses these to:
//   - preview the audience size before composing,
//   - dry-run a send so each recipient is rendered + audited but no real
//     email leaves the server,
//   - fire the real campaign,
//   - and pull the most recent send-log rows for an audit trail.

export type MarketingEmailType = "marketing" | "product";

/**
 * Discriminator written into `email_send_log.kind`. Mirrors the server's
 * `EMAIL_KIND` map so the recent-sends list can render a friendly label
 * without re-deriving from the campaign type.
 */
export type MarketingEmailKind =
  | "marketing_encouragement"
  | "product_update";

export interface MarketingRecipient {
  userId: string;
  email: string;
  /** ISO-8601 — when the user flipped the matching consent toggle on. */
  consentChangedAt: string;
}

export interface MarketingRecipientsResponse {
  type: MarketingEmailType;
  total: number;
  recipients: MarketingRecipient[];
}

export interface MarketingSendPayload {
  type: MarketingEmailType;
  subject: string;
  headline: string;
  body: string;
  /** Product-update only — the route rejects these on `marketing` sends. */
  ctaLabel?: string;
  ctaUrl?: string;
  /** When true the server walks the audience + writes `skipped` log rows
   *  with reason `dry_run`, but does NOT hand anything to Resend. */
  dryRun?: boolean;
}

export interface MarketingSendResponse {
  type: MarketingEmailType;
  dryRun: boolean;
  total: number;
  delivered: number;
  skipped: number;
  failed: number;
}

export type MarketingLogStatus = "delivered" | "skipped" | "failed";

export interface MarketingLogEntry {
  id: string;
  userId: string | null;
  email: string;
  kind: MarketingEmailKind;
  subject: string;
  /** Composer payload snapshotted at send time (Task #524). Null for
   *  rows written before that column existed — those still render in
   *  the recent-sends list, they just can't repopulate the body. */
  headline: string | null;
  body: string | null;
  ctaLabel: string | null;
  ctaUrl: string | null;
  status: MarketingLogStatus;
  reason: string | null;
  consentChangedAt: string | null;
  sentAt: string;
}

/** Saved composer state (Task #524). The owner can save the current
 *  composer as a named draft and reload it later. Stored server-side
 *  so a draft saved on one device shows up on another. */
export interface MarketingEmailDraft {
  id: string;
  name: string;
  type: MarketingEmailType;
  subject: string;
  headline: string;
  body: string;
  ctaLabel: string | null;
  ctaUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MarketingDraftPayload {
  name: string;
  type: MarketingEmailType;
  subject: string;
  headline: string;
  body: string;
  ctaLabel?: string | null;
  ctaUrl?: string | null;
}

export interface MarketingLogResponse {
  total: number;
  entries: MarketingLogEntry[];
}

export async function apiAdminMarketingRecipients(
  token: string,
  type: MarketingEmailType,
): Promise<MarketingRecipientsResponse> {
  const url = `${BASE_URL}/api/admin/marketing-emails/recipients?type=${encodeURIComponent(
    type,
  )}`;
  const res = await apiFetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not load recipients");
  }
  return readJson<MarketingRecipientsResponse>(res);
}

export async function apiAdminMarketingSend(
  token: string,
  payload: MarketingSendPayload,
): Promise<MarketingSendResponse> {
  const res = await apiFetch(`${BASE_URL}/api/admin/marketing-emails/send`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not send the campaign");
  }
  return readJson<MarketingSendResponse>(res);
}

export interface MarketingSendTestPayload {
  type: MarketingEmailType;
  subject: string;
  headline: string;
  body: string;
  /** Product-update only — the route rejects these on `marketing` sends. */
  ctaLabel?: string;
  ctaUrl?: string;
}

export interface MarketingSendTestResponse {
  /** The owner's own email — the only address the test send targets. */
  to: string;
  subject: string;
  delivered: boolean;
  /** Populated when the send was a no-op or rejected (e.g.
   *  "not_configured" when Resend isn't wired up locally). */
  reason: string | null;
}

/**
 * Deliver a copy of the campaign to the owner's own email only —
 * lets the operator eyeball what subscribers will see in their
 * inbox before pulling the trigger on a real broadcast. Does NOT
 * write to the audit log; preview-to-self is operator workflow,
 * not a campaign delivery.
 */
export async function apiAdminMarketingSendTest(
  token: string,
  payload: MarketingSendTestPayload,
): Promise<MarketingSendTestResponse> {
  const res = await apiFetch(
    `${BASE_URL}/api/admin/marketing-emails/send-test`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    },
  );
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not send the preview email");
  }
  return readJson<MarketingSendTestResponse>(res);
}

export async function apiAdminMarketingLog(
  token: string,
  limit = 50,
): Promise<MarketingLogEntry[]> {
  const url = `${BASE_URL}/api/admin/marketing-emails/log?limit=${encodeURIComponent(
    String(limit),
  )}`;
  const res = await apiFetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not load the send log");
  }
  const body = await readJson<MarketingLogResponse>(res);
  return body.entries ?? [];
}

interface MarketingDraftsResponse {
  total: number;
  drafts: MarketingEmailDraft[];
}

interface MarketingDraftCreateResponse {
  draft: MarketingEmailDraft;
}

export async function apiAdminMarketingDraftsList(
  token: string,
): Promise<MarketingEmailDraft[]> {
  const res = await apiFetch(`${BASE_URL}/api/admin/marketing-emails/drafts`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not load saved drafts");
  }
  const body = await readJson<MarketingDraftsResponse>(res);
  return body.drafts ?? [];
}

export async function apiAdminMarketingDraftCreate(
  token: string,
  payload: MarketingDraftPayload,
): Promise<MarketingEmailDraft> {
  const res = await apiFetch(`${BASE_URL}/api/admin/marketing-emails/drafts`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not save draft");
  }
  const body = await readJson<MarketingDraftCreateResponse>(res);
  return body.draft;
}

export async function apiAdminMarketingDraftUpdate(
  token: string,
  id: string,
  payload: MarketingDraftPayload,
): Promise<MarketingEmailDraft> {
  const res = await apiFetch(
    `${BASE_URL}/api/admin/marketing-emails/drafts/${encodeURIComponent(id)}`,
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    },
  );
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not update draft");
  }
  const body = await readJson<MarketingDraftCreateResponse>(res);
  return body.draft;
}

export async function apiAdminMarketingDraftDelete(
  token: string,
  id: string,
): Promise<void> {
  const res = await apiFetch(
    `${BASE_URL}/api/admin/marketing-emails/drafts/${encodeURIComponent(id)}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  if (!res.ok) {
    throw await httpErrorFromResponse(res, "Could not delete draft");
  }
}

