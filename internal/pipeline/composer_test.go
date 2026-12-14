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

func TestBuildChronologyRowsN8NParity(t *testing.T) {
	// Exact Gambar 4 parity: 209.38.248.17 (1x -> /graphql/api, 404) + 34.150.86.198 (2x -> /, 400)
	// Targeting agent "server-wicida" (157.245.206.186) under tenant "wicida". Tenant name must NEVER appear in Target column.
	raw := `[
		{"_id":"ev1","timestamp":"2026-12-11T08:31:34+07:00","rule":{"id":"31101","level":5,"description":"Web server 400 error code."},"agent":{"id":"007","name":"server-wicida","ip":"157.245.206.186"},"data":{"srcip":"209.38.248.17","dstip":"157.245.206.186","url":"/graphql/api","status":"404"}},
		{"_id":"ev2","timestamp":"2026-12-11T07:53:58+07:00","rule":{"id":"31101","level":10,"description":"Web server 400 error code."},"agent":{"id":"007","name":"server-wicida","ip":"157.245.206.186"},"data":{"srcip":"34.150.86.198","dstip":"157.245.206.186","url":"/","status":"400"}},
		{"_id":"ev3","timestamp":"2026-12-11T07:53:58+07:00","rule":{"id":"31101","level":10,"description":"Web server 400 error code."},"agent":{"id":"007","name":"server-wicida","ip":"157.245.206.186"},"data":{"srcip":"34.150.86.198","dstip":"157.245.206.186","url":"/","status":"400"}}
	]`
	batch, err := ParseRawAlerts(raw)
	if err != nil {
		t.Fatalf("ParseRawAlerts failed: %v", err)
	}
	clsCtx := ClassifyBatch("wicida", batch, 0)
	origin := ClassifySourceAddresses(batch.SourceIPs, batch.TargetIPs)

	rows := BuildChronologyRows(clsCtx, batch)
	expected1 := "| 11/12/2026 08:31:34 WIB | 209.38.248.17 | 157.245.206.186 | 404 | 1 event berindikasi pemindaian endpoint web: `/graphql/api` (1x). |"
	expected2 := "| 11/12/2026 07:53:58 WIB s/d 11/12/2026 07:53:58 WIB | 34.150.86.198 | 157.245.206.186 | 400 | 2 event berindikasi pemindaian endpoint web: `/` (2x). |"
	if !strings.Contains(rows, expected1) {
		t.Fatalf("row 1 mismatch.\nwant: %s\ngot:\n%s", expected1, rows)
	}
	if !strings.Contains(rows, expected2) {
		t.Fatalf("row 2 mismatch.\nwant: %s\ngot:\n%s", expected2, rows)
	}
	if strings.Contains(strings.ToLower(rows), "wicida") || strings.Contains(rows, "`209.38.248.17`") {
		t.Fatalf("chronology must use raw IP without backticks and never leak tenant name into Target:\n%s", rows)
	}

	detail := BuildDetailAlertRows(clsCtx, batch, origin)
	if !strings.Contains(detail, "| Level | 10 |") {
		t.Fatalf("expected numeric level 10 in detail table, got:\n%s", detail)
	}
	if !strings.Contains(detail, "| Agent Terdampak | server-wicida (IP: 157.245.206.186) |") {
		t.Fatalf("expected n8n plain Agent Terdampak, got:\n%s", detail)
	}
	if hdr := FormatDisplayAgentHeader(clsCtx, batch); hdr != "server-wicida" {
		t.Fatalf("expected plain header agent server-wicida without backticks, got %q", hdr)
	}
}

