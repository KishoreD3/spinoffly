import { usageCosts, videos, workspaces, type Database } from '@spinoffly/db';
import { PLANS, costCapPaise, usageMonth, type PlanId, type UsageDto } from '@spinoffly/shared';
import { and, eq, gte, inArray, lt, ne, sql } from 'drizzle-orm';

/** Videos that count: everything that finished uploading and did not fail. */
const COUNTED = ['uploaded', 'processing', 'ready'] as const;

/**
 * This period's usage: minutes of video and what the creator has cost us. Monthly plans count the
 * calendar month (IST); one-time plans count everything since the plan started. The worker repeats
 * these checks before each paid step.
 */
export async function usageFor(db: Database, workspaceId: string, now = new Date(), exceptVideoId?: string): Promise<UsageDto> {
  const [ws] = await db
    .select({ plan: workspaces.plan, startedAt: workspaces.planStartedAt })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .limit(1);
  const plan = (ws?.plan ?? 'none') as PlanId;
  const limits = PLANS[plan];
  const month = usageMonth(now);
  const from = limits.oneTime ? (ws?.startedAt ?? now) : month.start;
  const before = (col: typeof videos.createdAt | typeof usageCosts.createdAt) => (limits.oneTime ? undefined : lt(col, month.end));
  const notThis = exceptVideoId ? ne(videos.id, exceptVideoId) : undefined;

  const [[mins], [count], [spent]] = await Promise.all([
    db
      .select({ seconds: sql<string>`coalesce(sum(${videos.durationSeconds}), 0)` })
      .from(videos)
      .where(and(eq(videos.workspaceId, workspaceId), inArray(videos.status, [...COUNTED]), gte(videos.createdAt, from), before(videos.createdAt), notThis)),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(videos)
      .where(and(eq(videos.workspaceId, workspaceId), inArray(videos.status, [...COUNTED]), gte(videos.createdAt, from), notThis)),
    db
      .select({ paise: sql<string>`coalesce(sum(${usageCosts.paise}), 0)` })
      .from(usageCosts)
      .where(and(eq(usageCosts.workspaceId, workspaceId), gte(usageCosts.createdAt, from), before(usageCosts.createdAt))),
  ]);
  return {
    plan,
    usedMinutes: Math.round((Number(mins?.seconds ?? 0) / 60) * 10) / 10,
    limitMinutes: limits.monthlyMinutes,
    maxVideoMinutes: limits.maxVideoMinutes,
    trialUsed: limits.lifetimeVideos !== undefined && (count?.n ?? 0) >= limits.lifetimeVideos,
    spentPaise: Number(spent?.paise ?? 0),
    capPaise: costCapPaise(plan),
    resetsAt: limits.oneTime ? null : month.end.toISOString(),
  };
}
