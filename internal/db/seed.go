package db

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/HETSHI-PLAY/diptera/internal/config"
	"github.com/jackc/pgx/v5/pgxpool"
)

type tenantSeed struct {
	Key            string `json:"key"`
	Label          string `json:"label"`
	IrisCustomerID int    `json:"irisCustomerId"`
	GdocFolderID   string `json:"gdocFolderId"`
	RawFolderID    string `json:"rawFolderId"`
}

var defaultTenants = []tenantSeed{
	{Key: "wicida", Label: "Wicida", IrisCustomerID: 6, GdocFolderID: "1ZmtDzLlfLO-B9sKoofBsynCiPYX0TYk9", RawFolderID: "1pTE3ltkZescxA2CxY5YyzLzxAqB14b00"},
	{Key: "instikibali", Label: "InstikiBali", IrisCustomerID: 7, GdocFolderID: "1IvD3luau9YUUBR6Uz6P9dYXLKifINf6E", RawFolderID: "15iCgYl-i9J0H2C7j0mBQmlNOtJ271rwR"},
	{Key: "petra", Label: "Petra", IrisCustomerID: 4, GdocFolderID: "12mxvhHej47CKfbLCgSd_SMP_JkAJUwls", RawFolderID: "1_pWUbIDLMIEUp8ehYweCdbZ5X1hZPtF7"},
	{Key: "praditauniversity", Label: "Pradita", IrisCustomerID: 2, GdocFolderID: "1zXbroA-IoeY9QsEzGXffQ_Iu5cORN4K5", RawFolderID: "1Cp5bIaThmBdVMhmfuPxVTRTPl7rzdVrq"},
	{Key: "sgu", Label: "SGU", IrisCustomerID: 5, GdocFolderID: "176jlUDM53qRTJZo9ffoc1nLtQVbCFGtI", RawFolderID: "1NSnrcWqynyJoJnKmFk3btdxp4cigk8su"},
	{Key: "ikmicirebon", Label: "IKMI", IrisCustomerID: 3, GdocFolderID: "14XdacPogKPK_LJcwkn-hutmPz1zntTtf", RawFolderID: "1EVXbE0u9Jalwhj2jwSuYv3bq_rWuhoO3"},
}

// SeedDefaults inserts idempotent v3 baseline rows (GPUs, presets, workspace profiles, configs, prompts).
func SeedDefaults(ctx context.Context, pool *pgxpool.Pool, cfg config.Config) error {
	if pool == nil {
		return nil
	}

	if err := seedGPUHosts(ctx, pool, cfg); err != nil {
		return err
	}
	if err := seedAIPresets(ctx, pool); err != nil {
		return err
	}
	if err := seedWorkspaces(ctx, pool); err != nil {
		return err
	}
	if err := seedPipelineConfigs(ctx, pool, cfg); err != nil {
		return err
	}
	return seedPrompts(ctx, pool)
}

func seedGPUHosts(ctx context.Context, pool *pgxpool.Pool, cfg config.Config) error {
	const q = `
		INSERT INTO gpu_hosts (id, name, base_url, concurrency_limit, is_active, is_default, auto_failover, fallback_gpu_id)
		VALUES ($1, $2, $3, $4, TRUE, $5, FALSE, $6)
		ON CONFLICT (id) DO NOTHING`
	if _, err := pool.Exec(ctx, q, "a30", "GPU A30 (Primary)", cfg.A30OllamaURL, 1, true, "gtx"); err != nil {
		return fmt.Errorf("seed gpu a30: %w", err)
	}
	if _, err := pool.Exec(ctx, q, "gtx", "GPU GTX (Secondary)", cfg.GTXOllamaURL, 1, false, "a30"); err != nil {
		return fmt.Errorf("seed gpu gtx: %w", err)
	}
	return nil
}

