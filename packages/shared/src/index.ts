import { z } from 'zod';

export const PLATFORMS = ['youtube', 'instagram', 'facebook', 'linkedin', 'x', 'tiktok'] as const;
export const LANGUAGES = ['english', 'hinglish', 'hindi', 'tamil', 'tanglish'] as const;
export const CAPTION_STYLES = ['bold', 'minimal', 'boxed'] as const;

export const Platform = z.enum(PLATFORMS);
export const Language = z.enum(LANGUAGES);
export type Platform = z.infer<typeof Platform>;
export type Language = z.infer<typeof Language>;

/** Upload limits shown in the UI and enforced by the API. */
export const MAX_UPLOAD_BYTES = 10 * 1024 ** 3; // 10 GB
export const MAX_VIDEO_SECONDS = 2 * 60 * 60; // 2 hours
export const UPLOAD_PART_BYTES = 16 * 1024 ** 2; // 16 MB parts, 3–4 uploaded in parallel
export const ALLOWED_VIDEO_TYPES = ['video/mp4', 'video/quicktime'] as const;

/** Job kinds. The Python worker registers a handler for each of these. */
export const JOB_KINDS = [
  'video.probe',
  'video.extract_audio',
  'video.make_preview',
  'video.transcribe',
  'video.find_clips',
  'clip.write_versions',
  'clip.render',
  'post.publish',
] as const;
export type JobKind = (typeof JOB_KINDS)[number];

// ---- Request bodies ----

export const CreateUploadBody = z.object({
  title: z.string().trim().min(1).max(200),
  contentType: z.enum(ALLOWED_VIDEO_TYPES),
  bytes: z.number().int().positive().max(MAX_UPLOAD_BYTES),
  language: Language.optional(),
  /** Read by the browser before upload, so an over-limit video is refused before any bytes move. */
  durationSeconds: z.number().positive().max(24 * 3600).optional(),
});
export type CreateUploadBody = z.infer<typeof CreateUploadBody>;

export const CompleteUploadBody = z.object({
  uploadId: z.string().min(1),
  parts: z
    .array(z.object({ partNumber: z.number().int().min(1).max(10_000), etag: z.string().min(1) }))
    .min(1)
    .max(10_000),
});
export type CompleteUploadBody = z.infer<typeof CompleteUploadBody>;

export const ClipActionBody = z.object({
  action: z.enum(['approve', 'skip', 'restore']),
});
export type ClipActionBody = z.infer<typeof ClipActionBody>;

// ---- Response shapes ----

export interface CreateUploadResponse {
  videoId: string;
  uploadId: string;
  partBytes: number;
  /** Presigned PUT URLs, one per part, in part order. */
  partUrls: string[];
}

export const MIN_CLIP_SECONDS = 5;
export const MAX_CLIP_SECONDS = 90;

export const ClipEditBody = z
  .object({
    startSeconds: z.number().min(0),
    endSeconds: z.number().positive(),
    captionStyle: z.enum(CAPTION_STYLES),
    /** null = no hook title on the video */
    hook: z.string().trim().max(80).nullable(),
    autoFollow: z.boolean(),
  })
  .refine((b) => b.endSeconds - b.startSeconds >= MIN_CLIP_SECONDS, { message: `Clips must be at least ${MIN_CLIP_SECONDS} seconds`, path: ['endSeconds'] })
  .refine((b) => b.endSeconds - b.startSeconds <= MAX_CLIP_SECONDS, { message: `Clips can be at most ${MAX_CLIP_SECONDS} seconds`, path: ['endSeconds'] });
export type ClipEditBody = z.infer<typeof ClipEditBody>;

export interface ClipDetailDto extends ClipDto {
  videoId: string;
  videoDurationSeconds: number | null;
  previewUrl: string | null;
  edit: { captionStyle?: 'bold' | 'minimal' | 'boxed'; hook?: string | null; autoFollow?: boolean };
  renderStatus: 'none' | 'queued' | 'rendering' | 'ready' | 'failed';
  renderUrl: string | null;
  /** Where the speaker sits across the frame (0 = left, 1 = right); null = unknown, use centre. */
  cropPosition: number | null;
  /** Transcript sentences from 20 s before to 20 s after the clip, for trimming. */
  transcript: { start: number; end: number; text: string }[];
  /** Hook suggestions written for this clip. */
  hooks: string[];
}

export const CaptionEditBody = z.object({ caption: z.string().trim().min(1).max(2200) });
export type CaptionEditBody = z.infer<typeof CaptionEditBody>;

