/**
 * Shared API client constants for the Romans 12:2 mobile app.
 */

export const BASE_URL = `https://${process.env.EXPO_PUBLIC_DOMAIN}`;

export type UserTier = "free" | "premium";

export interface PublicUser {
  id: string;
  email: string;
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
   * Server-computed authoritative lock flag. Allowlisted "unlimited" emails
   * (e.g. the project owner) always read as `false` here regardless of the
   * raw markers. Newer servers always include it; we keep the marker-based
   * fallback below for older payloads.
   */
  freeGenerationUsed?: boolean;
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
  createdAt: string;
}

/**
 * Mirrors the server-side `hasUsedFreeGeneration` helper. Prefers the
 * authoritative `freeGenerationUsed` flag when the server provides it
 * (which also encodes the unlimited-email allowlist) and otherwise falls
 * back to the `meditationGeneratedAt` marker. We deliberately do NOT
 * treat `customVoiceId + chosenMeditationId` as a lock — see the field
 * doc above.
 */
export function hasUsedFreeGeneration(user: PublicUser | null): boolean {
  if (!user) return false;
  if (typeof user.freeGenerationUsed === "boolean") {
    return user.freeGenerationUsed;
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

async function readJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  if (!text) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`Server returned non-JSON response: ${text.slice(0, 200)}`);
  }
}

export async function apiSignUp(
  email: string,
  password: string,
): Promise<AuthResponse> {
  const res = await fetch(`${BASE_URL}/api/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const body = await readJson<AuthResponse & ApiError>(res);
  if (!res.ok) {
    throw new Error(body.message || body.error || "Sign-up failed");
  }
  return body;
}

export async function apiSignIn(
  email: string,
  password: string,
): Promise<AuthResponse> {
  const res = await fetch(`${BASE_URL}/api/auth/signin`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const body = await readJson<AuthResponse & ApiError>(res);
  if (!res.ok) {
    throw new Error(body.message || body.error || "Sign-in failed");
  }
  return body;
}

export async function apiMe(token: string): Promise<PublicUser> {
  const res = await fetch(`${BASE_URL}/api/auth/me`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const body = await readJson<{ user: PublicUser } & ApiError>(res);
  if (!res.ok) {
    throw new Error(body.message || body.error || "Could not load profile");
  }
  return body.user;
}

export async function apiSignOut(token: string): Promise<void> {
  const res = await fetch(`${BASE_URL}/api/auth/signout`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok && res.status !== 401) {
    const body = await readJson<ApiError>(res);
    throw new Error(body.message || body.error || "Sign-out failed");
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
  meditationId: string,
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
  const res = await fetch(`${BASE_URL}/api/meditations/clone-voice`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      name,
      description: "Custom voice for Romans 12:2 meditation app",
      audioBase64,
      meditationId,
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
): Promise<ArrayBuffer> {
  const res = await fetch(`${BASE_URL}/api/meditations/generate`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ meditationId }),
  });
  if (!res.ok) {
    const body = await readJson<ApiError>(res);
    throw new Error(body.message || body.error || "Audio generation failed");
  }
  return res.arrayBuffer();
}

export async function apiDeleteVoice(token: string): Promise<void> {
  const res = await fetch(`${BASE_URL}/api/meditations/voice`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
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

export async function apiListUserAudio(
  token: string,
): Promise<UserAudioAssetSummary[]> {
  const res = await fetch(`${BASE_URL}/api/meditations/audio`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const body = await readJson<ApiError>(res);
    throw new Error(body.message || body.error || "Could not list audio");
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
  const res = await fetch(
    `${BASE_URL}/api/meditations/audio/${encodeURIComponent(meditationId)}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!res.ok) {
    const body = await readJson<ApiError>(res);
    throw new Error(body.message || body.error || "Could not fetch audio");
  }
  return res.arrayBuffer();
}
