# iOS native project (Xcode-first)

This is the supported workflow for shipping the Romans 12:2 app. It assumes
you have a Mac with Xcode installed.

---

## Cheat sheet — "I changed something, what do I do?"

| What changed | What you do |
| --- | --- |
| Server / API code (anything in `artifacts/api-server`) | Push to Replit and click **Publish** in the Replit UI. No Xcode work needed. |
| App code (JS/TS in `artifacts/romans-app`, or anything under `ios/`) | Open Xcode on the Mac → **Product → Archive** → upload from Organizer to App Store Connect. Then promote in TestFlight / App Store Connect. |
| `app.json`, native dependencies, or anything that touches `ios/Podfile` | Same as App code, but first re-run `pod install` from `artifacts/romans-app/ios` so the `Pods/` directory matches. |

The Replit-side **Publish** button only ships the backend. iPhone users only
get a new build of the app itself when you Archive in Xcode and upload to
App Store Connect — there is no over-the-air update path for the app
binary. (`expo-updates` is intentionally disabled in `app.json`.)

---

## One-time Xcode setup

1. Install CocoaPods (only needed once per Mac):
   ```sh
   sudo gem install cocoapods
   ```

2. From `artifacts/romans-app/ios`, install the pods. Re-run this any time
   `Podfile` or any native dependency in `package.json` changes:
   ```sh
   cd artifacts/romans-app/ios
   pod install
   ```
   This generates `Romans122.xcworkspace` and the `Pods/` directory.

3. Open **`Romans122.xcworkspace`** in Xcode (NOT `Romans122.xcodeproj` —
   the workspace is the one that knows about CocoaPods).

4. In Xcode, in the project navigator click the `Romans122` project (top of
   the left sidebar), select the `Romans122` **target**, then the
   **Signing & Capabilities** tab. Set **Team** to your Apple Developer
   team. Leave "Automatically manage signing" checked — Xcode will create
   / refresh the provisioning profile for you.

5. Sanity-check identity (these should already be correct, just confirm):
   - Bundle Identifier: `com.niparrotta.romans122`
   - Background Modes → Audio: ✅
   - Push Notifications capability is present and `aps-environment` is
     `production` (matches `Romans122/Romans122.entitlements`)

6. (Optional, recommended) Build to a connected iPhone once before your
   first Archive: select your phone from the device picker in the toolbar
   and hit **Product → Run** (⌘R). Catching signing / pod issues here is
   faster than catching them mid-Archive.

---

## Release flow — Archive and upload to App Store Connect

Do this every time you ship a new build to TestFlight / the App Store.

1. In Xcode, choose **Any iOS Device (arm64)** as the build destination
   (top toolbar, next to the scheme picker — NOT a simulator and NOT your
   physical phone).

2. **Product → Archive** (no keyboard shortcut by default; menu bar only).
   This kicks off a Release build.
   - The first build phase, **"Auto-increment build number on Archive"**,
     bumps `CFBundleVersion` in `Romans122/Info.plist` by one. App Store
     Connect requires every upload for a given marketing version to have
     a unique build number, so this guarantees the upload won't be
     rejected for a duplicate `CFBundleVersion`.
   - The marketing version (`CFBundleShortVersionString`, currently
     `1.0.0`) is **not** auto-bumped — it stays driven by
     `Info.plist` / `app.json`. Bump it manually in both files when you
     want to ship a new user-visible version (e.g. `1.0.0` → `1.1.0`).
   - Commit the `Info.plist` change after a successful upload so the next
     Archive starts from the new build number.

