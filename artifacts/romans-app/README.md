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

## RevenueCat Premium — Keys & EAS Env Vars

The Premium screen (`app/paywall.tsx`) loads its plans by calling
`Purchases.getOfferings()`. For that call to succeed on a real device
(TestFlight or App Store / Play Store build) the app needs the right
public RevenueCat SDK key baked into the bundle at build time.

### Where the keys live

The single source of truth is the committed file
`constants/revenuecatKeys.ts`. RevenueCat's iOS / Android / Test keys
are **publishable** client keys (designed to ship in app binaries), so
keeping them in version control is safe and means every fresh zip
download already has them — there is nothing to re-paste.

`lib/revenuecat.tsx` will still honour the `EXPO_PUBLIC_REVENUECAT_*`
env vars below as a per-build-profile override (useful if you want a
preview build to point at a different RevenueCat project), but they
are no longer required.

### Optional EAS env-var overrides

| Env var                                  | Used for                                  | EAS environment   |
| ---------------------------------------- | ----------------------------------------- | ----------------- |
| `EXPO_PUBLIC_REVENUECAT_IOS_API_KEY`     | App Store builds (prefix `appl_…`)        | `production`      |
| `EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY` | Play Store builds (prefix `goog_…`)       | `production`      |
| `EXPO_PUBLIC_REVENUECAT_TEST_API_KEY`    | Expo Go / dev / web previews (`rcb_…`)    | `development`, `preview` |

Set them once per environment from a machine with the EAS CLI:

```bash
cd artifacts/romans-app
eas env:create --environment production \
  --name EXPO_PUBLIC_REVENUECAT_IOS_API_KEY \
  --type sensitive --value 'appl_…'
eas env:create --environment production \
  --name EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY \
  --type sensitive --value 'goog_…'
```

These are **public** SDK keys (they ship in the app bundle and are
visible to anyone who unpacks the binary), but `--type sensitive` keeps
them out of EAS web logs.

### Why `eas.json` has `"environment": "production"` / `"preview"`

Each build profile in `eas.json` declares which EAS environment it
pulls variables from:

```json
"production": {
  "environment": "production",
  ...
}
```

If `environment` is omitted, EAS Build does **not** pull any EAS
environment variables for that profile — only the hard-coded `env`
block runs, and the RevenueCat keys end up missing from the bundle.
That symptom looked exactly like the "store didn't respond" /
"couldn't load Premium right now" error we hit on a real device,
because `getOfferings()` returns a configuration error rather than a
network error when no API key is configured.

### Verifying on a real build

1. Run `eas build --profile production --platform ios` (or `preview`).
2. Install via TestFlight or directly on a registered device.
3. Open the Premium screen. The Monthly plan should load with the
   correct price string within a couple of seconds.
4. If the error card appears instead, **long-press the error message**.
   A diagnostic alert will show the API-key mode, key prefix
   (`appl_` / `goog_` / `rcb_`), bundle id, RC error code, and the
   underlying SDK message — enough to tell at a glance whether the key
   is missing, the wrong store's key, or the SDK call hit a real
   backend / dashboard issue.
5. The Profile screen exposes the same affordance: **long-press the
   Plan card** to see the active mode + key prefix and the most recent
   Restore Purchases error code/message. Use this when an end user
   reports a "credentials issue" / "Invalid API Key" message — the UI
   now translates the SDK string into a friendly message (or, for
   already-Premium users, suppresses it entirely), so the underlying
   error code lives in this diagnostic alert rather than the visible
   notice.
6. The same fields are also written to `console.warn` so they show up
   in `console-logs` / Xcode device logs for TestFlight builds without
   needing to long-press.

### Common dashboard prerequisites (RevenueCat + App Store Connect)

If diagnostics confirm the API key is loaded correctly but offerings
still don't return, walk these once:

- RevenueCat dashboard → iOS app entry uses bundle id
  `com.niparrotta.romans122` exactly (matches `app.json`).
- RevenueCat dashboard → Offerings → one offering is marked **Current**
  and contains a **Monthly** package linked to the matching App Store
  Connect product.
- App Store Connect → in-app purchase products are **Ready to Submit**
  or **Approved**, and the Paid Apps agreement is active.
- Test device is signed into a sandbox / TestFlight Apple ID. Sandbox
  sign-in errors commonly surface as a generic SDK failure too.
