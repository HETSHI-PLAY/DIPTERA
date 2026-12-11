package pipeline

import (
	"fmt"
	"regexp"
	"strings"
)

// RepeatOptions mirrors ASOC Mode Repeating granular execution flags.
type RepeatOptions struct {
	Preset            string `json:"preset,omitempty"`
	CreateIrisCase    bool   `json:"createIrisCase"`
	UpdateIrisSummary bool   `json:"updateIrisSummary"`
	RequireApproval   bool   `json:"requireApproval"`
	SendEmailPdf      bool   `json:"sendEmailPdf"`
	UploadGdoc        bool   `json:"uploadGdoc"`
	AppendSheet       bool   `json:"appendSheet"`
}

// ResolveRepeatOptions normalizes reporting vs repeating execution flags.
func ResolveRepeatOptions(workspace, mode string, raw map[string]any) RepeatOptions {
	if strings.EqualFold(workspace, "soc") {
		return RepeatOptions{
			CreateIrisCase:    true,
			UpdateIrisSummary: true,
			RequireApproval:   true,
			SendEmailPdf:      true,
			UploadGdoc:        false,
			AppendSheet:       false,
		}
	}
	if !strings.EqualFold(mode, "repeating") {
		return RepeatOptions{
			CreateIrisCase:    true,
			UpdateIrisSummary: true,
			RequireApproval:   true,
			SendEmailPdf:      true,
			UploadGdoc:        true,
			AppendSheet:       true,
		}
	}

	preset, _ := raw["preset"].(string)
	switch strings.ToLower(strings.TrimSpace(preset)) {
	case "markdown_only":
		return RepeatOptions{Preset: "markdown_only"}
	case "reupload_gdoc_sheets":
		return RepeatOptions{Preset: "reupload_gdoc_sheets", UploadGdoc: true, AppendSheet: true}
	case "update_iris_existing":
		return RepeatOptions{
			Preset:            "update_iris_existing",
			UpdateIrisSummary: true,
			RequireApproval:   true,
			SendEmailPdf:      true,
			UploadGdoc:        true,
			AppendSheet:       true,
		}
	}

	return RepeatOptions{
		Preset:            preset,
		CreateIrisCase:    boolField(raw, "createIrisCase", false),
		UpdateIrisSummary: boolField(raw, "updateIrisSummary", false),
		RequireApproval:   boolField(raw, "requireApproval", false),
		SendEmailPdf:      boolField(raw, "sendEmailPdf", false),
		UploadGdoc:        boolField(raw, "uploadGdoc", false),
		AppendSheet:       boolField(raw, "appendSheet", false),
	}
}

func boolField(m map[string]any, key string, fallback bool) bool {
	if m == nil {
		return fallback
	}
	v, ok := m[key].(bool)
	if !ok {
		return fallback
	}
	return v
}

// CaseContext holds deterministic incident categorization, severity, and classification.
type CaseContext struct {
	Tenant             string `json:"tenant"`
	CustomerID         int    `json:"customerId"`
	Host               string `json:"host"`
	AlertType          string `json:"alertType"`     // attack | system | cve
	AlertCategory      string `json:"alertCategory"` // attack | system | cve | app_error
	IsHTTP500          bool   `json:"isHttp500"`
	IsSSHBruteForce    bool   `json:"isSshBruteForce"`
	IsJudolCase        bool   `json:"isJudolCase"`
	JudolMatchCount    int    `json:"judolMatchCount"`
	Classification     string `json:"classification"` // True Positive | False Positive
	Severity           string `json:"severity"`       // Low | Medium | High | Critical
	SeverityID         int    `json:"severityId"`     // n8n IRIS IDs: Medium=1, Low=4, High=5, Critical=6
	MaxRuleLevel       int    `json:"maxRuleLevel"`
	CaseName           string `json:"caseName"`
	DominantVector     string `json:"dominantVector"`
	CorrelationSummary string `json:"correlationSummary"`
	UserAgent          string `json:"userAgent"`
	Endpoint           string `json:"endpoint"`
}

