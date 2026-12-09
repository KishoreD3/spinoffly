import type { Database } from '@spinoffly/db';
import { PLANS, costCapPaise, planMarginProblems, spendRefusal, suggestSlots } from '@spinoffly/shared';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { createAyrshare } from './posting.js';
import { createSecrets } from './secrets.js';
import type { Storage } from './storage.js';

const db = new Proxy({}, { get() { throw new Error('database should not be called'); } }) as unknown as Database;
const storage = { publicUrl: (k: string) => `https://cdn/${k}` } as unknown as Storage;
const WS = '11111111-1111-4111-8111-111111111111';
const CLIP = '22222222-2222-4222-8222-222222222222';
const app = createApp({ db, storage, webOrigin: 'http://localhost:3000', devWorkspaceId: WS });
const json = (method: string, body: unknown) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('secrets', () => {
  const secrets = createSecrets(Buffer.alloc(32, 7).toString('base64'));
  it('round-trips and never repeats a ciphertext', () => {
    const a = secrets.encrypt('profile-key-123');
    expect(a.startsWith('v1:')).toBe(true);
    expect(a).not.toBe(secrets.encrypt('profile-key-123'));
    expect(secrets.decrypt(a)).toBe('profile-key-123');
  });
  it('rejects a tampered value', () => {
    const a = secrets.encrypt('x');
    const raw = Buffer.from(a.slice(3), 'base64');
    raw[13]! ^= 1;
    expect(() => secrets.decrypt(`v1:${raw.toString('base64')}`)).toThrow();
  });
  it('needs a 32-byte key', () => {
    expect(() => createSecrets('c2hvcnQ=')).toThrow(/32 bytes/);
  });
});

describe('suggested times', () => {
  // 8 Dec 2026, 23:35 IST
  const now = new Date('2026-12-08T18:05:00Z');
  it('picks the next daily peak in IST, at least 30 minutes away', () => {
    const s = suggestSlots(['instagram', 'linkedin'], [], now);
    expect(s.instagram!.toISOString()).toBe('2026-12-09T14:00:00.000Z'); // 7:30 pm IST on the 9th
    expect(s.linkedin!.toISOString()).toBe('2026-12-09T03:30:00.000Z'); // 9:00 am IST on the 9th
  });
  it('skips days that already have a post on that platform', () => {
    const s = suggestSlots(['instagram'], [{ platform: 'instagram', at: new Date('2026-12-09T14:00:00Z') }], now);
    expect(s.instagram!.toISOString()).toBe('2026-12-10T14:00:00.000Z');
  });
  it('uses today when the peak is still ahead', () => {
    const s = suggestSlots(['youtube'], [], new Date('2026-12-08T06:00:00Z')); // 11:30 am IST
    expect(s.youtube!.toISOString()).toBe('2026-12-08T12:30:00.000Z'); // 6:00 pm IST today
  });
});

describe('publishing routes', () => {
  it('reports posting as not configured without touching the database', async () => {
    const res = await app.request('/v1/social/accounts');
    expect(await res.json()).toEqual({ configured: false, accounts: [] });
  });
  it('refuses to link accounts while automatic posting is off, or without the posting key', async () => {
    expect((await app.request('/v1/social/connect', { method: 'POST' })).status).toBe(403);
    const on = createApp({ db, storage, webOrigin: 'http://localhost:3000', devWorkspaceId: WS, autoPosting: true });
    expect((await on.request('/v1/social/connect', { method: 'POST' })).status).toBe(503);
  });
  it('validates a schedule request before the database', async () => {
    const bad = [
      { clipId: CLIP, language: 'hinglish', items: [] },
      { clipId: CLIP, language: 'hinglish', items: [{ platform: 'myspace', at: 'now' }] },
      { clipId: CLIP, language: 'hinglish', items: [{ platform: 'youtube', at: 'tomorrow' }] },
      { clipId: CLIP, language: 'hinglish', items: [{ platform: 'youtube', at: 'now' }, { platform: 'youtube', at: 'auto' }] },
    ];
    for (const body of bad) expect((await app.request('/v1/posts', json('POST', body))).status).toBe(400);
  });
  it('validates a post update', async () => {
    expect((await app.request(`/v1/posts/${CLIP}`, json('PATCH', {}))).status).toBe(400);
    expect((await app.request(`/v1/posts/${CLIP}`, json('PATCH', { caption: 'x'.repeat(2201) }))).status).toBe(400);
    expect((await app.request('/v1/posts/not-a-uuid', json('PATCH', { at: 'now' }))).status).toBe(404);
  });
  it('allows PATCH and DELETE from the web app', async () => {
    const res = await app.request('/v1/posts/x', { method: 'OPTIONS', headers: { Origin: 'http://localhost:3000', 'Access-Control-Request-Method': 'DELETE' } });
    expect(res.headers.get('access-control-allow-methods')).toContain('DELETE');
  });
});

describe('ayrshare client', () => {
  it('sends the profile key and maps linked accounts', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, headers: init.headers as Record<string, string> });
      return new Response(JSON.stringify({ displayNames: [
        { platform: 'instagram', username: 'arjunbuilds', displayName: 'Arjun', profileUrl: 'https://instagram.com/arjunbuilds' },
        { platform: 'pinterest', username: 'ignored' },
      ] }));
    }) as unknown as typeof fetch;
    const accounts = await createAyrshare('KEY', fake).linkedAccounts('PROFILE');
    expect(calls[0]!.url).toBe('https://api.ayrshare.com/api/user');
    expect(calls[0]!.headers['Profile-Key']).toBe('PROFILE');
    expect(calls[0]!.headers.Authorization).toBe('Bearer KEY');
    expect(accounts).toEqual([{ platform: 'instagram', handle: 'arjunbuilds', displayName: 'Arjun', profileUrl: 'https://instagram.com/arjunbuilds', avatarUrl: null }]);
  });
  it('turns a posting-service error into a readable message', async () => {
    const fake = (async () => new Response(JSON.stringify({ status: 'error', message: 'Profile title already exists' }), { status: 400 })) as unknown as typeof fetch;
    await expect(createAyrshare('KEY', fake).createProfile('x')).rejects.toThrow('Profile title already exists');
  });
});

describe('no loss on any creator', () => {
  it('every paid plan fits its hours inside its spending cap', () => {
    expect(planMarginProblems()).toEqual([]);
  });
  it('we keep at least half of every price after the payment fee', () => {
    for (const [id, plan] of Object.entries(PLANS)) {
      if (!plan.priceInr) continue;
      const price = plan.priceInr * 100;
      const fee = price * 0.0236;
      expect(price - fee - costCapPaise(id as keyof typeof PLANS)).toBeGreaterThanOrEqual(price / 2);
    }
  });
  it('refuses spending past the cap, and without a plan', () => {
    const base = { usedMinutes: 0, limitMinutes: 240, maxVideoMinutes: 120, trialUsed: false, resetsAt: null };
    expect(spendRefusal({ ...base, plan: 'creator', spentPaise: 47_400, capPaise: 47_592 }, 300)).toMatch(/limit/);
    expect(spendRefusal({ ...base, plan: 'creator', spentPaise: 1_000, capPaise: 47_592 }, 300)).toBeNull();
    expect(spendRefusal({ ...base, plan: 'none', spentPaise: 0, capPaise: 0 }, 1)).toMatch(/Choose a plan/);
  });
  it('refuses scheduling while automatic posting is off', async () => {
    const res = await app.request('/v1/posts', json('POST', { clipId: CLIP, language: 'hinglish', items: [{ platform: 'youtube', at: 'now' }] }));
    expect(res.status).toBe(403);
  });
});
