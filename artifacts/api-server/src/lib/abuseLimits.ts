/**
 * Centralized abuse / cost-control limits (task-383).
 * ────────────────────────────────────────────────────
 *
 * Every hard ceiling that protects us from a malicious or buggy client
 * driving up ElevenLabs spend lives here. The single source of truth
 * makes it easy to audit "what stops a bot?" and to retune in one
 * place when the real-world traffic shape changes.
 *
 * What each limit protects against:
 *
 *  ▸ MAX_TTS_CHARS — caps the size of any text we forward to
 *    ElevenLabs TTS. ElevenLabs bills per character; an attacker who
 *    can squeeze 100k chars into a single "meditation" before this
 *    cap fires can run up a meaningful bill on one quota credit.
 *    Our seed meditations are well under 4k chars, so 8k leaves
 *    plenty of room for editorial growth without giving up the
 *    cost ceiling.
 *
 *  ▸ MAX_CLONE_AUDIO_BYTES — caps the decoded size of a voice-clone
 *    sample. ElevenLabs accepts up to 11MB but we only need ~30s
 *    of mono speech (well under 1MB at any normal codec). 8MB
 *    is the safe ceiling that still admits stereo / high-bitrate
 *    uploads from older clients but rejects "I just uploaded a 50MB
 *    movie file" payloads.
 *
 *  ▸ MAX_CLONE_BASE64_LENGTH — same idea but applied BEFORE the
 *    base64 decode. Cheap pre-check that lets us reject without
 *    allocating the full decoded buffer.
 *
 *  ▸ JSON_BODY_LIMIT_DEFAULT / JSON_BODY_LIMIT_AUDIO_UPLOAD /
 *    JSON_BODY_LIMIT_IMAGE_UPLOAD — Express body-parser limits.
 *    The global default (256 KB) covers every "small JSON" route —
 *    sign-in, generate, profile updates, etc. Audio + image upload
 *    routes get their own larger middleware mounted route-locally.
 *
 *  ▸ Rate-limit windows — bound how fast a single IP / user can
 *    hit each route family. Picked so a real human never hits the
 *    limit (the mobile app's own retry / debounce is well below)
 *    but a script firing requests in a tight loop trips it within
 *    a second or two.
 *
 *  ▸ SIGNUP_*_PER_IP — tighter caps specifically on /signup so a
 *    bot can't farm thousands of free-tier accounts off a single
 *    IP in seconds. The per-day cap is the binding one; the
 *    per-hour cap shapes burstiness.
 */

/** Maximum number of characters we'll send to ElevenLabs in a single TTS call. */
export const MAX_TTS_CHARS = 8_000;

/** Maximum decoded size of an uploaded voice-clone sample. */
export const MAX_CLONE_AUDIO_BYTES = 8 * 1024 * 1024; // 8 MiB

/**
 * Hard ceiling on the base64 string length we'll even attempt to decode.
 * Set to a value comfortably above MAX_CLONE_AUDIO_BYTES * 4/3 so a
 * legitimate ~8MB binary still fits, but anything larger fails fast.
 */
export const MAX_CLONE_BASE64_LENGTH = Math.ceil(
  (MAX_CLONE_AUDIO_BYTES * 4) / 3,
) + 1024;

/**
 * Express body-parser ceilings. Keep the global one tight; mount the
 * larger ones route-locally only on endpoints that genuinely need them.
 */
export const JSON_BODY_LIMIT_DEFAULT = "256kb";
export const JSON_BODY_LIMIT_AUDIO_UPLOAD = "12mb"; // covers MAX_CLONE_AUDIO_BYTES + base64 overhead
export const JSON_BODY_LIMIT_IMAGE_UPLOAD = "12mb"; // matches admin image-upload route

/**
 * Request paths that are EXEMPT from the global 256 KB JSON body
 * parser. The global parser is mounted in `app.ts` and would otherwise
 * 413 every legitimate large upload (voice clone, admin image) before
 * the route's own 12 MB parser ever ran. Keep this list narrow — every
 * entry here is a path that's allowed to ship a large body.
 *
 * Stored as path strings (not regexes) so the matching logic in
 * `app.ts` stays trivially auditable. Trailing wildcards aren't
 * needed because Express's `req.path` is the resolved path without
 * a query string.
 */
export const LARGE_BODY_PATH_PREFIXES: readonly string[] = [
  "/api/meditations/clone-voice",
  // Admin image upload sits at /api/admin/meditations/:id/image-upload.
  // Use a suffix wildcard ("*<suffix>") matched explicitly in app.ts.
  "*/image-upload",
];

/**
 * Maximum duration (seconds) of an uploaded voice-clone sample. ElevenLabs
 * needs ~30s of clean speech to fit a voice; anything beyond a couple of
 * minutes is suspicious — either a misuse of the endpoint (uploading a
 * podcast / song) or an attack trying to make the clone job expensive.
 * Probed server-side after decode; payloads that lie about their format
 * get rejected with `audio_too_long`.
 */