func TestComposeACADReportFillsEmptyStage3CIAFromStage2AndFallback(t *testing.T) {
	sample := `[{"timestamp":"2026-12-10T10:15:30+07:00","rule":{"id":"31104","level":10,"description":"Web probing"},"agent":{"id":"012","name":"SADS_INSTIKIBALI","ip":"10.20.30.15"},"data":{"srcip":"185.220.101.45","dstip":"10.20.30.15","dstport":"443","url":"/admin","method":"GET","status":"401"}}]`
	batch, err := ParseRawAlerts(sample)
	if err != nil {
		t.Fatalf("ParseRawAlerts failed: %v", err)
	}
	clsCtx := ClassifyBatch("instikibali", batch, 75)
	origin := ClassifySourceAddresses(batch.SourceIPs, batch.TargetIPs)

	customHeader := `#SECURITY OPERATIONS CENTER - LEVEL 1 INCIDENT REPORT
{{classification_banner}}
---
| Nomor Tiket | {{ticket_number}} | Severity | {{severity}} |`
	customBody := `{{workspace_header}}

**1. RINGKASAN INSIDEN**

{{incident_summary}}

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
{{classification}}`

	vars := ComposeVars{
		Workspace:        "asoc",
		TicketNumber:     "ASOC-9001",
		IRISCaseID:       "900001",
		OrganizationName: "InstikiBali",
		LockedSeverity:   clsCtx.Severity,
		CaseContext:      clsCtx,
		Batch:            batch,
		Origin:           origin,
		HeaderTemplate:   customHeader,
		BodyTemplate:     customBody,
	}

	// Stage 3 returns empty/placeholder CIA reasons & business impact; Stage 2 has valid CIA reasons -> Stage 2 fills gaps.
	stage2JSON := `{"verdict":{"classification":"True Positive","severity":"Medium","incident_category":"Web Probing","outcome_impact":"Diblokir 401","correlation":"1 IP eksternal"},"case_title":"Web Probing on SADS_INSTIKIBALI","incident_summary":"Terdeteksi upaya probing endpoint administratif pada SADS_INSTIKIBALI dari 185.220.101.45.","technical_analysis":["Paragraf analisis teknis pertama terkait akses HTTP 401.","Paragraf analisis teknis kedua dari IP eksternal."],"cia_assessment":{"confidentiality":{"level":"HIGH","reason":"Akses ke panel admin dapat mengekspos kredensial atau data pengguna."},"integrity":{"level":"MEDIUM","reason":"Endpoint administratif berisiko dimodifikasi jika autentikasi berhasil ditembus."},"availability":{"level":"LOW","reason":"Tidak ada indikasi gangguan ketersediaan layanan."},"business_impact_scenario":"Risiko pengambilalihan akun admin jika brute-force berhasil.","remediation_priority":"P2 - High"},"recommendations":["Batasi akses endpoint admin hanya ke IP internal yang tepercaya."]}`
	stage3BlankCIA := `{"verdict":{"classification":"True Positive","severity":"Medium","incident_category":"Web Probing","outcome_impact":"-","correlation":""},"case_title":"Web Probing on SADS_INSTIKIBALI","incident_summary":"Terdeteksi upaya probing endpoint administratif pada SADS_INSTIKIBALI dari 185.220.101.45 dengan respon 401.","technical_analysis":["Analisis teknis terverifikasi terhadap endpoint administratif.","Korelasi volume permintaan menunjukkan pemindaian aktif."],"cia_assessment":{"confidentiality":{"level":"MEDIUM","reason":"-"},"integrity":{"level":"MEDIUM","reason":""},"availability":{"level":"LOW","reason":"N/A"},"business_impact_scenario":"-","remediation_priority":""},"recommendations":["Aktifkan pembatasan rate limiting pada endpoint administratif."]}`

	res := ComposeACADReport(vars, stage3BlankCIA, stage2JSON)
	for _, want := range []string{
		"Akses ke panel admin dapat mengekspos kredensial",
		"Endpoint administratif berisiko dimodifikasi",
		"Tidak ada indikasi gangguan ketersediaan layanan",
		"Risiko pengambilalihan akun admin jika brute-force berhasil.",
		"P2 - High",
	} {
		if !strings.Contains(res.Markdown, want) {
			t.Fatalf("expected merged Stage 2 CIA content %q in markdown, got:\n%s", want, res.Markdown)
		}
	}

	// Both Stage 3 and Stage 2 have blank CIA fields -> deterministic fallback must still populate every line!
	res2 := ComposeACADReport(vars, stage3BlankCIA, stage3BlankCIA)
	if strings.Contains(res2.Markdown, "[ MEDIUM ] -\n") || strings.Contains(res2.Markdown, "| - |") || strings.Contains(res2.Markdown, "|  |") {
		t.Fatalf("expected non-empty deterministic fallback in Section 6, got:\n%s", res2.Markdown)
	}
	if !strings.Contains(res2.Markdown, "Dampak kerahasiaan dievaluasi") || !strings.Contains(res2.Markdown, "Potensi paparan data") {
		t.Fatalf("expected fallback CIA reason & business impact scenario in Section 6, got:\n%s", res2.Markdown)
	}
}

