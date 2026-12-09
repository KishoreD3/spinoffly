import { zValidator } from './validate.js';
import { clipVersions, clips, feedbackEvents, jobs, transcripts, videos, workspaces, type Database } from '@spinoffly/db';
import {
  CaptionEditBody,
  ClipActionBody,
  ClipEditBody,
  type ClipDetailDto,
  CompleteUploadBody,
  CreateUploadBody,
  UPLOAD_PART_BYTES,
  usageRefusal,
  spendRefusal,
  usageMonth,
  COST_ESTIMATES,
  WorkspaceUpdateBody,
  type DashboardDto,
  type Language,
  type MeDto,
  VersionsQuery,
  type ClipDto,
  type CreateUploadResponse,
  type VersionsResponse,
  type VideoDto,
} from '@spinoffly/shared';
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import { requestId } from 'hono/request-id';
import { secureHeaders } from 'hono/secure-headers';
import { timing } from 'hono/timing';
import { requireWorkspace, type Auth, type AuthVars } from './auth.js';
import { UPLOAD_PIPELINE, enqueueJobs, enqueueRender } from './jobs.js';
import { publishingRoutes, type PublishingDeps } from './publishing.js';
import type { Storage } from './storage.js';
import { usageFor } from './usage.js';

export interface AppDeps {
  db: Database;
  storage: Storage;
  webOrigin: string;
  devWorkspaceId?: string;
  /** Better Auth; null when sign-in is not configured (local development). */
  auth?: Auth | null;
  /** True when Google sign-in is configured. */
  googleSignIn?: boolean;
  /** Automatic posting; off until enough creators pay for the posting service. */
  autoPosting?: boolean;
  /** Posting service and secrets; null or absent until their keys are set. */
  posting?: PublishingDeps['posting'];
  now?: () => Date;
}

const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

function uuidParam(value: string | undefined): string {
  if (!value || !isUuid(value)) throw new HTTPException(404, { message: 'Not found' });
  return value;
}

