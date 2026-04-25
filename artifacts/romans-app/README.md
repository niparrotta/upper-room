# Romans 12:2 — Mobile App

Expo mobile app for Bible-based audio meditations.

## Production Deployment — What Runs (and What Doesn't)

This Repl deploys to **autoscale**, and the only service that runs in
production is the Express API (`artifacts/api-server`) at
`https://mind-renewal-meditations.replit.app/api`. The mobile app itself
ships to users as a real iOS / Android binary built through EAS — it is
**not** served from the Repl in any form.

For that reason, `artifacts/romans-app/.replit-artifact/artifact.toml`
intentionally has **no `[services.production]` block**. The deploy
pipeline therefore skips this package entirely and never invokes
`scripts/build.js` (the Expo Go static bundler). Including a production
block here used to break every publish — Metro would fail mid-bundle
with `Download failed: HTTP 500` and `ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL`,
taking the whole deploy down (see task #256). Local dev
(`pnpm --filter @workspace/romans-app run dev`) is unaffected because
`[services.development]` is still present.

If you ever genuinely need to serve the Expo Go web bundle from the
deployed Replit URL, do **not** simply re-add the production block —
first harden `scripts/build.js` to retry the Metro `/bundle` and
`/manifest` HTTP 5xx responses, otherwise the publish will start failing
again the next time Metro hiccups.

## Meta (Facebook) Tracking — Required Env Vars

Meta tracking is wired through `services/metaAnalytics.ts` (mobile App
Events) and `server/serve.js` (web Pixel on the landing page). All four
values are read from the environment — none are hardcoded — and tracking
is silently disabled when any of them are missing, so local dev and PR
previews keep working unchanged.

| Env var                          | Used by                  | Notes                                                          |
| -------------------------------- | ------------------------ | -------------------------------------------------------------- |
| `EXPO_PUBLIC_FB_APP_ID`          | Expo app (prebuild + RT) | Facebook App ID (numeric).                                     |
| `EXPO_PUBLIC_FB_CLIENT_TOKEN`    | Expo app (prebuild + RT) | Facebook Client Token from the FB dashboard.                   |
| `EXPO_PUBLIC_FB_DISPLAY_NAME`    | Expo app (prebuild + RT) | App display name registered in the FB dashboard.               |
| `EXPO_PUBLIC_FB_PIXEL_ID`        | Landing page server      | Web Pixel ID injected into the landing-page `<head>`.          |

After setting / changing the first three, re-run prebuild
(`npx expo prebuild --clean`) so the values land in `Info.plist` and
`AndroidManifest.xml`. The `app.config.js` wrapper registers the
`react-native-fbsdk-next` plugin only when all three are present.

## Backend URL — How EAS Builds Find the API

The app talks to the API server via the `EXPO_PUBLIC_DOMAIN` env var, which
Expo bakes into the JS bundle **at build time** (it's not read at runtime on
device). `services/api.ts` composes every request as
`https://${EXPO_PUBLIC_DOMAIN}/api/...`, so this value must point at a
stable, always-on backend for installed apps to work.

Where it comes from in each environment:

- **Local dev (`pnpm dev`)** — set inline in `package.json` from
  `$REPLIT_DEV_DOMAIN`, so Metro talks to whichever Repl workflow is running.
- **EAS preview / production builds** — set in `eas.json` under
  `build.<profile>.env.EXPO_PUBLIC_DOMAIN`, pointing at the published Replit
  deployment URL: `mind-renewal-meditations.replit.app`.
- **Static Expo Go bundle (`pnpm build`)** — `scripts/build.js` derives the
  domain from `REPLIT_INTERNAL_APP_DOMAIN` (the deployed app's own hostname).

If you ever change the production deployment hostname (e.g. add a custom
domain), update `eas.json`'s `preview` and `production` `env` blocks and
re-run `eas build --profile <profile>` so the new binary points at the new
URL. Without this, installed builds will fall back to the in-app
"App is misconfigured" error (defined in `services/api.ts`) instead of the
old generic "Network request failed".

After updating, trigger a fresh build:

```bash
cd artifacts/romans-app
npx eas build --profile preview --platform ios     # or android
```

## iOS Push Notifications — One-Time Manual Setup

The app's notification plumbing (permissions, token registration, server send,
foreground/background/tap handlers) is wired up in code, but Apple Push
Notification service (APNs) requires credentials that **cannot** be created
or uploaded from inside the Repl. The project owner must do these one-time
steps on their own machine:

### 1. Set the EAS project id

`app.json` ships with a placeholder `extra.eas.projectId` of all-zeros. While
that placeholder is in place the client silently skips push-token registration
and you'll see a `[Notifications] EAS projectId is missing/placeholder…`
warning in the device log.

To get a real project id:

```bash
# from this directory, on a machine that has the EAS CLI installed
npx eas init
```

`eas init` writes the real `extra.eas.projectId` into `app.json` for you.
Commit that change.

> Note: `eas init` cannot be run from inside the Replit workspace itself.
> Run it locally on your laptop after cloning the repo, or in any environment
> where you can sign in to your Expo account.

### 2. Upload your APNs key to Expo

EAS needs your Apple APNs Auth Key (`.p8`) to sign push requests on your
behalf. Generate one once at https://developer.apple.com/account → Keys (the
key supports both development and production), then run:

```bash
npx eas credentials
```

Pick **iOS → Push Notifications: Manage your Apple Push Notifications Key →
Set up a new push key** and follow the prompts. EAS stores the key on your
Expo account; you don't need to upload it again per build.

### 3. Build a development client

Expo Go (SDK 53+) **cannot receive remote pushes** because it doesn't ship
with your bundle id / APNs entitlement. You need a development build
installed via TestFlight or directly on a registered device:

```bash
npx eas build --profile development --platform ios
```

Install the resulting `.ipa` on a physical iPhone (the iOS Simulator can't
receive remote pushes either). Open the app, sign in, tap "Allow" on the
notification permission prompt — the device's Expo push token will be saved
to your user row in the database.

### 4. Verify with the test endpoint

With the dev build installed and signed in:

```bash
curl -X POST https://<your-domain>/api/notifications/test \
  -H "Authorization: Bearer <your-bearer-token>"
```

A "Hello from Romans 12:2" notification should appear on the device within
a few seconds, on the lock screen / banner / foreground (whichever state the
app is in).

If you get `{"error":"no_token"}`, the device hasn't successfully registered
its token yet — check the Metro / device log for the `[Notifications]`
warnings to see why (most commonly: still on the placeholder project id, or
permission denied).
