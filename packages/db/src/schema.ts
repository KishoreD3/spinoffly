// Drizzle mirror of migrations/0000_init.sql. Keep both in sync; the SQL file is the source of truth.
import {
  bigint,
  bigserial,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

export const platform = pgEnum('platform', ['youtube', 'instagram', 'tiktok', 'linkedin', 'x', 'facebook']);
export const videoStatus = pgEnum('video_status', ['uploading', 'uploaded', 'processing', 'ready', 'failed']);
export const clipStatus = pgEnum('clip_status', ['suggested', 'approved', 'skipped']);
export const postStatus = pgEnum('post_status', ['draft', 'scheduled', 'publishing', 'posted', 'failed']);
export const jobStatus = pgEnum('job_status', ['queued', 'running', 'succeeded', 'failed']);
export const feedbackKind = pgEnum('feedback_kind', ['approve', 'skip', 'restore', 'trim', 'caption_edit']);
export const planTier = pgEnum('plan_tier', ['creator', 'pro', 'agency']);
export const subscriptionStatus = pgEnum('subscription_status', ['trialing', 'active', 'past_due', 'cancelled']);
export const renderStatus = pgEnum('render_status', ['none', 'queued', 'rendering', 'ready', 'failed']);

/** What a creator changed in the editor. Absent fields mean "use the default". */
export interface ClipEdit {
  captionStyle?: 'bold' | 'minimal' | 'boxed';
  /** null = the creator removed the hook title */
  hook?: string | null;
  autoFollow?: boolean;
}

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  name: text('name'),
  image: text('image'),
  /** The Better Auth identity (auth_user.id) this user signs in as. */
  authUserId: text('auth_user_id').unique(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const workspaces = pgTable('workspaces', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: uuid('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  defaultLanguage: text('default_language').notNull().default('hinglish'),
  voiceSamples: jsonb('voice_samples').$type<string[]>().notNull().default([]),
  plan: text('plan').$type<'none' | 'trial' | 'creator' | 'pro' | 'agency'>().notNull().default('none'),
  planStartedAt: ts('plan_started_at').notNull().defaultNow(),
  country: text('country').notNull().default('IN'),
  /** Posting-service profile key, AES-256-GCM encrypted by the API. */
  postingProfileKeyEnc: text('posting_profile_key_enc'),
  postingProfileRef: text('posting_profile_ref'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const socialAccounts = pgTable('social_accounts', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  platform: platform('platform').notNull(),
  handle: text('handle').notNull(),
  externalId: text('external_id'),
  encryptedTokens: text('encrypted_tokens'),
  tokenExpiresAt: ts('token_expires_at'),
  displayName: text('display_name'),
  profileUrl: text('profile_url'),
  avatarUrl: text('avatar_url'),
  connectedAt: ts('connected_at').notNull().defaultNow(),
});

export const videos = pgTable('videos', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  status: videoStatus('status').notNull().default('uploading'),
  sourceKey: text('source_key').notNull(),
  sourceBytes: bigint('source_bytes', { mode: 'number' }),
  contentType: text('content_type'),
  durationSeconds: numeric('duration_seconds', { precision: 10, scale: 3 }),
  width: integer('width'),
  height: integer('height'),
  audioKey: text('audio_key'),
  previewKey: text('preview_key'),
  language: text('language'),
  error: text('error'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const transcripts = pgTable('transcripts', {
  id: uuid('id').primaryKey().defaultRandom(),
  videoId: uuid('video_id').notNull().unique().references(() => videos.id, { onDelete: 'cascade' }),
  language: text('language').notNull(),
  wordsKey: text('words_key').notNull(),
  segments: jsonb('segments').notNull().default([]),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const clips = pgTable('clips', {
  id: uuid('id').primaryKey().defaultRandom(),
  videoId: uuid('video_id').notNull().references(() => videos.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  startSeconds: numeric('start_seconds', { precision: 10, scale: 3 }).notNull(),
  endSeconds: numeric('end_seconds', { precision: 10, scale: 3 }).notNull(),
  score: smallint('score').notNull(),
  reasons: text('reasons').array().notNull().default([]),
  format: text('format'),
  topic: text('topic'),
  thumbnailKey: text('thumbnail_key'),
  cropPosition: numeric('crop_position', { precision: 4, scale: 3 }),
  edit: jsonb('edit').$type<ClipEdit>().notNull().default({}),
  renderStatus: renderStatus('render_status').notNull().default('none'),
  renderKey: text('render_key'),
  renderedAt: ts('rendered_at'),
  status: clipStatus('status').notNull().default('suggested'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const clipVersions = pgTable('clip_versions', {
  id: uuid('id').primaryKey().defaultRandom(),
  clipId: uuid('clip_id').notNull().references(() => clips.id, { onDelete: 'cascade' }),
  platform: platform('platform').notNull(),
  language: text('language').notNull(),
  hook: text('hook').notNull(),
  caption: text('caption').notNull(),
  captionStyle: text('caption_style').notNull().default('bold'),
  renderKey: text('render_key'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const posts = pgTable('posts', {
  id: uuid('id').primaryKey().defaultRandom(),
  clipVersionId: uuid('clip_version_id').notNull().references(() => clipVersions.id, { onDelete: 'cascade' }),
  socialAccountId: uuid('social_account_id').references(() => socialAccounts.id, { onDelete: 'set null' }),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  clipId: uuid('clip_id').notNull().references(() => clips.id, { onDelete: 'cascade' }),
  platform: platform('platform').notNull(),
  language: text('language').notNull(),
  title: text('title').notNull(),
  caption: text('caption').notNull(),
  postUrl: text('post_url'),
  status: postStatus('status').notNull().default('draft'),
  scheduledAt: ts('scheduled_at'),
  postedAt: ts('posted_at'),
  externalPostId: text('external_post_id'),
  error: text('error'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const postMetrics = pgTable('post_metrics', {
  id: uuid('id').primaryKey().defaultRandom(),
  postId: uuid('post_id').notNull().references(() => posts.id, { onDelete: 'cascade' }),
  capturedAt: ts('captured_at').notNull().defaultNow(),
  hoursSincePost: integer('hours_since_post').notNull(),
  views: bigint('views', { mode: 'number' }),
  likes: bigint('likes', { mode: 'number' }),
  comments: bigint('comments', { mode: 'number' }),
  shares: bigint('shares', { mode: 'number' }),
  saves: bigint('saves', { mode: 'number' }),
  avgViewPercent: numeric('avg_view_percent', { precision: 5, scale: 2 }),
  skipRate: numeric('skip_rate', { precision: 5, scale: 2 }),
});

export const feedbackEvents = pgTable('feedback_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  clipId: uuid('clip_id').notNull().references(() => clips.id, { onDelete: 'cascade' }),
  kind: feedbackKind('kind').notNull(),
  detail: jsonb('detail').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const jobs = pgTable('jobs', {
  id: uuid('id').primaryKey().defaultRandom(),
  kind: text('kind').notNull(),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
  status: jobStatus('status').notNull().default('queued'),
  attempts: integer('attempts').notNull().default(0),
  maxAttempts: integer('max_attempts').notNull().default(3),
  runAfter: ts('run_after').notNull().defaultNow(),
  lockedBy: text('locked_by'),
  lockedAt: ts('locked_at'),
  lastError: text('last_error'),
  videoId: uuid('video_id').references(() => videos.id, { onDelete: 'cascade' }),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const subscriptions = pgTable('subscriptions', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull().unique().references(() => workspaces.id, { onDelete: 'cascade' }),
  plan: planTier('plan').notNull().default('creator'),
  status: subscriptionStatus('status').notNull().default('trialing'),
  razorpayCustomerId: text('razorpay_customer_id'),
  razorpaySubscriptionId: text('razorpay_subscription_id'),
  renewsAt: ts('renews_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

/** What each paid step cost us, in paise. */
export const usageCosts = pgTable(
  'usage_costs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    videoId: uuid('video_id').references(() => videos.id, { onDelete: 'set null' }),
    clipId: uuid('clip_id').references(() => clips.id, { onDelete: 'set null' }),
    kind: text('kind').$type<'stt' | 'ai' | 'render'>().notNull(),
    paise: integer('paise').notNull(),
    detail: jsonb('detail').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
);
