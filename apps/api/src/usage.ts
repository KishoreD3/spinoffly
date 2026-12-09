import { videos, workspaces, type Database } from '@spinoffly/db';
import { PLANS, usageMonth, type PlanId, type UsageDto } from '@spinoffly/shared';
import { and, eq, gte, inArray, lt, ne, sql } from 'drizzle-orm';

/** Videos that count: everything that finished uploading and did not fail. */
const COUNTED = ['uploaded', 'processing', 'ready'] as const;

/**
 * Minutes of video uploaded this month (IST), excluding `exceptVideoId`. The worker repeats this
 * check with the real duration before transcription, the step that costs money.
 */
export async function usageFor(db: Database, workspaceId: string, now = new Date(), exceptVideoId?: string): Promise<UsageDto> {
  const { start, end } = usageMonth(now);
  const notThis = exceptVideoId ? ne(videos.id, exceptVideoId) : undefined;
  const [[ws], [month], [ever]] = await Promise.all([
    db.select({ plan: workspaces.plan }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1),
    db
      .select({ seconds: sql<string>`coalesce(sum(${videos.durationSeconds}), 0)` })
      .from(videos)
      .where(and(eq(videos.workspaceId, workspaceId), inArray(videos.status, [...COUNTED]), gte(videos.createdAt, start), lt(videos.createdAt, end), notThis)),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(videos)
      .where(and(eq(videos.workspaceId, workspaceId), inArray(videos.status, [...COUNTED]), notThis)),
  ]);
  const plan = (ws?.plan ?? 'free') as PlanId;
  const limits = PLANS[plan];
  return {
    plan,
    usedMinutes: Math.round((Number(month?.seconds ?? 0) / 60) * 10) / 10,
    limitMinutes: limits.monthlyMinutes,
    maxVideoMinutes: limits.maxVideoMinutes,
    trialUsed: plan === 'free' && (ever?.count ?? 0) >= (limits.lifetimeVideos ?? Infinity),
    resetsAt: end.toISOString(),
  };
}
