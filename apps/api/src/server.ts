import { serve } from '@hono/node-server';
import { createDb } from '@spinoffly/db';
import { createApp } from './app.js';
import { createAuth } from './auth.js';
import { loadEnv } from './env.js';
import { createAyrshare } from './posting.js';
import { createSecrets } from './secrets.js';
import { createStorage } from './storage.js';
import { planMarginProblems } from '@spinoffly/shared';

const env = loadEnv();
// Never run with prices that could lose money on a creator.
const problems = planMarginProblems();
if (problems.length > 0) throw new Error(`Plans could lose money:\n  ${problems.join('\n  ')}`);
const { db, client } = createDb(env.DATABASE_URL);
const google = env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET ? { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } : undefined;
const auth = env.BETTER_AUTH_SECRET
  ? createAuth({
      databaseUrl: env.DATABASE_URL,
      secret: env.BETTER_AUTH_SECRET,
      baseURL: env.API_PUBLIC_URL,
      webOrigin: env.WEB_ORIGIN,
      google,
      cookieDomain: env.AUTH_COOKIE_DOMAIN,
      testPasswords: env.AUTH_TEST_PASSWORDS === '1',
      production: env.NODE_ENV === 'production',
    })
  : null;
if (!auth) console.log(JSON.stringify({ level: 'warn', message: 'BETTER_AUTH_SECRET not set: sign-in is off' }));
const app = createApp({
  auth,
  googleSignIn: !!google,
  autoPosting: env.AUTO_POSTING === 'on',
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
