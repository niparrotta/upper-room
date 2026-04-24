/**
 * Shared API client constants for the Romans 12:2 mobile app.
 */

export const BASE_URL = `https://${process.env.EXPO_PUBLIC_DOMAIN}`;

export interface PublicUser {
  id: string;
  email: string;
  customVoiceId: string | null;
  customVoiceName: string | null;
  chosenMeditationId: string | null;
  /**
   * Timestamp of the user's one and only free TTS generation.
   * Once set, the server rejects any further generate / clone-voice attempts.
   * Pre-existing users with both `customVoiceId` and `chosenMeditationId`
   * are also treated as locked even if this field is null (server-side
   * back-compat — `hasUsedFreeGeneration`).
   */
  meditationGeneratedAt: string | null;
  /**
   * Server-computed authoritative lock flag. Allowlisted "unlimited" emails
   * (e.g. the project owner) always read as `false` here regardless of the
   * raw markers. Newer servers always include it; we keep the legacy
   * marker-based fallback below for older payloads.
   */
  freeGenerationUsed?: boolean;
  createdAt: string;
}

/**
 * Mirrors the server-side `hasUsedFreeGeneration` helper. Prefers the
 * authoritative `freeGenerationUsed` flag when the server provides it
 * (which also encodes the unlimited-email allowlist) and otherwise falls
 * back to the legacy marker-based check.
 */
export function hasUsedFreeGeneration(user: PublicUser | null): boolean {
  if (!user) return false;
  if (typeof user.freeGenerationUsed === "boolean") {
    return user.freeGenerationUsed;
  }
  if (user.meditationGeneratedAt) return true;
  return Boolean(user.customVoiceId && user.chosenMeditationId);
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
