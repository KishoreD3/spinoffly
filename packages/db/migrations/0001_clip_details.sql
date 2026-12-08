-- Phase 2: details the ranker and clip picker need.
ALTER TABLE videos ADD COLUMN language text;
ALTER TABLE clips ADD COLUMN format text;
ALTER TABLE clips ADD COLUMN topic text;
ALTER TABLE clips ADD COLUMN thumbnail_key text;

-- Ranking profile lookups: a workspace's feedback joined to clip formats.
CREATE INDEX clips_status_idx ON clips(video_id, status);
