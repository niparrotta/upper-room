/**
 * Cross-platform secure storage for sensitive values like the auth bearer
 * token.
 *
 * Native (iOS / Android): expo-secure-store — backed by Keychain / KeyStore.
 * Web: AsyncStorage (the underlying browser localStorage). expo-secure-store
 *   has no web implementation, and the web build is intended for the in-app
 *   preview only — production install is the native app where the keychain
 *   path is used.
 *
 * Falls back to AsyncStorage if SecureStore throws (e.g. simulator quirks)
 * so we never lose the user mid-session.
 */

import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";

const isNative = Platform.OS === "ios" || Platform.OS === "android";

let _SecureStore: typeof import("expo-secure-store") | null = null;

async function loadSecureStore(): Promise<
  typeof import("expo-secure-store") | null
> {
  if (!isNative) return null;
  if (_SecureStore) return _SecureStore;
  try {
    _SecureStore = await import("expo-secure-store");
    return _SecureStore;
  } catch (err) {
    console.warn("[SecureStorage] expo-secure-store unavailable:", err);
    return null;
  }
}

export async function secureGet(key: string): Promise<string | null> {
  const ss = await loadSecureStore();
  if (ss) {
    try {
      const v = await ss.getItemAsync(key);
      if (v != null) return v;
    } catch (err) {
      console.warn("[SecureStorage] getItemAsync failed:", err);
    }
  }
  try {
    return await AsyncStorage.getItem(key);
  } catch {
    return null;
  }
}

export async function secureSet(key: string, value: string): Promise<void> {
  const ss = await loadSecureStore();
  if (ss) {
    try {
      await ss.setItemAsync(key, value);
      try {
        await AsyncStorage.removeItem(key);
      } catch {}
      return;
    } catch (err) {
      console.warn("[SecureStorage] setItemAsync failed; falling back:", err);
    }
  }
  try {
    await AsyncStorage.setItem(key, value);
  } catch (err) {
    console.warn("[SecureStorage] AsyncStorage setItem failed:", err);
  }
}

export async function secureDelete(key: string): Promise<void> {
  const ss = await loadSecureStore();
  if (ss) {
    try {
      await ss.deleteItemAsync(key);
    } catch (err) {
      console.warn("[SecureStorage] deleteItemAsync failed:", err);
    }
  }
  try {
    await AsyncStorage.removeItem(key);
  } catch {}
}
