-- Spinoffly initial schema. Source of truth for both the TypeScript (Drizzle) and Python services.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TYPE platform AS ENUM ('youtube', 'instagram', 'tiktok', 'linkedin');
CREATE TYPE video_status AS ENUM ('uploading', 'uploaded', 'processing', 'ready', 'failed');
CREATE TYPE clip_status AS ENUM ('suggested', 'approved', 'skipped');
CREATE TYPE post_status AS ENUM ('draft', 'scheduled', 'publishing', 'posted', 'failed');
CREATE TYPE job_status AS ENUM ('queued', 'running', 'succeeded', 'failed');
CREATE TYPE feedback_kind AS ENUM ('approve', 'skip', 'restore', 'trim', 'caption_edit');
CREATE TYPE plan_tier AS ENUM ('creator', 'pro', 'agency');
CREATE TYPE subscription_status AS ENUM ('trialing', 'active', 'past_due', 'cancelled');

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  name text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  default_language text NOT NULL DEFAULT 'hinglish',
  voice_samples jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX workspaces_owner_idx ON workspaces(owner_id);

CREATE TABLE social_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  platform platform NOT NULL,
  handle text NOT NULL,
  external_id text,
  -- Tokens are encrypted by the API before storage; never stored in plain text.
  encrypted_tokens text,
  token_expires_at timestamptz,
  connected_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, platform, handle)
);

CREATE TABLE videos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title text NOT NULL,
  status video_status NOT NULL DEFAULT 'uploading',
  source_key text NOT NULL,
  source_bytes bigint,
  content_type text,
  duration_seconds numeric(10, 3),
  width integer,
  height integer,
  audio_key text,
  preview_key text,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX videos_workspace_idx ON videos(workspace_id, created_at DESC);

CREATE TABLE transcripts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  video_id uuid NOT NULL UNIQUE REFERENCES videos(id) ON DELETE CASCADE,
  language text NOT NULL,
  words_key text NOT NULL,
  segments jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE clips (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  video_id uuid NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  title text NOT NULL,
  start_seconds numeric(10, 3) NOT NULL,
  end_seconds numeric(10, 3) NOT NULL,
  score smallint NOT NULL CHECK (score BETWEEN 0 AND 100),
  reasons text[] NOT NULL DEFAULT '{}',
  status clip_status NOT NULL DEFAULT 'suggested',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_seconds > start_seconds)
);
CREATE INDEX clips_video_score_idx ON clips(video_id, score DESC);

CREATE TABLE clip_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clip_id uuid NOT NULL REFERENCES clips(id) ON DELETE CASCADE,
  platform platform NOT NULL,
  language text NOT NULL,
  hook text NOT NULL,
  caption text NOT NULL,
  caption_style text NOT NULL DEFAULT 'bold',
  render_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clip_id, platform, language)
);

CREATE TABLE posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clip_version_id uuid NOT NULL REFERENCES clip_versions(id) ON DELETE CASCADE,
  social_account_id uuid REFERENCES social_accounts(id) ON DELETE SET NULL,
  status post_status NOT NULL DEFAULT 'draft',
  scheduled_at timestamptz,
  posted_at timestamptz,
  external_post_id text,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX posts_due_idx ON posts(status, scheduled_at);
CREATE INDEX posts_version_idx ON posts(clip_version_id);

CREATE TABLE post_metrics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id uuid NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  captured_at timestamptz NOT NULL DEFAULT now(),
  hours_since_post integer NOT NULL,
  views bigint,
  likes bigint,
  comments bigint,
  shares bigint,
  saves bigint,
  avg_view_percent numeric(5, 2),
  skip_rate numeric(5, 2)
);
CREATE INDEX post_metrics_post_idx ON post_metrics(post_id, hours_since_post);

CREATE TABLE feedback_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  clip_id uuid NOT NULL REFERENCES clips(id) ON DELETE CASCADE,
  kind feedback_kind NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX feedback_workspace_idx ON feedback_events(workspace_id, created_at DESC);
CREATE INDEX feedback_clip_idx ON feedback_events(clip_id);

CREATE TABLE jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status job_status NOT NULL DEFAULT 'queued',
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 3,
  run_after timestamptz NOT NULL DEFAULT now(),
  locked_by text,
  locked_at timestamptz,
  last_error text,
  video_id uuid REFERENCES videos(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX jobs_ready_idx ON jobs(status, run_after) WHERE status = 'queued';
CREATE INDEX jobs_video_idx ON jobs(video_id);

CREATE TABLE subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL UNIQUE REFERENCES workspaces(id) ON DELETE CASCADE,
  plan plan_tier NOT NULL DEFAULT 'creator',
  status subscription_status NOT NULL DEFAULT 'trialing',
  razorpay_customer_id text,
  razorpay_subscription_id text,
  renews_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Wake idle workers immediately when a job is queued (no polling delay).
CREATE FUNCTION notify_job_queued() RETURNS trigger AS $$
BEGIN
  PERFORM pg_notify('jobs_queued', NEW.kind);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER jobs_notify AFTER INSERT ON jobs
  FOR EACH ROW WHEN (NEW.status = 'queued') EXECUTE FUNCTION notify_job_queued();