func TestRankAttackerIPsPrioritizesExternalMaliciousAndHighVolume(t *testing.T) {
	// IP order in alerts: target-like internal IP, low-threat noisy IP (2 hits), low-threat 1 hit, high-threat malicious IP (1 hit), super noisy IP (4 hits)
	raw := `[
		{"timestamp":"2026-12-10T10:00:00+07:00","rule":{"id":"31101","level":10,"description":"Web probe"},"agent":{"id":"01","name":"web-1","ip":"103.10.10.5"},"data":{"srcip":"103.10.10.5","dstip":"103.10.10.5","url":"/a","status":"404"}},
		{"timestamp":"2026-12-10T10:00:01+07:00","rule":{"id":"31101","level":10,"description":"Web probe"},"agent":{"id":"01","name":"web-1","ip":"103.10.10.5"},"data":{"srcip":"198.51.100.20","dstip":"103.10.10.5","url":"/b","status":"404"}},
		{"timestamp":"2026-12-10T10:00:02+07:00","rule":{"id":"31101","level":10,"description":"Web probe"},"agent":{"id":"01","name":"web-1","ip":"103.10.10.5"},"data":{"srcip":"198.51.100.20","dstip":"103.10.10.5","url":"/b","status":"404"}},
		{"timestamp":"2026-12-10T10:00:03+07:00","rule":{"id":"31101","level":10,"description":"Web probe"},"agent":{"id":"01","name":"web-1","ip":"103.10.10.5"},"data":{"srcip":"45.155.205.99","dstip":"103.10.10.5","url":"/admin","status":"401"}},
		{"timestamp":"2026-12-10T10:00:04+07:00","rule":{"id":"31101","level":10,"description":"Web probe"},"agent":{"id":"01","name":"web-1","ip":"103.10.10.5"},"data":{"srcip":"203.0.113.80","dstip":"103.10.10.5","url":"/c","status":"404"}},
		{"timestamp":"2026-12-10T10:00:05+07:00","rule":{"id":"31101","level":10,"description":"Web probe"},"agent":{"id":"01","name":"web-1","ip":"103.10.10.5"},"data":{"srcip":"203.0.113.80","dstip":"103.10.10.5","url":"/d","status":"404"}},
		{"timestamp":"2026-12-10T10:00:06+07:00","rule":{"id":"31101","level":10,"description":"Web probe"},"agent":{"id":"01","name":"web-1","ip":"103.10.10.5"},"data":{"srcip":"203.0.113.80","dstip":"103.10.10.5","url":"/e","status":"404"}},
		{"timestamp":"2026-12-10T10:00:07+07:00","rule":{"id":"31101","level":10,"description":"Web probe"},"agent":{"id":"01","name":"web-1","ip":"103.10.10.5"},"data":{"srcip":"203.0.113.80","dstip":"103.10.10.5","url":"/f","status":"404"}}
	]`
	batch, err := ParseRawAlerts(raw)
	if err != nil {
		t.Fatalf("ParseRawAlerts failed: %v", err)
	}
	intel := map[string]enrich.IPIntel{
		"45.155.205.99": {IP: "45.155.205.99", Score: 96, Country: "NL", ReputationSource: "abuseipdb"},
		"203.0.113.80":  {IP: "203.0.113.80", Score: 12, Country: "US", ReputationSource: "abuseipdb"},
		"198.51.100.20": {IP: "198.51.100.20", Score: 12, Country: "SG", ReputationSource: "abuseipdb"},
	}

	ips, ranked := RankAttackerIPs(batch, intel)
	if len(ips) != 3 {
		t.Fatalf("expected 3 external attacker IPs (excluding target 103.10.10.5), got %v", ips)
	}
	// 1st: highest danger score (45.155.205.99, score 96)
	// 2nd: tied score 12, higher hits (203.0.113.80, 4 hits vs 198.51.100.20, 2 hits)
	if ips[0] != "45.155.205.99" || ips[1] != "203.0.113.80" || ips[2] != "198.51.100.20" {
		t.Fatalf("unexpected ranking order: got %v, want [45.155.205.99 203.0.113.80 198.51.100.20]", ips)
	}
	if ranked[1].Hits != 4 || ranked[2].Hits != 2 {
		t.Fatalf("expected raw pre-dedup hit counts preserved (4, 2), got %d, %d", ranked[1].Hits, ranked[2].Hits)
	}
}

