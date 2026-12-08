import { z } from 'zod';

const Env = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().default(8787),
  DATABASE_URL: z.string().url(),
  WEB_ORIGIN: z.string().default('http://localhost:3000'),
  S3_ENDPOINT: z.string().url(),
  S3_REGION: z.string().default('auto'),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  MEDIA_PUBLIC_BASE_URL: z.string().url(),
  // Posting (Phase 4). Both are needed to link accounts; scheduling works without them.
  AYRSHARE_API_KEY: z.string().optional().transform((v) => v || undefined),
  /** Only for tests against a local stand-in; production uses Ayrshare's own address. */
  AYRSHARE_BASE_URL: z.string().url().optional().or(z.literal('').transform(() => undefined)),
  SECRETS_KEY: z.string().optional().transform((v) => v || undefined),
  DEV_WORKSPACE_ID: z.string().uuid().optional().or(z.literal('').transform(() => undefined)),
});

export type Env = z.infer<typeof Env>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = Env.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n  ');
    throw new Error(`Invalid environment:\n  ${issues}`);
  }
  if (parsed.data.NODE_ENV === 'production' && parsed.data.DEV_WORKSPACE_ID) {
    throw new Error('DEV_WORKSPACE_ID must not be set in production');
  }
  if (parsed.data.AYRSHARE_API_KEY && !parsed.data.SECRETS_KEY) {
    throw new Error('SECRETS_KEY is required when AYRSHARE_API_KEY is set (openssl rand -base64 32)');
  }
  return parsed.data;
}