3. When the Archive finishes, **Organizer** opens automatically. (If it
   doesn't, **Window → Organizer**, then the **Archives** tab.)

4. Select the archive you just created and click **Distribute App**.

5. In the distribution sheet:
   - Method → **App Store Connect** → **Next**
   - Destination → **Upload** → **Next**
   - Leave the default options for symbols and signing → **Next**
   - Use **Automatically manage signing** → **Next**
   - Review the summary → **Upload**

6. Wait for the upload to finish (a minute or two), then watch
   **App Store Connect → Apps → Romans 12:2 → TestFlight → iOS Builds**.
   Apple processes the upload in 5–30 minutes; once it's "Ready to Test"
   you can invite TestFlight testers, or **Submit for Review** to push to
   the App Store.

---

## Bumping the user-visible version

The auto-increment build phase only bumps `CFBundleVersion` (the build
number — the small number Apple uses internally to dedupe uploads).
The *marketing* version (the "1.0.0" your users see) is intentionally
left for you to bump manually so the two don't drift apart. To ship
a new marketing version:

1. Edit `app.json` → `expo.version` → set to the new value, e.g. `1.1.0`.
2. Edit `ios/Romans122/Info.plist` → `CFBundleShortVersionString` → same
   value.
3. (Optional) Reset `CFBundleVersion` to `1` in `Info.plist` so the build
   numbers restart for the new marketing version. App Store Connect only
   requires uniqueness *within* a marketing version.
4. Commit, then Archive as above.

---

## Regenerating the `ios/` folder

You should not normally need to do this. The native `ios/` folder, the
`Romans122.xcodeproj`, signing setup, and entitlements are all checked
in and don't get clobbered by Replit. Only re-run prebuild if `app.json`
changes in a way that needs new native config (e.g. adding a new Expo
config plugin) and the existing `ios/` is out of sync:

```sh
cd artifacts/romans-app
rm -rf ios
npx expo prebuild --platform ios --no-install
cd ios && pod install
```

After regenerating, you'll need to re-set the signing Team in Xcode and
double-check `Info.plist` / `Romans122.entitlements` still match
`app.json` (especially `aps-environment: production` and the audio
background mode).

---

## Push notification entitlement note

`aps-environment` is set to `production` in both `app.json` and
`ios/Romans122/Romans122.entitlements`. This is required for TestFlight
and App Store builds — Apple rejects uploads (or silently drops push
notifications for TestFlight testers) if the entitlement is
`development`.

If you ever need a true *development* APNs build (rare — only when
debugging push delivery against Apple's sandbox APNs servers from a
locally-signed Xcode build), temporarily flip the entitlement to
`development` in **both** `app.json` and `Romans122.entitlements`,
build, and then revert before committing or before any Archive /
TestFlight build.

---

# Legacy / fallback (EAS)

Everything below is the **old** EAS Build / EAS Submit workflow. It is
kept here only as a fallback in case the Mac is unavailable. The Xcode
flow above is the supported path now — prefer it whenever you can.

The EAS config files (`eas.json`, the `eas-cli` devDependency in
`package.json`, and `scripts/eas-ios.sh`) are intentionally left in
place so this fallback still works.

## How to build for iPhone with EAS (no Xcode required)

If you don't want to deal with Xcode, CocoaPods, and the local pnpm-monorepo
build pain, use **EAS Build** instead. EAS runs the iOS build on Expo's cloud
servers and gives you back an installable `.ipa` you can put on your phone via
a download link / QR code.

`eas-cli` ships as a devDependency of this app, so you don't need a global
install. You'll need a free Expo account (https://expo.dev/signup) and an
Apple Developer account ($99/year) for the device-installable build.

Run these in order from the repo root:

1. **Move into the Romans app folder:**
   ```sh
   cd artifacts/romans-app
   ```
   All the following commands run from here.

2. **Sign in to Expo (one-time):**
   ```sh
   pnpm exec eas login
   ```
   Logs the EAS CLI into your Expo account.

3. **Link the project to your Expo account (one-time):**
   ```sh
   pnpm exec eas init
   ```
   Creates the project on Expo's side and writes `extra.eas.projectId` into
   `app.json`. Commit that change.

4. **Register your iPhone for ad-hoc provisioning (one-time):**
   ```sh
   pnpm exec eas device:create
   ```
   Walks you through registering your physical iPhone's UDID with your Apple
   Developer account so EAS can sign builds your device will accept.

5. **Build the `preview` profile in the cloud (~15 min):**
   ```sh
   pnpm exec eas build --profile preview --platform ios
   ```
   Triggers the cloud build. When it finishes EAS prints a QR code / install
   link — open it on your iPhone and tap install. EAS handles signing
   credentials interactively the first time.

Rerun command #5 any time you change native code or dependencies. For pure
JS/TS changes you don't need a new build — just run the dev workflow and
reload.

## Production release flow via EAS (TestFlight / App Store)

Once the preview build works on your device, ship to TestFlight with these
two commands. Both run from `artifacts/romans-app`.

### One-time setup

You need an **App Store Connect API key** (more reliable than Apple ID +
app-specific password for `eas submit`). Create it once at
https://appstoreconnect.apple.com/access/api → "Keys" tab → "+":

1. Give it the **App Manager** role.
2. Download the `.p8` file (you can only download it once — keep it safe).
3. Note the **Key ID** (10 chars, shown in the table) and **Issuer ID**
   (UUID at the top of the page).
4. Note your **Apple Team ID** (10-char string, top-right of
   https://developer.apple.com/account).

The App Store Connect app ID for Romans 12:2 (`6763769654`) is already
hardcoded into `eas.json` — you do not need to set it in your shell.

Drop the `.p8` somewhere outside the repo (e.g. `~/.appstore/AuthKey.p8`).
**Do not commit it.** Then export the four remaining values into your shell —
add these to your `~/.zshrc` / `~/.bashrc` so they're always available:

```sh
export ASC_API_KEY_PATH="$HOME/.appstore/AuthKey_XXXXXXXXXX.p8"
export ASC_API_KEY_ID="XXXXXXXXXX"
export ASC_API_KEY_ISSUER_ID="aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
export APPLE_TEAM_ID="ABCDE12345"
```

`eas.json` reads these via `$VAR` interpolation, so no secrets are
hardcoded in the repo.

### Build + submit (every release)

```sh
cd artifacts/romans-app
pnpm exec eas build --profile production --platform ios
```

When it finishes (~15 min), submit it:

```sh
pnpm exec eas submit --profile production --platform ios --latest
```

`--latest` picks the most recent successful production build automatically,
so no build ID prompt. Apple processes the upload in 5–30 minutes; once
it's "Ready to Test" in TestFlight, you can invite testers from the App
Store Connect web UI.

### Why this works on EAS Build (pnpm monorepo notes)

EAS Build doesn't support pnpm's default symlinked `node_modules` layout
out of the box. Three pieces of config let it build cleanly:

- `artifacts/romans-app/.npmrc` sets `node-linker=hoisted` so EAS gets a
  flat `node_modules` that Xcode/CocoaPods/autolinking understand.
- `artifacts/romans-app/metro.config.js` extends `watchFolders` to the
  workspace root and adds the root `node_modules` to `nodeModulesPaths`
  so Metro resolves workspace packages (`@workspace/*`) and root-hoisted
  deps during the bundle step.
- `babel-preset-expo` is declared as an explicit `devDependency` of this
  app (not just inherited transitively from `expo`) so EAS/Xcode's
  "Bundle React Native code and images" phase can resolve it from
  `artifacts/romans-app/node_modules/babel-preset-expo`. Don't strip it
  as "unused" — `babel.config.js` references it by name and Babel's
  resolver can't always walk up to the hoisted copy from inside
  `node_modules/.pnpm/@babel+core@*/...`.

If a future build fails in the "Install dependencies" or
"Bundle React Native code and images" phase, those three files are
the first place to look.

### Build profiles in `eas.json`

- `development` — internal-distribution dev client (iOS Simulator build / Android
  `.apk`) for iterating on native modules.
- `preview` — internal-distribution build for ad-hoc install on a real device:
  `.ipa` on iOS, `.apk` on Android. **Use this one for installing on your phone
  without TestFlight or the Play Store.**
- `production` — store-distribution build for future App Store / Play Store
  submission (Android emits an `.aab` app bundle).

### Android cloud build

Android works the same way through EAS — no Android Studio, Gradle, or local
SDK install required. Steps 1–3 above (`cd`, `eas login`, `eas init`) are
shared between platforms, so if you've already done them for iOS you can skip
straight to the build command.

Android does **not** need step 4 (`eas device:create`) — that's iOS-only.
Apple requires per-device UDID registration for ad-hoc installs; Android just
lets you sideload the `.apk` directly.

From `artifacts/romans-app`, run:

```sh
pnpm exec eas build --profile preview --platform android
```

When the build finishes (~15 min), EAS prints a download link / QR code for
the `.apk`. On your Android phone, open the link, tap the downloaded file, and
allow "install from unknown sources" if prompted. No Google Play account
needed.
