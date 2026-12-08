import { jobs, type Database } from '@spinoffly/db';
import { and, eq, sql } from 'drizzle-orm';
import type { JobKind } from '@spinoffly/shared';

/**
 * Enqueue pipeline jobs. Inserting a queued row fires the `jobs_queued` NOTIFY trigger,
 * so an idle worker starts within milliseconds instead of waiting for its next poll.
 */
export async function enqueueJobs(
  db: Database,
  videoId: string,
  kinds: readonly JobKind[],
  payload: Record<string, unknown> = {},
) {
  if (kinds.length === 0) return;
  await db.insert(jobs).values(kinds.map((kind) => ({ kind, videoId, payload: { videoId, ...payload } })));
}

/**
 * Queue a render for a clip unless one is already waiting. The worker reads the clip's latest
 * edits when it starts, so one queued render always produces the newest version.
 */
export async function enqueueRender(db: Database, clipId: string, videoId: string) {
  const [open] = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.kind, 'clip.render'), eq(jobs.status, 'queued'), sql`${jobs.payload}->>'clipId' = ${clipId}`))
    .limit(1);
  if (open) return;
  await db.insert(jobs).values({ kind: 'clip.render', videoId, payload: { clipId, videoId } });
}

/** First pipeline steps after an upload. They run in parallel on different workers. */
export const UPLOAD_PIPELINE: readonly JobKind[] = ['video.probe', 'video.extract_audio', 'video.make_preview'];
