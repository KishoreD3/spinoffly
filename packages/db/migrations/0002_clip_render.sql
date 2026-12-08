-- Phase 3: creator edits and the final rendered file for each clip.
CREATE TYPE render_status AS ENUM ('none', 'queued', 'rendering', 'ready', 'failed');

ALTER TABLE clips ADD COLUMN edit jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE clips ADD COLUMN render_status render_status NOT NULL DEFAULT 'none';
ALTER TABLE clips ADD COLUMN render_key text;
ALTER TABLE clips ADD COLUMN rendered_at timestamptz;

-- Where the speaker sits, as the crop's position across the frame (0 = left edge, 1 = right edge).
-- Thumbnails and the editor preview use it so they frame the speaker like the final render does.
ALTER TABLE clips ADD COLUMN crop_position numeric(4, 3);
