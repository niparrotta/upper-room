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
- 3 free meditations: Peace Guards My Mind, I Forgive Everyone, I Am Slow to Anger
- Default female (Grace) and male (David) voices via ElevenLabs
- Voice cloning: users upload their own voice sample to clone and generate meditations in their voice
- Looping playback — works from a locked phone
- Play all meditations in sequence, or tap individual ones

**Voice integration:** ElevenLabs via `@replit/connectors-sdk` (authenticated proxy, no API key needed)

**Key files:**
- `artifacts/romans-app/context/MeditationContext.tsx` — shared state, audio generation + playback
- `artifacts/romans-app/app/(tabs)/index.tsx` — main Listen screen
- `artifacts/romans-app/app/(tabs)/voice.tsx` — voice selection & cloning
- `artifacts/romans-app/app/(tabs)/about.tsx` — app info & scripture

**Backend routes (`artifacts/api-server/src/routes/meditations.ts`):**
- `GET /api/meditations` — list meditations
- `POST /api/meditations/generate` — generate TTS audio (returns audio/mpeg)
- `GET /api/meditations/voices` — list ElevenLabs voices
- `POST /api/meditations/clone-voice` — clone a voice from uploaded audio
