import { z } from 'zod';

export const PLATFORMS = ['youtube', 'instagram', 'tiktok', 'linkedin'] as const;
export const LANGUAGES = ['english', 'hinglish', 'hindi', 'tamil'] as const;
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
  platform: 'youtube' | 'instagram' | 'tiktok' | 'linkedin';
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
  linkedin: 9 * 60,
  tiktok: 20 * 60,
};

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
