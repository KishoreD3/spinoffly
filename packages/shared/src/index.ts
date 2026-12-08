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
export const JOB_KINDS = ['video.probe', 'video.extract_audio', 'video.make_preview'] as const;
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

export interface ClipDto {
  id: string;
  title: string;
  startSeconds: number;
  endSeconds: number;
  score: number;
  reasons: string[];
  status: 'suggested' | 'approved' | 'skipped';
}

export interface VideoDto {
  id: string;
  title: string;
  status: 'uploading' | 'uploaded' | 'processing' | 'ready' | 'failed';
  durationSeconds: number | null;
  previewUrl: string | null;
  createdAt: string;
}
