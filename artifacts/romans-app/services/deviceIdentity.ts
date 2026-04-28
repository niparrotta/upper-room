/**
 * Device identity (Task #427).
 * ────────────────────────────
 * Provides a stable per-install identifier and a human-readable label
 * to send with every sign-in / sign-up so the server can enforce the
 * 5-devices-per-account cap and surface the device list in the
 * Profile → "Your devices" section.
 *
 * The deviceId is generated client-side, stored in secure storage
 * (Keychain / KeyStore on native, AsyncStorage on web), and reused for
 * the lifetime of the install — uninstalling and reinstalling produces
 * a new id, which is the desired UX (the old session row is then just
 * one of "your devices" the user can revoke).
 *
 * The label is computed from `expo-device` info on the fly each time
 * (modelName + osName + osVersion) so it always reflects the current
 * device — no need to invalidate a stored cached value if the user
 * upgrades their OS.
 */

import { Platform } from "react-native";
import * as Device from "expo-device";
import { secureGet, secureSet } from "./secureStorage";

const STORAGE_KEY_DEVICE_ID = "romans_device_id";

/** RFC4122-ish v4-style hex id without external uuid dep. */
function generateDeviceId(): string {
  const rand = (n: number) =>
    Array.from({ length: n }, () =>
      Math.floor(Math.random() * 16).toString(16),
    ).join("");
  return `${rand(8)}-${rand(4)}-4${rand(3)}-${rand(4)}-${rand(12)}`;
}

let _cached: string | null = null;

/**
 * Resolve the persistent deviceId for this install. First call generates
 * a fresh id and persists it; subsequent calls return the cached value.
 *
 * Failures fall through to a fresh id rather than throwing — the worst
 * case is the user occupies an extra device slot until they revoke the
 * old one, which is strictly better than a sign-in that can't complete.
 */
export async function getDeviceId(): Promise<string> {
  if (_cached) return _cached;
  try {
    const existing = await secureGet(STORAGE_KEY_DEVICE_ID);
    if (existing && existing.trim().length > 0) {
      _cached = existing;
      return existing;
    }
  } catch (err) {
    console.warn("[deviceIdentity] secureGet failed:", err);
  }
  const fresh = generateDeviceId();
  try {
    await secureSet(STORAGE_KEY_DEVICE_ID, fresh);
  } catch (err) {
    console.warn("[deviceIdentity] secureSet failed:", err);
  }
  _cached = fresh;
  return fresh;
}

/**
 * Best-effort human-friendly label for the current device. The server
 * shows this verbatim in the device list, so keep it short and keep it
 * obvious — "iPhone 15 — iOS 17.2" is what the user sees, not a UUID.
 */
export function getDeviceLabel(): string {
  const parts: string[] = [];
  const model = Device.modelName?.trim();
  const osName = Device.osName?.trim();
  const osVersion = Device.osVersion?.trim();
  if (model) parts.push(model);
  if (osName && osVersion) parts.push(`${osName} ${osVersion}`);
  else if (osName) parts.push(osName);
  if (parts.length === 0) {
    // Web build (expo-device returns null for almost everything in the
    // browser) — fall back to platform + a fragment of the user agent
    // so the picker still shows something distinguishable.
    if (Platform.OS === "web" && typeof navigator !== "undefined") {
      const ua = navigator.userAgent || "";
      const browserHint = /Chrome|Safari|Firefox|Edge/.exec(ua)?.[0];
      return browserHint ? `Web — ${browserHint}` : "Web browser";
    }
    return "Unknown device";
  }
  return parts.join(" — ").slice(0, 80);
}

/** Resolve { deviceId, deviceLabel } in one call. */
export async function getDeviceInfo(): Promise<{
  deviceId: string;
  deviceLabel: string;
}> {
  const deviceId = await getDeviceId();
  return { deviceId, deviceLabel: getDeviceLabel() };
}
