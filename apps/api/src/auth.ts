import type { MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';

export type AuthVars = { workspaceId: string };

/**
 * Resolves the caller's workspace.
 *
 * Phase 1: development uses DEV_WORKSPACE_ID so the app can be exercised end to end.
 * Phase 5 replaces this with Better Auth sessions (Google sign-in) stored in Postgres;
 * every route below already depends only on `c.get('workspaceId')`, so nothing else changes.
 */
export function requireWorkspace(devWorkspaceId: string | undefined): MiddlewareHandler<{ Variables: AuthVars }> {
  return async (c, next) => {
    if (devWorkspaceId) {
      c.set('workspaceId', devWorkspaceId);
      return next();
    }
    throw new HTTPException(401, { message: 'Sign in required' });
  };
}
