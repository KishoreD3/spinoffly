import {
  UPLOAD_PART_BYTES,
  type AccountsResponse,
  type MeDto,
  type DashboardDto,
  type WorkspaceUpdateBody,
  type Platform,
  type PostDto,
  type SchedulePostsBody,
  type UpdatePostBody,
  type ClipDetailDto,
  type ClipDto,
  type ClipEditBody,
  type CreateUploadResponse,
  type Language,
  type VersionsResponse,
  type VideoDto,
} from '@spinoffly/shared';

const BASE = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8787';

/** An HTTP error from the API, with its status (401 = signed out, 402 = over the plan's limit). */
export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
    credentials: 'include',
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(body.error ?? `Request failed (${res.status})`, res.status);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export const api = {
  listVideos: () => request<VideoDto[]>('/v1/videos'),
  getVideo: (id: string) => request<VideoDto>(`/v1/videos/${id}`),
  listClips: (videoId: string) => request<ClipDto[]>(`/v1/videos/${videoId}/clips`),
  clipAction: (clipId: string, action: 'approve' | 'skip' | 'restore') =>
    request<{ id: string; status: ClipDto['status'] }>(`/v1/clips/${clipId}/action`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),
  versions: (clipId: string, language: Language) =>
    request<VersionsResponse>(`/v1/clips/${clipId}/versions?language=${language}`),
  clip: (clipId: string) => request<ClipDetailDto>(`/v1/clips/${clipId}`),
  editClip: (clipId: string, body: ClipEditBody) =>
    request<{ id: string; renderStatus: ClipDetailDto['renderStatus'] }>(`/v1/clips/${clipId}/edit`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  me: () => request<MeDto>('/v1/me'),
  dashboard: () => request<DashboardDto>('/v1/dashboard'),
  updateWorkspace: (body: WorkspaceUpdateBody) => request<void>('/v1/workspace', { method: 'PATCH', body: JSON.stringify(body) }),
  /** Starts Google sign-in: the API answers with Google's page, and Google returns the creator here. */
  signInWithGoogle: () =>
    request<{ url?: string }>('/api/auth/sign-in/social', {
      method: 'POST',
      body: JSON.stringify({ provider: 'google', callbackURL: `${window.location.origin}/` }),
    }),
  signOut: () => request<unknown>('/api/auth/sign-out', { method: 'POST', body: '{}' }),
  accounts: () => request<AccountsResponse>('/v1/social/accounts'),
  connectAccounts: () => request<{ url: string }>('/v1/social/connect', { method: 'POST' }),
  posts: (from: Date, to: Date) =>
    request<PostDto[]>(`/v1/posts?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`),
  slots: (platforms: readonly Platform[]) => request<Partial<Record<Platform, string>>>(`/v1/posts/slots?platforms=${platforms.join(',')}`),
  schedule: (body: SchedulePostsBody) => request<PostDto[]>('/v1/posts', { method: 'POST', body: JSON.stringify(body) }),
  updatePost: (id: string, body: UpdatePostBody) =>
    request<PostDto>(`/v1/posts/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deletePost: (id: string) => request<void>(`/v1/posts/${id}`, { method: 'DELETE' }),
  saveCaption: (versionId: string, caption: string) =>
    request<{ id: string; caption: string }>(`/v1/versions/${versionId}`, {
      method: 'POST',
      body: JSON.stringify({ caption }),
    }),
};

/**
 * Uploads a video straight to storage in 16 MB parts, 4 at a time, then starts processing.
 * `onProgress` receives 0–1. Failed parts are retried up to 3 times.
 */
/** The video's length in seconds, read by the browser from the file's header (no upload needed). */
export function readDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const el = document.createElement('video');
    const done = (value: number | null) => { URL.revokeObjectURL(url); resolve(value); };
    el.preload = 'metadata';
    el.onloadedmetadata = () => done(Number.isFinite(el.duration) ? el.duration : null);
    el.onerror = () => done(null);
    el.src = url;
  });
}

export async function uploadVideo(file: File, title: string, onProgress?: (fraction: number) => void, durationSeconds?: number | null, language?: Language) {
  const contentType = file.type === 'video/quicktime' ? 'video/quicktime' : 'video/mp4';
  const start = await request<CreateUploadResponse>('/v1/uploads', {
    method: 'POST',
    body: JSON.stringify({ title, contentType, bytes: file.size, ...(durationSeconds ? { durationSeconds } : {}), ...(language ? { language } : {}) }),
  });

  const parts: { partNumber: number; etag: string }[] = [];
  let done = 0;
  const queue = start.partUrls.map((url, i) => ({ url, partNumber: i + 1 }));

  const uploadPart = async ({ url, partNumber }: { url: string; partNumber: number }) => {
    const blob = file.slice((partNumber - 1) * UPLOAD_PART_BYTES, partNumber * UPLOAD_PART_BYTES);
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await fetch(url, { method: 'PUT', body: blob });
        if (!res.ok) throw new Error(`part ${partNumber} failed (${res.status})`);
        const etag = res.headers.get('ETag');
        if (!etag) throw new Error('storage did not return an ETag (check bucket CORS ExposeHeaders)');
        parts.push({ partNumber, etag });
        onProgress?.(++done / queue.length);
        return;
      } catch (err) {
        if (attempt >= 3) throw err;
        await new Promise((r) => setTimeout(r, 1000 * attempt));
      }
    }
  };

  const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) await uploadPart(next);
  });
  await Promise.all(workers);

  return request<VideoDto>(`/v1/videos/${start.videoId}/complete`, {
    method: 'POST',
    body: JSON.stringify({ uploadId: start.uploadId, parts }),
  });
}
