import {
  createHash,
  randomBytes,
  scrypt as scryptCb,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCb) as (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
) => Promise<Buffer>;

const KEY_LEN = 64;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const derived = await scrypt(password, salt, KEY_LEN);
  return `${salt}:${derived.toString("hex")}`;
}

export async function verifyPassword(
  password: string,
  stored: string,
): Promise<boolean> {
  const [salt, hex] = stored.split(":");
  if (!salt || !hex) return false;
  const expected = Buffer.from(hex, "hex");
  const derived = await scrypt(password, salt, KEY_LEN);
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

export function generateToken(): string {
  return randomBytes(32).toString("hex");
}

/**
 * Hash a password-reset token before persisting it. The raw token is
 * sent to the user's inbox; only the hash is stored in the
 * `password_resets` table so a database leak cannot be replayed
 * against the auth endpoints. SHA-256 is sufficient here — the input
 * is 32 bytes of cryptographic randomness, so brute-force is
 * infeasible without needing a slow KDF.
 */
export function hashResetToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}