func TestComposeACADReport_PriorityNormalizationBreakAndMandatoryHash(t *testing.T) {
	sample := `[{"timestamp":"2026-12-14T10:00:00+07:00","rule":{"id":"31101","level":7,"description":"Web probing"},"agent":{"id":"012","name":"web-sgu-01","ip":"10.20.30.15"},"data":{"srcip":"34.128.104.90","dstip":"10.20.30.15","dstport":"443","url":"/admin","method":"GET","status":"403"}}]`
	batch, err := ParseRawAlerts(sample)
	if err != nil {
		t.Fatalf("ParseRawAlerts failed: %v", err)
	}
	clsCtx := ClassifyBatch("sgu", batch, 36)
	origin := ClassifySourceAddresses(batch.SourceIPs, batch.TargetIPs)

	customHeader := `#SECURITY OPERATIONS CENTER - LEVEL 1 INCIDENT REPORT`
	// Include older single-newline template shape to verify composer enforces paragraph break before {{remediation_priority}}
	customBody := `{{workspace_header}}

**1. RINGKASAN INSIDEN**

{{incident_summary}}

**4. {{section4_heading}}**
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
{{classification}}`

	// AI returned "P3 - Perbaikan preventif terhadap konfigurasi WAF..." without explaining "Medium (Investigasi dan perbaikan terjadwal)"
	stage3ShortPriority := `{"verdict":{"classification":"True Positive","severity":"Medium","incident_category":"Web Probing","outcome_impact":"Diblokir 403","correlation":"1 IP eksternal"},"case_title":"Web Probing on web-sgu-01","incident_summary":"Terdeteksi probing pada web-sgu-01 oleh 34.128.104.90.","technical_analysis":["Paragraf teknis pertama.","Paragraf teknis kedua."],"cia_assessment":{"confidentiality":{"level":"LOW","reason":"Ditolak 403."},"integrity":{"level":"LOW","reason":"Tidak ada modifikasi."},"availability":{"level":"LOW","reason":"Layanan stabil."},"business_impact_scenario":"Jika berhasil dieksploitasi berpotensi kebocoran konfigurasi.","remediation_priority":"P3 - Perbaikan preventif terhadap konfigurasi WAF dan sanitasi input URI."},"recommendations":["Terapkan aturan WAF yang lebih ketat pada endpoint admin."]}`

	res := ComposeACADReport(ComposeVars{
		Workspace:        "asoc",
		TicketNumber:     "ASOC-9999",
		IRISCaseID:       "9999",
		OrganizationName: "Swiss German University",
		LockedSeverity:   "Medium",
		CaseContext:      clsCtx,
		Batch:            batch,
		Origin:           origin,
		IPIntel: map[string]enrich.IPIntel{
			"34.128.104.90": {
				IP:               "34.128.104.90",
				Score:            36,
				Country:          "ID",
				ASN:              "AS396982",
				ISP:              "Google LLC",
				ReputationSource: "abuseipdb",
			},
		},
		HeaderTemplate: customHeader,
		BodyTemplate:   customBody,
	}, stage3ShortPriority, "")

	wantPriority := "2. Prioritas Remediasi\n\nP3 - Medium (Investigasi dan perbaikan terjadwal) — Perbaikan preventif terhadap konfigurasi WAF dan sanitasi input URI."
	if !strings.Contains(res.Markdown, wantPriority) {
		t.Fatalf("expected expanded remediation priority with blank line break:\nwant: %q\ngot:\n%s", wantPriority, res.Markdown)
	}
	if !strings.Contains(res.Markdown, "| IPv4 | 34.128.104.90 | Indonesia (AS396982 Google LLC) | 36% [Suspicious / Moderate Risk] | Threat Intel AbuseIPDB: Suspicious / Moderate Risk |") {
		t.Fatalf("expected n8n-formatted IoC IP row in composed markdown, got:\n%s", res.Markdown)
	}
	if !strings.Contains(res.Markdown, "| Hash | Tidak ditemukan indicator terkait | N/A | N/A | N/A |") {
		t.Fatalf("expected mandatory Hash row in composed markdown, got:\n%s", res.Markdown)
	}
	if !strings.Contains(res.Markdown, "Catatan: Reputasi dan geolokasi ditampilkan dari hasil intelligence check; nilai yang tidak tersedia tetap ditandai N/A.") {
		t.Fatalf("expected n8n threat_intel_note footnote, got:\n%s", res.Markdown)
	}
}
