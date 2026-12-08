import type { Database } from '@spinoffly/db';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import type { Storage } from './storage.js';

// The database is never reached in these tests; any access throws so a leak would fail loudly.
const db = new Proxy({}, {
  get() {
    throw new Error('database should not be called');
  },
}) as unknown as Database;

const storage: Storage = {
  startMultipart: async () => 'upload-1',
  presignParts: async (_k, _u, n) => Array.from({ length: n }, (_, i) => `https://storage/part-${i + 1}`),
  completeMultipart: async () => undefined,
  publicUrl: (key) => `https://cdn/${key}`,
};

const WS = '11111111-1111-4111-8111-111111111111';

describe('api', () => {
  it('serves health without auth', async () => {
    const app = createApp({ db, storage, webOrigin: 'http://localhost:3000' });
    const res = await app.request('/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('requires a workspace for /v1 routes', async () => {
    const app = createApp({ db, storage, webOrigin: 'http://localhost:3000' });
    const res = await app.request('/v1/videos');
    expect(res.status).toBe(401);
  });

  it('rejects an invalid upload before touching storage or the database', async () => {
    const app = createApp({ db, storage, webOrigin: 'http://localhost:3000', devWorkspaceId: WS });
    const res = await app.request('/v1/uploads', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '', contentType: 'video/avi', bytes: -1 }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: { path: string }[] };
    expect(body.issues.map((i) => i.path).sort()).toEqual(['bytes', 'contentType', 'title']);
  });

  it('rejects clip edits that are too short or too long', async () => {
    const app = createApp({ db, storage, webOrigin: 'http://localhost:3000', devWorkspaceId: WS });
    const send = (startSeconds: number, endSeconds: number) =>
      app.request('/v1/clips/22222222-2222-4222-8222-222222222222/edit', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ startSeconds, endSeconds, captionStyle: 'bold', hook: null, autoFollow: true }),
      });
    expect((await send(10, 12)).status).toBe(400);
    expect((await send(10, 200)).status).toBe(400);
  });

  it('returns 404 for malformed ids', async () => {
    const app = createApp({ db, storage, webOrigin: 'http://localhost:3000', devWorkspaceId: WS });
    const res = await app.request('/v1/videos/not-a-uuid');
    expect(res.status).toBe(404);
  });

  it('allows the web app to send credentials cross-origin', async () => {
    const app = createApp({ db, storage, webOrigin: 'http://localhost:3000' });
    const res = await app.request('/v1/uploads', {
      method: 'OPTIONS',
      headers: { origin: 'http://localhost:3000', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' },
    });
    expect(res.headers.get('access-control-allow-origin')).toBe('http://localhost:3000');
    expect(res.headers.get('access-control-allow-credentials')).toBe('true');
  });

  it('sets security headers', async () => {
    const app = createApp({ db, storage, webOrigin: 'http://localhost:3000' });
    const res = await app.request('/health');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });
});
