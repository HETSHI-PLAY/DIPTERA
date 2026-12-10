-- 005_soc_iris_workspace.sql
-- Isolate SOC workspace: auto-create DFIR-IRIS SOC cases, approval + email only (no GDocs/Drive/Sheets), clear ASOC-cloned SOC tenants.

UPDATE workspace_profiles
SET case_id_mode = 'auto_iris',
    tenants_json = '[]'::jsonb,
    delivery_defaults_json = '{"createIrisCase":true,"updateIrisSummary":true,"requireApproval":true,"sendEmailPdf":true,"uploadGdoc":false,"uploadRawAlert":false,"appendSheet":false,"notifyTelegram":true}'::jsonb,
    updated_at = NOW()
WHERE workspace = 'soc';

UPDATE workspace_counters
SET tenants = '[]'::jsonb,
    tickets_by_tenant = '{}'::jsonb,
    last_iris_case_id = NULL,
    updated_at = NOW()
WHERE workspace = 'soc';

UPDATE pipeline_configs
SET value_json = value_json || jsonb_build_object(
    'socIrisBaseUrl',
    COALESCE(NULLIF(value_json->>'socIrisBaseUrl', ''), 'https://10.20.100.133')
),
    updated_at = NOW()
WHERE key = 'runtime';