export function createApp(deps: AppDeps) {
  const { db, storage } = deps;

  const toVideoDto = (v: typeof videos.$inferSelect): VideoDto => ({
    id: v.id,
    title: v.title,
    status: v.status,
    durationSeconds: v.durationSeconds === null ? null : Number(v.durationSeconds),
    previewUrl: v.previewKey ? storage.publicUrl(v.previewKey) : null,
    language: v.language,
    createdAt: v.createdAt.toISOString(),
    error: v.error,
  });

  /** Ownership check shared by clip routes: returns the clip's video and workspace, or null. */
  const ownedClip = async (clipId: string, workspaceId: string) => {
    const [row] = await db
      .select({ id: clips.id, videoId: clips.videoId, language: videos.language })
      .from(clips)
      .innerJoin(videos, eq(videos.id, clips.videoId))
      .where(and(eq(clips.id, clipId), eq(videos.workspaceId, workspaceId)))
      .limit(1);
    return row ?? null;
  };

  const app = new Hono<{ Variables: AuthVars }>();

  app.use('*', requestId());
  app.use('*', timing());
  app.use('*', secureHeaders());
  // Credentials allowed: the web app sends its session cookie (Phase 5 sign-in) with every call.
  app.use('*', cors({ origin: deps.webOrigin, allowMethods: ['GET', 'POST', 'PATCH', 'DELETE'], credentials: true, maxAge: 600 }));
  // JSON bodies only; video bytes go straight to storage.
  app.use('*', bodyLimit({ maxSize: 256 * 1024 }));

  app.get('/health', (c) => c.json({ ok: true }));

  // Sign-in, sign-out, Google callback: handled by Better Auth.
  if (deps.auth) {
    const auth = deps.auth;
    app.on(['GET', 'POST'], '/api/auth/*', (c) => auth.handler(c.req.raw));
  }

  const v1 = new Hono<{ Variables: AuthVars }>();
  v1.use('*', requireWorkspace({ db, auth: deps.auth, devWorkspaceId: deps.devWorkspaceId }));

  /** Who is signed in, their workspace, plan and this month's usage. */
  v1.get('/me', async (c) => {
    const workspaceId = c.get('workspaceId');
    const [[ws], usage] = await Promise.all([
      db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1),
      usageFor(db, workspaceId, deps.now?.()),
    ]);
    if (!ws) throw new HTTPException(404, { message: 'Workspace not found' });
    const user = c.get('authUser');
    const me: MeDto = {
      user: user ? { name: user.name, email: user.email, image: user.image ?? null } : null,
      workspace: { id: ws.id, name: ws.name, plan: ws.plan, country: ws.country, defaultLanguage: ws.defaultLanguage as Language },
      usage,
      auth: { google: !!deps.googleSignIn },
      features: { autoPosting: !!deps.autoPosting },
    };
    c.header('Cache-Control', 'no-store');
    return c.json(me);
  });

  /** Refuse a paid step before it is queued if it would take the creator past their plan's cap. */
  const ensureBudget = async (workspaceId: string, estimatePaise: number) => {
    const refusal = spendRefusal(await usageFor(db, workspaceId, deps.now?.()), estimatePaise);
    if (refusal) throw new HTTPException(402, { message: refusal });
  };

  /** Default caption language and the creator's past captions (the writer matches their voice). */
  v1.patch('/workspace', zValidator('json', WorkspaceUpdateBody), async (c) => {
    const body = c.req.valid('json');
    await db
      .update(workspaces)
      .set({
        ...(body.defaultLanguage ? { defaultLanguage: body.defaultLanguage } : {}),
        ...(body.voiceSamples ? { voiceSamples: body.voiceSamples } : {}),
      })
      .where(eq(workspaces.id, c.get('workspaceId')));
    return c.body(null, 204);
  });

  /** Real numbers for the dashboard, in one round trip. */
  v1.get('/dashboard', async (c) => {
    const workspaceId = c.get('workspaceId');
    const now = deps.now?.() ?? new Date();
    const { start } = usageMonth(now);
    const [[counts], recent] = await Promise.all([
      db.execute<{ videos: number; found: number; approved: number; upcoming: number; live: number }>(sql`
        SELECT
          (SELECT count(*)::int FROM videos WHERE workspace_id = ${workspaceId} AND created_at >= ${start.toISOString()}::timestamptz AND status <> 'uploading') AS videos,
          (SELECT count(*)::int FROM clips c JOIN videos v ON v.id = c.video_id WHERE v.workspace_id = ${workspaceId}) AS found,
          (SELECT count(*)::int FROM clips c JOIN videos v ON v.id = c.video_id WHERE v.workspace_id = ${workspaceId} AND c.status = 'approved') AS approved,
          (SELECT count(*)::int FROM posts WHERE workspace_id = ${workspaceId} AND status IN ('scheduled', 'publishing') AND scheduled_at >= ${now.toISOString()}::timestamptz) AS upcoming,
          (SELECT count(*)::int FROM posts WHERE workspace_id = ${workspaceId} AND status = 'posted') AS live
      `),
      db.select().from(videos).where(and(eq(videos.workspaceId, workspaceId), ne(videos.status, 'uploading'))).orderBy(desc(videos.createdAt)).limit(5),
    ]);
    const dto: DashboardDto = {
      videosThisMonth: counts?.videos ?? 0,
      clipsFound: counts?.found ?? 0,
      clipsApproved: counts?.approved ?? 0,
      postsUpcoming: counts?.upcoming ?? 0,
      postsLive: counts?.live ?? 0,
      recentVideos: recent.map(toVideoDto),
    };
    c.header('Cache-Control', 'no-store');
    return c.json(dto);
  });

  // Start a direct-to-storage multipart upload.
  v1.post('/uploads', zValidator('json', CreateUploadBody), async (c) => {
    const body = c.req.valid('json');
    const workspaceId = c.get('workspaceId');
    // Refuse over-limit videos before any bytes move. The worker checks again with the real length.
    const refusal = usageRefusal(await usageFor(db, workspaceId, deps.now?.()), (body.durationSeconds ?? 0) / 60);
    if (refusal) throw new HTTPException(402, { message: refusal });
    const ext = body.contentType === 'video/quicktime' ? 'mov' : 'mp4';
    const videoId = crypto.randomUUID();
    const sourceKey = `sources/${workspaceId}/${videoId}.${ext}`;

    const uploadId = await storage.startMultipart(sourceKey, body.contentType);
    const partCount = Math.ceil(body.bytes / UPLOAD_PART_BYTES);
    const [partUrls] = await Promise.all([
      storage.presignParts(sourceKey, uploadId, partCount),
      db.insert(videos).values({
        id: videoId,
        workspaceId,
        title: body.title,
        sourceKey,
        sourceBytes: body.bytes,
        contentType: body.contentType,
        language: body.language ?? null,
        // The browser's reading until the worker probes the file; it counts toward usage meanwhile.
        durationSeconds: body.durationSeconds?.toFixed(3) ?? null,
      }),
    ]);

    const res: CreateUploadResponse = { videoId, uploadId, partBytes: UPLOAD_PART_BYTES, partUrls };
    return c.json(res, 201);
  });

  // Finish the upload and start the pipeline.
  v1.post('/videos/:id/complete', zValidator('json', CompleteUploadBody), async (c) => {
    const id = uuidParam(c.req.param('id'));
    const body = c.req.valid('json');
    const workspaceId = c.get('workspaceId');

    const [video] = await db
      .select()
      .from(videos)
      .where(and(eq(videos.id, id), eq(videos.workspaceId, workspaceId)))
      .limit(1);
    if (!video) throw new HTTPException(404, { message: 'Not found' });
    if (video.status !== 'uploading') throw new HTTPException(409, { message: 'Upload already completed' });

    await storage.completeMultipart(video.sourceKey, body.uploadId, body.parts);

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(videos)
        .set({ status: 'processing', updatedAt: new Date() })
        .where(and(eq(videos.id, id), eq(videos.status, 'uploading')))
        .returning();
      if (!row) throw new HTTPException(409, { message: 'Upload already completed' });
      await enqueueJobs(tx as unknown as Database, id, UPLOAD_PIPELINE);
      return row;
    });

    return c.json(toVideoDto(updated));
  });

  v1.get('/videos', async (c) => {
    const rows = await db
      .select()
      .from(videos)
      .where(eq(videos.workspaceId, c.get('workspaceId')))
      .orderBy(desc(videos.createdAt))
      .limit(50);
    return c.json(rows.map(toVideoDto));
  });

  v1.get('/videos/:id', async (c) => {
    const id = uuidParam(c.req.param('id'));
    const [video] = await db
      .select()
      .from(videos)
      .where(and(eq(videos.id, id), eq(videos.workspaceId, c.get('workspaceId'))))
      .limit(1);
    if (!video) throw new HTTPException(404, { message: 'Not found' });
    const steps = await db
      .select({ kind: jobs.kind, status: jobs.status })
      .from(jobs)
      .where(eq(jobs.videoId, id))
      .orderBy(asc(jobs.createdAt));
    c.header('Cache-Control', 'no-store');
    return c.json({ ...toVideoDto(video), steps } satisfies VideoDto);
  });

  // One joined query: ownership check and the ranked list together.
  v1.get('/videos/:id/clips', async (c) => {
    const id = uuidParam(c.req.param('id'));
    const rows = await db
      .select({
        id: clips.id,
        title: clips.title,
        startSeconds: clips.startSeconds,
        endSeconds: clips.endSeconds,
        score: clips.score,
        reasons: clips.reasons,
        format: clips.format,
        thumbnailKey: clips.thumbnailKey,
        status: clips.status,
      })
      .from(clips)
      .innerJoin(videos, eq(videos.id, clips.videoId))
      .where(and(eq(clips.videoId, id), eq(videos.workspaceId, c.get('workspaceId'))))
      .orderBy(desc(clips.score));
    const out: ClipDto[] = rows.map(({ thumbnailKey, ...r }) => ({
      ...r,
      startSeconds: Number(r.startSeconds),
      endSeconds: Number(r.endSeconds),
      thumbnailUrl: thumbnailKey ? storage.publicUrl(thumbnailKey) : null,
    }));
    c.header('Cache-Control', 'private, max-age=5');
    return c.json(out);
  });

  // Approve / skip / restore a clip. Every action is also logged as feedback for the ranking model.
  v1.post('/clips/:id/action', zValidator('json', ClipActionBody), async (c) => {
    const id = uuidParam(c.req.param('id'));
    const { action } = c.req.valid('json');
    const workspaceId = c.get('workspaceId');
    const status = action === 'approve' ? 'approved' : action === 'skip' ? 'skipped' : 'suggested';
    // Approving renders the final clip (up to 90 s): check the plan's spending room first.
    if (action === 'approve') await ensureBudget(workspaceId, 90 * COST_ESTIMATES.perRenderSecondPaise);

    const result = await db.transaction(async (tx) => {
      const [owned] = await tx
        .select({ id: clips.id })
        .from(clips)
        .innerJoin(videos, eq(videos.id, clips.videoId))
        .where(and(eq(clips.id, id), eq(videos.workspaceId, workspaceId)))
        .limit(1);
      if (!owned) return null;
      const [row] = await tx.update(clips).set({ status, updatedAt: new Date() }).where(eq(clips.id, id)).returning();
      await tx.insert(feedbackEvents).values({ workspaceId, clipId: id, kind: action });
      // Approval is when the final file is needed: render it now, in the background.
      if (row && action === 'approve' && (row.renderStatus === 'none' || row.renderStatus === 'failed')) {
        await tx.update(clips).set({ renderStatus: 'queued' }).where(eq(clips.id, id));
        await enqueueRender(tx as unknown as Database, id, row.videoId);
      }
      return row;
    });
    if (!result) throw new HTTPException(404, { message: 'Not found' });
    return c.json({ id: result.id, status: result.status });
  });

  // Everything the editor needs for one clip, in two queries.
  v1.get('/clips/:id', async (c) => {
    const id = uuidParam(c.req.param('id'));
    const [row] = await db
      .select({ clip: clips, video: videos, segments: transcripts.segments })
      .from(clips)
      .innerJoin(videos, eq(videos.id, clips.videoId))
      .leftJoin(transcripts, eq(transcripts.videoId, videos.id))
      .where(and(eq(clips.id, id), eq(videos.workspaceId, c.get('workspaceId'))))
      .limit(1);
    if (!row) throw new HTTPException(404, { message: 'Not found' });
    const { clip, video } = row;
    const start = Number(clip.startSeconds);
    const end = Number(clip.endSeconds);

    const hookRows = await db
      .selectDistinct({ hook: clipVersions.hook })
      .from(clipVersions)
      .where(and(eq(clipVersions.clipId, id), eq(clipVersions.language, video.language ?? 'hinglish')));
    const segments = (row.segments ?? []) as { start: number; end: number; text: string }[];

    const out: ClipDetailDto = {
      id: clip.id,
      title: clip.title,
      startSeconds: start,
      endSeconds: end,
      score: clip.score,
      reasons: clip.reasons,
      format: clip.format,
      thumbnailUrl: clip.thumbnailKey ? storage.publicUrl(clip.thumbnailKey) : null,
      status: clip.status,
      videoId: video.id,
      videoDurationSeconds: video.durationSeconds === null ? null : Number(video.durationSeconds),
      previewUrl: video.previewKey ? storage.publicUrl(video.previewKey) : null,
      edit: clip.edit,
      renderStatus: clip.renderStatus,
      renderUrl: clip.renderKey ? storage.publicUrl(clip.renderKey) : null,
      cropPosition: clip.cropPosition === null ? null : Number(clip.cropPosition),
      transcript: segments.filter((s) => s.end >= start - 20 && s.start <= end + 20),
      hooks: hookRows.map((h) => h.hook),
    };
    c.header('Cache-Control', 'no-store');
    return c.json(out);
  });

  // Save the editor's changes (trim, caption style, hook, follow speaker) and render the result.
  v1.post('/clips/:id/edit', zValidator('json', ClipEditBody), async (c) => {
    const id = uuidParam(c.req.param('id'));
    const body = c.req.valid('json');
    const workspaceId = c.get('workspaceId');
    await ensureBudget(workspaceId, Math.ceil(body.endSeconds - body.startSeconds) * COST_ESTIMATES.perRenderSecondPaise);
    const result = await db.transaction(async (tx) => {
      const [owned] = await tx
        .select({ clip: clips, duration: videos.durationSeconds })
        .from(clips)
        .innerJoin(videos, eq(videos.id, clips.videoId))
        .where(and(eq(clips.id, id), eq(videos.workspaceId, workspaceId)))
        .limit(1);
      if (!owned) return null;
      if (owned.duration !== null && body.endSeconds > Number(owned.duration) + 0.05) {
        throw new HTTPException(400, { message: 'The clip ends after the video does' });
      }
      const before = { start: Number(owned.clip.startSeconds), end: Number(owned.clip.endSeconds) };
      const trimmed = Math.abs(before.start - body.startSeconds) > 0.01 || Math.abs(before.end - body.endSeconds) > 0.01;
      const [row] = await tx
        .update(clips)
        .set({
          startSeconds: body.startSeconds.toFixed(3),
          endSeconds: body.endSeconds.toFixed(3),
          edit: { captionStyle: body.captionStyle, hook: body.hook, autoFollow: body.autoFollow },
          renderStatus: 'queued',
          updatedAt: new Date(),
        })
        .where(eq(clips.id, id))
        .returning();
      if (trimmed) {
        await tx.insert(feedbackEvents).values({
          workspaceId,
          clipId: id,
          kind: 'trim',
          detail: { before, after: { start: body.startSeconds, end: body.endSeconds } },
        });
      }
      await enqueueRender(tx as unknown as Database, id, owned.clip.videoId);
      return row;
    });
    if (!result) throw new HTTPException(404, { message: 'Not found' });
    return c.json({ id: result.id, renderStatus: result.renderStatus }, 202);
  });

  // Captions for one clip in one language. A language not written yet is queued once and polled.
  v1.get('/clips/:id/versions', zValidator('query', VersionsQuery), async (c) => {
    const id = uuidParam(c.req.param('id'));
    const { language } = c.req.valid('query');
    const clip = await ownedClip(id, c.get('workspaceId'));
    if (!clip) throw new HTTPException(404, { message: 'Not found' });

    const versions = await db
      .select({
        id: clipVersions.id,
        platform: clipVersions.platform,
        language: clipVersions.language,
        hook: clipVersions.hook,
        caption: clipVersions.caption,
      })
      .from(clipVersions)
      .where(and(eq(clipVersions.clipId, id), eq(clipVersions.language, language)))
      .orderBy(asc(clipVersions.platform));
    if (versions.length > 0) {
      return c.json({ pending: false, versions } satisfies VersionsResponse);
    }

    // Queue the work unless the same request is already waiting or running.
    await ensureBudget(c.get('workspaceId'), COST_ESTIMATES.perLanguagePaise);
    await db.transaction(async (tx) => {
      const [open] = await tx
        .select({ id: jobs.id })
        .from(jobs)
        .where(
          and(
            eq(jobs.kind, 'clip.write_versions'),
            eq(jobs.videoId, clip.videoId),
            inArray(jobs.status, ['queued', 'running']),
            sql`${jobs.payload}->>'language' = ${language}`,
            sql`(${jobs.payload}->'clipIds' ? ${id} OR NOT (${jobs.payload} ? 'clipIds'))`,
          ),
        )
        .limit(1);
      if (!open) {
        await tx.insert(jobs).values({
          kind: 'clip.write_versions',
          videoId: clip.videoId,
          payload: { videoId: clip.videoId, clipIds: [id], language },
        });
      }
    });
    c.header('Cache-Control', 'no-store');
    return c.json({ pending: true, versions: [] } satisfies VersionsResponse, 202);
  });

  // A creator's caption edit. The edit is logged: it is the strongest signal of their voice.
  v1.post('/versions/:id', zValidator('json', CaptionEditBody), async (c) => {
    const id = uuidParam(c.req.param('id'));
    const { caption } = c.req.valid('json');
    const workspaceId = c.get('workspaceId');
    const result = await db.transaction(async (tx) => {
      const [owned] = await tx
        .select({ clipId: clipVersions.clipId, before: clipVersions.caption })
        .from(clipVersions)
        .innerJoin(clips, eq(clips.id, clipVersions.clipId))
        .innerJoin(videos, eq(videos.id, clips.videoId))
        .where(and(eq(clipVersions.id, id), eq(videos.workspaceId, workspaceId)))
        .limit(1);
      if (!owned) return null;
      await tx.update(clipVersions).set({ caption, updatedAt: new Date() }).where(eq(clipVersions.id, id));
      await tx.insert(feedbackEvents).values({
        workspaceId,
        clipId: owned.clipId,
        kind: 'caption_edit',
        detail: { versionId: id, before: owned.before, after: caption },
      });
      return { id, caption };
    });
    if (!result) throw new HTTPException(404, { message: 'Not found' });
    return c.json(result);
  });

  v1.route('/', publishingRoutes({ db, storage, webOrigin: deps.webOrigin, posting: deps.posting ?? null, autoPosting: !!deps.autoPosting, now: deps.now }));

  app.route('/v1', v1);

  app.notFound((c) => c.json({ error: 'Not found' }, 404));
  app.onError((err, c) => {
    if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
    console.error(JSON.stringify({ level: 'error', requestId: c.get('requestId'), message: String(err) }));
    return c.json({ error: 'Something went wrong' }, 500);
  });

  return app;
}
