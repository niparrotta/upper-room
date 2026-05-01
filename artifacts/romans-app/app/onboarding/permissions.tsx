/**
 * Legacy first-launch route, retained as a defensive redirect only.
 *
 * The original single-screen permissions intro was replaced by a
 * 3-screen first-launch flow (`welcome` → `voice-promise` →
 * `get-started`). The routing gate in `app/_layout.tsx` now sends
 * fresh installs to `/onboarding/welcome`. This file stays so any
 * cached deep link or stale navigation state pointing at the old
 * path forwards cleanly instead of throwing a "missing route" error.
 */

import { Redirect } from "expo-router";
import React from "react";

export default function LegacyPermissionsRedirect() {
  return <Redirect href="/onboarding/welcome" />;
}
