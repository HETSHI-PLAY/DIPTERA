package pipeline

import (
	"fmt"
	"regexp"
	"strings"

	"github.com/HETSHI-PLAY/diptera/internal/ai"
	"github.com/HETSHI-PLAY/diptera/internal/enrich"
)

// AIReportVerdict mirrors the n8n Free-Reasoning verdict object.
type AIReportVerdict struct {
	Classification   string `json:"classification"`
	Severity         string `json:"severity"`
	IncidentCategory string `json:"incident_category"`
	OutcomeImpact    string `json:"outcome_impact"`
	Correlation      string `json:"correlation"`
	Rationale        string `json:"rationale"`
}

// CIAPillar mirrors a single C/I/A assessment pillar.
type CIAPillar struct {
	Level  string `json:"level"`
	Reason string `json:"reason"`
}

// CIAAssessment mirrors n8n cia_assessment JSON schema.
type CIAAssessment struct {
	Confidentiality        CIAPillar `json:"confidentiality"`
	Integrity              CIAPillar `json:"integrity"`
	Availability           CIAPillar `json:"availability"`
	BusinessImpactScenario string    `json:"business_impact_scenario"`
	RemediationPriority    string    `json:"remediation_priority"`
}

// AIReportNarrative mirrors the exact n8n Free-Reasoning structured output schema.
type AIReportNarrative struct {
	Verdict           AIReportVerdict `json:"verdict"`
	CaseTitle         string          `json:"case_title"`
	IncidentSummary   string          `json:"incident_summary"`
	TechnicalAnalysis []string        `json:"technical_analysis"`
	CIAAssessment     CIAAssessment   `json:"cia_assessment"`
	Recommendations   []string        `json:"recommendations"`
}

// ComposeVars provides system-verified dossier facts and DB templates to ComposeACADReport.
type ComposeVars struct {
	Workspace        string
	TicketNumber     string
	IRISCaseID       string
	OrganizationName string
	LockedSeverity   string // Low | Medium | High | Critical
	CaseContext      CaseContext
	Batch            BatchParseResult
	Origin           SourceOriginInfo
	IPIntel          map[string]enrich.IPIntel
	HashIntel        map[string]enrich.HashIntel
	HeaderTemplate   string
	BodyTemplate     string
}

// ComposeResult holds the final assembled ACAD CSIRT Markdown and resolved metadata.
type ComposeResult struct {
	Markdown       string
	CaseName       string
	Classification string
	Severity       string
	SeverityID     int
	AISource       string
	Warnings       []string
}

var (
	stripLeadingBracketsRe = regexp.MustCompile(`^(?:\[\s*[A-Za-z]+\s*\]\s*)+`)
	stripLeadingTPFPRe     = regexp.MustCompile(`(?i)^\[(?:True|False)\s+Positive\]\s*`)
	stripNumPrefixRe       = regexp.MustCompile(`^(?:\(?\d+[.)\]]\s*)+`)
	stripBulletPrefixRe    = regexp.MustCompile(`^(?:[-*•]\s*)+`)
	stripCIALevelPrefixRe  = regexp.MustCompile(`(?i)^\s*(?:\[\s*(?:LOW|MEDIUM|HIGH|CRITICAL)\s*\]|\b(?:LOW|MEDIUM|HIGH|CRITICAL)\b)\s*[-:—:]?\s*`)
	leadCIALevelCaptureRe  = regexp.MustCompile(`(?is)^\s*(?:\[\s*(LOW|MEDIUM|HIGH|CRITICAL)\s*\]|\b(LOW|MEDIUM|HIGH|CRITICAL)\b)\s*[-:—:]?\s*(.*)$`)
	headingPrefixRe        = regexp.MustCompile(`(?m)^\s{0,3}#{1,6}\s*`)
	extractIPv4Re          = regexp.MustCompile(`\b(?:\d{1,3}\.){3}\d{1,3}\b`)
	extractCVERe           = regexp.MustCompile(`(?i)\bCVE-\d{4}-\d{4,7}\b`)
	priorityCodeLeadRe     = regexp.MustCompile(`(?i)^\s*(P[1-4])\b\s*[-—–:]?\s*(.*)$`)
	priorityTierLeadRe     = regexp.MustCompile(`(?i)^(Critical|High|Medium|Low)\b(?:\s*\([^)]*\))?\s*[-—–:]?\s*(.*)$`)
	priorityBreakFixRe     = regexp.MustCompile(`(?m)^(\s*2\.\s*Prioritas Remediasi)[ \t]*\n([^\n])`)
)

