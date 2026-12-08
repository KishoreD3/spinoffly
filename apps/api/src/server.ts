import { serve } from '@hono/node-server';
import { createDb } from '@spinoffly/db';
import { createApp } from './app.js';
import { loadEnv } from './env.js';
import { createAyrshare } from './posting.js';
import { createSecrets } from './secrets.js';
import { createStorage } from './storage.js';

const env = loadEnv();
const { db, client } = createDb(env.DATABASE_URL);
const app = createApp({
  db,
  storage: createStorage(env),
  webOrigin: env.WEB_ORIGIN,
  devWorkspaceId: env.DEV_WORKSPACE_ID,
  posting:
    env.AYRSHARE_API_KEY && env.SECRETS_KEY
      ? { service: createAyrshare(env.AYRSHARE_API_KEY, fetch, env.AYRSHARE_BASE_URL), secrets: createSecrets(env.SECRETS_KEY) }
      : null,
});
if (!env.AYRSHARE_API_KEY) {
  console.log(JSON.stringify({ level: 'warn', message: 'AYRSHARE_API_KEY not set: posts can be scheduled but accounts cannot be linked' }));
}

const server = serve({ fetch: app.fetch, port: env.API_PORT }, (info) => {
  console.log(JSON.stringify({ level: 'info', message: `api listening on :${info.port}` }));
});

// Drain in-flight requests on deploy, then close the database pool.
const shutdown = () => {
  server.close(async () => {
    await client.end({ timeout: 5 });
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
