# Spinoffly

AI producer for creators: upload one long video, get short clips ranked for *your* audience, with platform-native captions in English, Hinglish, Hindi and Tamil, scheduled to YouTube Shorts, Instagram Reels, LinkedIn and TikTok.

## Layout

```
apps/web        Next.js 15 app (all product screens)
apps/api        Hono API on Node 22: uploads, videos, clips, feedback, job queue
workers/media   Python worker: FFmpeg probe, audio extraction, 480p previews (more steps per phase)
packages/db     Postgres schema (SQL migrations + Drizzle mirror) and migration runner
packages/shared Zod request schemas, shared types and limits
infra/          docker-compose for local Postgres, Redis and MinIO (S3-compatible storage)
```

## Run it locally

Needs Node 22, pnpm 9, Python 3.12, FFmpeg and Docker.

```bash
cp .env.example .env
docker compose -f infra/docker-compose.yml up -d
pnpm install
pnpm --filter @spinoffly/shared --filter @spinoffly/db build
DATABASE_URL=postgres://spinoffly:spinoffly@localhost:5432/spinoffly pnpm db:migrate

# API + web
pnpm dev

# Worker (separate terminal)
cd workers/media && python -m venv .venv && . .venv/bin/activate && pip install -e ".[dev]"
set -a && . ../../.env && set +a && spinoffly-worker
```

Web: http://localhost:3000 · API: http://localhost:8787/health

For local API calls without sign-in, create a workspace row and put its id in `DEV_WORKSPACE_ID` (never set in production).

## Tests

```bash
pnpm typecheck && pnpm test && pnpm build          # TypeScript
cd workers/media && DATABASE_URL=... pytest -q      # worker, incl. a full pipeline run against Postgres
```

## How a video flows

1. Browser asks `POST /v1/uploads` → gets presigned part URLs, uploads 16 MB parts (4 in parallel) straight to storage.
2. `POST /v1/videos/:id/complete` → finishes the upload and queues `video.probe`, `video.extract_audio`, `video.make_preview`.
3. `video.extract_audio` → `video.transcribe` (Sarvam batch job, ~10-minute chunks in parallel, word timestamps) → `video.find_clips` (Claude proposes 15–30 moments; the ranker snaps them to sentences, adjusts scores from the creator's own approve/skip history, keeps the best 9 that don't overlap, and makes 9:16 thumbnails) → `clip.write_versions` (hook + caption per platform in the creator's language).
4. Each step queues the next in the same transaction as it finishes. A Postgres trigger `NOTIFY`s idle workers, which claim jobs with `FOR UPDATE SKIP LOCKED`. Failures retry 3 times with backoff; stale locks are recovered.
5. Approving a clip, or saving it in the editor, queues `clip.render`: faces are sampled at 2 fps and smoothed into steady shots, the 9:16 crop follows the speaker, captions are burned in with libass (bold, minimal or boxed; the spoken word highlighted; Noto fonts for Latin, Devanagari and Tamil), the hook shows for 3 s, audio is normalised to -14 LUFS, and a 1080×1920 MP4 lands in `renders/`.
6. Scheduling a clip (Clip Picker → Schedule this clip) creates one post per platform and one `post.publish` job that runs at the post's time. The worker waits for the clip's final render if needed, marks the post `publishing` before calling Ayrshare (so a crash can never post twice), and stores the post ID and link. Rejected posts fail with the platform's reason; outages retry. Rescheduling moves the job; deleting removes both. TikTok uses the Instagram caption.
7. Another language is written only when the creator taps it (`GET /v1/clips/:id/versions?language=tamil` queues it once; the UI polls).

Plans are counted in minutes of uploaded video per calendar month (IST): Free trial is one video up to 60 min; Creator 4 h (videos up to 2 h); Pro 12 h (3 h); Agency 40 h (4 h). The API refuses an over-limit video before upload, using the length the browser reads, and the worker checks again with the real length before transcription. Failed videos don't count. Until payments exist, set a workspace's plan with `UPDATE workspaces SET plan = 'creator' WHERE id = ...`.

Sign-in is Better Auth with Google, inside the API, with its tables in Postgres (`auth_*`). The first sign-in creates the creator's workspace. `DEV_WORKSPACE_ID` still works locally and is refused in production.

Posting uses Ayrshare (Business plan): each workspace gets its own Ayrshare profile, created the first time the creator taps Connect, and its profile key is stored AES-256-GCM encrypted with `SECRETS_KEY`. Suggested times are common Indian peak hours (IST) until analytics are connected.

FFmpeg reads sources from presigned URLs, so workers never download whole files. A worker without `SARVAM_API_KEY` or `ANTHROPIC_API_KEY` leaves those steps queued for a worker that has the key, instead of failing them.

Storage: `previews/`, `thumbnails/` and `renders/` must be publicly readable (through the CDN in production); `sources/`, `audio/` and `transcripts/` stay private.

## Phases

| Phase | Scope | Status |
| --- | --- | --- |
| 1 | Foundation: monorepo, schema, API, upload pipeline, worker, all screens | Done |
| 2 | Transcription (Sarvam), clip finding and ranking (Claude), captions in 4 languages, Upload and Clip Picker wired to the API | Done (add API keys to go live) |
| 3 | Clip editor (trim, caption style, hook, follow speaker), face-tracked 9:16 render with burned-in captions | Done |
| 4 | Publishing through Ayrshare: account linking, schedule sheet, calendar, post now / reschedule / retry / delete | Done (add `AYRSHARE_API_KEY` and `SECRETS_KEY` to go live) |
| 5a | Google sign-in (Better Auth), plans with monthly video hours, free first video, X and Facebook Reels, TikTok hidden in India, Tanglish | Done (add Google keys to go live) |
| 5b | Deployment, then Razorpay payments when the account is ready | Next |

Architecture and tech stack decisions: see the "Spinoffly — Architecture & Tech Stack" doc.
