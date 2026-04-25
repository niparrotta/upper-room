# Workspace

## Overview

pnpm workspace monorepo using TypeScript. Each package manages its own dependencies.

## Stack

- **Monorepo tool**: pnpm workspaces
- **Node.js version**: 24
- **Package manager**: pnpm
- **TypeScript version**: 5.9
- **API framework**: Express 5
- **Database**: PostgreSQL + Drizzle ORM
- **Validation**: Zod (`zod/v4`), `drizzle-zod`
- **API codegen**: Orval (from OpenAPI spec)
- **Build**: esbuild (CJS bundle)

## Key Commands

- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- `pnpm --filter @workspace/api-server run dev` — run API server locally

See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details.

## Artifacts

### Romans 12:2 Mobile App (`artifacts/romans-app`)

Expo mobile app for Bible-based audio meditations.

**Free flow (post-Task #40 reshape):**
1. **First launch** — picker at `/onboarding/voice-picker` chooses Male or Female default voice (persisted under AsyncStorage `romans_default_voice`).
2. **Library, fully offline** — all 4 meditations play instantly from bundled MP3s (`assets/audio/<id>_<voice>.mp3`).
3. **Optional upgrade** — CTA on Library + Profile launches a 4-step modal flow at `/upgrade`: pick meditation → email/password sign-up or sign-in → record voice → clone + generate. After upgrade the chosen meditation plays in the user's voice and is queued first; the other 3 stay in the default voice.

**Features:**
- 4 meditations (categories internally still keyed `Peace` / `Anxiety` / `Grief` / `Confidence`; **displayed** as Peace / Anxiety / **Healing** / **Identity** via `CATEGORY_LABEL`)
- Default Female / Male voices via ElevenLabs, **bundled** as MP3s for offline play
- Mixed-voice playback: chosen meditation in user's voice, others in default voice; chosen track played first in Play All / Loop All / category queues
- Loop Off / Loop One / Loop All playback modes, mini-player with prev/next/close
- "Your voice" tag on the chosen meditation card
- **Library tab (Task #114 redesign, reordered in Task #151)** — Spotify-style audio library:
  - Header → conditional Now Playing card → "Start Listening" card (single gold "Play Today" button + small "Browse Library" link) → Preparing status → three reorderable sections (All Meditations list, Emotional Playlists 2×2 grid, My Playlists) → "Hear in your own voice" footer (when no custom voice).
  - **Section order varies by user state.** New / signed-out / free users see All Meditations → Emotional Playlists → My Playlists so they can press play and scan a short list without playlists getting in the way. "Engaged" users (signed in AND with a custom voice OR at least one custom playlist OR an unlimited-access email) lead with Emotional Playlists → My Playlists → All Meditations because playlists are their primary entry point. Engagement is computed in the Library screen as `!!user && (!!user.customVoiceId || playlists.length > 0 || isUnlimitedEmail(user.email))`. The "Browse Library" link's `onLayout`-tracked scroll target moves with All Meditations regardless of slot.
  - **Mood card** (each of 4): renamed label, chevron-right open badge, subtitle, and a Play / Loop button row — tapping the card body navigates to the mood detail; Play/Loop fire directly from the card with `e.stopPropagation()`.
  - **My Playlists card**: thumb + name + count + chevron header row, plus a Play / Loop / Edit button row underneath. Edit opens `PlaylistCardMenu` (rename + delete bottom sheet) without leaving the Library.
  - The owner-only "Generate all in my voice" card was removed from Library in this redesign — owner generation now lives only via the regular per-meditation flow. The underlying `generateAndSaveCustomAudio` / `getCustomVoiceUri` services still exist for the upgrade flow.
- **User playlists** (`context/PlaylistsContext.tsx`) — AsyncStorage-backed CRUD under key `romans:playlists:v1`; each playlist is `{ id, name, meditationIds[], createdAt, updatedAt }`. Routes: `/playlist/mood/[id]` (id is the original `MeditationCategory` key), `/playlist/user/[id]`, `/playlist/new`. Playback for user playlists uses `playMeditationsByIds` / `loopMeditationsByIds` which preserve user-chosen order (do NOT apply `orderForFullQueue`).

**Auth:**
- Bearer-token auth (scrypt-hashed passwords, sessions table)
- AsyncStorage key `romans_auth_token`
- Required only to record/generate a custom voice
- **Special-case emails (`artifacts/api-server/src/lib/access.ts`):**
  - Owner allowlist (`niparrotta@gmail.com`) — bypasses the one-meditation-per-user lock everywhere it's enforced (clone-voice, generate, `wrong_meditation` check) and reads `freeGenerationUsed: false` in `/auth/me`
  - Test account (`tester@romans122.app`) — every successful sign-in resets the user back to a brand-new state: nulls `customVoiceId` / `customVoiceName` / `chosenMeditationId` / `meditationGeneratedAt`, deletes per-user cached audio under `.audio_cache/custom_<userId>_*.mp3`, best-effort deletes the cloned ElevenLabs voice, and clears prior session tokens. Auto-creates the account on first sign-in. Logged with `[test-account-reset]` lines.
- **User tier (Free vs Premium):**
  - Server stamps `tier: "free" | "premium"` on every `publicUser()` payload via `getUserTier()` in `artifacts/api-server/src/lib/access.ts`. `premium` ⇔ `isPremiumUser` ⇔ either the unlimited-email allowlist OR an active RevenueCat `premium` entitlement for `app_user_id = user.id`.
  - Server access helpers (`isPremiumUser`, `getUserTier`, `isMeditationVisibleToUser`, `isMeditationLockedForUser`) are **async** — they query RevenueCat via `lib/revenuecatClient.ts` (`listCustomerActiveEntitlements`) with a 60-second in-memory cache keyed on `user.id`. 404 from RC = silently treated as not premium. Unlimited-email users skip the RC lookup entirely. `_clearTierCache()` is exported for tests.
  - Client mirror in `artifacts/romans-app/services/access.ts` (`isPremiumUser`) prefers the server-stamped `tier` field and falls back to `isUnlimitedEmail` for older payloads and for owner-only affordances (`MeditationContext.isOwnerRef` lets cached custom files play for any meditation when the signed-in email is allowlisted).
  - UI surfaces:
    - **Paywall (`app/paywall.tsx`)** — full-screen modal route registered in `_layout.tsx`. Pulls `$rc_monthly` package from `currentOffering.monthly`, displays price, perks, Subscribe / Restore / Close. In test mode (`__DEV__` || web || Expo Go) shows an in-app confirm modal that simulates the purchase; in production runs `Purchases.purchasePackage`. On success refreshes both `customerInfo` and `auth`.
    - **Profile (`app/(tabs)/profile.tsx`)** — "Plan" card under Account: FREE/PREMIUM badge, plan title, feature rows, then a row that conditionally renders **Manage Subscription** (premium, opens `customerInfo.managementURL` via `Linking.openURL`) or **Upgrade to Premium** (free, navigates to `/paywall`). A **Restore Purchases** row below always shown for signed-in users.
    - **Library (`app/(tabs)/index.tsx`)** — small gold PREMIUM pill in the LIBRARY eyebrow row for premium users; "Upgrade to Premium" upsell card opens `/paywall`.
    - **`UpgradePromptSheet`** and other premium-gating prompts route to `/paywall`.
    - **`/upgrade` (`app/upgrade/index.tsx`)** — voice-clone flow only (free users get the 1-time clone, premium users get unlimited). Premium-vs-free monetization lives in `/paywall`, not here.
  - Server is single source of truth for premium gating (the generate endpoint enforces `premium_required` 403); client surfaces are visibility/navigation only.

- **RevenueCat integration (Task #201):**
  - **Mobile** (`artifacts/romans-app/lib/revenuecat.tsx`):
    - Platform-aware key picker: `EXPO_PUBLIC_REVENUECAT_TEST_API_KEY` in test mode (`__DEV__` || web || Expo Go), else `EXPO_PUBLIC_REVENUECAT_IOS_API_KEY` / `_ANDROID_API_KEY`.
    - `initializeRevenueCat()` is called once at module load in `app/_layout.tsx` (try/catch — missing keys log a warning and disable subscription features without crashing).
    - `SubscriptionProvider` (mounted as `AuthAwareSubscriptionProvider` inside `AuthProvider`) auto-runs `Purchases.logIn(userId)` on auth changes / `Purchases.logOut` on sign-out, and exposes `useSubscription()` with React Query–cached `customerInfo` (60s) and `offerings` (5 min).
  - **Server** (`artifacts/api-server/src/lib/revenuecatClient.ts`): wraps the RevenueCat REST SDK using credentials from the Replit `revenuecat` connector. Exports a singleton `getRevenueCatClient()` and `REVENUECAT_PROJECT_ID`.
  - **Bundle / product config:** iOS bundle `com.romans122.app`, Android package `com.romans122.app` (set in `app.json`); RC entitlement `premium`, product `premium_monthly` ($9.99 P1M), offering `default` with package `$rc_monthly`.
  - Env vars (set in workspace secrets, **not** committed): `EXPO_PUBLIC_REVENUECAT_TEST_API_KEY`, `EXPO_PUBLIC_REVENUECAT_IOS_API_KEY`, `EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY`, `REVENUECAT_PROJECT_ID`.

**Audio architecture (3 layers):**
1. **Bundled defaults** — `services/bundledAudio.ts` resolves `Asset.fromModule(require(...))` for all 8 default-voice MP3s and pre-warms them on app launch
2. **Audio Generation Service** — `services/audioGenerationService.ts` — cache-first; bundled-first for default voices; custom voice persisted on disk; only generates when explicitly invoked from the upgrade flow
3. **Global Audio Player** — `MeditationContext.tsx` — queue engine, mixed-voice routing, mini-player state

**Key files:**
- `services/bundledAudio.ts`, `services/audioGenerationService.ts`, `services/api.ts`
- `context/AuthContext.tsx`, `context/OnboardingContext.tsx`, `context/UpgradeContext.tsx`, `context/MeditationContext.tsx`
- `app/_layout.tsx` — root providers + GatedNav (redirects to voice picker on first launch)
- `app/onboarding/voice-picker.tsx`
- `app/upgrade/{index,auth,record,generate}.tsx`
- `app/(tabs)/index.tsx` — Library with upgrade CTA, mini-player, "Your voice" tag
- `app/(tabs)/profile.tsx` — account info, default voice toggle, custom voice status / delete

**Backend routes (`artifacts/api-server/src/routes/`):**
- `auth.ts` — `POST /api/auth/{signup,signin,signout}`, `GET /api/auth/me`
  - **`publicUser` is `async` and MUST be awaited at every call site.** It calls `getUserTier`, which awaits a RevenueCat lookup. Forgetting `await` makes Express serialize the unresolved Promise to `{}`, which strips `email`, `tier`, and every other field from the response — and then the mobile client's `isPremiumUser()` has no `tier` and no email to match against the unlimited allowlist, so the owner account silently shows as Free on real device builds (root cause of task-272). Guarded by `routes/auth.test.ts` which fails if any unawaited `publicUser(...)` reappears.
  - **Verify on a future build:** `curl -X POST $EXPO_PUBLIC_DOMAIN/api/auth/signup -H 'Content-Type: application/json' -d '{"email":"check-'$RANDOM'@example.com","password":"testpass1"}'` — the response's `user` should include `email`, `tier: "free"`, and friends. If you see `"user":{}`, the deployment is stale (or the await regression came back) and Premium gating will be broken for everyone.
- `meditations.ts`:
  - `GET /api/meditations` — list
  - `GET /api/meditations/:id/audio/:voice` — public default-voice MP3 (used to seed bundled assets)
  - `POST /api/meditations/clone-voice` (auth) — clones voice, persists `customVoiceId`/`customVoiceName`/`chosenMeditationId` on user
  - `POST /api/meditations/generate` (auth) — TTS in user's custom voice
  - `DELETE /api/meditations/voice` (auth) — clears custom voice
- `notifications.ts` (Task #130 — iOS push plumbing):
  - `POST /api/notifications/register-token` (auth) — validates with `Expo.isExpoPushToken` and persists on `users.expo_push_token`
  - `DELETE /api/notifications/register-token` (auth) — clears token (sign-out / permission revocation)
  - `POST /api/notifications/test` (auth) — sends "Hello from Romans 12:2" to the user's stored token via `expo-server-sdk` (wraps chunking + ticket handling + DeviceNotRegistered cleanup in `lib/notifications.ts`)
- `lib/db/src/schema/users.ts` — `users` (now includes `expo_push_token` + `push_token_updated_at`) + `sessions` tables

**iOS Push Notifications (Task #130):**
- Client: `services/notifications.ts` — sets foreground handler, requests permission (skips on web + simulator), gets token via `Notifications.getExpoPushTokenAsync({ projectId })`, POSTs to `/api/notifications/register-token` (deduped against `AsyncStorage["romans_expo_push_token"]`).
- Wired in `app/_layout.tsx` `GatedNav` — listeners mounted once, registration runs whenever `auth.token` becomes set; sign-out in `AuthContext` calls `unregisterPushNotifications` before revoking the bearer.
- `app.json` declares `ios.bundleIdentifier`, `ios.entitlements["aps-environment"]: "development"`, the `expo-notifications` plugin, and a placeholder `extra.eas.projectId` (`00000000-…`). Until the placeholder is replaced via a real `eas init` (run locally — see `artifacts/romans-app/README.md`), the client silently skips token registration. APNs key upload (`eas credentials`) and dev-build install (`eas build --profile development --platform ios`) are also one-time manual steps documented in that README.
