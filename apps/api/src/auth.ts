import { users, workspaces, type Database } from '@spinoffly/db';
import { betterAuth } from 'better-auth';
import { asc, eq, sql } from 'drizzle-orm';
import type { MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { Pool } from 'pg';

export type AuthVars = { workspaceId: string; authUser: SignedInUser | null };

export interface SignedInUser {
  id: string;
  email: string;
  name: string;
  image?: string | null;
}

export interface AuthConfig {
  databaseUrl: string;
  secret: string;
  /** Public address of this API, e.g. https://api.spinoffly.app. Google redirects to {baseURL}/api/auth/callback/google. */
  baseURL: string;
  webOrigin: string;
  google?: { clientId: string; clientSecret: string };
  /** Share the session cookie across subdomains (app. and api.), e.g. "spinoffly.app". */
  cookieDomain?: string;
  /** Email + password sign-in, for automated tests only. Never in production. */
  testPasswords?: boolean;
  production: boolean;
}

/**
 * Better Auth, running inside this API with its tables in our Postgres (no extra service, no
 * per-user fee). Its own small pool keeps it independent of Drizzle's version.
 */
export function createAuth(cfg: AuthConfig) {
  const pool = new Pool({ connectionString: cfg.databaseUrl, max: 4 });
  const at = { createdAt: 'created_at', updatedAt: 'updated_at' };
  return betterAuth({
    database: pool,
    secret: cfg.secret,
    baseURL: cfg.baseURL,
    basePath: '/api/auth',
    trustedOrigins: [cfg.webOrigin],
    user: { modelName: 'auth_user', fields: { emailVerified: 'email_verified', ...at } },
    session: {
      modelName: 'auth_session',
      fields: { userId: 'user_id', expiresAt: 'expires_at', ipAddress: 'ip_address', userAgent: 'user_agent', ...at },
      expiresIn: 60 * 60 * 24 * 30,
      updateAge: 60 * 60 * 24,
      // Signed session data in a cookie for 5 minutes: most requests skip the session lookup.
      cookieCache: { enabled: true, maxAge: 5 * 60 },
    },
    account: {
      modelName: 'auth_account',
      fields: {
        userId: 'user_id',
        accountId: 'account_id',
        providerId: 'provider_id',
        accessToken: 'access_token',
        refreshToken: 'refresh_token',
        accessTokenExpiresAt: 'access_token_expires_at',
        refreshTokenExpiresAt: 'refresh_token_expires_at',
        idToken: 'id_token',
        ...at,
      },
    },
    verification: { modelName: 'auth_verification', fields: { expiresAt: 'expires_at', ...at } },
    socialProviders: cfg.google
      ? { google: { clientId: cfg.google.clientId, clientSecret: cfg.google.clientSecret, prompt: 'select_account' } }
      : {},
    emailAndPassword: { enabled: !!cfg.testPasswords && !cfg.production },
    advanced: {
      useSecureCookies: cfg.production,
      ...(cfg.cookieDomain ? { crossSubDomainCookies: { enabled: true, domain: cfg.cookieDomain } } : {}),
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;

/** Signed-in identity → workspace id. Workspaces never change owner, so this cache needs no expiry. */
const workspaceCache = new Map<string, string>();

/**
 * The signed-in user's workspace, created on first sign-in. An advisory lock keeps two first
 * requests from creating two workspaces.
 */
export async function workspaceForUser(db: Database, user: SignedInUser): Promise<string> {
  const cached = workspaceCache.get(user.id);
  if (cached) return cached;

  const find = async (tx: Database) => {
    const [row] = await tx
      .select({ id: workspaces.id })
      .from(users)
      .innerJoin(workspaces, eq(workspaces.ownerId, users.id))
      .where(eq(users.authUserId, user.id))
      .orderBy(asc(workspaces.createdAt))
      .limit(1);
    return row?.id;
  };

  let id = await find(db);
  if (!id) {
    id = await db.transaction(async (tx) => {
      const t = tx as unknown as Database;
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${user.id}))`);
      const existing = await find(t);
      if (existing) return existing;
      // A users row may already exist for this email (seeded or from before sign-in): link it.
      const [u] = await tx
        .insert(users)
        .values({ email: user.email.toLowerCase(), name: user.name, image: user.image ?? null, authUserId: user.id })
        .onConflictDoUpdate({ target: users.email, set: { authUserId: user.id, name: user.name, image: user.image ?? null } })
        .returning({ id: users.id });
      const [own] = await tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.ownerId, u!.id)).limit(1);
      if (own) return own.id;
      const [ws] = await tx
        .insert(workspaces)
        .values({ ownerId: u!.id, name: user.name || user.email.split('@')[0]! })
        .returning({ id: workspaces.id });
      return ws!.id;
    });
  }
  workspaceCache.set(user.id, id);
  return id;
}

/**
 * Resolves the caller's workspace from their session. In local development, DEV_WORKSPACE_ID
 * stands in when nobody is signed in (it is refused in production by loadEnv).
 */
export function requireWorkspace(opts: { db: Database; auth?: Auth | null; devWorkspaceId?: string }): MiddlewareHandler<{ Variables: AuthVars }> {
  return async (c, next) => {
    if (opts.auth) {
      const session = await opts.auth.api.getSession({ headers: c.req.raw.headers });
      if (session) {
        c.set('authUser', session.user);
        c.set('workspaceId', await workspaceForUser(opts.db, session.user));
        return next();
      }
    }
    if (opts.devWorkspaceId) {
      c.set('authUser', null);
      c.set('workspaceId', opts.devWorkspaceId);
      return next();
    }
    throw new HTTPException(401, { message: 'Sign in required' });
  };
}
