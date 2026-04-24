# Romans 12:2 — Mobile App

Expo mobile app for Bible-based audio meditations.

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
