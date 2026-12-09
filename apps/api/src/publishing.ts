import { clipVersions, clips, feedbackEvents, jobs, posts, socialAccounts, videos, workspaces, type Database } from '@spinoffly/db';
import {
  CAPTION_SOURCE,
  PLATFORMS,
  Platform,
  PostsQuery,
  SchedulePostsBody,
  UpdatePostBody,
  suggestSlots,
  type AccountsResponse,
  type Language,
  type PostDto,
} from '@spinoffly/shared';
import { and, asc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import type { AuthVars } from './auth.js';
import { enqueueRender } from './jobs.js';
import { PostingServiceError, type PostingService } from './posting.js';
import type { Secrets } from './secrets.js';
import type { Storage } from './storage.js';
import { zValidator } from './validate.js';

export interface PublishingDeps {
  db: Database;
  storage: Storage;
  webOrigin: string;
  /** Null until AYRSHARE_API_KEY and SECRETS_KEY are set: scheduling still works, posts wait. */
  posting: { service: PostingService; secrets: Secrets } | null;
  /** Off: creators download clips and post themselves; scheduling and linking are refused. */
  autoPosting: boolean;
  now?: () => Date;
}

const isUuid = (s: string | undefined): s is string =>
  !!s && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);


/** A post may be scheduled up to a few minutes in the past (clock skew); later than that is a mistake. */
const PAST_GRACE_MS = 5 * 60_000;