// ParseReportNarrative extracts and validates AIReportNarrative from raw Ollama Stage 2/3 output.
func ParseReportNarrative(raw string) (*AIReportNarrative, bool) {
	obj, ok := ai.ParseJSONSafe(raw)
	if !ok {
		return nil, false
	}

	var out AIReportNarrative

	if vMap, ok := obj["verdict"].(map[string]any); ok {
		out.Verdict.Classification, _ = vMap["classification"].(string)
		out.Verdict.Severity, _ = vMap["severity"].(string)
		out.Verdict.IncidentCategory, _ = vMap["incident_category"].(string)
		out.Verdict.OutcomeImpact, _ = vMap["outcome_impact"].(string)
		out.Verdict.Correlation, _ = vMap["correlation"].(string)
		out.Verdict.Rationale, _ = vMap["rationale"].(string)
	}
	if s, ok := obj["case_title"].(string); ok {
		out.CaseTitle = s
	}
	if s, ok := obj["incident_summary"].(string); ok {
		out.IncidentSummary = s
	}

	// Support array of strings, numbered object, or multi-paragraph string
	switch tech := obj["technical_analysis"].(type) {
	case []any:
		for _, item := range tech {
			if ps, ok := item.(string); ok {
				if c := cleanNarrativePara(ps); len(c) >= 15 {
					out.TechnicalAnalysis = append(out.TechnicalAnalysis, c)
				}
			}
		}
	case map[string]any:
		for _, val := range tech {
			if ps, ok := val.(string); ok {
				if c := cleanNarrativePara(ps); len(c) >= 15 {
					out.TechnicalAnalysis = append(out.TechnicalAnalysis, c)
				}
			}
		}
	case string:
		for _, chunk := range strings.Split(tech, "\n\n") {
			if c := cleanNarrativePara(chunk); len(c) >= 15 {
				out.TechnicalAnalysis = append(out.TechnicalAnalysis, c)
			}
		}
	}

	if ciaMap, ok := obj["cia_assessment"].(map[string]any); ok {
		out.CIAAssessment.Confidentiality = parseCIAPillar(ciaMap["confidentiality"])
		out.CIAAssessment.Integrity = parseCIAPillar(ciaMap["integrity"])
		out.CIAAssessment.Availability = parseCIAPillar(ciaMap["availability"])
		out.CIAAssessment.BusinessImpactScenario = firstMapString(ciaMap, "business_impact_scenario", "business_impact", "impact_scenario", "dampak_bisnis")
		out.CIAAssessment.RemediationPriority = firstMapString(ciaMap, "remediation_priority", "priority", "prioritas_remediasi")
	}
	if expMap, ok := obj["cia_explanations"].(map[string]any); ok {
		if isPlaceholderText(out.CIAAssessment.Confidentiality.Reason) {
			out.CIAAssessment.Confidentiality.Reason = firstMapString(expMap, "confidentiality", "Confidentiality", "C", "c")
		}
		if isPlaceholderText(out.CIAAssessment.Integrity.Reason) {
			out.CIAAssessment.Integrity.Reason = firstMapString(expMap, "integrity", "Integrity", "I", "i")
		}
		if isPlaceholderText(out.CIAAssessment.Availability.Reason) {
			out.CIAAssessment.Availability.Reason = firstMapString(expMap, "availability", "Availability", "A", "a")
		}
	}
	if isPlaceholderText(out.CIAAssessment.BusinessImpactScenario) {
		out.CIAAssessment.BusinessImpactScenario = firstMapString(obj, "business_impact_scenario", "business_impact", "dampak_bisnis")
	}
	if isPlaceholderText(out.CIAAssessment.RemediationPriority) {
		out.CIAAssessment.RemediationPriority = firstMapString(obj, "remediation_priority", "prioritas_remediasi")
	}

	if recs, ok := obj["recommendations"].([]any); ok {
		for _, item := range recs {
			if rs, ok := item.(string); ok {
				if c := cleanRecLine(rs); len(c) >= 10 {
					out.Recommendations = append(out.Recommendations, c)
				}
			}
		}
	}

	if len(strings.TrimSpace(out.IncidentSummary)) < 20 && len(out.TechnicalAnalysis) == 0 {
		return nil, false
	}
	return &out, true
}

func firstMapString(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if v, ok := m[k].(string); ok {
			if s := strings.TrimSpace(v); s != "" {
				return s
			}
		}
	}
	return ""
}

func isPlaceholderText(s string) bool {
	t := strings.ToLower(strings.TrimSpace(s))
	switch t {
	case "", "-", "--", "---", ".", "..", "...", "n/a", "na", "none", "null", "nil", "tidak ada", "kosong", "tidak diketahui", "(kosong)":
		return true
	}
	return len(t) <= 1
}

