-- More platforms (X, Facebook Reels), Google sign-in (Better Auth), plans and usage.

ALTER TYPE platform ADD VALUE IF NOT EXISTS 'x';
ALTER TYPE platform ADD VALUE IF NOT EXISTS 'facebook';

-- Better Auth's tables (column names mapped to snake_case in apps/api/src/auth.ts).
CREATE TABLE auth_user (
  id text PRIMARY KEY,
  name text NOT NULL,
  email text NOT NULL UNIQUE,
  email_verified boolean NOT NULL DEFAULT false,
  image text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE auth_session (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  token text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  ip_address text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auth_session_user_idx ON auth_session(user_id);
CREATE TABLE auth_account (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  account_id text NOT NULL,
  provider_id text NOT NULL,
  access_token text,
  refresh_token text,
  access_token_expires_at timestamptz,
  refresh_token_expires_at timestamptz,
  scope text,
  id_token text,
  password text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auth_account_user_idx ON auth_account(user_id);
CREATE TABLE auth_verification (
  id text PRIMARY KEY,
  identifier text NOT NULL,
  value text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auth_verification_identifier_idx ON auth_verification(identifier);

-- Our users link to a signed-in identity.
ALTER TABLE users ADD COLUMN auth_user_id text UNIQUE REFERENCES auth_user(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN image text;

-- Plan and country per workspace. Until billing exists, plans are set by hand.
ALTER TABLE workspaces ADD COLUMN plan text NOT NULL DEFAULT 'free'
  CHECK (plan IN ('free', 'creator', 'pro', 'agency'));
ALTER TABLE workspaces ADD COLUMN country text NOT NULL DEFAULT 'IN';

-- Usage is counted from videos uploaded this month.
CREATE INDEX videos_usage_idx ON videos(workspace_id, created_at);