func seedAIPresets(ctx context.Context, pool *pgxpool.Pool) error {
	type stageSpec struct {
		Enabled        bool    `json:"enabled"`
		Model          string  `json:"model"`
		Temperature    float64 `json:"temperature"`
		NumCtx         int     `json:"numCtx"`
		JsonMode       bool    `json:"jsonMode"`
		StripThinkTags bool    `json:"stripThinkTags"`
	}
	presets := []struct {
		id, name, gpu, desc string
		isDefault           bool
		stages              map[string]stageSpec
	}{
		{
			id:        "a30-prod-3ai",
			name:      "A30 Production 3-AI",
			gpu:       "a30",
			desc:      "Red Sage 8B (Intent) -> Foundation-Sec 8B (Synthesis) -> Qwen3.5 9B (Revision)",
			isDefault: true,
			stages: map[string]stageSpec{
				"stage1": {Enabled: true, Model: "hf.co/mradermacher/RedSage-Qwen3-8B-DPO-GGUF:Q4_K_M", Temperature: 0.15, NumCtx: 8192, JsonMode: true},
				"stage2": {Enabled: true, Model: "hf.co/fdtn-ai/Foundation-Sec-8B-Reasoning-Q4_K_M-GGUF:latest", Temperature: 0.2, NumCtx: 16384, JsonMode: false, StripThinkTags: true},
				"stage3": {Enabled: true, Model: "qwen3.5:9b", Temperature: 0.1, NumCtx: 16384, StripThinkTags: true},
			},
		},
		{
			id:        "gtx-fast-2stage",
			name:      "GTX Fast 2-Stage",
			gpu:       "gtx",
			desc:      "Bypass Stage 1 untuk triase cepat di GTX",
			isDefault: true,
			stages: map[string]stageSpec{
				"stage1": {Enabled: false, Model: "hf.co/mradermacher/RedSage-Qwen3-8B-DPO-GGUF:Q4_K_M", Temperature: 0.15, NumCtx: 8192, JsonMode: true},
				"stage2": {Enabled: true, Model: "hf.co/fdtn-ai/Foundation-Sec-8B-Reasoning-Q4_K_M-GGUF:latest", Temperature: 0.2, NumCtx: 16384, JsonMode: false, StripThinkTags: true},
				"stage3": {Enabled: true, Model: "qwen3.5:9b", Temperature: 0.1, NumCtx: 16384, StripThinkTags: true},
			},
		},
		{
			id:   "qwen-full-exp",
			name: "Eksperimen Qwen3.5 Full",
			gpu:  "a30",
			desc: "Preset eksperimen Qwen3.5 di seluruh tahap",
			stages: map[string]stageSpec{
				"stage1": {Enabled: true, Model: "qwen3.5:9b", Temperature: 0.15, NumCtx: 8192, JsonMode: true, StripThinkTags: true},
				"stage2": {Enabled: true, Model: "qwen3.5:9b", Temperature: 0.2, NumCtx: 16384, JsonMode: false, StripThinkTags: true},
				"stage3": {Enabled: true, Model: "qwen3.5:9b", Temperature: 0.1, NumCtx: 16384, StripThinkTags: true},
			},
		},
		{
			id:   "a30-alpha-v3-heavy",
			name: "A30 Alpha v3 Heavy (9B -> 27B -> Gemma4)",
			gpu:  "a30",
			desc: "Pipeline reasoning berat ala Alpha Reporter v3 (Qwen3.5-9B -> Qwen3.8-27B -> Gemma-4-12B)",
			stages: map[string]stageSpec{
				"stage1": {Enabled: true, Model: "hf.co/DavidAU/Qwen3.5-9B-The-Defiant-Fable-Uncensored-Heretic-NEO-IMATRIX-MAX-MTP-GGUF:Q8_0", Temperature: 0.15, NumCtx: 8192, JsonMode: true, StripThinkTags: true},
				"stage2": {Enabled: true, Model: "hf.co/0bserverx/Qwen3.8-27B-Heretic-Abliterated-Uncensored-GGUF:Q5_K_M", Temperature: 0.2, NumCtx: 16384, JsonMode: false, StripThinkTags: true},
				"stage3": {Enabled: true, Model: "hf.co/unsloth/gemma-4-12b-it-GGUF:UD-Q8_K_XL", Temperature: 0.1, NumCtx: 16384, StripThinkTags: true},
			},
		},
	}

	const q = `
		INSERT INTO ai_presets (id, name, gpu_host_id, description, stages_json, is_default)
		VALUES ($1, $2, $3, $4, $5::jsonb, $6)
		ON CONFLICT (id) DO UPDATE
		SET stages_json = EXCLUDED.stages_json
		WHERE ai_presets.stages_json::text LIKE '%red-sage:8b%'`
	for _, p := range presets {
		b, err := json.Marshal(p.stages)
		if err != nil {
			return fmt.Errorf("marshal preset %s: %w", p.id, err)
		}
		if _, err := pool.Exec(ctx, q, p.id, p.name, p.gpu, p.desc, string(b), p.isDefault); err != nil {
			return fmt.Errorf("seed preset %s: %w", p.id, err)
		}
	}
	// Ensure each gpu_host_id with presets has at least one default preset (fixes pre-existing GTX rows)
	_, _ = pool.Exec(ctx, `
		UPDATE ai_presets SET is_default = TRUE
		WHERE id = 'gtx-fast-2stage'
		  AND NOT EXISTS (SELECT 1 FROM ai_presets WHERE gpu_host_id = 'gtx' AND is_default = TRUE)`)
	return nil
}