export function publishingRoutes(deps: PublishingDeps) {
  const { db, storage } = deps;
  const now = deps.now ?? (() => new Date());
  const app = new Hono<{ Variables: AuthVars }>();

  const postColumns = {
    post: posts,
    thumbnailKey: clips.thumbnailKey,
    renderStatus: clips.renderStatus,
    start: clips.startSeconds,
    end: clips.endSeconds,
  };
  type PostRow = { post: typeof posts.$inferSelect; thumbnailKey: string | null; renderStatus: PostDto['renderStatus']; start: string; end: string };
  const toDto = ({ post, thumbnailKey, renderStatus, start, end }: PostRow): PostDto => ({
    id: post.id,
    clipId: post.clipId,
    platform: post.platform,
    language: post.language as Language,
    status: post.status,
    title: post.title,
    caption: post.caption,
    scheduledAt: post.scheduledAt?.toISOString() ?? null,
    postedAt: post.postedAt?.toISOString() ?? null,
    postUrl: post.postUrl,
    error: post.error,
    thumbnailUrl: thumbnailKey ? storage.publicUrl(thumbnailKey) : null,
    durationSeconds: Number(end) - Number(start),
    renderStatus,
  });

  const resolveTime = (at: 'now' | 'auto' | string, auto: Date | undefined): Date => {
    if (at === 'now') return now();
    if (at === 'auto') {
      if (!auto) throw new HTTPException(409, { message: 'No free slot in the next 60 days' });
      return auto;
    }
    const when = new Date(at);
    if (when.getTime() < now().getTime() - PAST_GRACE_MS) throw new HTTPException(400, { message: 'That time has already passed' });
    return when;
  };

  /** Scheduled posts in the next 60 days, so 'auto' spreads posts one per platform per day. */
  const takenSlots = async (tx: Database, workspaceId: string, platforms: Platform[]) => {
    const rows = await tx
      .select({ platform: posts.platform, at: posts.scheduledAt })
      .from(posts)
      .where(
        and(
          eq(posts.workspaceId, workspaceId),
          inArray(posts.platform, platforms),
          inArray(posts.status, ['scheduled', 'publishing', 'posted']),
          gte(posts.scheduledAt, new Date(now().getTime() - 86_400_000)),
        ),
      );
    return rows.filter((r): r is { platform: Platform; at: Date } => r.at !== null);
  };

  const requireAutoPosting = () => {
    if (!deps.autoPosting) throw new HTTPException(403, { message: 'Automatic posting is not switched on yet. Download the clip and post it yourself.' });
  };

  const requirePosting = () => {
    requireAutoPosting();
    if (!deps.posting) throw new HTTPException(503, { message: 'Posting is not set up on this server yet' });
    return deps.posting;
  };

  const postingError = (err: unknown): never => {
    if (err instanceof PostingServiceError) throw new HTTPException(502, { message: err.message });
    throw err;
  };

  // ---- Linked accounts ----

  /** The creator's linked accounts, read from the posting service and mirrored into Postgres. */
  app.get('/social/accounts', async (c) => {
    const workspaceId = c.get('workspaceId');
    c.header('Cache-Control', 'no-store');
    if (!deps.posting) return c.json({ configured: false, accounts: [] } satisfies AccountsResponse);
    const [ws] = await db.select({ key: workspaces.postingProfileKeyEnc }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
    if (!ws?.key) return c.json({ configured: true, accounts: [] } satisfies AccountsResponse);

    const linked = await deps.posting.service.linkedAccounts(deps.posting.secrets.decrypt(ws.key)).catch(postingError);
    await db.transaction(async (tx) => {
      await tx.delete(socialAccounts).where(eq(socialAccounts.workspaceId, workspaceId));
      if (linked.length > 0) {
        await tx.insert(socialAccounts).values(linked.map((a) => ({ workspaceId, ...a })));
      }
    });
    return c.json({ configured: true, accounts: linked } satisfies AccountsResponse);
  });

  /** A sign-in page for linking accounts. The workspace's profile is created on first use. */
  app.post('/social/connect', async (c) => {
    const posting = requirePosting();
    const workspaceId = c.get('workspaceId');
    const [ws] = await db
      .select({ name: workspaces.name, key: workspaces.postingProfileKeyEnc })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .limit(1);
    if (!ws) throw new HTTPException(404, { message: 'Not found' });

    let profileKey = ws.key ? posting.secrets.decrypt(ws.key) : null;
    if (!profileKey) {
      // Titles must be unique at the posting service; the workspace id makes them so.
      const created = await posting.service.createProfile(`${ws.name} · ${workspaceId}`).catch(postingError);
      profileKey = created.profileKey;
      await db
        .update(workspaces)
        .set({ postingProfileKeyEnc: posting.secrets.encrypt(profileKey), postingProfileRef: created.refId })
        .where(eq(workspaces.id, workspaceId));
    }
    const url = await posting.service.linkUrl(profileKey, `${deps.webOrigin}/?connected=1`).catch(postingError);
    return c.json({ url });
  });

  // ---- Posts ----

  app.get('/posts', zValidator('query', PostsQuery), async (c) => {
    const { from, to } = c.req.valid('query');
    const rows = await db
      .select(postColumns)
      .from(posts)
      .innerJoin(clips, eq(clips.id, posts.clipId))
      .where(and(eq(posts.workspaceId, c.get('workspaceId')), gte(posts.scheduledAt, new Date(from)), lt(posts.scheduledAt, new Date(to))))
      .orderBy(asc(posts.scheduledAt));
    c.header('Cache-Control', 'no-store');
    return c.json(rows.map(toDto));
  });

  /** Suggested times for the schedule sheet, avoiding days that already have a post on that platform. */
  app.get('/posts/slots', zValidator('query', z.object({ platforms: z.string().default(PLATFORMS.join(',')) })), async (c) => {
    const platforms = z.array(Platform).parse(c.req.valid('query').platforms.split(',').filter(Boolean));
    const taken = await takenSlots(db, c.get('workspaceId'), platforms);
    const slots = suggestSlots(platforms, taken, now());
    c.header('Cache-Control', 'no-store');
    return c.json(Object.fromEntries(Object.entries(slots).map(([p, d]) => [p, d.toISOString()])));
  });

  /**
   * Schedule one clip to several platforms. Each post is a job that runs at its time; the worker
   * waits for the clip's final render if it is not ready yet. Scheduling a clip approves it.
   */
  app.post('/posts', zValidator('json', SchedulePostsBody), async (c) => {
    requireAutoPosting();
    const body = c.req.valid('json');
    const workspaceId = c.get('workspaceId');

    const created = await db.transaction(async (tx) => {
      const t = tx as unknown as Database;
      const [owned] = await tx
        .select({ clip: clips })
        .from(clips)
        .innerJoin(videos, eq(videos.id, clips.videoId))
        .where(and(eq(clips.id, body.clipId), eq(videos.workspaceId, workspaceId)))
        .limit(1)
        .for('update', { of: clips });
      if (!owned) throw new HTTPException(404, { message: 'Not found' });
      const { clip } = owned;

      const versions = await tx
        .select()
        .from(clipVersions)
        .where(and(eq(clipVersions.clipId, clip.id), eq(clipVersions.language, body.language)));
      const byPlatform = new Map(versions.map((v) => [v.platform, v]));
      const missing = body.items.filter((i) => !byPlatform.has(CAPTION_SOURCE[i.platform]));
      if (missing.length > 0) {
        throw new HTTPException(409, { message: `Captions for ${missing.map((m) => m.platform).join(', ')} aren't written yet` });
      }

      if (clip.status !== 'approved') {
        await tx.update(clips).set({ status: 'approved', updatedAt: new Date() }).where(eq(clips.id, clip.id));
        await tx.insert(feedbackEvents).values({ workspaceId, clipId: clip.id, kind: 'approve', detail: { via: 'schedule' } });
      }
      if (clip.renderStatus === 'none' || clip.renderStatus === 'failed') {
        await tx.update(clips).set({ renderStatus: 'queued' }).where(eq(clips.id, clip.id));
        await enqueueRender(t, clip.id, clip.videoId);
      }

      const platforms = body.items.map((i) => i.platform);
      const auto = body.items.some((i) => i.at === 'auto') ? suggestSlots(platforms, await takenSlots(t, workspaceId, platforms), now()) : {};

      const rows = await tx
        .insert(posts)
        .values(
          body.items.map((item) => {
            const v = byPlatform.get(CAPTION_SOURCE[item.platform])!;
            return {
              workspaceId,
              clipId: clip.id,
              clipVersionId: v.id,
              platform: item.platform,
              language: body.language,
              title: v.hook,
              caption: v.caption,
              status: 'scheduled' as const,
              scheduledAt: resolveTime(item.at, auto[item.platform]),
            };
          }),
        )
        .returning();
      await tx.insert(jobs).values(rows.map((p) => ({ kind: 'post.publish', payload: { postId: p.id }, runAfter: p.scheduledAt! })));
      return rows.map((post) => toDto({ post, thumbnailKey: clip.thumbnailKey, renderStatus: clip.renderStatus === 'ready' ? 'ready' : 'queued', start: clip.startSeconds, end: clip.endSeconds }));
    });
    return c.json(created, 201);
  });

  const ownedPost = async (tx: Database, id: string, workspaceId: string) => {
    const [row] = await tx
      .select()
      .from(posts)
      .where(and(eq(posts.id, id), eq(posts.workspaceId, workspaceId)))
      .limit(1)
      .for('update');
    if (!row) throw new HTTPException(404, { message: 'Not found' });
    return row;
  };

  const withClip = async (id: string) => {
    const [row] = await db.select(postColumns).from(posts).innerJoin(clips, eq(clips.id, posts.clipId)).where(eq(posts.id, id)).limit(1);
    return toDto(row!);
  };

  /** Reschedule, post now, retry a failed post, or edit this post's caption. */
  app.patch('/posts/:id', zValidator('json', UpdatePostBody), async (c) => {
    const id = c.req.param('id');
    if (!isUuid(id)) throw new HTTPException(404, { message: 'Not found' });
    const body = c.req.valid('json');
    await db.transaction(async (tx) => {
      const t = tx as unknown as Database;
      const post = await ownedPost(t, id, c.get('workspaceId'));
      if (post.status !== 'scheduled' && post.status !== 'failed') {
        throw new HTTPException(409, { message: post.status === 'posted' ? 'This post is already live' : 'This post is being published' });
      }
      const at = body.at === undefined ? null : resolveTime(body.at, body.at === 'auto' ? suggestSlots([post.platform], await takenSlots(t, post.workspaceId, [post.platform]), now())[post.platform] : undefined);
      const retry = post.status === 'failed';
      await tx
        .update(posts)
        .set({
          ...(body.caption !== undefined ? { caption: body.caption } : {}),
          ...(at ? { scheduledAt: at } : {}),
          ...(retry && at ? { status: 'scheduled' as const, error: null } : {}),
          updatedAt: new Date(),
        })
        .where(eq(posts.id, id));
      if (!at) return;
      const moved = await tx
        .update(jobs)
        .set({ runAfter: at, updatedAt: new Date() })
        .where(and(eq(jobs.kind, 'post.publish'), eq(jobs.status, 'queued'), sql`${jobs.payload}->>'postId' = ${id}`))
        .returning({ id: jobs.id });
      if (moved.length === 0) await tx.insert(jobs).values({ kind: 'post.publish', payload: { postId: id }, runAfter: at });
    });
    return c.json(await withClip(id));
  });

  /** Remove a post that has not gone out. A live post is deleted on the platform itself. */
  app.delete('/posts/:id', async (c) => {
    const id = c.req.param('id');
    if (!isUuid(id)) throw new HTTPException(404, { message: 'Not found' });
    await db.transaction(async (tx) => {
      const post = await ownedPost(tx as unknown as Database, id, c.get('workspaceId'));
      if (post.status === 'posted' || post.status === 'publishing') {
        throw new HTTPException(409, { message: post.status === 'posted' ? 'This post is already live' : 'This post is being published' });
      }
      await tx.delete(jobs).where(and(eq(jobs.kind, 'post.publish'), eq(jobs.status, 'queued'), sql`${jobs.payload}->>'postId' = ${id}`));
      await tx.delete(posts).where(eq(posts.id, id));
    });
    return c.body(null, 204);
  });

  return app;
}
