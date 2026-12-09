-- Fase 3: Approval deadline scheduling & AI revision counter

ALTER TABLE approvals ADD COLUMN IF NOT EXISTS deadline_at TIMESTAMPTZ;
ALTER TABLE approvals ADD COLUMN IF NOT EXISTS expired_at TIMESTAMPTZ;
ALTER TABLE approvals ADD COLUMN IF NOT EXISTS revision_count INT NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_approvals_pending_deadline
  ON approvals (status, deadline_at)
  WHERE status = 'pending';
