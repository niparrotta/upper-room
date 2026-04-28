# Overview

This project is a pnpm workspace monorepo using TypeScript, designed to build a mobile application called "Romans 12:2" for Bible-based audio meditations. The core vision is to provide a free, offline-first experience with optional premium features, including personalized audio in the user's own voice. The application aims to offer spiritual support through meditations on themes like peace, anxiety, healing, and identity, with a focus on user-friendly design and robust backend services.

Key capabilities include:
- Offline playback of bundled meditations.
- User authentication and personalized content.
- Integration with ElevenLabs for voice cloning and text-to-speech.
- Subscription management via RevenueCat for premium features.
- Dynamic audio library presentation based on user engagement.
- User-created playlists.
- Push notifications for iOS.

# User Preferences

I want iterative development.
Ask before making major changes.

# System Architecture

The project is structured as a pnpm workspace monorepo using Node.js 24 and TypeScript 5.9.

## UI/UX Decisions

-   **Mobile Application (`artifacts/romans-app`):** An Expo mobile app using a Spotify-style audio library design.
    -   **Onboarding:** First launch includes a voice picker.
    -   **Offline First:** All initial meditations are bundled MP3s for instant offline playback.
    -   **Dynamic Library Layout:** The library tab (redesigned in Task #114 and reordered in Task #151) adapts its section order (All Meditations, Emotional Playlists, My Playlists) based on user state (new, signed-out, free vs. engaged users).
    -   **Premium Gating:** UI elements like a "PREMIUM" pill, "Upgrade to Premium" cards, and a dedicated paywall (`app/paywall.tsx`) visually manage premium features.
    -   **Playback:** Features include "Loop Off / Loop One / Loop All" modes and a mini-player.
    -   **User Playlists:** CRUD operations for user-created playlists are supported, persisted via AsyncStorage.

## Technical Implementations

-   **API Framework:** Express 5 handles backend API services.
-   **Database:** PostgreSQL with Drizzle ORM for data persistence.
-   **Validation:** Zod is used for schema validation, integrated with `drizzle-zod`.
-   **API Codegen:** Orval generates API hooks and Zod schemas from an OpenAPI specification.
-   **Build System:** esbuild is used for CommonJS bundling.
-   **Authentication:** Bearer-token authentication with scrypt-hashed passwords and session management.
-   **Audio Architecture:**
    1.  **Bundled Defaults:** Pre-warmed MP3s for default voices.
    2.  **Audio Generation Service:** Cache-first service for generating and managing custom voice audio, persisting on disk.
    3.  **Global Audio Player:** A queue engine within `MeditationContext.tsx` handles mixed-voice routing and mini-player state.
-   **User Tiers:** Server-side `tier: "free" | "premium"` is stamped on user payloads, determined by RevenueCat entitlements or an unlimited-email allowlist. Client-side mirrors this logic for UI affordances.
-   **Default Audio Pre-generation:** Premium default audio (50 MP3s for 25 meditations × 2 voices) is pre-rendered and stored in durable cloud storage to reduce ElevenLabs API calls.
-   **iOS Push Notifications:** Implemented using Expo Notifications, with token registration and test push functionality.

## Feature Specifications

-   **Meditation Content:** Four core meditations (Peace, Anxiety, Healing, Identity) with default Male/Female voices.
-   **Custom Voice:** Users can record their voice to generate personalized audio for chosen meditations.
-   **Subscription Model:** Free users get one custom voice generation; premium users get unlimited.
-   **Admin Access:** Owner allowlist bypasses certain restrictions (e.g., one-meditation-per-user lock).
-   **Test Accounts:** A special test account (`tester@romans122.app`) resets to a brand-new state on each successful sign-in for testing purposes.

## System Design Choices

-   **Monorepo:** Uses pnpm workspaces for managing multiple packages.
-   **Strict Type-checking:** Enforced across all packages.
-   **API Endpoint Design:**
    -   `POST /api/auth/{signup,signin,signout}`, `GET /api/auth/me`
    -   `GET /api/meditations` (list)
    -   `GET /api/meditations/:id/audio/:voice` (serves MP3s with a lookup order: local disk → durable cloud cache → ElevenLabs).
    -   `POST /api/meditations/clone-voice`, `POST /api/meditations/generate`, `DELETE /api/meditations/voice` (for custom voice management).
    -   `POST /api/notifications/register-token`, `DELETE /api/notifications/register-token`, `POST /api/notifications/test`.
-   **Database Schema:** `users` table includes `expo_push_token` and `push_token_updated_at`; `sessions` table.

# External Dependencies

-   **ElevenLabs:** Used for voice cloning and text-to-speech generation.
-   **RevenueCat:** Integrates for subscription management, handling entitlements, purchases, and customer information on both mobile and server.
-   **PostgreSQL:** Relational database used with Drizzle ORM.
-   **Expo:** Mobile application framework.
-   **`expo-notifications`:** For push notification handling in the mobile app.
-   **`expo-server-sdk`:** Used on the server for sending Expo push notifications.