var (
	strictJudolRe = regexp.MustCompile(`(?i)\b(?:judol|togel|slot(?:gacor|maxwin|vip|hoki|jp|online|bet|terpercaya|resmi|77|88|138|777|888|99|33)|gacor|maxwin|judi|kasino|casino|sbobet|pragmatic)\b`)
	exploitRe     = regexp.MustCompile(`(?i)(?:union\s+select|select\s+.*from|or\s+1=1|<script\b|onerror=|onload=|\.\./\.\./|/etc/passwd|cmd\.exe|/bin/sh|\$\{jndi:|eval\(|base64_decode|xp_cmdshell)`)
	scannerUARe   = regexp.MustCompile(`(?i)\b(?:sqlmap|nikto|nuclei|wpscan|ffuf|gobuster|dirb|dirbuster|nmap|masscan|acunetix|nessus|zgrab)\b`)
	webScanRe     = regexp.MustCompile(`(?i)\b(?:400|403|404|scan|probe|crawler|fuzz|directory)\b`)
	sshBruteRe    = regexp.MustCompile(`(?i)\b(?:sshd|ssh\b.*brute|brute\s*force|authentication\s+fail(?:ed|ure)|invalid\s+user|failed\s+password|maximum\s+authentication\s+attempts)\b`)
	http5xxRe     = regexp.MustCompile(`(?i)(?:http\s*500|500\s+error|internal\s+server\s+error|web\s+server\s+500)`)
)

// ResolveCustomerID maps a tenant slug to its DFIR-IRIS customer ID.
func ResolveCustomerID(tenant string) int {
	t := strings.ToLower(strings.TrimSpace(tenant))
	switch {
	case strings.Contains(t, "pradita"):
		return 2
	case strings.Contains(t, "ikmi"):
		return 3
	case strings.Contains(t, "petra"):
		return 4
	case strings.Contains(t, "sgu") || strings.Contains(t, "swiss"):
		return 5
	case strings.Contains(t, "wicida"):
		return 6
	case strings.Contains(t, "instiki"):
		return 7
	default:
		return 1
	}
}

// ResolveHost guarantees a non-empty host label ("zero Unknown Host").
func ResolveHost(primary ParsedAlert, tenant string) string {
	for _, c := range []string{primary.AgentName, primary.PredecoderHost, primary.ManagerName, primary.AgentIP} {
		if strings.TrimSpace(c) != "" && !strings.EqualFold(strings.TrimSpace(c), "unknown") {
			return strings.TrimSpace(c)
		}
	}
	if strings.TrimSpace(tenant) != "" {
		return strings.ToUpper(strings.TrimSpace(tenant)) + "-HOST"
	}
	return "SOC-HOST"
}

