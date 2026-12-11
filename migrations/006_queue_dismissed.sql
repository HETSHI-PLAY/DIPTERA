-- 006_queue_dismissed.sql
-- Non-destructive queue dismissal flag so finished/repeating/partial-failed runs
-- can be cleared from Antrean Server without deleting history, logs, or IRIS cases.

ALTER TABLE pipeline_runs
    ADD COLUMN IF NOT EXISTS queue_dismissed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_pipeline_runs_queue_visible
    ON pipeline_runs (workspace, created_at DESC)
    WHERE queue_dismissed_at IS NULL;
