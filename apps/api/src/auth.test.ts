import { createDb, videos } from '@spinoffly/db';
import { sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { createAuth } from './auth.js';
import type { Storage } from './storage.js';

/** Runs against a real Postgres with migrations applied (CI and local). */
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('sign-in, workspaces and usage limits', () => {
  const { db, client } = createDb(url!);
  const auth = createAuth({ databaseUrl: url!, secret: 'test-secret-test-secret-test-secret-32', baseURL: 'http://localhost:8787', webOrigin: 'http://localhost:3000', testPasswords: true, production: false });
  const storage = {
    publicUrl: (k: string) => `https://cdn/${k}`,
    startMultipart: async () => 'upload-1',
    presignParts: async (_k: string, _u: string, n: number) => Array.from({ length: n }, (_, i) => `https://s3/part${i + 1}`),
  } as unknown as Storage;
  const app = createApp({ db, storage, webOrigin: 'http://localhost:3000', auth });
  const email = `creator-${Date.now()}@test.dev`;
  let cookie = '';

  const call = (path: string, init: RequestInit = {}) =>
    app.request(path, { ...init, headers: { origin: 'http://localhost:3000', 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...(init.headers ?? {}) } });

  afterAll(async () => {
    await db.execute(sql`DELETE FROM users WHERE email = ${email}`);
    await db.execute(sql`DELETE FROM auth_user WHERE email = ${email}`);
    await client.end();
  });

  it('refuses the API without a session', async () => {
    expect((await call('/v1/videos')).status).toBe(401);
  });

  it('creates a workspace on first sign-in, with no plan until the creator pays', async () => {
    const res = await call('/api/auth/sign-up/email', { method: 'POST', body: JSON.stringify({ email, password: 'correct-horse-battery', name: 'Arjun Builds' }) });
    expect(res.status).toBe(200);
    cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const me = await (await call('/v1/me')).json();
    expect(me.user.email).toBe(email);
    expect(me.workspace).toMatchObject({ name: 'Arjun Builds', plan: 'none', country: 'IN' });
    expect(me.usage).toMatchObject({ plan: 'none', capPaise: 0, spentPaise: 0 });
    expect(me.features).toEqual({ autoPosting: false });
    expect((await (await call('/v1/me')).json()).workspace.id).toBe(me.workspace.id);
  });

  const upload = (minutes: number) =>
    call('/v1/uploads', { method: 'POST', body: JSON.stringify({ title: 'Ep', contentType: 'video/mp4', bytes: 1e8, durationSeconds: minutes * 60, language: 'tanglish' }) });

  it('processes nothing before the creator pays', async () => {
    const res = await upload(5);
    expect(res.status).toBe(402);
    expect((await res.json()).error).toMatch(/Try it is ₹99/);
  });

  it('Try it: one video up to 30 minutes, then stops', async () => {
    const me = await (await call('/v1/me')).json();
    await db.execute(sql`UPDATE workspaces SET plan = 'trial', plan_started_at = now() WHERE id = ${me.workspace.id}`);
    expect((await (await upload(45)).json()).error).toMatch(/up to 30 min/);
    const ok = await upload(25);
    expect(ok.status).toBe(201);
    const { videoId } = await ok.json();
    const [v] = await db.select().from(videos).where(sql`${videos.id} = ${videoId}`);
    expect(v!.language).toBe('tanglish');
    await db.update(videos).set({ status: 'ready' }).where(sql`${videos.id} = ${videoId}`);
    const after = await (await call('/v1/me')).json();
    expect(after.usage).toMatchObject({ plan: 'trial', usedMinutes: 25, trialUsed: true, capPaise: 4716, resetsAt: null });
    expect((await (await upload(2)).json()).error).toMatch(/trial video is used/);
  });

  it('Creator: hours per month, and a spending cap that keeps half of the price', async () => {
    const me = await (await call('/v1/me')).json();
    await db.execute(sql`UPDATE workspaces SET plan = 'creator' WHERE id = ${me.workspace.id}`);
    const after = await (await call('/v1/me')).json();
    expect(after.usage).toMatchObject({ plan: 'creator', usedMinutes: 25, limitMinutes: 240, capPaise: 47_592 });
    expect((await (await upload(200)).json()).error).toMatch(/up to 120 min/);
    expect((await upload(60)).status).toBe(201);
    // If real costs ever run past the cap, nothing more is spent this month.
    await db.execute(sql`INSERT INTO usage_costs (workspace_id, kind, paise) VALUES (${me.workspace.id}, 'ai', 47000)`);
    const capped = await upload(10);
    expect(capped.status).toBe(402);
    expect((await capped.json()).error).toMatch(/limit for your plan/);
  });

  it('saves the default language and voice samples', async () => {
    const res = await call('/v1/workspace', { method: 'PATCH', body: JSON.stringify({ defaultLanguage: 'tamil', voiceSamples: ['Rate card leak pannren 👀'] }) });
    expect(res.status).toBe(204);
    expect((await (await call('/v1/me')).json()).workspace.defaultLanguage).toBe('tamil');
  });

  it('shows real dashboard numbers', async () => {
    const d = await (await call('/v1/dashboard')).json();
    expect(d.videosThisMonth).toBeGreaterThanOrEqual(1);
    expect(d.recentVideos.length).toBeGreaterThanOrEqual(1);
  });
});