export const VersionsQuery = z.object({ language: Language });

export interface ClipDto {
  id: string;
  title: string;
  startSeconds: number;
  endSeconds: number;
  score: number;
  reasons: string[];
  format: string | null;
  thumbnailUrl: string | null;
  status: 'suggested' | 'approved' | 'skipped';
}

export interface ClipVersionDto {
  id: string;
  platform: Platform;
  language: string;
  hook: string;
  caption: string;
}

export interface VersionsResponse {
  /** True while captions in this language are still being written; poll again shortly. */
  pending: boolean;
  versions: ClipVersionDto[];
}

/** Processing steps in the order the UI shows them. */
export const PIPELINE_STEPS = [
  { kind: 'video.transcribe', label: 'Transcribing' },
  { kind: 'video.find_clips', label: 'Finding moments' },
  { kind: 'clip.write_versions', label: 'Writing captions' },
] as const;

export interface VideoDto {
  id: string;
  title: string;
  status: 'uploading' | 'uploaded' | 'processing' | 'ready' | 'failed';
  durationSeconds: number | null;
  previewUrl: string | null;
  language: string | null;
  createdAt: string;
  /** Why processing stopped, when status is 'failed' (for example, over the plan's limit). */
  error: string | null;
  /** Present on single-video reads: each pipeline job and its state. */
  steps?: { kind: string; status: 'queued' | 'running' | 'succeeded' | 'failed' }[];
}

// ---- Publishing (Phase 4) ----

export const POST_STATUSES = ['draft', 'scheduled', 'publishing', 'posted', 'failed'] as const;
export type PostStatus = (typeof POST_STATUSES)[number];

/** The longest caption every platform accepts (Instagram and TikTok cap at 2,200 characters). */
export const MAX_POST_CAPTION = 2200;

/** When to post: an ISO time, 'now', or 'auto' for the next suggested slot. */
export const PostTime = z.union([z.string().datetime({ offset: true }), z.literal('now'), z.literal('auto')]);

export const SchedulePostsBody = z.object({
  clipId: z.string().uuid(),
  language: Language,
  items: z
    .array(z.object({ platform: Platform, at: PostTime }))
    .min(1)
    .max(PLATFORMS.length)
    .refine((items) => new Set(items.map((i) => i.platform)).size === items.length, 'Each platform once'),
});
export type SchedulePostsBody = z.infer<typeof SchedulePostsBody>;

export const UpdatePostBody = z
  .object({ at: PostTime.optional(), caption: z.string().trim().min(1).max(MAX_POST_CAPTION).optional() })
  .refine((b) => b.at !== undefined || b.caption !== undefined, 'Nothing to change');
export type UpdatePostBody = z.infer<typeof UpdatePostBody>;

export const PostsQuery = z.object({ from: z.string().datetime({ offset: true }), to: z.string().datetime({ offset: true }) });

export interface PostDto {
  id: string;
  clipId: string;
  platform: Platform;
  language: Language;
  status: PostStatus;
  title: string;
  caption: string;
  scheduledAt: string | null;
  postedAt: string | null;
  postUrl: string | null;
  error: string | null;
  thumbnailUrl: string | null;
  durationSeconds: number;
  /** The post waits for this render before it goes out. */
  renderStatus: 'none' | 'queued' | 'rendering' | 'ready' | 'failed';
}

export interface SocialAccountDto {
  platform: Platform;
  handle: string;
  displayName: string | null;
  profileUrl: string | null;
  avatarUrl: string | null;
}

export interface AccountsResponse {
  /** False until the posting service key is set on the server. */
  configured: boolean;
  accounts: SocialAccountDto[];
}

/**
 * Typical evening and morning peaks for Indian audiences, in IST, used until a creator's own
 * analytics are connected. Minutes after midnight.
 */
export const DEFAULT_POST_TIMES: Record<Platform, number> = {
  instagram: 19 * 60 + 30,
  youtube: 18 * 60,
  facebook: 20 * 60 + 30,
  linkedin: 9 * 60,
  x: 13 * 60,
  tiktok: 20 * 60,
};

/** Platforms that get their own caption; the others reuse one of these. */
export const CAPTION_SOURCE: Record<Platform, Platform> = {
  instagram: 'instagram',
  youtube: 'youtube',
  linkedin: 'linkedin',
  x: 'x',
  facebook: 'instagram',
  tiktok: 'instagram',
};

/** TikTok has been blocked in India since June 2020, so creators there are not offered it. */
export function platformsFor(country: string): Platform[] {
  return PLATFORMS.filter((p) => !(p === 'tiktok' && country === 'IN'));
}