func seedWorkspaces(ctx context.Context, pool *pgxpool.Pool) error {
	tenantsBytes, _ := json.Marshal(defaultTenants)
	sheetBytes, _ := json.Marshal(map[string]any{
		"spreadsheetId": "1hYB0aQMPpHP6mkU6Jr0-uCHe6fhIWJQKS0EuWlwtPf4",
		"sheetName":     "MTTD",
		"columns": []string{
			"Tanggal",
			"Wazuh log _id atau elastic id",
			"Tenant",
			"Timestamp Wazuh (Afif)",
			"Timestamp Detected (Ticket Maker)",
			"IRIS ID",
			"IRIS Closed",
			"MTTD",
			"MTTR",
		},
	})

	asocDelivery, _ := json.Marshal(map[string]bool{
		"createIrisCase": true, "updateIrisSummary": true, "requireApproval": true,
		"sendEmailPdf": true, "uploadGdoc": true, "uploadRawAlert": true, "appendSheet": true, "notifyTelegram": true,
	})
	socDelivery, _ := json.Marshal(map[string]bool{
		"createIrisCase": true, "updateIrisSummary": true, "requireApproval": true,
		"sendEmailPdf": true, "uploadGdoc": false, "uploadRawAlert": false, "appendSheet": false, "notifyTelegram": true,
	})

	const q = `
		INSERT INTO workspace_profiles (workspace, display_name, case_id_mode, has_repeating, header_template_key, tenants_json, delivery_defaults_json, sheet_config_json)
		VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb)
		ON CONFLICT (workspace) DO NOTHING`
	if _, err := pool.Exec(ctx, q, "asoc", "ASOC (Alpha Unified)", "auto_iris", true, "header_asoc", string(tenantsBytes), string(asocDelivery), string(sheetBytes)); err != nil {
		return fmt.Errorf("seed workspace asoc: %w", err)
	}
	if _, err := pool.Exec(ctx, q, "soc", "SOC (Charlie Unified)", "auto_iris", false, "header_soc", "[]", string(socDelivery), string(sheetBytes)); err != nil {
		return fmt.Errorf("seed workspace soc: %w", err)
	}
	return nil
}

func seedPipelineConfigs(ctx context.Context, pool *pgxpool.Pool, cfg config.Config) error {
	configs := map[string]any{
		"runtime": map[string]any{
			"sandboxMode":              cfg.SandboxMode,
			"approvalDeadlineWib":      "18:00",
			"stepPayloadRetentionDays": 30,
			"ipIntelUrl":               cfg.IPIntelURL,
			"neuropetraBaseUrl":        cfg.NeuropetraURL,
			"gotenbergUrl":             cfg.GotenbergURL,
			"irisBaseUrl":              cfg.IRISBaseURL,
			"socIrisBaseUrl":           cfg.SOCIRISBaseURL,
		},
		"stages": []map[string]any{
			{"key": "intake", "label": "Intake & Dedup", "enabled": true, "order": 1},
			{"key": "enrich", "label": "Enrich IP/CVE", "enabled": true, "order": 2},
			{"key": "ai1", "label": "AI 1: Threat Intent", "enabled": true, "order": 3},
			{"key": "ai2", "label": "AI 2: Report Synthesis", "enabled": true, "order": 4},
			{"key": "ai3", "label": "AI 3: Editor & Revisi", "enabled": true, "order": 5},
			{"key": "guardrail", "label": "Guardrail & Raw IP", "enabled": true, "order": 6},
			{"key": "iris", "label": "DFIR-IRIS Lifecycle", "enabled": true, "order": 7},
			{"key": "approval", "label": "Approval 18:00 WIB", "enabled": true, "order": 8},
		},
		"delivery_channels": []map[string]any{
			{"key": "pdf_gotenberg", "label": "PDF Gotenberg", "enabled": true, "order": 1},
			{"key": "email_smtp", "label": "Email SMTP Klien", "enabled": true, "order": 2},
			{"key": "gdoc_drive", "label": "Upload Google Doc", "enabled": true, "order": 3},
			{"key": "raw_alert_drive", "label": "Upload Raw Alert JSON", "enabled": true, "order": 4},
			{"key": "sheets_mttd", "label": "Google Sheets MTTD", "enabled": true, "order": 5},
			{"key": "telegram_notif", "label": "Telegram Notification", "enabled": true, "order": 6},
		},
	}

	const q = `
		INSERT INTO pipeline_configs (key, value_json, updated_by)
		VALUES ($1, $2::jsonb, 'system_seed')
		ON CONFLICT (key) DO NOTHING`
	for k, v := range configs {
		b, _ := json.Marshal(v)
		if _, err := pool.Exec(ctx, q, k, string(b)); err != nil {
			return fmt.Errorf("seed pipeline config %s: %w", k, err)
		}
	}
	return nil
}

