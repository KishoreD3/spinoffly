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

  it('creates a workspace on first sign-in, on the free plan', async () => {
    const res = await call('/api/auth/sign-up/email', { method: 'POST', body: JSON.stringify({ email, password: 'correct-horse-battery', name: 'Arjun Builds' }) });
    expect(res.status).toBe(200);
    cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const me = await (await call('/v1/me')).json();
    expect(me.user.email).toBe(email);
    expect(me.workspace.name).toBe('Arjun Builds');
    expect(me.workspace.plan).toBe('free');
    expect(me.workspace.country).toBe('IN');
    expect(me.usage).toMatchObject({ plan: 'free', usedMinutes: 0, limitMinutes: 60, maxVideoMinutes: 60, trialUsed: false });
    // The same session keeps the same workspace.
    expect((await (await call('/v1/me')).json()).workspace.id).toBe(me.workspace.id);
  });

  it('refuses a video longer than the plan allows, before upload', async () => {
    const res = await call('/v1/uploads', { method: 'POST', body: JSON.stringify({ title: 'Ep 12', contentType: 'video/mp4', bytes: 1e8, durationSeconds: 90 * 60 }) });
    expect(res.status).toBe(402);
    expect((await res.json()).error).toMatch(/up to 60 min/);
  });

  it('allows the free video, then refuses a second one', async () => {
    const ok = await call('/v1/uploads', { method: 'POST', body: JSON.stringify({ title: 'Ep 12', contentType: 'video/mp4', bytes: 1e8, durationSeconds: 48 * 60 }) });
    expect(ok.status).toBe(201);
    const { videoId } = await ok.json();
    await db.update(videos).set({ status: 'ready' }).where(sql`${videos.id} = ${videoId}`);
    const me = await (await call('/v1/me')).json();
    expect(me.usage.usedMinutes).toBe(48);
    expect(me.usage.trialUsed).toBe(true);
    const again = await call('/v1/uploads', { method: 'POST', body: JSON.stringify({ title: 'Ep 13', contentType: 'video/mp4', bytes: 1e8, durationSeconds: 5 * 60 }) });
    expect(again.status).toBe(402);
    expect((await again.json()).error).toMatch(/free video is used/);
  });

  it('counts by plan: a Creator workspace has 4 hours a month', async () => {
    const me = await (await call('/v1/me')).json();
    await db.execute(sql`UPDATE workspaces SET plan = 'creator' WHERE id = ${me.workspace.id}`);
    const after = await (await call('/v1/me')).json();
    expect(after.usage).toMatchObject({ plan: 'creator', usedMinutes: 48, limitMinutes: 240, trialUsed: false });
    const tooLong = await call('/v1/uploads', { method: 'POST', body: JSON.stringify({ title: 'Ep 14', contentType: 'video/mp4', bytes: 1e8, durationSeconds: 200 * 60 }) });
    expect((await tooLong.json()).error).toMatch(/up to 120 min/);
  });
});