export const MAX_CLONE_AUDIO_DURATION_SEC = 180; // 3 minutes

// ─── Rate limits ──────────────────────────────────────────────────────────
//
// Each entry describes a token-bucket window. `max` requests are allowed
// per `windowMs`; once exhausted the limiter returns 429 with a
// Retry-After header derived from the window. Counters are scoped per
// limiter+key (key is usually `<ip>` or `<userId>`).

export interface RateLimit {
  windowMs: number;
  max: number;
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Global per-IP backstop. Catches a single-IP burst that escapes the
 * per-route limits. Comfortably above any real user's session traffic.
 */
export const RATE_LIMIT_GLOBAL_PER_IP: RateLimit = {
  windowMs: MINUTE,
  max: 240,
};

/**
 * Generation endpoint — most expensive per-call route. Per-IP.
 *
 * Sized to fit one full-library batch (60 meditations) from a single
 * household / shared-IP scenario plus comfortable headroom for client
 * retries, while still tripping a runaway script within seconds. Kept
 * a meaningful step above the per-user cap so two real users behind
 * the same NAT can each kick off a bulk render without one starving
 * the other.
 */
export const RATE_LIMIT_GENERATE_PER_IP: RateLimit = {
  windowMs: MINUTE,
  max: 180,
};

/**
 * Generation endpoint — per-user belt-and-braces (after auth resolves).
 *
 * Sized to fit one full-library batch (60 meditations) in a single
 * minute plus headroom for client-side retries (~2x). A bulk
 * "generate everything in my voice" run completes on the first try
 * without tripping the limiter; an abusive script firing in a tight
 * loop still trips the cap within seconds.
 */
export const RATE_LIMIT_GENERATE_PER_USER: RateLimit = {
  windowMs: MINUTE,
  max: 120,
};

/**
 * Voice-clone endpoint — by far the most expensive single call we make
 * (creates a permanent voice on ElevenLabs). Tight per-user cap on top
 * of per-IP so a single account can't churn through clones.
 */
export const RATE_LIMIT_CLONE_VOICE_PER_IP: RateLimit = {
  windowMs: HOUR,
  max: 20,
};

export const RATE_LIMIT_CLONE_VOICE_PER_USER_HOUR: RateLimit = {
  windowMs: HOUR,
  max: 5,
};

export const RATE_LIMIT_CLONE_VOICE_PER_USER_DAY: RateLimit = {
  windowMs: DAY,
  max: 15,
};

/** Default-voice render endpoint — cheaper (cache-first) but still gated. */
export const RATE_LIMIT_DEFAULT_AUDIO_PER_IP: RateLimit = {
  windowMs: MINUTE,
  max: 60,
};

export const RATE_LIMIT_DEFAULT_AUDIO_PER_USER: RateLimit = {
  windowMs: MINUTE,
  max: 60,
};

/** Sign-in attempts. Tight enough to slow brute force without locking real users out. */
export const RATE_LIMIT_SIGNIN_PER_IP: RateLimit = {
  windowMs: 15 * MINUTE,
  max: 30,
};

/**
 * Maximum number of concurrent active sessions (devices) per user
 * account (Task #427). Once a user already has this many sessions, a
 * new sign-in returns a structured `device_limit_reached` payload with
 * the existing devices so the client can prompt the user to revoke one
 * before the new sign-in completes. Re-signing in on a device that's
 * already in the list replaces the existing session for that device
 * (no slot is consumed).
 */
export const MAX_SESSIONS_PER_USER = 5;

/**
 * Signup throttling — the strictest of the lot because a free account
 * unlocks 2 ElevenLabs renders. Per-hour shapes burstiness, per-day
 * caps total daily account creation from one IP.
 */
export const RATE_LIMIT_SIGNUP_PER_IP_HOUR: RateLimit = {
  windowMs: HOUR,
  max: 5,
};

export const RATE_LIMIT_SIGNUP_PER_IP_DAY: RateLimit = {
  windowMs: DAY,
  max: 15,
};

/**
 * Support form submissions (Task #409). The form is reachable without
 * sign-in so the limiter has to be IP-based. Real users will only ever
 * submit a handful of messages per day; the cap exists to stop a bot
 * from flooding the inbox or using the field as a relay to harass the
 * owner. The per-hour bound shapes burstiness; the per-day bound caps
 * total volume from one source.
 */
export const RATE_LIMIT_SUPPORT_PER_IP_HOUR: RateLimit = {
  windowMs: HOUR,
  max: 10,
};

export const RATE_LIMIT_SUPPORT_PER_IP_DAY: RateLimit = {
  windowMs: DAY,
  max: 30,
};
