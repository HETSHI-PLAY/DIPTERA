-- Add pipeline execution payload, generated Markdown, and context columns to pipeline_runs
ALTER TABLE pipeline_runs ADD COLUMN IF NOT EXISTS raw_alert TEXT;
ALTER TABLE pipeline_runs ADD COLUMN IF NOT EXISTS report_markdown TEXT;
ALTER TABLE pipeline_runs ADD COLUMN IF NOT EXISTS classification TEXT;
ALTER TABLE pipeline_runs ADD COLUMN IF NOT EXISTS severity TEXT;
ALTER TABLE pipeline_runs ADD COLUMN IF NOT EXISTS case_name TEXT;
ALTER TABLE pipeline_runs ADD COLUMN IF NOT EXISTS parsed_context_json JSONB;