func pickMeaningful(vals ...string) string {
	for _, v := range vals {
		if !isPlaceholderText(v) {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func pickNarrativeReason(vals ...string) string {
	for _, v := range vals {
		c := cleanCIAReason(v)
		if !isPlaceholderText(c) && len(c) >= 6 {
			return c
		}
	}
	return ""
}

func parseCIAPillar(raw any) CIAPillar {
	switch tv := raw.(type) {
	case map[string]any:
		return CIAPillar{
			Level:  firstMapString(tv, "level", "rating", "severity", "score"),
			Reason: firstMapString(tv, "reason", "explanation", "description", "alasan", "rationale", "detail", "summary"),
		}
	case string:
		s := strings.TrimSpace(tv)
		if m := leadCIALevelCaptureRe.FindStringSubmatch(s); len(m) == 4 {
			lvl := nonEmptyStr(m[1], m[2])
			return CIAPillar{Level: lvl, Reason: strings.TrimSpace(m[3])}
		}
		return CIAPillar{Reason: s}
	default:
		return CIAPillar{}
	}
}

func mergeNarrativeWithFallbacks(primary, secondary *AIReportNarrative, fb AIReportNarrative) AIReportNarrative {
	if primary == nil && secondary == nil {
		return fb
	}
	var pVal, sVal AIReportNarrative
	if primary != nil {
		pVal = *primary
	}
	if secondary != nil {
		sVal = *secondary
	}

	tech := pVal.TechnicalAnalysis
	if len(tech) == 0 {
		tech = sVal.TechnicalAnalysis
	}
	if len(tech) == 0 {
		tech = fb.TechnicalAnalysis
	}

	recs := pVal.Recommendations
	if len(recs) == 0 {
		recs = sVal.Recommendations
	}
	if len(recs) == 0 {
		recs = fb.Recommendations
	}

	summary := pickMeaningful(pVal.IncidentSummary, sVal.IncidentSummary, fb.IncidentSummary)
	if len(summary) < 20 {
		summary = pickMeaningful(sVal.IncidentSummary, fb.IncidentSummary)
	}

	return AIReportNarrative{
		Verdict: AIReportVerdict{
			Classification:   pickMeaningful(pVal.Verdict.Classification, sVal.Verdict.Classification, fb.Verdict.Classification),
			Severity:         pickMeaningful(pVal.Verdict.Severity, sVal.Verdict.Severity, fb.Verdict.Severity),
			IncidentCategory: pickMeaningful(pVal.Verdict.IncidentCategory, sVal.Verdict.IncidentCategory, fb.Verdict.IncidentCategory),
			OutcomeImpact:    pickMeaningful(pVal.Verdict.OutcomeImpact, sVal.Verdict.OutcomeImpact, fb.Verdict.OutcomeImpact),
			Correlation:      pickMeaningful(pVal.Verdict.Correlation, sVal.Verdict.Correlation, fb.Verdict.Correlation),
			Rationale:        pickMeaningful(pVal.Verdict.Rationale, sVal.Verdict.Rationale, fb.Verdict.Rationale),
		},
		CaseTitle:         pickMeaningful(pVal.CaseTitle, sVal.CaseTitle, fb.CaseTitle),
		IncidentSummary:   summary,
		TechnicalAnalysis: tech,
		CIAAssessment: CIAAssessment{
			Confidentiality: CIAPillar{
				Level:  pickMeaningful(pVal.CIAAssessment.Confidentiality.Level, sVal.CIAAssessment.Confidentiality.Level, fb.CIAAssessment.Confidentiality.Level),
				Reason: pickNarrativeReason(pVal.CIAAssessment.Confidentiality.Reason, sVal.CIAAssessment.Confidentiality.Reason, fb.CIAAssessment.Confidentiality.Reason),
			},
			Integrity: CIAPillar{
				Level:  pickMeaningful(pVal.CIAAssessment.Integrity.Level, sVal.CIAAssessment.Integrity.Level, fb.CIAAssessment.Integrity.Level),
				Reason: pickNarrativeReason(pVal.CIAAssessment.Integrity.Reason, sVal.CIAAssessment.Integrity.Reason, fb.CIAAssessment.Integrity.Reason),
			},
			Availability: CIAPillar{
				Level:  pickMeaningful(pVal.CIAAssessment.Availability.Level, sVal.CIAAssessment.Availability.Level, fb.CIAAssessment.Availability.Level),
				Reason: pickNarrativeReason(pVal.CIAAssessment.Availability.Reason, sVal.CIAAssessment.Availability.Reason, fb.CIAAssessment.Availability.Reason),
			},
			BusinessImpactScenario: pickMeaningful(pVal.CIAAssessment.BusinessImpactScenario, sVal.CIAAssessment.BusinessImpactScenario, fb.CIAAssessment.BusinessImpactScenario),
			RemediationPriority:    pickMeaningful(pVal.CIAAssessment.RemediationPriority, sVal.CIAAssessment.RemediationPriority, fb.CIAAssessment.RemediationPriority),
		},
		Recommendations: recs,
	}
}

// BuildFallbackNarrative builds deterministic Indonesian CSIRT fields when running in dry-run or when AI JSON is unavailable.
func BuildFallbackNarrative(ctx CaseContext, batch BatchParseResult, origin SourceOriginInfo, orgName string) AIReportNarrative {
	lastWIB := FormatWIB(batch.LastTimestamp)
	sevUp := strings.ToUpper(nonEmptyStr(ctx.Severity, "MEDIUM"))

	var summary string
	if ctx.IsHTTP500 {
		summary = fmt.Sprintf("Pada %s, sistem pemantauan Wazuh SIEM pada organisasi %s mendeteksi sebanyak %d event terkait anomali aplikasi (HTTP 500 Internal Server Error) yang memicu Rule `%s` pada host `%s` endpoint `%s`. Aktivitas ini diklasifikasikan sebagai **False Positive** karena berasal dari kegagalan pemrosesan internal layanan aplikasi tanpa indikasi payload eksploitasi maupun pemindaian berbahaya.",
			lastWIB, orgName, batch.TotalInput, nonEmptyStr(strings.Join(batch.RuleIDs, ", "), "-"), ctx.Host, nonEmptyStr(ctx.Endpoint, "/"))
	} else if ctx.AlertCategory == "cve" {
		summary = fmt.Sprintf("Pada %s, modul Wazuh Vulnerability Detection pada organisasi %s mencatat sebanyak %d temuan kerentanan (%d CVE unik) pada paket perangkat lunak di host `%s`. Temuan ini berasal dari audit inventaris pasif dan diklasifikasikan sebagai **True Positive** yang memerlukan tindak lanjut pembaruan paket oleh tim tenant.",
			lastWIB, orgName, batch.TotalInput, len(batch.CVEs), ctx.Host)
	} else {
		summary = fmt.Sprintf("Pada %s, sistem pemantauan Wazuh SIEM pada organisasi %s mendeteksi sebanyak %d event (%d unik) terkait %s yang memicu Rule `%s` pada host `%s` dari %s. Aktivitas ini telah dianalisis berdasarkan telemetri log dan diklasifikasikan sebagai **%s**.",
			lastWIB, orgName, batch.TotalInput, batch.UniqueCount, ctx.DominantVector, nonEmptyStr(strings.Join(batch.RuleIDs, ", "), "-"), ctx.Host, origin.ScopeLabel, ctx.Classification)
	}

	var tech []string
	if ctx.IsHTTP500 {
		tech = []string{
			fmt.Sprintf("Berdasarkan %d event pada log layanan host `%s`, respons HTTP 500 dipicu pada endpoint `%s` tanpa adanya payload eksploitasi SQLi, XSS, maupun traversal path.", batch.UniqueCount, ctx.Host, nonEmptyStr(ctx.Endpoint, "/")),
			"Tim pengembang tenant disarankan memeriksa stack trace aplikasi dan konektivitas layanan backend/database pada rentang waktu kejadian.",
		}
	} else if ctx.AlertCategory == "cve" {
		tech = []string{
			fmt.Sprintf("Audit inventaris paket pada host `%s` mengidentifikasi %d kerentanan CVE unik dengan tingkat keparahan tertinggi %s.", ctx.Host, len(batch.CVEs), sevUp),
			"Temuan ini merupakan hasil pencocokan versi paket terhadap basis data kerentanan (passive finding) dan belum menunjukkan indikasi eksploitasi aktif; pembaruan paket serta rescan verifikasi tetap diperlukan.",
		}
	} else {
		tech = []string{
			fmt.Sprintf("Korelasi %d event unik pada host `%s` menunjukkan pola %s yang memicu Rule `%s` (%s).", batch.UniqueCount, ctx.Host, ctx.DominantVector, nonEmptyStr(strings.Join(batch.RuleIDs, ", "), "-"), nonEmptyStr(batch.Primary.RuleDescription, ctx.DominantVector)),
			fmt.Sprintf("Sumber trafik teridentifikasi sebagai %s (%s). Tim IT tenant disarankan memverifikasi log lokal layanan terdampak untuk memastikan tidak ada eksekusi atau perubahan konfigurasi tidak sah.", origin.ScopeLabel, nonEmptyStr(strings.Join(origin.All, ", "), "internal")),
		}
	}

	cLvl, iLvl, aLvl := "MEDIUM", "MEDIUM", "LOW"
	if ctx.Classification == "False Positive" {
		cLvl, iLvl, aLvl = "LOW", "LOW", "LOW"
	} else if sevUp == "CRITICAL" || sevUp == "HIGH" {
		cLvl, iLvl, aLvl = "HIGH", "HIGH", "MEDIUM"
	}

	recs := []string{
		"Periksa log aplikasi dan layanan lokal pada host terdampak pada rentang waktu insiden guna memastikan integritas sistem.",
		"Terapkan pembatasan akses, hardening konfigurasi WAF/firewall, atau pembaruan keamanan pada komponen terkait di sisi infrastruktur tenant.",
	}
	if ctx.IsHTTP500 {
		recs = []string{
			"Eskalasi ke tim pengembang backend tenant untuk memeriksa stack trace error HTTP 500 dan koneksi database pada endpoint terkait.",
			"Jangan melakukan pemblokiran IP sumber secara otomatis karena tidak ditemukan pola serangan atau payload berbahaya.",
		}
	}

	priorityMap := map[string]string{
		"CRITICAL": "P1 - Critical (Penanganan dan mitigasi segera)",
		"HIGH":     "P2 - High (Penanganan prioritas tinggi)",
		"MEDIUM":   "P3 - Medium (Investigasi dan perbaikan terjadwal)",
		"LOW":      "P4 - Low (Pemantauan dan tuning berkala)",
	}

	impactScenario := "Potensi paparan data, modifikasi tidak sah terhadap konfigurasi/layanan, atau gangguan ketersediaan sistem target apabila celah tidak segera dimitigasi."
	if ctx.Classification == "False Positive" {
		impactScenario = "Tidak terdapat indikasi kompromi keamanan aktif; dampak terbatas pada anomali operasional aplikasi atau kebisingan alert yang perlu diverifikasi."
	}

	return AIReportNarrative{
		Verdict: AIReportVerdict{
			Classification:   ctx.Classification,
			Severity:         sevUp,
			IncidentCategory: ctx.DominantVector,
			OutcomeImpact:    "Tercatat pada telemetri log Wazuh; diperlukan verifikasi tindak lanjut sesuai rekomendasi tenant.",
			Correlation:      ctx.CorrelationSummary,
		},
		CaseTitle:         ctx.CaseName,
		IncidentSummary:   summary,
		TechnicalAnalysis: tech,
		CIAAssessment: CIAAssessment{
			Confidentiality:        CIAPillar{Level: cLvl, Reason: "Dampak kerahasiaan dievaluasi berdasarkan cakupan endpoint dan payload pada telemetri yang tercatat."},
			Integrity:              CIAPillar{Level: iLvl, Reason: "Dampak integritas dinilai berdasarkan ada atau tidaknya indikasi modifikasi file, konfigurasi, maupun basis data."},
			Availability:           CIAPillar{Level: aLvl, Reason: "Dampak ketersediaan dievaluasi terhadap stabilitas layanan pada host terdampak selama rentang kejadian."},
			BusinessImpactScenario: impactScenario,
			RemediationPriority:    nonEmptyStr(priorityMap[sevUp], priorityMap["MEDIUM"]),
		},
		Recommendations: recs,
	}
}

// ComposeACADReport assembles the 1:1 8-section ACAD CSIRT Markdown document using DB templates
// (`header_asoc`/`header_soc` + `report_template_body`), implementing the exact Stage3 -> Stage2 -> fallback chain.
func ComposeACADReport(vars ComposeVars, stage3Raw, stage2Raw string) ComposeResult {
	var warnings []string
	var active *AIReportNarrative
	aiSource := "deterministic_fallback"

	fb := BuildFallbackNarrative(vars.CaseContext, vars.Batch, vars.Origin, vars.OrganizationName)
	p3, ok3 := ParseReportNarrative(stage3Raw)
	p2, ok2 := ParseReportNarrative(stage2Raw)

	if ok3 {
		merged := mergeNarrativeWithFallbacks(p3, p2, fb)
		active = &merged
		aiSource = "stage3"
	} else if ok2 {
		merged := mergeNarrativeWithFallbacks(p2, nil, fb)
		active = &merged
		aiSource = "stage2_fallback"
		warnings = append(warnings, "stage3_invalid_json_used_stage2")
	} else {
		// If admin deliberately disabled jsonMode and AI produced full Markdown directly, clean & preserve it.
		candidate := strings.TrimSpace(ai.StripThinkTags(stage3Raw))
		if candidate == "" {
			candidate = strings.TrimSpace(ai.StripThinkTags(stage2Raw))
		}
		if strings.Contains(candidate, "RINGKASAN INSIDEN") && strings.Contains(candidate, "KESIMPULAN") {
			hdr := renderACADHeader(vars.HeaderTemplate, vars, vars.CaseContext.Classification)
			cleaned, gWarns := CleanAndValidateMarkdown(candidate, vars.CaseContext, hdr)
			warnings = append(warnings, gWarns...)
			return ComposeResult{
				Markdown:       cleaned,
				CaseName:       vars.CaseContext.CaseName,
				Classification: vars.CaseContext.Classification,
				Severity:       vars.CaseContext.Severity,
				SeverityID:     MapSeverityToIRISID(vars.CaseContext.Severity),
				AISource:       "free_markdown",
				Warnings:       warnings,
			}
		}
		active = &fb
		if strings.TrimSpace(stage2Raw) != "" || strings.TrimSpace(stage3Raw) != "" {
			warnings = append(warnings, "ai_json_parse_failed_used_deterministic_template")
		}
	}

	// Hard-lock severity from Wazuh (never allow AI to escalate/downgrade severity)
	lockedSevLabel := normalizeSevLabel(nonEmptyStr(vars.LockedSeverity, vars.CaseContext.Severity))
	lockedSevUpper := strings.ToUpper(lockedSevLabel)
	lockedSevID := MapSeverityToIRISID(lockedSevLabel)

	classification := normalizeBinaryClass(active.Verdict.Classification, vars.CaseContext.Classification)
	if vars.CaseContext.IsHTTP500 {
		// Rule 31162 pure HTTP 500 stays False Positive unless exploit indicators exist
		classification = "False Positive"
	}
	isFP := classification == "False Positive"

	// Normalize case_title to exact n8n format: [SEVERITY] <Title> on <Host>
	caseName := vars.CaseContext.CaseName
	if strings.TrimSpace(active.CaseTitle) != "" && len(strings.TrimSpace(active.CaseTitle)) >= 8 {
		t := strings.Trim(cleanSingleLine(active.CaseTitle), `"'`+"`")
		t = stripLeadingBracketsRe.ReplaceAllString(t, "")
		t = stripLeadingTPFPRe.ReplaceAllString(t, "")
		t = strings.TrimSpace(t)
		if t != "" {
			caseName = fmt.Sprintf("[%s] %s", lockedSevUpper, t)
		}
	}

	// Sanitize narrative texts
	summary := cleanNarrativePara(active.IncidentSummary)
	var techParas []string
	for _, p := range active.TechnicalAnalysis {
		if c := cleanNarrativePara(p); c != "" {
			techParas = append(techParas, c)
		}
	}
	if len(techParas) == 0 {
		fb := BuildFallbackNarrative(vars.CaseContext, vars.Batch, vars.Origin, vars.OrganizationName)
		techParas = fb.TechnicalAnalysis
	}

	var recs []string
	for _, r := range active.Recommendations {
		if c := cleanRecLine(r); c != "" {
			recs = append(recs, c)
		}
	}
	if len(recs) == 0 {
		fb := BuildFallbackNarrative(vars.CaseContext, vars.Batch, vars.Origin, vars.OrganizationName)
		recs = fb.Recommendations
	}
	var recRows []string
	for idx, r := range recs {
		recRows = append(recRows, fmt.Sprintf("| %d | %s |", idx+1, escapeTableCellMD(r)))
	}

	cLvl := normalizeCIALevel(active.CIAAssessment.Confidentiality.Level, fb.CIAAssessment.Confidentiality.Level)
	iLvl := normalizeCIALevel(active.CIAAssessment.Integrity.Level, fb.CIAAssessment.Integrity.Level)
	aLvl := normalizeCIALevel(active.CIAAssessment.Availability.Level, fb.CIAAssessment.Availability.Level)
	cReason := pickNarrativeReason(active.CIAAssessment.Confidentiality.Reason, fb.CIAAssessment.Confidentiality.Reason)
	iReason := pickNarrativeReason(active.CIAAssessment.Integrity.Reason, fb.CIAAssessment.Integrity.Reason)
	aReason := pickNarrativeReason(active.CIAAssessment.Availability.Reason, fb.CIAAssessment.Availability.Reason)
	impactBoxHeader := "Jika berhasil tereksploitasi"
	if isFP {
		impactBoxHeader = "Dampak aktual yang teramati"
	}
	impactScenarioRaw := pickMeaningful(
		active.CIAAssessment.BusinessImpactScenario,
		fb.CIAAssessment.BusinessImpactScenario,
		terStr(isFP, "Tidak terdapat indikasi kompromi keamanan aktif; dampak terbatas pada kebisingan alert.", "Potensi paparan atau gangguan layanan apabila celah tidak dimitigasi."),
	)
	impactScenario := cleanSingleLine(impactScenarioRaw)
	remPriorityRaw := cleanSingleLine(pickMeaningful(
		active.CIAAssessment.RemediationPriority,
		fb.CIAAssessment.RemediationPriority,
		"P3 - Medium (Investigasi dan perbaikan terjadwal)",
	))
	remPriority := normalizeRemediationPriority(remPriorityRaw, lockedSevUpper, isFP)

	section4Heading := "INDIKATOR SERANGAN & KOMPROMI"
	ioaSubheading := "INDIKATOR SERANGAN (IOA)"
	if vars.CaseContext.AlertCategory == "cve" || vars.CaseContext.AlertCategory == "system" {
		section4Heading = "INDICATOR"
		ioaSubheading = "INDICATOR OF ATTACK"
	} else if isFP {
		section4Heading = "INDIKATOR AKTIVITAS & KOMPROMI"
		ioaSubheading = "INDIKATOR AKTIVITAS (BUKAN SERANGAN)"
	}

	threatNote := "Reputasi dan geolokasi ditampilkan dari hasil intelligence check; nilai yang tidak tersedia tetap ditandai N/A."
	if vars.CaseContext.AlertCategory == "cve" {
		threatNote = "Status kerentanan mengikuti data Wazuh dan harus dikonfirmasi terhadap advisory vendor serta hasil rescan setelah remediasi."
	}

	renderedHeader := renderACADHeader(vars.HeaderTemplate, vars, classification)
	detailRows := BuildDetailAlertRows(vars.CaseContext, vars.Batch, vars.Origin)
	chronoRows := BuildChronologyRows(vars.CaseContext, vars.Batch)
	ioaRows := BuildIOARows(vars.CaseContext, vars.Batch, classification)
	iocRows := BuildIOCRows(vars.Batch.SourceIPs, vars.Batch.SourceIPCounts, vars.IPIntel, vars.Batch.FileHashes, vars.HashIntel, vars.Origin, classification)
	cveAppendix := BuildCVEAppendix(vars.Batch)

	techBody := strings.Join(techParas, "\n\n")
	if cveAppendix != "" {
		techBody += "\n\n" + cveAppendix
	}

	rendered := RenderTemplate(vars.BodyTemplate, map[string]string{
		"workspace_header":         renderedHeader,
		"ticket_number":            nonEmptyStr(vars.TicketNumber, "-"),
		"severity":                 lockedSevUpper,
		"report_creation_time_wib": NowWIBFormatted(),
		"organization_name":        nonEmptyStr(vars.OrganizationName, nonEmptyStr(vars.CaseContext.Tenant, "Tenant")),
		"affected_agent_header":    FormatDisplayAgentHeader(vars.CaseContext, vars.Batch),
		"classification":           classification,
		"case_status":              "Closed",
		"incident_summary":         summary,
		"detail_alert_rows":        detailRows,
		"chronology_rows":          chronoRows,
		"section4_heading":         section4Heading,
		"ioa_subheading":           ioaSubheading,
		"ioa_rows":                 ioaRows,
		"ioc_rows":                 iocRows,
		"threat_intel_note":        threatNote,
		"technical_analysis":       techBody,
		"cve_appendix":             cveAppendix,
		"cia_c_level":              cLvl,
		"cia_c_reason":             cReason,
		"cia_i_level":              iLvl,
		"cia_i_reason":             iReason,
		"cia_a_level":              aLvl,
		"cia_a_reason":             aReason,
		"impact_box_header":        impactBoxHeader,
		"business_impact_scenario": escapeTableCellMD(impactScenario),
		"remediation_priority":     remPriority,
		"recommendation_rows":      strings.Join(recRows, "\n"),
		"incident_category":        escapeTableCellMD(cleanSingleLine(pickMeaningful(active.Verdict.IncidentCategory, fb.Verdict.IncidentCategory, vars.CaseContext.DominantVector))),
		"outcome_impact":           escapeTableCellMD(cleanSingleLine(pickMeaningful(active.Verdict.OutcomeImpact, fb.Verdict.OutcomeImpact, "Tercatat pada telemetri log Wazuh"))),
		"correlation":              escapeTableCellMD(cleanSingleLine(pickMeaningful(active.Verdict.Correlation, fb.Verdict.Correlation, vars.CaseContext.CorrelationSummary))),
	})

	// Ensure "2. Prioritas Remediasi" always sits on its own paragraph line above the priority explanation.
	rendered = priorityBreakFixRe.ReplaceAllString(rendered, "$1\n\n$2")

	// Refang any accidental [.] / [:] / hxxp
	refanged := RefangIndicators(rendered)
	if refanged != rendered {
		warnings = append(warnings, "refanged_indicators")
		rendered = refanged
	}

	// Ensure end-of-document marker
	if !strings.Contains(rendered, EndOfDocumentMarker) {
		rendered = strings.TrimRight(rendered, "\n") + "\n\n" + EndOfDocumentMarker + "\n"
	}

	// Non-blocking anti-hallucination advisory checks (Clean & Validate Markdown.js parity)
	aiBlob := strings.Join(append([]string{caseName, summary, impactScenario}, append(techParas, recs...)...), "\n")
	if len(vars.Batch.SourceIPs) > 0 {
		allowedIPs := map[string]struct{}{}
		for _, ip := range vars.Batch.SourceIPs {
			allowedIPs[ip] = struct{}{}
		}
		for _, ip := range vars.Batch.TargetIPs {
			allowedIPs[ip] = struct{}{}
		}
		for _, hit := range extractIPv4Re.FindAllString(aiBlob, -1) {
			if _, ok := allowedIPs[hit]; !ok {
				warnings = append(warnings, "advisory_unexpected_ip:"+hit)
				break
			}
		}
	}
	if len(vars.Batch.CVEs) > 0 {
		allowedCVEs := map[string]struct{}{}
		for _, c := range vars.Batch.CVEs {
			allowedCVEs[strings.ToUpper(c)] = struct{}{}
		}
		for _, hit := range extractCVERe.FindAllString(aiBlob, -1) {
			if _, ok := allowedCVEs[strings.ToUpper(hit)]; !ok {
				warnings = append(warnings, "advisory_unexpected_cve:"+strings.ToUpper(hit))
				break
			}
		}
	}

	return ComposeResult{
		Markdown:       strings.TrimSpace(rendered) + "\n",
		CaseName:       caseName,
		Classification: classification,
		Severity:       lockedSevLabel,
		SeverityID:     lockedSevID,
		AISource:       aiSource,
		Warnings:       warnings,
	}
}

func renderACADHeader(headerTpl string, vars ComposeVars, classification string) string {
	sevUpper := strings.ToUpper(nonEmptyStr(vars.LockedSeverity, nonEmptyStr(vars.CaseContext.Severity, "MEDIUM")))
	banner := "**INFOGUARD ACAD CSIRT | RESTRICTED**"
	if strings.EqualFold(vars.Workspace, "soc") {
		banner = "ACAD CSIRT - CONFIDENTIAL / INTERNAL USE ONLY"
	}
	return RenderTemplate(headerTpl, map[string]string{
		"classification_banner":    banner,
		"ticket_number":            nonEmptyStr(vars.TicketNumber, "-"),
		"iris_case_id":             nonEmptyStr(vars.IRISCaseID, "-"),
		"case_id":                  nonEmptyStr(vars.IRISCaseID, "-"),
		"tenant":                   nonEmptyStr(vars.OrganizationName, vars.CaseContext.Tenant),
		"organization_name":        nonEmptyStr(vars.OrganizationName, vars.CaseContext.Tenant),
		"severity":                 sevUpper,
		"report_creation_time_wib": NowWIBFormatted(),
		"case_status":              "Closed",
		"affected_agent_header":    FormatDisplayAgentHeader(vars.CaseContext, vars.Batch),
		"classification":           classification,
	})
}

func normalizeSevLabel(s string) string {
	switch strings.ToUpper(strings.TrimSpace(s)) {
	case "CRITICAL", "6":
		return "Critical"
	case "HIGH", "5":
		return "High"
	case "LOW", "4":
		return "Low"
	default:
		return "Medium"
	}
}

func normalizeBinaryClass(val, fallback string) string {
	s := strings.ToLower(strings.TrimSpace(val))
	if strings.Contains(s, "false") || s == "fp" {
		return "False Positive"
	}
	if strings.Contains(s, "true") || s == "tp" {
		return "True Positive"
	}
	if strings.Contains(strings.ToLower(fallback), "false") {
		return "False Positive"
	}
	return "True Positive"
}

func normalizeCIALevel(val, fallback string) string {
	k := strings.ToUpper(strings.TrimSpace(val))
	switch k {
	case "LOW", "MEDIUM", "HIGH", "CRITICAL":
		return k
	default:
		return fallback
	}
}

func cleanSingleLine(s string) string {
	return strings.Join(strings.Fields(strings.ReplaceAll(s, "|", "/")), " ")
}

func cleanNarrativePara(s string) string {
	cleaned := headingPrefixRe.ReplaceAllString(s, "")
	return strings.Join(strings.Fields(cleaned), " ")
}

func cleanRecLine(s string) string {
	cleaned := strings.TrimSpace(s)
	cleaned = stripNumPrefixRe.ReplaceAllString(cleaned, "")
	cleaned = stripBulletPrefixRe.ReplaceAllString(cleaned, "")
	cleaned = strings.Join(strings.Fields(cleaned), " ")
	if len(cleaned) > 0 {
		cleaned = strings.ToUpper(cleaned[:1]) + cleaned[1:]
	}
	return cleaned
}

func normalizeRemediationPriority(raw, lockedSevUpper string, isFP bool) string {
	canonMap := map[string]string{
		"P1": "P1 - Critical (Penanganan dan mitigasi segera)",
		"P2": "P2 - High (Penanganan prioritas tinggi)",
		"P3": "P3 - Medium (Investigasi dan perbaikan terjadwal)",
		"P4": "P4 - Low (Pemantauan dan tuning berkala)",
	}
	defaultCode := "P3"
	switch strings.ToUpper(strings.TrimSpace(lockedSevUpper)) {
	case "CRITICAL":
		defaultCode = "P1"
	case "HIGH":
		defaultCode = "P2"
	case "LOW":
		defaultCode = "P4"
	}
	if isFP && defaultCode == "P3" {
		defaultCode = "P4"
	}

	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return canonMap[defaultCode]
	}

	code := defaultCode
	rest := trimmed
	if m := priorityCodeLeadRe.FindStringSubmatch(trimmed); len(m) == 3 {
		code = strings.ToUpper(m[1])
		rest = strings.TrimSpace(m[2])
	}

	canon := nonEmptyStr(canonMap[code], canonMap["P3"])
	if strings.HasPrefix(strings.ToLower(trimmed), strings.ToLower(canon)) {
		return trimmed
	}

	if tm := priorityTierLeadRe.FindStringSubmatch(rest); len(tm) == 3 {
		rest = strings.TrimSpace(tm[2])
	}
	rest = strings.TrimLeft(rest, "-—–: ")
	if rest == "" || isPlaceholderText(rest) {
		return canon
	}
	return canon + " — " + rest
}

func cleanCIAReason(s string) string {
	cleaned := stripCIALevelPrefixRe.ReplaceAllString(strings.TrimSpace(s), "")
	cleaned = strings.Join(strings.Fields(cleaned), " ")
	if len(cleaned) > 0 {
		cleaned = strings.ToUpper(cleaned[:1]) + cleaned[1:]
		if !strings.HasSuffix(cleaned, ".") && !strings.HasSuffix(cleaned, "!") && !strings.HasSuffix(cleaned, "?") {
			cleaned += "."
		}
	}
	return cleaned
}
