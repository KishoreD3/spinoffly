import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema.js';

export * from './schema.js';
export { schema };

export type Database = ReturnType<typeof createDb>['db'];

/**
 * One pooled connection set per process. `prepare: false` keeps it compatible with
 * transaction-mode poolers (Neon / PgBouncer), which is what production uses.
 */
export function createDb(url: string, options: { max?: number } = {}) {
  const client = postgres(url, {
    max: options.max ?? 10,
    prepare: false,
    idle_timeout: 20,
    connect_timeout: 10,
  });
  return { db: drizzle(client, { schema }), client };
}
