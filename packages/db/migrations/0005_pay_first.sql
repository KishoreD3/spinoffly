-- Pay first, never at a loss: no free processing, and a ledger of what each creator costs us.

-- 'free' becomes 'none' (signed up, nothing paid); 'trial' is the paid ₹99 one-video plan.
ALTER TABLE workspaces DROP CONSTRAINT IF EXISTS workspaces_plan_check;
UPDATE workspaces SET plan = 'none' WHERE plan = 'free';
ALTER TABLE workspaces ALTER COLUMN plan SET DEFAULT 'none';
ALTER TABLE workspaces ADD CONSTRAINT workspaces_plan_check CHECK (plan IN ('none', 'trial', 'creator', 'pro', 'agency'));
-- When the current plan started: one-time plans count usage from here.
ALTER TABLE workspaces ADD COLUMN plan_started_at timestamptz NOT NULL DEFAULT now();

-- Every paid step the worker runs, with what it cost (paise). Summed per period against the plan's cap.
CREATE TABLE usage_costs (
  id bigserial PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  video_id uuid REFERENCES videos(id) ON DELETE SET NULL,
  clip_id uuid REFERENCES clips(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('stt', 'ai', 'render')),
  paise integer NOT NULL CHECK (paise >= 0),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX usage_costs_period_idx ON usage_costs(workspace_id, created_at);
