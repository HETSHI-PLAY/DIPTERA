package pipeline

import (
	"strings"
	"testing"

	"github.com/HETSHI-PLAY/diptera/internal/enrich"
)

func TestComposeACADReportStageFallbackAndTemplates(t *testing.T) {
	sample := `[{"timestamp":"2026-12-10T10:15:30+07:00","rule":{"id":"31104","level":12,"description":"Common web attack (SQL injection attempt)","groups":["web","attack"],"mitre":{"id":["T1190"],"technique":["Exploit Public-Facing Application"],"tactic":["Initial Access"]}},"agent":{"id":"012","name":"prod-web-01","ip":"10.20.30.15"},"data":{"srcip":"185.220.101.45","dstip":"10.20.30.15","dstport":"443","url":"/api/auth","method":"POST","status":"403"}}]`
	batch, err := ParseRawAlerts(sample)
	if err != nil {
		t.Fatalf("ParseRawAlerts failed: %v", err)
	}
	clsCtx := ClassifyBatch("SGU", batch, 98)
	origin := ClassifySourceAddresses(batch.SourceIPs, batch.TargetIPs)

	customHeader := "#SECURITY OPERATIONS CENTER - LEVEL 1 INCIDENT REPORT  \n{{classification_banner}}   \n---\n\n| Nomor Tiket | {{ticket_number}} | Severity | {{severity}} |\n| :---- | :---- | :---- | :---- |\n| **Tanggal & Waktu** | {{report_creation_time_wib}} | **Status** | {{case_status}} |\n| **Organisasi Target** | {{organization_name}} | **Sumber Deteksi** | Wazuh SIEM |\n| **Nama Agent** | {{affected_agent_header}} | **Klasifikasi** | {{classification}} |"
	customBody := "{{workspace_header}}\n\n**1. RINGKASAN INSIDEN**\n\n{{incident_summary}}\n\n**2. DETAIL ALERT**\n\n| Field | Detail |\n| ----- | ----- |\n{{detail_alert_rows}}\n\n**3. KRONOLOGI INVESTIGASI**\n\n| Tanggal & Waktu | Sumber | Target | Status | Detail |\n| ----- | ----- | ----- | ----- | ----- |\n{{chronology_rows}}\n\n**4. {{section4_heading}}**\n**1. {{ioa_subheading}}**\n\n| Tipe IoA | Nilai | Keterangan |\n| ----- | ----- | ----- |\n{{ioa_rows}}\n\n**2. INDIKATOR KOMPROMI (IOC)**\n\n| Tipe IoC | Nilai | Negara (ASN) | AbuseIPDB | Keterangan |\n| ----- | ----- | ----- | ----- | ----- |\n{{ioc_rows}}\n\n| * | Catatan: {{threat_intel_note}} |\n| :---- | :---- |\n\n**5. ANALISIS TEKNIS**\n\n{{technical_analysis}}\n\n**6. DAMPAK BISNIS**\n1. Tinjauan CIA Triad\n- *Confidentiality:* [ {{cia_c_level}} ] - {{cia_c_reason}}\n- *Integrity:* [ {{cia_i_level}} ] - {{cia_i_reason}}\n- *Availability:* [ {{cia_a_level}} ] - {{cia_a_reason}}\n\n| {{impact_box_header}} : |\n| :---- |\n| {{business_impact_scenario}} |\n\n2. Prioritas Remediasi\n{{remediation_priority}}\n\n**7. REKOMENDASI & TINDAKAN PERBAIKAN**\n\n| No. | Tindakan Rekomendasi |\n| ----- | ----- |\n{{recommendation_rows}}\n\n**8. KESIMPULAN**\n\n| Parameter | Status |\n| ----- | ----- |\n| Klasifikasi Final | {{classification}} |\n| Kategori Insiden | {{incident_category}} |\n| Outcome Dampak | {{outcome_impact}} |\n| Status Insiden | {{case_status}} |\n| Korelasi | {{correlation}} |\n\n— end of document —\n<!-- CUSTOM_MARKER_OK -->"

	vars := ComposeVars{
		Workspace:        "asoc",
		TicketNumber:     "ASOC-0007",
		IRISCaseID:       "3789",
		OrganizationName: "Swiss German University",
		LockedSeverity:   clsCtx.Severity,
		CaseContext:      clsCtx,
		Batch:            batch,
		Origin:           origin,
		IPIntel:          map[string]enrich.IPIntel{"185.220.101.45": {IP: "185.220.101.45", Score: 98, Country: "DE", ASN: "AS205100"}},
		HeaderTemplate:   customHeader,
		BodyTemplate:     customBody,
	}

	// Stage 3 invalid JSON must fall back to Stage 2 valid JSON, hard-locking severity to Wazuh's High.
	stage2JSON := `{"verdict":{"classification":"True Positive","severity":"Critical","incident_category":"SQL Injection","outcome_impact":"Diblokir WAF 403","correlation":"1 IP eksternal"},"case_title":"SQL Injection on /api/auth on prod-web-01","incident_summary":"Terdeteksi upaya SQL injection pada prod-web-01 dari 185.220.101.45.","technical_analysis":["Paragraf teknis 1 terhadap /api/auth.","Paragraf teknis 2 dari 185.220.101.45."],"cia_assessment":{"confidentiality":{"level":"HIGH","reason":"Data auth"},"integrity":{"level":"HIGH","reason":"DB risk"},"availability":{"level":"LOW","reason":"Terblokir 403"},"business_impact_scenario":"Risiko akses DB tidak sah","remediation_priority":"P2 - High"},"recommendations":["Audit WAF rule dan validasi query parameter pada endpoint /api/auth."]}`

	res := ComposeACADReport(vars, "invalid json output", stage2JSON)
	if res.AISource != "stage2_fallback" {
		t.Fatalf("expected stage2_fallback, got %s", res.AISource)
	}
	if !strings.HasPrefix(res.CaseName, "[HIGH] ") || strings.Contains(res.CaseName, "[True Positive]") {
		t.Fatalf("expected n8n [HIGH] prefix without [True Positive], got %q", res.CaseName)
	}
	if res.SeverityID != 5 {
		t.Fatalf("expected n8n High IRIS severity_id=5, got %d", res.SeverityID)
	}
	for _, must := range []string{"**1. RINGKASAN INSIDEN**", "**2. DETAIL ALERT**", "**3. KRONOLOGI INVESTIGASI**", "**4. ", "**5. ANALISIS TEKNIS**", "**6. DAMPAK BISNIS**", "**7. REKOMENDASI & TINDAKAN PERBAIKAN**", "**8. KESIMPULAN**", "185.220.101.45", "ASOC-0007", "<!-- CUSTOM_MARKER_OK -->", "— end of document —"} {
		if !strings.Contains(res.Markdown, must) {
			t.Fatalf("expected %q in composed markdown", must)
		}
	}

	// Both invalid JSON -> deterministic fallback still succeeds cleanly.
	fb := ComposeACADReport(vars, "", "not-json")
	if fb.AISource != "deterministic_fallback" || !strings.Contains(fb.Markdown, "**8. KESIMPULAN**") {
		t.Fatalf("unexpected deterministic fallback: src=%s", fb.AISource)
	}
}
