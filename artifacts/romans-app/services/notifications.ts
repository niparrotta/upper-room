/**
 * Push notification client service.
 *
 * Responsibilities:
 *   - Configure the foreground notification handler so banners + sounds
 *     show even while the app is open.
 *   - Request notification permissions (graceful no-op on web and on
 *     simulators that can't receive remote pushes anyway).
 *   - Get the device's Expo push token using the EAS project id from
 *     `app.json.extra.eas.projectId`.
 *   - POST that token to the backend so it can send pushes to this user.
 *   - Cache the most recently registered token in AsyncStorage so we
 *     don't re-POST the same value on every app cold-start.
 *
 * Higher-level callers (root layout, AuthContext) only see
 * `registerForPushNotifications`, `unregisterPushNotifications`, and
 * `addNotificationListeners`.
 */

import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { BASE_URL } from "@/services/api";

const TOKEN_CACHE_KEY = "romans_expo_push_token";

let foregroundHandlerSet = false;

function ensureForegroundHandler() {
  if (foregroundHandlerSet) return;
  foregroundHandlerSet = true;
  // Show banners + play sound when a notification arrives while the app
  // is in the foreground. Without this, foreground pushes are silently
  // delivered to listeners only, which makes the test endpoint look like
  // it's broken when actually it's working.
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

interface AppExtra {
  eas?: { projectId?: string };
}

function getEasProjectId(): string | null {
  const extra = (Constants.expoConfig?.extra ?? {}) as AppExtra;
  const id = extra.eas?.projectId;
  if (!id || typeof id !== "string") return null;
  // Accept any non-placeholder UUID. The bootstrap value lives in
  // app.json so the build doesn't fail before the user has run their
  // own `eas init`. When that placeholder is present we silently skip
  // token registration rather than crash.
  if (id === "00000000-0000-0000-0000-000000000000") return null;
  return id;
}

async function postTokenToServer(
  token: string,
  authToken: string,
  platform: "ios" | "android" | "web",
): Promise<void> {
  const cached = await AsyncStorage.getItem(TOKEN_CACHE_KEY);
  if (cached === token) return;
  const res = await fetch(`${BASE_URL}/api/notifications/register-token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${authToken}`,
    },
    body: JSON.stringify({ token, platform }),
  });
  if (!res.ok) {
    throw new Error(
      `register-token failed: ${res.status} ${await res.text().catch(() => "")}`,
    );
  }
  await AsyncStorage.setItem(TOKEN_CACHE_KEY, token);
}

/**
 * Full registration flow:
 *   1. Skip on web (we don't support web push) and on simulators (can't
 *      receive remote pushes — Expo would error).
 *   2. Ask the OS for permission (one-time prompt; subsequent calls are
 *      cheap no-ops).
 *   3. Resolve the Expo push token using the project's EAS id.
 *   4. POST it to our backend, deduped against AsyncStorage so repeated
 *      calls within a single auth session are free.
 *
 * Returns the registered token on success, or `null` when registration
 * was skipped for any reason (denied permission, simulator, missing
 * project id, web, etc.). All failure modes are swallowed so the app
 * keeps working — push is a non-essential feature.
 */
export async function registerForPushNotifications(
  authToken: string,
): Promise<string | null> {
  try {
    if (Platform.OS === "web") return null;
    if (!Device.isDevice) {
      // iOS Simulator + Android emulators can't receive remote pushes.
      // Bail silently so dev loops on simulators don't show errors.
      return null;
    }

    ensureForegroundHandler();

    // Android requires a notification channel for any push to show.
    // Configure a default channel up front so iOS-first development
    // doesn't break Android in the future.
    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync("default", {
        name: "default",
        importance: Notifications.AndroidImportance.DEFAULT,
        sound: "default",
      });
    }

    const existing = await Notifications.getPermissionsAsync();
    let status = existing.status;
    if (status !== "granted") {
      const requested = await Notifications.requestPermissionsAsync();
      status = requested.status;
    }
    if (status !== "granted") {
      console.log("[Notifications] permission not granted:", status);
      return null;
    }

    const projectId = getEasProjectId();
    if (!projectId) {
      console.warn(
        "[Notifications] EAS projectId is missing/placeholder in app.json — skipping token registration. Run `eas init` and update app.json to enable push.",
      );
      return null;
    }

    const tokenResult = await Notifications.getExpoPushTokenAsync({
      projectId,
    });
    const expoToken = tokenResult.data;

    await postTokenToServer(
      expoToken,
      authToken,
      Platform.OS as "ios" | "android",
    );
    return expoToken;
  } catch (err) {
    console.warn("[Notifications] registerForPushNotifications failed:", err);
    return null;
  }
}

/**
 * Sign-out cleanup: tells the server to forget the token so this device
 * stops getting pushes for the previous account, and clears the local
 * dedupe cache so the next sign-in re-registers fresh.
 */
export async function unregisterPushNotifications(
  authToken: string,
): Promise<void> {
  try {
    await fetch(`${BASE_URL}/api/notifications/register-token`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${authToken}` },
    });
  } catch (err) {
    console.warn("[Notifications] unregister network error:", err);
  }
  try {
    await AsyncStorage.removeItem(TOKEN_CACHE_KEY);
  } catch {
    // Best effort.
  }
}

/**
 * Wire the foreground/response listeners. The handlers currently just
 * log so the listeners are proven to fire; routing on tap will be added
 * in a follow-up task once we have product triggers to route to.
 *
 * Returns a cleanup function the caller should run on unmount.
 */
export function addNotificationListeners(): () => void {
  ensureForegroundHandler();

  const receivedSub = Notifications.addNotificationReceivedListener(
    (notification) => {
      console.log(
        "[Notifications] received foreground:",
        notification.request.content.title,
        notification.request.content.data,
      );
    },
  );
  const responseSub = Notifications.addNotificationResponseReceivedListener(
    (response) => {
      console.log(
        "[Notifications] tapped:",
        response.notification.request.content.title,
        response.notification.request.content.data,
      );
    },
  );

  return () => {
    receivedSub.remove();
    responseSub.remove();
  };
}
