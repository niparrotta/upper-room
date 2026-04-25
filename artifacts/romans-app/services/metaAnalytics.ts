/**
 * Meta (Facebook) App Events sink — DISABLED stub.
 *
 * The native `react-native-fbsdk-next` SDK was removed from the build
 * because it was crashing the app on iOS launch (SIGABRT) when the
 * required `FacebookAppID` / `FacebookClientToken` Info.plist keys
 * were missing.
 *
 * This file is kept as a no-op so existing importers
 * (`services/analyticsBoot.ts`, `app/_layout.tsx`) continue to compile
 * and run unchanged. PostHog continues to receive every event via the
 * other sink in `analyticsBoot`.
 *
 * To re-enable Meta App Events later:
 *   1. `pnpm add react-native-fbsdk-next` in this artifact.
 *   2. Set `EXPO_PUBLIC_FB_APP_ID`, `EXPO_PUBLIC_FB_CLIENT_TOKEN`,
 *      `EXPO_PUBLIC_FB_DISPLAY_NAME` in Replit Secrets.
 *   3. Restore the `react-native-fbsdk-next` plugin block in
 *      `app.config.js` (it's still wired up conditionally).
 *   4. Restore the original implementation of this file from git
 *      history (commit before this stub).
 *   5. `npx expo prebuild` and rebuild via EAS.
 */
import type { AnalyticsSink } from "./analytics";

export async function initMetaAnalytics(): Promise<AnalyticsSink | null> {
  return null;
}

export function logActivateApp(): void {
  // no-op
}
