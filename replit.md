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
- 4 meditations (Peace, Anxiety, Grief, Confidence categories)
- Default Female / Male voices via ElevenLabs, **bundled** as MP3s for offline play
- Mixed-voice playback: chosen meditation in user's voice, others in default voice; chosen track played first in Play All / Loop All / category queues
- Loop Off / Loop One / Loop All playback modes, mini-player with prev/next/close
- "Your voice" tag on the chosen meditation card

**Auth:**
- Bearer-token auth (scrypt-hashed passwords, sessions table)
- AsyncStorage key `romans_auth_token`
- Required only to record/generate a custom voice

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
- `meditations.ts`:
  - `GET /api/meditations` — list
  - `GET /api/meditations/:id/audio/:voice` — public default-voice MP3 (used to seed bundled assets)
  - `POST /api/meditations/clone-voice` (auth) — clones voice, persists `customVoiceId`/`customVoiceName`/`chosenMeditationId` on user
  - `POST /api/meditations/generate` (auth) — TTS in user's custom voice
  - `DELETE /api/meditations/voice` (auth) — clears custom voice
- `lib/db/src/schema/users.ts` — `users` + `sessions` tables
