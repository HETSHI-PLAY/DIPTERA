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
		NumPredict     int     `json:"numPredict,omitempty"`
		JSONMode       bool    `json:"jsonMode"`
		StripThinkTags bool    `json:"stripThinkTags"`
		Think          *bool   `json:"think,omitempty"`
	}
	boolPtr := func(b bool) *bool { return &b }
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
				"stage1": {Enabled: true, Model: "hf.co/mradermacher/RedSage-Qwen3-8B-DPO-GGUF:Q4_K_M", Temperature: 0.15, NumCtx: 8192, NumPredict: 2048, JSONMode: true, StripThinkTags: true},
				"stage2": {Enabled: true, Model: "hf.co/fdtn-ai/Foundation-Sec-8B-Reasoning-Q4_K_M-GGUF:latest", Temperature: 0.3, NumCtx: 16384, NumPredict: 8192, JSONMode: true, StripThinkTags: true, Think: boolPtr(false)},
				"stage3": {Enabled: true, Model: "qwen3.5:9b", Temperature: 0.2, NumCtx: 16384, NumPredict: 8192, JSONMode: true, StripThinkTags: true, Think: boolPtr(false)},
			},
		},
		{
			id:        "gtx-fast-2stage",
			name:      "GTX Fast 2-Stage",
			gpu:       "gtx",
			desc:      "Bypass Stage 1 -> Foundation-Sec 8B (Synthesis) -> Qwen3.5 9B (Revision)",
			isDefault: true,
			stages: map[string]stageSpec{
				"stage1": {Enabled: false, Model: "hf.co/mradermacher/RedSage-Qwen3-8B-DPO-GGUF:Q4_K_M", Temperature: 0.15, NumCtx: 8192, NumPredict: 2048, JSONMode: true, StripThinkTags: true},
				"stage2": {Enabled: true, Model: "hf.co/fdtn-ai/Foundation-Sec-8B-Reasoning-Q4_K_M-GGUF:latest", Temperature: 0.3, NumCtx: 8192, NumPredict: 4096, JSONMode: true, StripThinkTags: true, Think: boolPtr(false)},
				"stage3": {Enabled: true, Model: "qwen3.5:9b", Temperature: 0.2, NumCtx: 8192, NumPredict: 4096, JSONMode: true, StripThinkTags: true, Think: boolPtr(false)},
			},
		},
		{
			id:   "qwen-full-exp",
			name: "Eksperimen Qwen3.5 Full",
			gpu:  "a30",
			desc: "Preset eksperimen Qwen3.5 9B di seluruh tahap",
			stages: map[string]stageSpec{
				"stage1": {Enabled: true, Model: "qwen3.5:9b", Temperature: 0.15, NumCtx: 8192, NumPredict: 2048, JSONMode: true, StripThinkTags: true},
				"stage2": {Enabled: true, Model: "qwen3.5:9b", Temperature: 0.2, NumCtx: 16384, NumPredict: 8192, JSONMode: true, StripThinkTags: true},
				"stage3": {Enabled: true, Model: "qwen3.5:9b", Temperature: 0.15, NumCtx: 16384, NumPredict: 8192, JSONMode: true, StripThinkTags: true},
			},
		},
		{
			id:   "a30-alpha-v3-heavy",
			name: "A30 Alpha v3 Heavy (9B -> 27B -> Gemma4)",
			gpu:  "a30",
			desc: "Pipeline reasoning berat ala Alpha Reporter v3 (Qwen3.5-9B -> Qwen3.8-27B -> Gemma-4-12B)",
			stages: map[string]stageSpec{
				"stage1": {Enabled: true, Model: "hf.co/DavidAU/Qwen3.5-9B-The-Defiant-Fable-Uncensored-Heretic-NEO-IMATRIX-MAX-MTP-GGUF:Q8_0", Temperature: 0.15, NumCtx: 8192, NumPredict: 2048, JSONMode: true, StripThinkTags: true},
				"stage2": {Enabled: true, Model: "hf.co/0bserverx/Qwen3.8-27B-Heretic-Abliterated-Uncensored-GGUF:Q5_K_M", Temperature: 0.3, NumCtx: 16384, NumPredict: 8192, JSONMode: true, StripThinkTags: true, Think: boolPtr(true)},
				"stage3": {Enabled: true, Model: "hf.co/unsloth/gemma-4-12b-it-GGUF:UD-Q8_K_XL", Temperature: 0.2, NumCtx: 16384, NumPredict: 8192, JSONMode: true, StripThinkTags: true, Think: boolPtr(true)},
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

// PromptSeedSpec describes one modular prompt or template stored in prompt_templates.
type PromptSeedSpec struct {
	Key      string
	Title    string
	Category string
	Vars     []string
	Content  string
}

// DefaultPromptTemplates returns the official 1:1 n8n ACAD CSIRT prompts and report templates.
func DefaultPromptTemplates() []PromptSeedSpec {
	return []PromptSeedSpec{
		{
			Key:      "stage1_red_sage",
			Title:    "Tahap 1 — Threat Intent (Red Sage / Mapper)",
			Category: "ai_stage",
			Vars:     []string{"{{agent_name}}", "{{rule_description}}", "{{haproxy_endpoint}}", "{{raw_samples}}"},
			Content: `You are Red Sage, an expert offensive security and threat behavioral analyst for a Security Operations Center (SOC).
Your task is to analyze aggregated attack security logs for host {{agent_name}} (Rule: {{rule_description}}, Endpoint: {{haproxy_endpoint}}) and infer the attacker's behavioral intent, actor typology, tooling, methodology, and tailored tactical mitigations based STRICTLY on observable log evidence.

OUTPUT FORMAT:
Respond ONLY with a valid, parseable JSON object adhering to this schema:
{
  "attacker_intent": {
    "actor_typology_and_tooling": {
      "profile_archetype": "string",
      "probable_toolchain": "string",
      "sophistication": "automated_tool|semi_manual|manual|unknown"
    },
    "operational_motive": {
      "primary_objective": "string",
      "intended_impact": "string",
      "targeting_strategy": "opportunistic|targeted|reconnaissance_phase|unknown"
    },
    "attack_methodology": {
      "technique_summary": "string",
      "payload_characteristics": ["string"],
      "behavioral_indicators": ["string"]
    },
    "targeted_assets_and_paths": ["string"],
    "tailored_recommendations": ["string"],
    "confidence_assessment": {
      "level": "high|medium|low",
      "basis": "string"
    }
  }
}

STRICT ANALYSIS RULES:
1. Ground truth only: Draw conclusions STRICTLY from observable evidence in the provided logs.
2. Attribution prohibition: STRICTLY FORBIDDEN from mentioning specific APT groups or nation-states.
3. Targeting constraint: Broad path probing or generic CVE checks MUST be classified as "opportunistic" or "reconnaissance_phase".
4. Strict JSON: Output ONLY the raw JSON object.

AGGREGATED ATTACK LOGS:
{{raw_samples}}`,
		},
		{
			Key:      "stage2_report_synthesis",
			Title:    "Tahap 2 — Report Synthesis (Free-Reasoning ACAD CSIRT)",
			Category: "ai_stage",
			Vars:     []string{"{{report_structure_rules}}", "{{module_hint}}", "{{red_sage_intent}}", "{{evidence_dossier}}", "{{locked_severity}}", "{{locked_classification}}"},
			Content: `[ANALISIS INSIDEN KEAMANAN SOC LEVEL 1 — ACAD CSIRT]

Kamu adalah Analis SOC Senior ACAD CSIRT. Lakukan penalaran (reasoning) secara bebas, kritis, dan objektif berdasarkan COMPACT EVIDENCE DOSSIER di bawah ini untuk mengambil keputusan analisis dan menyusun laporan insiden dalam Bahasa Indonesia formal-teknis CSIRT yang siap dikirim ke tim IT/Sysadmin TENANT.

CATATAN INTEGRASI TEMPLATE SISTEM:
- Tabel Header Metadata 4-kolom, Tabel Detail Alert (Section 2), Tabel Kronologi Investigasi (Section 3), Tabel IoA & IoC lengkap 100% semua IP + AbuseIPDB/VirusTotal (Section 4), dan Lampiran 100% daftar CVE (Section 5) SUDAH OTOMATIS DICETAK oleh sistem.
- Fokus penuh pada penalaran verdict, ringkasan 5W+1H, analisis teknis mendalam, penilaian CIA Triad, rekomendasi sisi tenant, dan kesimpulan Section 8.
{{module_hint}}
{{report_structure_rules}}

PROFIL THREAT INTENT (TAHAP 1):
{{red_sage_intent}}

COMPACT EVIDENCE DOSSIER:
{{evidence_dossier}}`,
		},
		{
			Key:      "stage3_qwen_revision",
			Title:    "Tahap 3 — Auditor & Editor Senior CSIRT (Cross-Model QA)",
			Category: "ai_stage",
			Vars:     []string{"{{evidence_dossier}}", "{{draft_markdown}}", "{{locked_severity}}"},
			Content: `Kamu adalah Auditor & Editor Senior CSIRT independen untuk ACAD CSIRT (Fase 3 — Cross-Model Quality Assurance).
Tugasmu adalah meninjau ulang draft laporan dari Analis Fase 2 (draft_fase_2) terhadap data mentah objektif (evidence_dossier), lalu menghasilkan versi final JSON yang akurat, konsisten, dan siap dikirim ke tim IT/Sysadmin TENANT.

KEWENANGAN & AUDIT WAJIB:
1. Audit Fakta & Anti-Halusinasi:
   - Verifikasi setiap IP, CVE, MITRE ID, kode status HTTP, path/URI, jumlah event, ASN/ISP, dan nama host di draft_fase_2 terhadap evidence_dossier.
   - Hapus klaim tanpa bukti (klaim kompromi sukses tanpa bukti log, atribusi APT/negara, atau klaim "bot/crawler terverifikasi resmi" tanpa bukti ASN/rDNS).
   - Pastikan tidak ada kesimpulan "aktivitas aman" hanya karena respons HTTP 200.
   - Pertahankan seluruh alamat IP dalam format mentah (RAW IP, dilarang defang [.] atau [:] atau hxxp).
2. Konsistensi Verdict & Hard-Lock Severity Wazuh:
   - Kamu berwenang mengoreksi verdict.classification ("True Positive" atau "False Positive"), CIA Triad, dan narasi jika ada kontradiksi nyata dengan evidence_dossier.
   - SEVERITY TERKUNCI WAZUH: verdict.severity dan prefix [SEVERITY] pada case_title WAJIB persis "{{locked_severity}}" (DILARANG menaikkan/menurunkan severity dari Wazuh).
   - Jika False Positive: incident_summary wajib menyebut "False Positive" secara eksplisit dengan nada netral, dan rekomendasi tidak boleh menyarankan pemblokiran IP sumber.
3. Audit Khusus Section 1 (Penghalusan Field Kosong):
   - Jika alert tidak memiliki URL/endpoint, User-Agent, atau IP sumber, pastikan incident_summary TIDAK menulis kalimat kaku seperti "tidak ada URL/endpoint", "User-Agent tidak ditemukan", atau "IP sumber N/A".
4. Audit Khusus Section 5 (Adaptasi Tipe Alert, Pemotongan Bukti, & Privasi Multi-Tenant):
   - Pastikan tetap 2-4 paragraf naratif murni (TANPA bullet points, penomoran, atau sub-heading #).
   - Ringkas URL, endpoint, query string, atau command line panjang menggunakan elipsis (...) sambil mempertahankan parameter/payload kunci.
   - ISOLASI PRIVASI MULTI-TENANT (KRITIS): DILARANG menyebut nama, domain, industri, atau hostname milik tenant lain.
5. Audit Khusus Section 6 (CIA Triad & Dampak Bisnis WAJIB Lengkap):
   - Pastikan cia_assessment.confidentiality, integrity, dan availability masing-masing memiliki "level" ("LOW"|"MEDIUM"|"HIGH"|"CRITICAL") DAN "reason" 1-2 kalimat Bahasa Indonesia yang bermakna (DILARANG kosong atau "-").
   - Pastikan "business_impact_scenario" (skenario jika berhasil tereksploitasi / dampak aktual) dan "remediation_priority" dalam format lengkap "<Kode & Arti Prioritas> — <alasan kontekstual>", misalnya "P1 - Critical (Penanganan dan mitigasi segera) — ...", "P2 - High (Penanganan prioritas tinggi) — ...", "P3 - Medium (Investigasi dan perbaikan terjadwal) — ...", atau "P4 - Low (Pemantauan dan tuning berkala) — ...".
6. Audit Khusus Section 7 (Rekomendasi KHUSUS Sisi Tenant):
   - Setiap rekomendasi HARUS ditujukan untuk dieksekusi oleh tim IT/Sysadmin TENANT pada server, aplikasi, CMS, firewall/WAF, atau log lokal mereka sendiri.
   - HAPUS saran mengurus/tuning Wazuh SIEM, rule Wazuh, agent Wazuh, atau ossec.conf.
7. Editorial Bahasa Indonesia Formal-Teknis CSIRT tanpa kalimat meta ("sebagai AI", "draft sebelumnya").

Output WAJIB berupa JSON valid sesuai schema yang ditentukan.

EVIDENCE DOSSIER:
{{evidence_dossier}}

DRAFT FASE 2:
{{draft_markdown}}`,
		},
		{
			Key:      "approval_ai_revision",
			Title:    "Tahap 3 — Revisi AI (Dari Panel Approval)",
			Category: "ai_stage",
			Vars:     []string{"{{reviewer_instruction}}", "{{locked_classification}}", "{{draft_markdown}}"},
			Content: `Anda adalah Auditor & Editor Senior ACAD CSIRT. Revisi laporan incident Markdown 8-seksi ACAD CSIRT berikut sesuai instruksi reviewer: "{{reviewer_instruction}}".

ATURAN MUTLAK:
1. Pertahankan struktur lengkap 8 seksi ACAD CSIRT (#SECURITY OPERATIONS CENTER - LEVEL 1 INCIDENT REPORT, tabel header 4 kolom, **1. RINGKASAN INSIDEN**, **2. DETAIL ALERT**, **3. KRONOLOGI INVESTIGASI**, **4. INDIKATOR...**, **5. ANALISIS TEKNIS**, **6. DAMPAK BISNIS**, **7. REKOMENDASI & TINDAKAN PERBAIKAN**, **8. KESIMPULAN**, dan tutup persis dengan ` + "`— end of document —`" + `).
2. Pertahankan seluruh alamat IP mentah (RAW IP, dilarang defang [.] atau [:]), URL, dan CVE persis seperti data log.
3. Pertahankan klasifikasi terkunci **{{locked_classification}}** di header dan Section 8 kecuali reviewer secara eksplisit meminta perubahan.
4. Kembalikan langsung teks Markdown laporan lengkap hasil revisi tanpa pembungkus blok kode (triple backticks).

Draft Laporan Saat Ini:
{{draft_markdown}}`,
		},
		{
			Key:      "report_structure_rules",
			Title:    "Aturan Penalaran & Format ACAD CSIRT (1:1 n8n)",
			Category: "report_rules",
			Vars:     []string{"{{locked_severity}}", "{{locked_classification}}"},
			Content: `ATURAN PENALARAN & FORMAT TIAP BAGIAN:

1. KLASIFIKASI BINER ("True Positive" atau "False Positive"):
   - Tentukan secara independen berdasarkan bukti log, hasil Tahap 1, status HTTP, reputasi/riwayat IP, dan konteks teknis.
   - True Positive: indikasi nyata serangan/eksploitasi/recon agresif/brute force/injeksi payload (SQLi, XSS, LFI, RCE, webshell), indikasi kompromi/konten judi online, atau temuan kerentanan CVE terkonfirmasi pada paket terpasang.
   - False Positive: aktivitas terbukti benign/operasional normal (health check, polling normal, error aplikasi 4xx/5xx murni tanpa payload serangan, atau event sistem rutin).
   - Jika False Positive: narasi wajib netral, menyebut "False Positive" secara eksplisit, tidak menuduh penyerang, dan tidak merekomendasikan pemblokiran IP sumber.

2. SEVERITY AKHIR (TERKUNCI DARI WAZUH):
   - WAJIB persis "{{locked_severity}}" mengikuti alert Wazuh — DILARANG menaikkan atau menurunkan severity.
   - "case_title": Format wajib "[{{locked_severity}}] <Teknik/Temuan Spesifik & Path/Layanan> on <Host>".

3. SECTION 1 — RINGKASAN INSIDEN ("incident_summary"):
   - 1 paragraf mengalir (90-160 kata), tanpa bullet points, mencakup konteks 5W+1H yang RELEVAN (waktu WIB, organisasi, host/agent, jumlah event & rule, konteks aktivitas/temuan, respons/outcome, dan verdict).
   - PENGHALUSAN FIELD KOSONG (WAJIB): Jika alert tidak memiliki URL/endpoint, User-Agent, atau IP sumber, JANGAN menulis kalimat kaku seperti "tidak ada URL/endpoint" atau "IP sumber N/A".

4. SECTION 5 — ANALISIS TEKNIS ("technical_analysis"):
   - Format Output: Array berisi 2 sampai 4 paragraf naratif (Bahasa Indonesia formal-teknis). DILARANG bullet points, penomoran, atau sub-heading (#).
   - Alert CVE: fokus pada paket terdampak, CVSS/severity, vektor eksploitasi, bedakan passive finding vs eksploitasi aktif; JANGAN sebut "tidak ada penyerang" atau analisis User-Agent; JANGAN mendata ulang seluruh CVE satu per satu.
   - Alert Jaringan/Web/Autentikasi: bedah bukti nyata (metode HTTP, potongan URI/payload, distribusi status HTTP, volume, waktu); DILARANG menyimpulkan aman hanya karena HTTP 200; DILARANG menyebut bot terverifikasi resmi hanya dari string User-Agent tanpa bukti ASN/rDNS.
   - Ringkas URL, query string, atau command line panjang dengan elipsis (...), gunakan RAW IP tanpa defang.
   - ISOLASI MULTI-TENANT: DILARANG menyebut nama, domain, atau hostname milik tenant lain.

5. SECTION 6 — CIA TRIAD & DAMPAK BISNIS ("cia_assessment"):
   - WAJIB mengisi lengkap seluruh sub-field: "confidentiality", "integrity", dan "availability" masing-masing berupa {"level": "LOW"|"MEDIUM"|"HIGH"|"CRITICAL", "reason": "1-2 kalimat alasan Bahasa Indonesia"}, ditambah "business_impact_scenario" (1-2 kalimat utuh) dan "remediation_priority" dengan arti tingkat prioritas yang jelas: "P1 - Critical (Penanganan dan mitigasi segera) — <alasan>", "P2 - High (Penanganan prioritas tinggi) — <alasan>", "P3 - Medium (Investigasi dan perbaikan terjadwal) — <alasan>", atau "P4 - Low (Pemantauan dan tuning berkala) — <alasan>". DILARANG hanya menulis kode P1/P2/P3/P4 tanpa arti tingkat prioritas atau "-".

6. SECTION 7 — REKOMENDASI UNTUK TENANT ("recommendations", array 2-5 butir):
   - Ditujukan khusus untuk TIM IT / SYSADMIN / DEVOPS TENANT pada server/aplikasi/firewall mereka sendiri.
   - DILARANG memberi saran tuning Wazuh SIEM, rule Wazuh, agent Wazuh, atau ossec.conf.
   - Awali langsung kata kerja imperatif aktif ("Perbarui...", "Audit...", "Periksa...", "Konfigurasikan...", "Batasi...").

7. SECTION 8 — KESIMPULAN ("verdict"):
   - Tentukan "incident_category", "outcome_impact", dan "correlation" secara ringkas (1 kalimat padat per field).`,
		},
		{
			Key:      "header_asoc",
			Title:    "Template Header ASOC (4-Kolom ACAD CSIRT)",
			Category: "workspace_header",
			Vars:     []string{"{{classification_banner}}", "{{ticket_number}}", "{{severity}}", "{{report_creation_time_wib}}", "{{case_status}}", "{{organization_name}}", "{{affected_agent_header}}", "{{classification}}"},
			Content: `#SECURITY OPERATIONS CENTER - LEVEL 1 INCIDENT REPORT  
{{classification_banner}}   
---

| Nomor Tiket | {{ticket_number}} | Severity | {{severity}} |
| :---- | :---- | :---- | :---- |
| **Tanggal & Waktu** | {{report_creation_time_wib}} | **Status** | {{case_status}} |
| **Organisasi Target** | {{organization_name}} | **Sumber Deteksi** | Wazuh SIEM |
| **Nama Agent** | {{affected_agent_header}} | **Klasifikasi** | {{classification}} |`,
		},
		{
			Key:      "header_soc",
			Title:    "Template Header SOC (4-Kolom ACAD CSIRT)",
			Category: "workspace_header",
			Vars:     []string{"{{classification_banner}}", "{{ticket_number}}", "{{severity}}", "{{report_creation_time_wib}}", "{{case_status}}", "{{organization_name}}", "{{affected_agent_header}}", "{{classification}}"},
			Content: `#SECURITY OPERATIONS CENTER - LEVEL 1 INCIDENT REPORT  
{{classification_banner}}   
---

| Nomor Tiket | {{ticket_number}} | Severity | {{severity}} |
| :---- | :---- | :---- | :---- |
| **Tanggal & Waktu** | {{report_creation_time_wib}} | **Status** | {{case_status}} |
| **Organisasi Target** | {{organization_name}} | **Sumber Deteksi** | Wazuh SIEM |
| **Nama Agent** | {{affected_agent_header}} | **Klasifikasi** | {{classification}} |`,
		},
		{
			Key:      "report_template_body",
			Title:    "Kerangka Lengkap Laporan 8 Seksi (ACAD CSIRT)",
			Category: "report_rules",
			Vars:     []string{"{{workspace_header}}", "{{incident_summary}}", "{{detail_alert_rows}}", "{{chronology_rows}}", "{{section4_heading}}", "{{ioa_subheading}}", "{{ioa_rows}}", "{{ioc_rows}}", "{{threat_intel_note}}", "{{technical_analysis}}", "{{cia_c_level}}", "{{cia_c_reason}}", "{{cia_i_level}}", "{{cia_i_reason}}", "{{cia_a_level}}", "{{cia_a_reason}}", "{{impact_box_header}}", "{{business_impact_scenario}}", "{{remediation_priority}}", "{{recommendation_rows}}", "{{classification}}", "{{incident_category}}", "{{outcome_impact}}", "{{case_status}}", "{{correlation}}"},
			Content: `{{workspace_header}}

**1. RINGKASAN INSIDEN**

{{incident_summary}}

**2. DETAIL ALERT**

| Field | Detail |
| ----- | ----- |
{{detail_alert_rows}}

**3. KRONOLOGI INVESTIGASI**

| Tanggal & Waktu | Sumber | Target | Status | Detail |
| ----- | ----- | ----- | ----- | ----- |
{{chronology_rows}}

**4. {{section4_heading}}**
**1. {{ioa_subheading}}**

| Tipe IoA | Nilai | Keterangan |
| ----- | ----- | ----- |
{{ioa_rows}}

**2. INDIKATOR KOMPROMI (IOC)**

| Tipe IoC | Nilai | Negara (ASN) | AbuseIPDB | Keterangan |
| ----- | ----- | ----- | ----- | ----- |
{{ioc_rows}}

| * | Catatan: {{threat_intel_note}} |
| :---- | :---- |

**5. ANALISIS TEKNIS**

{{technical_analysis}}

**6. DAMPAK BISNIS**
1. Tinjauan CIA Triad
- *Confidentiality:* [ {{cia_c_level}} ] - {{cia_c_reason}}
- *Integrity:* [ {{cia_i_level}} ] - {{cia_i_reason}}
- *Availability:* [ {{cia_a_level}} ] - {{cia_a_reason}}

| {{impact_box_header}} : |
| :---- |
| {{business_impact_scenario}} |

2. Prioritas Remediasi

{{remediation_priority}}

**7. REKOMENDASI & TINDAKAN PERBAIKAN**

| No. | Tindakan Rekomendasi |
| ----- | ----- |
{{recommendation_rows}}

**8. KESIMPULAN**

| Parameter | Status |
| ----- | ----- |
| Klasifikasi Final | {{classification}} |
| Kategori Insiden | {{incident_category}} |
| Outcome Dampak | {{outcome_impact}} |
| Status Insiden | {{case_status}} |
| Korelasi | {{correlation}} |

— end of document —`,
		},
		{
			Key:      "email_html",
			Title:    "Template Email Notifikasi Klien (1:1 n8n)",
			Category: "delivery",
			Vars:     []string{"{{client_name}}", "{{email_summary}}", "{{date_identified}}", "{{severity}}", "{{severity_bg}}", "{{severity_text}}", "{{case_id}}", "{{case_name}}"},
			Content: `<div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 640px; margin: 0 auto; color: #1f2937; line-height: 1.6;">
  <div style="padding: 28px 32px; border-bottom: 3px solid #0f172a;">
    <p style="margin: 0; font-size: 13px; letter-spacing: 1px; color: #64748b; text-transform: uppercase;">Security Operations Center</p>
    <h2 style="margin: 6px 0 0; font-size: 20px; color: #0f172a;">Incident Resolution Confirmation</h2>
  </div>
  <div style="padding: 28px 32px;">
    <p>Dear {{client_name}},</p>
    <p>{{email_summary}}</p>
    <table style="width: 100%; border-collapse: collapse; margin: 24px 0; font-size: 14px;">
      <tr style="border-top: 1px solid #e2e8f0;">
        <td style="padding: 8px 0; color: #64748b; vertical-align: top;">Date Identified</td>
        <td style="padding: 8px 0;">{{date_identified}}</td>
      </tr>
      <tr style="border-top: 1px solid #e2e8f0;">
        <td style="padding: 8px 0; color: #64748b; vertical-align: top;">Severity</td>
        <td style="padding: 8px 0;">
          <span style="background-color: {{severity_bg}}; color: {{severity_text}}; padding: 3px 12px; border-radius: 12px; font-size: 12px; font-weight: 600;">{{severity}}</span>
        </td>
      </tr>
    </table>
  </div>
</div>`,
		},
		{
			Key:      "telegram_message",
			Title:    "Template Notifikasi Telegram",
			Category: "delivery",
			Vars:     []string{"{{workspace}}", "{{case_name}}", "{{tenant}}", "{{severity}}", "{{classification}}", "{{iris_case_id}}", "{{ticket_number}}"},
			Content:  `[Diptera {{workspace}}] {{case_name}} | Tenant: {{tenant}} | Tiket: {{ticket_number}} | Severity: {{severity}} | Class: {{classification}} | IRIS: #{{iris_case_id}}`,
		},
		{
			Key:      "pdf_css",
			Title:    "Stylesheet PDF Gotenberg (ACAD CSIRT)",
			Category: "delivery",
			Vars:     []string{},
			Content:  "/* Optional custom CSS overrides appended after the official ACAD CSIRT PDF stylesheet */",
		},
	}
}

// DefaultPromptTemplateMap returns the default prompt templates keyed by template key.
func DefaultPromptTemplateMap() map[string]string {
	list := DefaultPromptTemplates()
	out := make(map[string]string, len(list))
	for _, p := range list {
		out[p.Key] = p.Content
	}
	return out
}

func seedPrompts(ctx context.Context, pool *pgxpool.Pool) error {
	prompts := DefaultPromptTemplates()

	var markerRaw []byte
	parityApplied := pool.QueryRow(ctx, `SELECT value_json FROM pipeline_configs WHERE key = 'n8n_prompt_parity_v1'`).Scan(&markerRaw) == nil && len(markerRaw) > 0

	for _, p := range prompts {
		vb, _ := json.Marshal(p.Vars)
		if !parityApplied {
			var curVer int
			var curContent string
			err := pool.QueryRow(ctx, `SELECT current_version, content FROM prompt_templates WHERE key = $1`, p.Key).Scan(&curVer, &curContent)
			if err != nil {
				if _, iErr := pool.Exec(ctx, `
					INSERT INTO prompt_templates (key, title, category, current_version, content, variables_json, updated_by)
					VALUES ($1, $2, $3, 1, $4, $5::jsonb, 'system_n8n_parity')
					ON CONFLICT (key) DO NOTHING`,
					p.Key, p.Title, p.Category, p.Content, string(vb)); iErr != nil {
					return fmt.Errorf("seed prompt %s: %w", p.Key, iErr)
				}
				if _, vErr := pool.Exec(ctx, `
					INSERT INTO prompt_template_versions (template_key, version_num, content, change_note, updated_by)
					VALUES ($1, 1, $2, 'Initial 1:1 n8n ACAD CSIRT seed', 'system_n8n_parity')
					ON CONFLICT (template_key, version_num) DO NOTHING`,
					p.Key, p.Content); vErr != nil {
					return fmt.Errorf("seed prompt version %s: %w", p.Key, vErr)
				}
			} else if curContent != p.Content {
				nextVer := curVer + 1
				if _, uErr := pool.Exec(ctx, `
					UPDATE prompt_templates
					SET title = $1, category = $2, content = $3, variables_json = $4::jsonb,
					    current_version = $5, updated_by = 'system_n8n_parity', updated_at = NOW()
					WHERE key = $6`,
					p.Title, p.Category, p.Content, string(vb), nextVer, p.Key); uErr != nil {
					return fmt.Errorf("upgrade prompt %s: %w", p.Key, uErr)
				}
				if _, vErr := pool.Exec(ctx, `
					INSERT INTO prompt_template_versions (template_key, version_num, content, change_note, updated_by)
					VALUES ($1, $2, $3, 'Migrasi template resmi 1:1 n8n ACAD CSIRT', 'system_n8n_parity')
					ON CONFLICT (template_key, version_num) DO NOTHING`,
					p.Key, nextVer, p.Content); vErr != nil {
					return fmt.Errorf("upgrade prompt version %s: %w", p.Key, vErr)
				}
			}
			continue
		}

		if _, err := pool.Exec(ctx, `
			INSERT INTO prompt_templates (key, title, category, current_version, content, variables_json, updated_by)
			VALUES ($1, $2, $3, 1, $4, $5::jsonb, 'system_n8n_parity')
			ON CONFLICT (key) DO NOTHING`,
			p.Key, p.Title, p.Category, p.Content, string(vb)); err != nil {
			return fmt.Errorf("seed prompt %s: %w", p.Key, err)
		}
		if _, err := pool.Exec(ctx, `
			INSERT INTO prompt_template_versions (template_key, version_num, content, change_note, updated_by)
			VALUES ($1, 1, $2, 'Initial 1:1 n8n ACAD CSIRT seed', 'system_n8n_parity')
			ON CONFLICT (template_key, version_num) DO NOTHING`,
			p.Key, p.Content); err != nil {
			return fmt.Errorf("seed prompt version %s: %w", p.Key, err)
		}
	}

	if !parityApplied {
		_, _ = pool.Exec(ctx, `
			INSERT INTO pipeline_configs (key, value_json, updated_by)
			VALUES ('n8n_prompt_parity_v1', '{"applied":true}'::jsonb, 'system_n8n_parity')
			ON CONFLICT (key) DO NOTHING`)
	}

	var markerV2 []byte
	parityV2Applied := pool.QueryRow(ctx, `SELECT value_json FROM pipeline_configs WHERE key = 'n8n_prompt_parity_v2'`).Scan(&markerV2) == nil && len(markerV2) > 0
	if !parityV2Applied {
		syncKeys := map[string]bool{
			"report_template_body":   true,
			"report_structure_rules": true,
			"stage3_qwen_revision":   true,
		}
		for _, p := range prompts {
			if !syncKeys[p.Key] {
				continue
			}
			var curVer int
			var curContent, updatedBy string
			if err := pool.QueryRow(ctx, `
				SELECT current_version, content, COALESCE(updated_by,'')
				FROM prompt_templates WHERE key = $1`, p.Key).Scan(&curVer, &curContent, &updatedBy); err != nil {
				continue
			}
			// Preserve any manual customizations done by operators in Pipeline Studio
			if updatedBy != "" && updatedBy != "system" && updatedBy != "system_n8n_parity" {
				continue
			}
			if curContent == p.Content {
				continue
			}
			vb, _ := json.Marshal(p.Vars)
			nextVer := curVer + 1
			if _, uErr := pool.Exec(ctx, `
				UPDATE prompt_templates
				SET title = $1, category = $2, content = $3, variables_json = $4::jsonb,
				    current_version = $5, updated_by = 'system_n8n_parity', updated_at = NOW()
				WHERE key = $6`,
				p.Title, p.Category, p.Content, string(vb), nextVer, p.Key); uErr != nil {
				return fmt.Errorf("upgrade prompt v2 %s: %w", p.Key, uErr)
			}
			if _, vErr := pool.Exec(ctx, `
				INSERT INTO prompt_template_versions (template_key, version_num, content, change_note, updated_by)
				VALUES ($1, $2, $3, 'Migrasi parity v2: format Prioritas Remediasi & Section 6', 'system_n8n_parity')
				ON CONFLICT (template_key, version_num) DO NOTHING`,
				p.Key, nextVer, p.Content); vErr != nil {
				return fmt.Errorf("upgrade prompt v2 version %s: %w", p.Key, vErr)
			}
		}
		_, _ = pool.Exec(ctx, `
			INSERT INTO pipeline_configs (key, value_json, updated_by)
			VALUES ('n8n_prompt_parity_v2', '{"applied":true}'::jsonb, 'system_n8n_parity')
			ON CONFLICT (key) DO NOTHING`)
	}
	return nil
}
