/**
 * Legal links shared between the paywall and Profile screens.
 *
 * Surfacing the EULA and Privacy Policy inside the app — both inside
 * the auto-renewable subscription purchase flow and in a persistent
 * spot on Profile — is required by App Store Guideline 3.1.2(c). The
 * URLs live here so both screens stay in lockstep and the helper for
 * opening them gracefully swallows OS hiccups (we don't want a
 * transient `Linking` failure to derail an Apple review walkthrough
 * of the purchase flow).
 */

import { Linking } from "react-native";

export const LEGAL_TERMS_URL =
  "https://www.apple.com/legal/internet-services/itunes/dev/stdeula/";
export const LEGAL_PRIVACY_URL = "https://upperroomlearning.com/romans-privacy";

export async function openLegalUrl(url: string): Promise<void> {
  try {
    await Linking.openURL(url);
  } catch {
    // Intentional swallow — see file header.
  }
}
