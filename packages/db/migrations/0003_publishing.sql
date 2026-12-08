-- Phase 4: publishing through a posting service (Ayrshare).

-- Each workspace gets its own profile at the posting service. The profile key is encrypted
-- by the API (AES-256-GCM, SECRETS_KEY) before it is stored.
ALTER TABLE workspaces ADD COLUMN posting_profile_key_enc text;
ALTER TABLE workspaces ADD COLUMN posting_profile_ref text;

-- Accounts the creator linked at the posting service, refreshed whenever the app asks for them.
ALTER TABLE social_accounts ADD COLUMN display_name text;
ALTER TABLE social_accounts ADD COLUMN profile_url text;
ALTER TABLE social_accounts ADD COLUMN avatar_url text;

-- A post is one clip on one platform at one time. The caption and title are copied when it is
-- scheduled, so editing them for this post never changes the clip's other versions.
ALTER TABLE posts ADD COLUMN workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE;
ALTER TABLE posts ADD COLUMN clip_id uuid NOT NULL REFERENCES clips(id) ON DELETE CASCADE;
ALTER TABLE posts ADD COLUMN platform platform NOT NULL;
ALTER TABLE posts ADD COLUMN language text NOT NULL;
ALTER TABLE posts ADD COLUMN title text NOT NULL;
ALTER TABLE posts ADD COLUMN caption text NOT NULL;
ALTER TABLE posts ADD COLUMN post_url text;
CREATE INDEX posts_calendar_idx ON posts(workspace_id, scheduled_at);
CREATE INDEX posts_clip_idx ON posts(clip_id);