// ClassifyBatch evaluates parsed alerts deterministically for Judol TP, anti-poisoning,
// Rule 31162 / HTTP 500 app_error separation, and Wazuh official severity mapping.
func ClassifyBatch(tenant string, batch BatchParseResult, maxAbuseScore int) CaseContext {
	p := batch.Primary
	total := len(batch.Alerts)
	if total == 0 {
		total = 1
	}

	host := ResolveHost(p, tenant)
	maxLevel := p.RuleLevel
	judolHits := 0
	hasExploit := false
	hasScanner := false
	hasSSHBrute := false
	hasHTTP500 := false
	hasNon500Attack := false
	hasCVE := len(batch.CVEs) > 0

	for _, a := range batch.Alerts {
		if a.RuleLevel > maxLevel {
			maxLevel = a.RuleLevel
		}
		combined := strings.Join([]string{a.RuleDescription, a.Endpoint, a.FullLog, strings.Join(a.RuleGroups, " ")}, " ")
		if strictJudolRe.MatchString(combined) {
			judolHits++
		}
		if exploitRe.MatchString(combined) {
			hasExploit = true
		}
		if scannerUARe.MatchString(a.UserAgent) || scannerUARe.MatchString(a.FullLog) {
			hasScanner = true
		}
		if sshBruteRe.MatchString(combined) || a.RuleID == "5763" || a.RuleID == "5712" || a.RuleID == "5503" {
			hasSSHBrute = true
		}
		if a.RuleID == "31162" || a.HTTPStatus >= 500 || http5xxRe.MatchString(a.RuleDescription) {
			hasHTTP500 = true
		} else if a.HTTPStatus == 400 || a.HTTPStatus == 403 || a.HTTPStatus == 404 || webScanRe.MatchString(a.RuleDescription) {
			hasNon500Attack = true
		}
	}

	// Anti-Poisoning Majority Rule: Judol is TP/theme only if rule explicitly says judol OR >=5 hits OR (>=2 hits AND >=20%)
	isJudolCase := strictJudolRe.MatchString(p.RuleDescription) ||
		judolHits >= 5 ||
		(judolHits >= 2 && float64(judolHits)/float64(total) >= 0.20)

	alertType := "attack"
	alertCategory := "attack"
	classification := "False Positive"
	dominantVector := "Web / Network Activity"

	isPure500 := hasHTTP500 && !hasExploit && !hasScanner && !hasSSHBrute && !isJudolCase && !hasNon500Attack && maxAbuseScore <= 0

	switch {
	case hasCVE && !hasExploit && !isJudolCase:
		alertType = "cve"
		alertCategory = "cve"
		classification = "True Positive"
		dominantVector = "Vulnerability Detection (" + strings.Join(batch.CVEs, ", ") + ")"
	case isJudolCase:
		alertType = "attack"
		alertCategory = "attack"
		classification = "True Positive"
		dominantVector = "Content Tampering (Judol)"
	case isPure500:
		alertType = "system"
		alertCategory = "app_error"
		classification = "False Positive"
		dominantVector = "Web Application Anomaly / Application Error (HTTP 500)"
	case hasSSHBrute && !hasExploit && !hasScanner:
		alertType = "attack"
		alertCategory = "attack"
		classification = "True Positive"
		dominantVector = "SSH Brute Force / Authentication Attack"
	case hasExploit || hasScanner || hasSSHBrute || maxAbuseScore > 0 || hasNon500Attack:
		alertType = "attack"
		alertCategory = "attack"
		classification = "True Positive"
		if hasExploit {
			dominantVector = "Exploit Payload Injection"
		} else if hasScanner {
			dominantVector = "Automated Vulnerability Scanning"
		} else {
			dominantVector = "Malicious Web Probing"
		}
	default:
		alertType = "system"
		alertCategory = "system"
		classification = "False Positive"
		dominantVector = "System / Operational Event"
	}

	severity, severityID := mapWazuhSeverity(maxLevel)
	if isJudolCase && (severity == "Low" || severity == "Medium") {
		severity = "High"
		severityID = 5
	}

	baseDesc := strings.TrimSpace(p.RuleDescription)
	if baseDesc == "" {
		baseDesc = dominantVector
	}
	if isJudolCase && !strictJudolRe.MatchString(baseDesc) {
		baseDesc = "Content Tampering (Judol) - " + baseDesc
	}

	caseName := fmt.Sprintf("[%s] %s on %s", strings.ToUpper(severity), baseDesc, host)
	corrSummary := fmt.Sprintf("Total %d alerts (%d unique), %d source IP(s), vector: %s", batch.TotalInput, batch.UniqueCount, len(batch.SourceIPs), dominantVector)

	return CaseContext{
		Tenant:             tenant,
		CustomerID:         ResolveCustomerID(tenant),
		Host:               host,
		AlertType:          alertType,
		AlertCategory:      alertCategory,
		IsHTTP500:          isPure500,
		IsSSHBruteForce:    hasSSHBrute,
		IsJudolCase:        isJudolCase,
		JudolMatchCount:    judolHits,
		Classification:     classification,
		Severity:           severity,
		SeverityID:         severityID,
		MaxRuleLevel:       maxLevel,
		CaseName:           caseName,
		DominantVector:     dominantVector,
		CorrelationSummary: corrSummary,
		UserAgent:          p.UserAgent,
		Endpoint:           p.Endpoint,
	}
}

func mapWazuhSeverity(level int) (string, int) {
	switch {
	case level >= 15:
		return "Critical", 6
	case level >= 12:
		return "High", 5
	case level >= 7:
		return "Medium", 1
	default:
		return "Low", 4
	}
}

// MapSeverityToIRISID maps Diptera severity labels to exact DFIR-IRIS severity IDs (matching n8n).
func MapSeverityToIRISID(sev string) int {
	switch strings.ToUpper(strings.TrimSpace(sev)) {
	case "CRITICAL", "6":
		return 6
	case "HIGH", "5":
		return 5
	case "LOW", "4":
		return 4
	case "INFORMATIONAL", "INFO", "3":
		return 3
	case "UNSPECIFIED", "2":
		return 2
	default:
		return 1
	}
}
