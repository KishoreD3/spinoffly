import { jobs, type Database } from '@spinoffly/db';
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

/** First pipeline steps after an upload. They run in parallel on different workers. */
export const UPLOAD_PIPELINE: readonly JobKind[] = ['video.probe', 'video.extract_audio', 'video.make_preview'];
