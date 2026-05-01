/**
 * Root index — canonical landing redirect.
 * ─────────────────────────────────────────
 * task-507. Native already lands on Today via the classic Tabs
 * `initialRouteName="today"` and the NativeTabs trigger order in
 * `(tabs)/_layout.tsx`, but that's a navigator-level construct and
 * has no effect on Expo Router's web URL → file map. On web, "/"
 * resolves to whichever route lives at `app/index.tsx`, so without
 * this file a fresh visitor would land on Library (the historical
 * `(tabs)/index.tsx`).
 *
 * To make Today the canonical entry point on every platform we
 * (a) renamed the Library route from `(tabs)/index.tsx` to
 * `(tabs)/library.tsx` (so Library now lives at `/library`) and
 * (b) added this top-level redirect so any hit on `/` — bookmark,
 * cold web load, post-onboarding `router.replace("/")`, etc. —
 * lands on Today.
 *
 * Direct links to `/today`, `/library`, `/about`, `/profile`
 * continue to resolve straight to their tab screens.
 */

import { Redirect } from "expo-router";

export default function Index() {
  return <Redirect href="/today" />;
}