const IST_OFFSET_MS = 330 * 60_000;

/**
 * The next suggested time for each platform: that platform's daily peak, at least 30 minutes from
 * now, on the first day that platform has nothing scheduled yet, so posts spread out one a day.
 */
export function suggestSlots(
  platforms: readonly Platform[],
  taken: readonly { platform: Platform; at: Date }[],
  now: Date = new Date(),
): Record<string, Date> {
  const dayKey = (d: Date) => new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
  const earliest = now.getTime() + 30 * 60_000;
  const istMidnight = (ms: number) => {
    const ist = new Date(ms + IST_OFFSET_MS);
    return Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - IST_OFFSET_MS;
  };
  const out: Record<string, Date> = {};
  for (const platform of platforms) {
    const busy = new Set(taken.filter((t) => t.platform === platform).map((t) => dayKey(t.at)));
    let day = istMidnight(now.getTime());
    for (let i = 0; i < 60; i++, day += 86_400_000) {
      const at = new Date(day + DEFAULT_POST_TIMES[platform] * 60_000);
      if (at.getTime() >= earliest && !busy.has(dayKey(at))) {
        out[platform] = at;
        break;
      }
    }
  }
  return out;
}

// ---- Plans, costs and usage (Phase 5) ----
//
// The rule: a creator pays before anything is spent, and can never cost more than half of what
// they paid (after the payment fee). Hours are the limit creators see; the spending cap is the
// safety net that makes a loss on any creator impossible.

export const PLAN_IDS = ['none', 'trial', 'creator', 'pro', 'agency'] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export interface PlanLimits {
  label: string;
  /** Minutes of uploaded video per calendar month (IST); for the one-time trial, in total. */
  monthlyMinutes: number;
  /** Longest single video. */
  maxVideoMinutes: number;
  /** One-time plans: videos allowed in total. */
  lifetimeVideos?: number;
  priceInr: number | null;
  /** Paid once, not monthly. */
  oneTime?: boolean;
  /** Creators per workspace. Seats beyond 1 are not built yet, so those plans are not on sale. */
  seats: number;
}

export const PLANS: Record<PlanId, PlanLimits> = {
  none: { label: 'No plan', monthlyMinutes: 0, maxVideoMinutes: 0, priceInr: null, seats: 1 },
  trial: { label: 'Try it', monthlyMinutes: 30, maxVideoMinutes: 30, lifetimeVideos: 1, priceInr: 99, oneTime: true, seats: 1 },
  creator: { label: 'Creator', monthlyMinutes: 240, maxVideoMinutes: 120, priceInr: 999, seats: 1 },
  pro: { label: 'Pro', monthlyMinutes: 720, maxVideoMinutes: 180, priceInr: 2499, seats: 3 },
  agency: { label: 'Agency', monthlyMinutes: 2400, maxVideoMinutes: 240, priceInr: 6999, seats: 10 },
};

/**
 * What each paid step costs us, in paise (₹1 = 100 paise). Check against the providers' pages
 * and the real bills; the server refuses to start if a change here makes any plan unprofitable.
 */
export const COST_RATES = {
  /** Sarvam batch speech-to-text, pay as you go: ₹0.49 a minute. */
  sttPaisePerMinute: 49,
  /** Claude Sonnet: $2 / $10 per million input / output tokens, at ₹88 to the dollar. */
  aiInputPaisePerMillionTokens: 17_600,
  aiOutputPaisePerMillionTokens: 88_000,
  /** Worker time while rendering a final clip. */
  renderPaisePerSecond: 2,
  /** Payment fee (about 2% plus GST on the fee). */
  paymentFee: 0.0236,
  /** The least we keep of every rupee a creator pays, after the fee. */
  marginFloor: 0.5,
} as const;

/**
 * Upper estimates checked before spending. One minute of video covers transcription, clip
 * finding, captions in one language and the final renders (about ₹0.85 at current rates).
 */
export const COST_ESTIMATES = {
  perVideoMinutePaise: 100,
  /** Captions in one more language for a set of clips. */
  perLanguagePaise: 300,
  /** One final render, per second of clip (face tracking and encoding). */
  perRenderSecondPaise: 3,
} as const;

/** The most a plan's creator may cost us per period, so we keep at least half after the fee. */
export function costCapPaise(plan: PlanId): number {
  const price = PLANS[plan].priceInr;
  if (!price) return 0;
  return Math.floor(price * 100 * (1 - COST_RATES.marginFloor - COST_RATES.paymentFee));
}

