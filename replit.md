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

**Features:**
- 4 free meditations (Peace, Anxiety, Grief, Confidence categories)
- Default female (Grace) and male (David) voices via ElevenLabs
- Voice cloning: record or upload audio to clone your voice, then batch-generate all meditations
- Loop Off / Loop One / Loop All playback modes
- Play/Loop individual meditations, categories, or all meditations
- Persistent mini-player bar at bottom of Library showing current + next track
- Queue progress display with next-track preview
- Skip notification when audio is unavailable during queue playback
- Inline error display when single-tap fails to generate audio
- Voice change warning before switching voices
- textVersion staleness detection — stale audio flagged with "Updated" badge
- Batch generation of all meditations after voice is cloned

**Audio architecture (3 layers):**
1. **Meditation Data** — `MeditationContext.tsx` → `MEDITATIONS[]` with `textVersion`, `isFree`, `isActive`
2. **Audio Generation Service** — `services/audioGenerationService.ts` → cache-first, deduplication, batch generation
3. **Global Audio Player** — `MeditationContext.tsx` → `loopMode` (off/one/queue), queue engine, dev logging

**Voice integration:** ElevenLabs via API server proxy

**Key files:**
- `artifacts/romans-app/services/audioGenerationService.ts` — isolated audio generation/caching service
- `artifacts/romans-app/context/MeditationContext.tsx` — global player state, meditation data
- `artifacts/romans-app/app/(tabs)/index.tsx` — Library screen with mini-player
- `artifacts/romans-app/app/(tabs)/profile.tsx` — voice selection, cloning, batch generation
- `AUDIO_TEST_CHECKLIST.md` — 11 manual test cases for the audio system

**Backend routes (`artifacts/api-server/src/routes/meditations.ts`):**
- `GET /api/meditations` — list meditations
- `POST /api/meditations/generate` — generate TTS audio (returns audio/mpeg)
- `GET /api/meditations/voices` — list ElevenLabs voices
- `POST /api/meditations/clone-voice` — clone a voice from uploaded audio
