import { PLATFORMS, type Platform } from '@spinoffly/shared';

/**
 * The posting service that holds each creator's linked accounts (Ayrshare at launch).
 * Its apps are already approved by YouTube, Meta, LinkedIn and TikTok, so posts go public from day one.
 * The API only links accounts and lists them; the worker does the posting (see workers/media/publish.py).
 */
export interface LinkedAccount {
  platform: Platform;
  handle: string;
  displayName: string | null;
  profileUrl: string | null;
  avatarUrl: string | null;
}

export interface PostingService {
  /** One profile per workspace. Returns the profile key (secret) and a reference id. */
  createProfile(title: string): Promise<{ profileKey: string; refId: string | null }>;
  /** A short-lived page where the creator signs in to each platform. */
  linkUrl(profileKey: string, redirect: string): Promise<string>;
  linkedAccounts(profileKey: string): Promise<LinkedAccount[]>;
}

export class PostingServiceError extends Error {}

/** Ayrshare's names for platforms that we name differently. */
const FROM_AYRSHARE: Record<string, Platform> = { twitter: 'x' };
const TO_AYRSHARE: Partial<Record<Platform, string>> = { x: 'twitter' };

export const AYRSHARE_BASE = 'https://api.ayrshare.com/api';

export function createAyrshare(apiKey: string, fetchImpl: typeof fetch = fetch, base = AYRSHARE_BASE): PostingService {
  const call = async <T>(path: string, init: RequestInit & { profileKey?: string } = {}): Promise<T> => {
    const headers: Record<string, string> = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };
    if (init.profileKey) headers['Profile-Key'] = init.profileKey;
    const res = await fetchImpl(`${base}${path}`, { ...init, headers, signal: AbortSignal.timeout(15_000) });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok || body.status === 'error') {
      throw new PostingServiceError(String(body.message ?? `Posting service error (${res.status})`));
    }
    return body as T;
  };

  return {
    async createProfile(title) {
      const r = await call<{ profileKey: string; refId?: string }>('/profiles', { method: 'POST', body: JSON.stringify({ title }) });
      return { profileKey: r.profileKey, refId: r.refId ?? null };
    },
    async linkUrl(profileKey, redirect) {
      const r = await call<{ url: string }>('/profiles/generateJWT', {
        method: 'POST',
        body: JSON.stringify({ profileKey, redirect, expiresIn: 30, allowedSocial: PLATFORMS.map((p) => TO_AYRSHARE[p] ?? p) }),
      });
      return r.url;
    },
    async linkedAccounts(profileKey) {
      const r = await call<{ displayNames?: Record<string, unknown>[] }>('/user', { profileKey });
      return (r.displayNames ?? [])
        .map((d): Record<string, unknown> & { platform: string } => ({ ...d, platform: FROM_AYRSHARE[String(d.platform)] ?? String(d.platform) }))
        .filter((d) => (PLATFORMS as readonly string[]).includes(d.platform))
        .map((d) => ({
          platform: d.platform as Platform,
          handle: String(d.username ?? d.displayName ?? d.platform),
          displayName: d.displayName ? String(d.displayName) : null,
          profileUrl: d.profileUrl ? String(d.profileUrl) : null,
          avatarUrl: d.userImage ? String(d.userImage) : null,
        }));
    },
  };
}