/**
 * Problems that would make a plan lose money: its hours, at the estimated cost per minute, must
 * fit inside its cap. Run by the tests and when the API starts.
 */
export function planMarginProblems(): string[] {
  const problems: string[] = [];
  for (const id of PLAN_IDS) {
    const plan = PLANS[id];
    if (!plan.priceInr) continue;
    const worst = plan.monthlyMinutes * COST_ESTIMATES.perVideoMinutePaise;
    if (worst > costCapPaise(id)) {
      problems.push(`${plan.label}: ${plan.monthlyMinutes} min could cost ₹${worst / 100}, above its cap of ₹${costCapPaise(id) / 100}`);
    }
  }
  return problems;
}

export interface UsageDto {
  plan: PlanId;
  /** Minutes this month (IST), or in total for the one-time trial. */
  usedMinutes: number;
  limitMinutes: number;
  maxVideoMinutes: number;
  /** One-time plans: true once their videos are used. */
  trialUsed: boolean;
  /** What this creator has cost us this period, and the most they may. */
  spentPaise: number;
  capPaise: number;
  /** When the monthly allowance resets (start of next month, IST); null for one-time plans. */
  resetsAt: string | null;
}

/** Why a paid step costing about `estimatePaise` can't run now, or null. */
export function spendRefusal(usage: UsageDto, estimatePaise: number): string | null {
  if (usage.plan === 'none') return 'Choose a plan to start. Try it is ₹99 for one video.';
  if (usage.spentPaise + estimatePaise > usage.capPaise) {
    return PLANS[usage.plan].oneTime
      ? 'Your trial is used up. Choose a plan to keep going.'
      : "You've reached this month's limit for your plan. It resets on the 1st.";
  }
  return null;
}

/** Why a video of `minutes` can't be processed now, or null. Shared by the API and the UI. */
export function usageRefusal(usage: UsageDto, minutes: number): string | null {
  const plan = PLANS[usage.plan];
  if (usage.plan === 'none') return 'Choose a plan to start. Try it is ₹99 for one video.';
  if (plan.lifetimeVideos !== undefined && usage.trialUsed) return 'Your trial video is used. Choose a plan to keep making clips.';
  if (minutes > plan.maxVideoMinutes) {
    return `This video is ${Math.ceil(minutes)} min. ${plan.label} takes videos up to ${plan.maxVideoMinutes} min.`;
  }
  const left = Math.max(0, usage.limitMinutes - usage.usedMinutes);
  if (minutes > left) {
    return left <= 0
      ? `You've used all ${formatMinutes(usage.limitMinutes)} this month.`
      : `This video is ${Math.ceil(minutes)} min and you have ${formatMinutes(left)} left this month.`;
  }
  return spendRefusal(usage, Math.ceil(minutes) * COST_ESTIMATES.perVideoMinutePaise);
}

export function formatMinutes(minutes: number): string {
  const m = Math.round(minutes);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 === 0 ? `${h} h` : `${h} h ${m % 60} min`;
}

/** Start of the current and next calendar month in IST, as UTC instants. */
export function usageMonth(now: Date = new Date()): { start: Date; end: Date } {
  const ist = new Date(now.getTime() + 330 * 60_000);
  const y = ist.getUTCFullYear();
  const m = ist.getUTCMonth();
  return {
    start: new Date(Date.UTC(y, m, 1) - 330 * 60_000),
    end: new Date(Date.UTC(y, m + 1, 1) - 330 * 60_000),
  };
}

export interface MeDto {
  /** Null in local development without sign-in. */
  user: { name: string; email: string; image: string | null } | null;
  workspace: { id: string; name: string; plan: PlanId; country: string; defaultLanguage: Language };
  usage: UsageDto;
  /** Sign-in methods this server offers. */
  auth: { google: boolean };
  /** Automatic posting is switched on once enough creators pay for the posting service. */
  features: { autoPosting: boolean };
}

export const WorkspaceUpdateBody = z
  .object({
    defaultLanguage: Language.optional(),
    voiceSamples: z.array(z.string().trim().min(1).max(2200)).max(10).optional(),
  })
  .refine((b) => b.defaultLanguage !== undefined || b.voiceSamples !== undefined, 'Nothing to change');
export type WorkspaceUpdateBody = z.infer<typeof WorkspaceUpdateBody>;

export interface DashboardDto {
  videosThisMonth: number;
  clipsFound: number;
  clipsApproved: number;
  postsUpcoming: number;
  postsLive: number;
  recentVideos: VideoDto[];
}