func seedPrompts(ctx context.Context, pool *pgxpool.Pool) error {
	prompts := []struct {
		key, title, category, content string
		vars                          []string
	}{
		{
			key:      "stage1_red_sage",
			title:    "Tahap 1 — Threat Intent (Red Sage / Mapper)",
			category: "ai_stage",
			vars:     []string{"{{agent_name}}", "{{rule_description}}", "{{haproxy_endpoint}}", "{{raw_samples}}"},
			content:  "Analisis niat taktis penyerang terhadap host {{agent_name}} (Rule: {{rule_description}}, Endpoint: {{haproxy_endpoint}}) berdasarkan log mentah berikut:\n\n{{raw_samples}}\n\nKeluarkan JSON valid berisi field: attackVector, attackSophistication (Low/Medium/High), mitreTactics (array), behavioralIndicators (array ringkas), dan assessment (string Bahasa Indonesia singkat).",
		},
		{
			key:      "stage2_report_synthesis",
			title:    "Tahap 2 — Report Synthesis (SOC LAB)",
			category: "ai_stage",
			vars:     []string{"{{workspace_header}}", "{{report_structure_rules}}", "{{ioc_table}}", "{{red_sage_intent}}", "{{locked_classification}}", "{{case_name}}", "{{severity}}", "{{agent_name}}", "{{rule_description}}", "{{haproxy_endpoint}}", "{{cve_summary}}", "{{raw_alert_excerpt}}", "{{total_alerts}}", "{{unique_alerts}}", "{{source_ips}}"},
			content:  "Anda adalah Analis SOC Tier-1 berpengalaman. Susun laporan insiden DFIR-IRIS resmi berbahasa Indonesia formal mengikuti struktur SOC LAB.\n\n{{report_structure_rules}}\n\n=== HEADER WORKSPACE ===\n{{workspace_header}}\n\n=== RINGKASAN TELEMETRI ===\n- Case: {{case_name}}\n- Host/Agent: {{agent_name}}\n- Rule: {{rule_description}}\n- Endpoint: {{haproxy_endpoint}}\n- Severity: {{severity}}\n- Total Event: {{total_alerts}} ({{unique_alerts}} unik)\n- Source IP: {{source_ips}}\n- Ringkasan CVE: {{cve_summary}}\n\n=== TABEL IOC ===\n{{ioc_table}}\n\n=== PROFIL THREAT INTENT (TAHAP 1) ===\n{{red_sage_intent}}\n\n=== EXCERPT RAW LOG ===\n{{raw_alert_excerpt}}",
		},
		{
			key:      "stage3_qwen_revision",
			title:    "Tahap 3 — Editor & Revisi Bahasa Indonesia",
			category: "ai_stage",
			vars:     []string{"{{draft_markdown}}", "{{locked_classification}}"},
			content:  "Anda adalah Editor Senior SOC. Perbaiki tata bahasa Indonesia formal, konsistensi tabel Markdown, dan kejelasan teknis pada draft laporan berikut TANPA mengubah satu digit pun alamat IP mentah (RAW IP, jangan pernah defang), TANPA mengubah URL atau ID aturan, dan pertahankan klasifikasi terkunci **{{locked_classification}}** serta penutup `— end of document —`.\n\nDraft Laporan:\n{{draft_markdown}}",
		},
		{
			key:      "approval_ai_revision",
			title:    "Tahap 3 — Revisi AI (Dari Panel Approval)",
			category: "ai_stage",
			vars:     []string{"{{reviewer_instruction}}", "{{locked_classification}}", "{{draft_markdown}}"},
			content:  "Anda adalah Editor Senior SOC. Revisi laporan SOC LAB berikut sesuai instruksi reviewer: \"{{reviewer_instruction}}\".\nATURAN MUTLAK:\n1. Pertahankan semua alamat IP mentah (RAW IP, dilarang defang) dan URL persis seperti log.\n2. Pertahankan klasifikasi terkunci **{{locked_classification}}**.\n3. Pertahankan format bagian SOC LAB dan tutup dengan `— end of document —`.\n\nDraft Laporan Saat Ini:\n{{draft_markdown}}",
		},
		{
			key:      "report_structure_rules",
			title:    "Aturan Struktur & Format Laporan SOC LAB",
			category: "report_rules",
			vars:     []string{"{{locked_classification}}"},
			content:  "ATURAN MUTLAK:\n1. Gunakan RAW IP persis seperti aslinya (DILARANG defang seperti [.] atau [:] atau hxxp).\n2. Klasifikasi terkunci adalah **{{locked_classification}}** — DILARANG mengubah ke klasifikasi lain.\n3. Awali persis dengan header workspace di bawah, lalu lanjutkan dengan bagian `## 1. Ringkasan Insiden`, `## 2. Indikator of Compromise (IoC)` (tempel tabel IoC persis seperti yang disediakan), `## 3. Detail Alert`, `## 5. Analisis Teknis`, `## 7. Rekomendasi Penanganan`, dan `## 8. Kesimpulan` berisi `Klasifikasi Final: **{{locked_classification}}**` lalu akhiri dengan `— end of document —`.\n4. Hanya tulis fakta yang didukung log dan dossier di bawah (zero halusinasi IP/CVE/endpoint).",
		},
		{
			key:      "header_asoc",
			title:    "Template Header ASOC",
			category: "workspace_header",
			vars:     []string{"{{ticket_number}}", "{{iris_case_id}}", "{{tenant}}", "{{severity}}", "{{classification}}"},
			content:  "# Laporan Insiden ASOC — {{ticket_number}} (IRIS #{{iris_case_id}})\n| Tenant | {{tenant}} |\n| Severity | {{severity}} |\n| Klasifikasi | **{{classification}}** |",
		},
		{
			key:      "header_soc",
			title:    "Template Header SOC",
			category: "workspace_header",
			vars:     []string{"{{ticket_number}}", "{{case_id}}", "{{tenant}}", "{{severity}}", "{{classification}}"},
			content:  "# Laporan Insiden SOC — {{ticket_number}} (#{{case_id}})\n| Tenant | {{tenant}} |\n| Severity | {{severity}} |\n| Klasifikasi | **{{classification}}** |",
		},
		{
			key:      "email_html",
			title:    "Template Email Notifikasi Klien",
			category: "delivery",
			vars:     []string{"{{case_name}}", "{{severity}}", "{{summary_html}}"},
			content:  "<h2>{{case_name}}</h2><p>Severity: <strong>{{severity}}</strong></p><div>{{summary_html}}</div>",
		},
		{
			key:      "pdf_css",
			title:    "Stylesheet PDF Gotenberg (SOC LAB)",
			category: "delivery",
			vars:     []string{},
			content:  "body{font-family:Inter,sans-serif;font-size:11pt;color:#0f172a}table{width:100%;border-collapse:collapse;table-layout:fixed}th,td{border:1px solid #cbd5e1;padding:6px;word-break:break-word}",
		},
	}

	const qTpl = `
		INSERT INTO prompt_templates (key, title, category, current_version, content, variables_json, updated_by)
		VALUES ($1, $2, $3, 1, $4, $5::jsonb, 'system_seed')
		ON CONFLICT (key) DO UPDATE
		SET title = EXCLUDED.title,
		    content = EXCLUDED.content,
		    variables_json = EXCLUDED.variables_json,
		    updated_at = NOW()
		WHERE prompt_templates.updated_by = 'system_seed'`
	const qVer = `
		INSERT INTO prompt_template_versions (template_key, version_num, content, change_note, updated_by)
		VALUES ($1, 1, $2, 'Initial v3 seed', 'system_seed')
		ON CONFLICT (template_key, version_num) DO NOTHING`

	for _, p := range prompts {
		vb, _ := json.Marshal(p.vars)
		if _, err := pool.Exec(ctx, qTpl, p.key, p.title, p.category, p.content, string(vb)); err != nil {
			return fmt.Errorf("seed prompt %s: %w", p.key, err)
		}
		if _, err := pool.Exec(ctx, qVer, p.key, p.content); err != nil {
			return fmt.Errorf("seed prompt version %s: %w", p.key, err)
		}
	}
	return nil
}
