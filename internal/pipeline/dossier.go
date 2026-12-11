package pipeline

import (
	"encoding/json"
	"fmt"
	"net/netip"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/HETSHI-PLAY/diptera/internal/enrich"
	"github.com/HETSHI-PLAY/diptera/internal/stats"
)

// SourceOriginMeta classifies a single source IP address relative to target infrastructure.
type SourceOriginMeta struct {
	Kind       string `json:"kind"` // external | loopback | private | masked_internal | same_subnet | target_self
	Note       string `json:"note"`
	Subnet24   string `json:"subnet,omitempty"`
	IsInternal bool   `json:"isInternal"`
}

// SourceOriginInfo summarizes source IP origin scope for accurate Section 1/2/5 attribution.
type SourceOriginInfo struct {
	All         []string                    `json:"all"`
	External    []string                    `json:"external"`
	Internal    []string                    `json:"internal"`
	Loopback    []string                    `json:"loopback"`
	Private     []string                    `json:"private"`
	SameSubnet  []string                    `json:"sameSubnet"`
	TargetSelf  []string                    `json:"targetSelf"`
	Scope       string                      `json:"scope"`
	ScopeLabel  string                      `json:"scopeLabel"`
	Notes       string                      `json:"notes"`
	PerIP       map[string]SourceOriginMeta `json:"perIp"`
}

var (
	uaCurlRe       = regexp.MustCompile(`(?i)curl/([\d.]+)`)
	uaWgetRe       = regexp.MustCompile(`(?i)Wget/([\d.]+)`)
	uaChromeRe     = regexp.MustCompile(`Chrome/([\d.]+)`)
	uaBotRe        = regexp.MustCompile(`(?i)(bingbot|Baiduspider|YandexBot|DuckDuckBot|Applebot|PetalBot|Bytespider|AhrefsBot|SemrushBot|MJ12bot|facebookexternalhit|Twitterbot|GPTBot|python-requests|Go-http-client|okhttp|libwww-perl|sqlmap|Nikto|nmap|masscan|zgrab|nuclei|wpscan|ffuf|gobuster|Dart/[\d.]+)`)
	uaPlatformList = []struct {
		re   *regexp.Regexp
		name string
	}{
		{regexp.MustCompile(`(?i)Windows NT`), "Browser Windows"},
		{regexp.MustCompile(`(?i)Macintosh|Mac OS X`), "Browser macOS"},
		{regexp.MustCompile(`(?i)Android`), "Browser Android"},
		{regexp.MustCompile(`(?i)iPhone|iPad`), "Browser iOS"},
		{regexp.MustCompile(`(?i)X11;\s*Linux`), "Browser Linux"},
	}
)

// FormatWIB converts an ISO/RFC3339 timestamp to DD/MM/YYYY HH:MM:SS WIB (UTC+7).
func FormatWIB(ts string) string {
	s := strings.TrimSpace(ts)
	if s == "" {
		return time.Now().In(stats.WIBLocation()).Format("02/01/2006 15:04:05 WIB")
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02T15:04:05.000-0700", "2006-01-02T15:04:05-0700", "2006-01-02 15:04:05"} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.In(stats.WIBLocation()).Format("02/01/2006 15:04:05 WIB")
		}
	}
	return s
}

// NowWIBFormatted returns the current timestamp in DD/MM/YYYY HH:MM:SS WIB.
func NowWIBFormatted() string {
	return time.Now().In(stats.WIBLocation()).Format("02/01/2006 15:04:05 WIB")
}

// SummarizeUserAgent shortens verbose browser/scanner User-Agent strings cleanly.
func SummarizeUserAgent(ua string) string {
	s := strings.TrimSpace(ua)
	if s == "" {
		return ""
	}
	if m := uaCurlRe.FindStringSubmatch(s); len(m) == 2 {
		return "curl/" + m[1]
	}
	if m := uaWgetRe.FindStringSubmatch(s); len(m) == 2 {
		return "Wget/" + m[1]
	}
	if m := uaBotRe.FindStringSubmatch(s); len(m) == 2 {
		return m[1]
	}
	if strings.Contains(s, "Mozilla/5.0") {
		if m := uaChromeRe.FindStringSubmatch(s); len(m) == 2 {
			return "Browser Chrome/" + m[1]
		}
		for _, p := range uaPlatformList {
			if p.re.MatchString(s) {
				return p.name
			}
		}
	}
	if len(s) > 48 {
		return s[:48] + "..."
	}
	return s
}

// ClassifySourceAddresses categorizes source IPs into loopback, private, same /24 subnet, target_self, or external.
func ClassifySourceAddresses(sourceIPs, targetIPs []string) SourceOriginInfo {
	info := SourceOriginInfo{
		PerIP: map[string]SourceOriginMeta{},
	}
	targetSet := map[string]struct{}{}
	targetSubnets := map[string]string{}
	for _, rawT := range targetIPs {
		addr, err := netip.ParseAddr(strings.TrimSpace(rawT))
		if err != nil {
			continue
		}
		norm := addr.Unmap().String()
		targetSet[norm] = struct{}{}
		if sub := publicIPv4Subnet24(addr.Unmap()); sub != "" {
			targetSubnets[sub] = norm
		}
	}

	seen := map[string]struct{}{}
	for _, rawS := range sourceIPs {
		trimmed := strings.TrimSpace(rawS)
		if trimmed == "" {
			continue
		}
		addr, err := netip.ParseAddr(trimmed)
		if err != nil {
			continue
		}
		unmapped := addr.Unmap()
		ip := unmapped.String()
		if _, dup := seen[ip]; dup {
			continue
		}
		seen[ip] = struct{}{}

		meta := SourceOriginMeta{
			Kind:     "external",
			Note:     "publik eksternal",
			Subnet24: publicIPv4Subnet24(unmapped),
		}
		switch {
		case isInSet(targetSet, ip):
			meta.Kind = "target_self"
			meta.Note = "IP target sendiri (request lokal)"
			meta.IsInternal = true
			info.TargetSelf = append(info.TargetSelf, ip)
		case unmapped.IsLoopback():
			meta.Kind = "loopback"
			meta.Note = "loopback/local host"
			meta.IsInternal = true
			info.Loopback = append(info.Loopback, ip)
		case unmapped.IsPrivate() || unmapped.IsLinkLocalUnicast() || unmapped.IsUnspecified():
			meta.Kind = "private"
			meta.Note = "internal/private"
			meta.IsInternal = true
			info.Private = append(info.Private, ip)
		case meta.Subnet24 != "" && targetSubnets[meta.Subnet24] != "":
			meta.Kind = "same_subnet"
			meta.Note = fmt.Sprintf("subnet %s sama dengan target", meta.Subnet24)
			meta.IsInternal = true
			info.SameSubnet = append(info.SameSubnet, ip)
		default:
			info.External = append(info.External, ip)
		}

		if meta.IsInternal {
			info.Internal = append(info.Internal, ip)
		}
		info.All = append(info.All, ip)
		info.PerIP[ip] = meta
	}

	hasInt := len(info.Internal) > 0
	hasExt := len(info.External) > 0
	switch {
	case len(info.All) == 0:
		info.Scope = "none"
		info.ScopeLabel = "alamat sumber yang tidak tersedia"
	case !hasExt && len(info.Loopback) == len(info.All):
		info.Scope = "loopback"
		info.ScopeLabel = "alamat IP loopback/local host"
	case !hasExt && len(info.SameSubnet) == len(info.All):
		info.Scope = "same_subnet"
		info.ScopeLabel = "alamat IP dalam subnet /24 yang sama dengan target"
	case !hasExt:
		info.Scope = "internal"
		info.ScopeLabel = "alamat IP internal/private"
	case !hasInt:
		info.Scope = "external"
		info.ScopeLabel = "alamat IP publik eksternal"
	default:
		info.Scope = "mixed"
		info.ScopeLabel = "alamat IP campuran (internal dan publik eksternal)"
	}

	var notes []string
	if len(info.Loopback) > 0 {
		notes = append(notes, fmt.Sprintf("Alamat %s adalah loopback/local host; request berasal dari host target atau reverse proxy lokal.", joinBacktick(info.Loopback)))
	}
	if len(info.Private) > 0 {
		notes = append(notes, fmt.Sprintf("Alamat %s berada pada jaringan internal/private (RFC1918).", joinBacktick(info.Private)))
	}
	if len(info.SameSubnet) > 0 {
		notes = append(notes, fmt.Sprintf("Alamat %s berada pada subnet /24 yang sama dengan host target.", joinBacktick(info.SameSubnet)))
	}
	info.Notes = strings.Join(notes, " ")
	return info
}

func publicIPv4Subnet24(addr netip.Addr) string {
	if !addr.Is4() || addr.IsLoopback() || addr.IsPrivate() || addr.IsUnspecified() {
		return ""
	}
	b := addr.As4()
	return fmt.Sprintf("%d.%d.%d.0/24", b[0], b[1], b[2])
}

func isInSet(set map[string]struct{}, key string) bool {
	_, ok := set[key]
	return ok
}

func joinBacktick(items []string) string {
	out := make([]string, 0, len(items))
	for _, it := range items {
		out = append(out, "`"+it+"`")
	}
	return strings.Join(out, ", ")
}

// ReportJSONSchema returns the exact n8n Free-Reasoning structured output schema for Ollama `format`.
func ReportJSONSchema() map[string]any {
	sevEnum := []string{"LOW", "MEDIUM", "HIGH", "CRITICAL"}
	ciaPillar := map[string]any{
		"type": "object",
		"properties": map[string]any{
			"level":  map[string]any{"type": "string", "enum": sevEnum},
			"reason": map[string]any{"type": "string"},
		},
		"required":             []string{"level", "reason"},
		"additionalProperties": false,
	}
	return map[string]any{
		"type": "object",
		"properties": map[string]any{
			"verdict": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"classification":    map[string]any{"type": "string", "enum": []string{"True Positive", "False Positive"}},
					"severity":          map[string]any{"type": "string", "enum": sevEnum},
					"incident_category": map[string]any{"type": "string"},
					"outcome_impact":    map[string]any{"type": "string"},
					"correlation":       map[string]any{"type": "string"},
					"rationale":         map[string]any{"type": "string"},
				},
				"required":             []string{"classification", "severity", "incident_category", "outcome_impact", "correlation", "rationale"},
				"additionalProperties": false,
			},
			"case_title":       map[string]any{"type": "string"},
			"incident_summary": map[string]any{"type": "string"},
			"technical_analysis": map[string]any{
				"type":     "array",
				"items":    map[string]any{"type": "string"},
				"minItems": 2,
				"maxItems": 4,
			},
			"cia_assessment": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"confidentiality":          ciaPillar,
					"integrity":                ciaPillar,
					"availability":             ciaPillar,
					"business_impact_scenario": map[string]any{"type": "string"},
					"remediation_priority":     map[string]any{"type": "string"},
				},
				"required":             []string{"confidentiality", "integrity", "availability", "business_impact_scenario", "remediation_priority"},
				"additionalProperties": false,
			},
			"recommendations": map[string]any{
				"type":     "array",
				"items":    map[string]any{"type": "string"},
				"minItems": 2,
				"maxItems": 5,
			},
		},
		"required":             []string{"verdict", "case_title", "incident_summary", "technical_analysis", "cia_assessment", "recommendations"},
		"additionalProperties": false,
	}
}

// BuildCompactEvidenceDossier constructs the compact JSON evidence dossier (<= 15KB) matching n8n Build IRIS Markdown Prompt.js.
func BuildCompactEvidenceDossier(
	orgName string,
	ctx CaseContext,
	batch BatchParseResult,
	origin SourceOriginInfo,
	ipIntel map[string]enrich.IPIntel,
	hashIntel map[string]enrich.HashIntel,
	cveIntel map[string]enrich.CVEIntel,
	phase1Intent string,
) (map[string]any, string) {
	firstTS := FormatWIB(batch.FirstTimestamp)
	lastTS := FormatWIB(batch.LastTimestamp)
	if batch.FirstTimestamp == "" {
		firstTS = NowWIBFormatted()
	}
	if batch.LastTimestamp == "" {
		lastTS = firstTS
	}

	var statusParts []string
	if len(batch.HTTPStatusCounts) > 0 {
		codes := make([]int, 0, len(batch.HTTPStatusCounts))
		for c := range batch.HTTPStatusCounts {
			codes = append(codes, c)
		}
		sort.Ints(codes)
		for _, c := range codes {
			statusParts = append(statusParts, fmt.Sprintf("HTTP %d (%dx)", c, batch.HTTPStatusCounts[c]))
		}
	}
	gatewayResp := "N/A"
	if len(statusParts) > 0 {
		gatewayResp = strings.Join(statusParts, ", ")
	}

	maliciousIPs := []map[string]any{}
	cleanIPs := []map[string]any{}
	for _, ip := range origin.All {
		intel, ok := ipIntel[ip]
		entry := map[string]any{
			"ip":      ip,
			"origin":  origin.PerIP[ip].Kind,
			"score":   0,
			"country": "Unknown",
			"asn":     "N/A",
		}
		if ok {
			entry["score"] = intel.Score
			entry["country"] = nonEmptyStr(intel.Country, "Unknown")
			entry["asn"] = nonEmptyStr(intel.ASN, "N/A")
			entry["isp"] = intel.ISP
			entry["source"] = intel.ReputationSource
		}
		if ok && intel.Score > 0 {
			maliciousIPs = append(maliciousIPs, entry)
		} else {
			cleanIPs = append(cleanIPs, entry)
		}
	}

	var samples []map[string]any
	limit := len(batch.Alerts)
	if limit > 8 {
		limit = 8
	}
	for i := 0; i < limit; i++ {
		a := batch.Alerts[i]
		s := map[string]any{
			"timestamp_wib": FormatWIB(a.Timestamp),
			"rule_id":       a.RuleID,
			"rule_level":    a.RuleLevel,
			"rule_desc":     a.RuleDescription,
			"agent":         nonEmptyStr(a.AgentName, ctx.Host),
			"src_ip":        a.SrcIP,
			"dst_ip":        nonEmptyStr(a.DstIP, a.AgentIP),
			"http_method":   a.HTTPMethod,
			"endpoint":      truncateStr(a.Endpoint, 240),
			"http_status":   a.HTTPStatus,
			"user_agent":    SummarizeUserAgent(a.UserAgent),
			"src_user":      a.SrcUser,
			"full_log":      truncateStr(a.FullLog, 420),
		}
		samples = append(samples, s)
	}

	meta := map[string]any{
		"organization":                      orgName,
		"agent_name":                        ctx.Host,
		"agent_ip":                          nonEmptyStr(strings.Join(batch.TargetIPs, ", "), "N/A"),
		"trigger_time_wib":                  firstTS,
		"last_triggered_time_wib":           lastTS,
		"event_count_total":                 batch.TotalInput,
		"event_count_unique":                batch.UniqueCount,
		"rule_ids":                          sliceCap(batch.RuleIDs, 15),
		"rule_descriptions":                 sliceCap(batch.RuleDescriptions, 10),
		"rule_groups":                       sliceCap(batch.RuleGroups, 15),
		"max_wazuh_rule_level":              maxIntVal(ctx.MaxRuleLevel, batch.MaxRuleLevel),
		"locked_wazuh_severity":             strings.ToUpper(nonEmptyStr(ctx.Severity, "MEDIUM")),
		"preliminary_classification_signal": ctx.Classification,
		"log_source":                        nonEmptyStr(strings.Join(batch.LogSources, ", "), "Wazuh SIEM"),
		"endpoint_target":                   nonEmptyStr(strings.Join(sliceCap(batch.Endpoints, 10), ", "), "N/A"),
		"gateway_response":                  gatewayResp,
		"correlation_overview":              ctx.CorrelationSummary,
		"source_origin_scope":               origin.ScopeLabel,
		"is_vulnerability_inventory_module": ctx.AlertCategory == "cve",
		"is_ssh_authentication_incident":    ctx.IsSSHBruteForce,
	}

	dossier := map[string]any{
		"incident_metadata": meta,
		"ip_intelligence_summary": map[string]any{
			"total_source_ips": len(origin.All),
			"malicious_ips":    maliciousIPs,
			"other_ips":        cleanIPs,
			"origin_notes":     origin.Notes,
		},
		"priority_alert_samples": samples,
	}
	if len(batch.HTTPMethods) > 0 || len(batch.Endpoints) > 0 || len(batch.UserAgents) > 0 {
		shortUAs := make([]string, 0, len(batch.UserAgents))
		for _, ua := range sliceCap(batch.UserAgents, 6) {
			if s := SummarizeUserAgent(ua); s != "" {
				shortUAs = append(shortUAs, s)
			}
		}
		dossier["http_patterns"] = map[string]any{
			"methods":             batch.HTTPMethods,
			"endpoints_sample":    sliceCap(batch.Endpoints, 15),
			"status_distribution": gatewayResp,
			"user_agents":         shortUAs,
		}
	}
	if ctx.IsSSHBruteForce {
		dossier["ssh_auth_patterns"] = map[string]any{
			"service":         "sshd (TCP/" + nonEmptyStr(strings.Join(batch.DstPorts, ","), "22") + ")",
			"total_events":    batch.TotalInput,
			"attempted_users": sliceCap(batch.SrcUsers, 20),
			"dst_ports":       batch.DstPorts,
		}
	}
	if len(batch.CVEs) > 0 {
		cveRows := make([]map[string]any, 0, len(batch.CVEs))
		for i, cve := range batch.CVEs {
			if i >= 20 {
				break
			}
			ci := cveIntel[cve]
			cveRows = append(cveRows, map[string]any{
				"cve_id":      cve,
				"severity":    ci.Severity,
				"description": truncateStr(ci.Description, 180),
			})
		}
		dossier["cve_summary"] = map[string]any{
			"total_unique_cves": len(batch.CVEs),
			"top_cves":          cveRows,
		}
	}
	if len(hashIntel) > 0 {
		dossier["file_hashes"] = hashIntel
	}
	if strings.TrimSpace(phase1Intent) != "" && ctx.AlertCategory == "attack" {
		if parsedIntent, ok := parseSimpleJSONMap(phase1Intent); ok {
			dossier["phase1_mapreduce_intent_analysis"] = parsedIntent
		} else {
			dossier["phase1_mapreduce_intent_analysis"] = truncateStr(phase1Intent, 2000)
		}
	}

	b, _ := json.Marshal(dossier)
	serialized := string(b)
	if len(serialized) > 15000 {
		for i := range samples {
			if fl, ok := samples[i]["full_log"].(string); ok {
				samples[i]["full_log"] = truncateStr(fl, 220)
			}
		}
		dossier["priority_alert_samples"] = sliceCapMap(samples, 5)
		b, _ = json.Marshal(dossier)
		serialized = string(b)
	}
	return dossier, serialized
}

// BuildModuleHint produces the exact n8n alert-module guidance string for Stage 2.
func BuildModuleHint(ctx CaseContext, batch BatchParseResult) string {
	if ctx.AlertCategory == "cve" {
		return "\nCATATAN MODUL: Alert berasal dari modul inventarisasi kerentanan Wazuh (vulnerability-detector) — audit versi paket terhadap database CVE/NVD (passive finding), BUKAN log serangan jaringan real-time.\n"
	}
	if ctx.IsSSHBruteForce {
		users := strings.Join(sliceCap(batch.SrcUsers, 10), ", ")
		if users == "" {
			users = "invalid user"
		}
		return fmt.Sprintf("\nCATATAN MODUL SSH (WAJIB DIPATUHI):\n- Insiden ini adalah aktivitas AUTENTIKASI / BRUTE-FORCE SSH pada layanan daemon sshd (TCP Port %s).\n- DILARANG KERAS menyebut endpoint web, URL/URI \"/\", HTTP method (GET/POST), kode status HTTP (200/400/404), User-Agent, atau WAF.\n- Fokus analisis pada: akun SSH yang dicoba (%s), Fail2ban/firewall perimeter, PasswordAuthentication no, PermitRootLogin no, serta audit /var/log/auth.log.\n",
			nonEmptyStr(strings.Join(batch.DstPorts, ","), "22"), users)
	}
	return ""
}

// BuildDetailAlertRows renders Section 2 ("Field | Detail") rows matching n8n Build IRIS Markdown Prompt.js.
func BuildDetailAlertRows(ctx CaseContext, batch BatchParseResult, origin SourceOriginInfo) string {
	ruleIDs := nonEmptyStr(strings.Join(batch.RuleIDs, ", "), "-")
	ruleDescs := nonEmptyStr(strings.Join(sliceCap(batch.RuleDescriptions, 5), "; "), ctx.DominantVector)
	ruleGroups := nonEmptyStr(strings.Join(sliceCap(batch.RuleGroups, 10), ", "), "-")
	lvl := maxIntVal(ctx.MaxRuleLevel, batch.MaxRuleLevel)
	lvlDisp := fmt.Sprintf("%d (%s)", lvl, strings.ToUpper(nonEmptyStr(ctx.Severity, "MEDIUM")))
	if lvl <= 0 {
		lvlDisp = strings.ToUpper(nonEmptyStr(ctx.Severity, "MEDIUM"))
	}

	var agentParts []string
	if len(batch.AffectedAgents) == 0 {
		agentParts = append(agentParts, "`"+ctx.Host+"`")
	} else {
		for _, ag := range sliceCap(batch.AffectedAgents, 8) {
			if ip := batch.AffectedAgentIPs[ag]; ip != "" {
				agentParts = append(agentParts, fmt.Sprintf("`%s` (`%s`)", ag, ip))
			} else {
				agentParts = append(agentParts, "`"+ag+"`")
			}
		}
	}
	agentDetails := strings.Join(agentParts, ", ")

	lastWIB := FormatWIB(batch.LastTimestamp)
	srcIPs := nonEmptyStr(strings.Join(origin.All, ", "), "N/A")
	if ctx.AlertCategory == "cve" {
		srcIPs = "N/A (Internal Vulnerability Detection)"
	}
	dstIPs := nonEmptyStr(strings.Join(batch.TargetIPs, ", "), "N/A")
	logSrc := nonEmptyStr(strings.Join(batch.LogSources, ", "), "Wazuh SIEM")

	mitreStr := "N/A"
	if len(batch.MitreIDs) > 0 {
		mitreStr = strings.Join(batch.MitreIDs, ", ")
		if len(batch.MitreTechniques) > 0 {
			mitreStr += " (" + strings.Join(sliceCap(batch.MitreTechniques, 4), "; ") + ")"
		}
		if len(batch.MitreTactics) > 0 {
			mitreStr += " — " + strings.Join(sliceCap(batch.MitreTactics, 4), ", ")
		}
	}

	endpointLabel := "Endpoint Target"
	endpointVal := nonEmptyStr(strings.Join(sliceCap(batch.Endpoints, 8), ", "), "N/A")
	gatewayLabel := "Respons Gateway"
	gatewayVal := "N/A"
	if len(batch.HTTPStatusCounts) > 0 {
		codes := make([]int, 0, len(batch.HTTPStatusCounts))
		for c := range batch.HTTPStatusCounts {
			codes = append(codes, c)
		}
		sort.Ints(codes)
		var parts []string
		for _, c := range codes {
			parts = append(parts, fmt.Sprintf("HTTP %d (%dx)", c, batch.HTTPStatusCounts[c]))
		}
		gatewayVal = strings.Join(parts, ", ")
	}
	if ctx.IsSSHBruteForce {
		endpointLabel = "Layanan Target"
		endpointVal = "sshd (TCP Port " + nonEmptyStr(strings.Join(batch.DstPorts, "/"), "22") + ")"
		gatewayLabel = "Event Autentikasi SSH"
		if len(batch.SrcUsers) > 0 {
			gatewayVal = "Percobaan akun: " + strings.Join(sliceCap(batch.SrcUsers, 8), ", ")
		} else {
			gatewayVal = "Authentication Failure / Brute-Force Event"
		}
	}

	attrVal := origin.ScopeLabel
	if origin.Notes != "" {
		attrVal += "<br>" + origin.Notes
	}
	if ctx.AlertCategory == "cve" {
		attrVal = "Internal Vulnerability Audit (Wazuh Agent)"
	}

	rows := [][]string{
		{"Rule ID", ruleIDs},
		{"Rule Description", ruleDescs},
		{"Rule Group", ruleGroups},
		{"Level", lvlDisp},
		{"Jumlah Event", strconv.Itoa(batch.TotalInput)},
		{"Agent Terdampak", agentDetails},
		{"Timestamp Terpicu (terakhir)", lastWIB},
		{"IP Sumber", srcIPs},
		{"IP Tujuan", dstIPs},
		{endpointLabel, endpointVal},
		{gatewayLabel, gatewayVal},
		{"Atribusi Sumber", attrVal},
		{"Sumber Log", logSrc},
		{"Mitre Attack", mitreStr},
	}

	var b strings.Builder
	for _, r := range rows {
		b.WriteString(fmt.Sprintf("| %s | %s |\n", r[0], escapeTableCellMD(r[1])))
	}
	return strings.TrimSpace(b.String())
}

// BuildChronologyRows renders Section 3 ("Tanggal & Waktu | Sumber | Target | Status | Detail") rows.
func BuildChronologyRows(ctx CaseContext, batch BatchParseResult) string {
	if len(batch.Alerts) == 0 {
		return fmt.Sprintf("| %s | Wazuh SIEM | `%s` | Detected | %s |", NowWIBFormatted(), ctx.Host, escapeTableCellMD(ctx.DominantVector))
	}
	limit := len(batch.Alerts)
	if limit > 8 {
		limit = 8
	}
	var b strings.Builder
	for i := 0; i < limit; i++ {
		a := batch.Alerts[i]
		ts := FormatWIB(a.Timestamp)
		src := nonEmptyStr(a.SrcIP, nonEmptyStr(a.Location, "Wazuh Agent"))
		if netipOK(a.SrcIP) {
			src = "`" + a.SrcIP + "`"
		}
		target := "`" + nonEmptyStr(a.AgentName, ctx.Host) + "`"
		if a.Endpoint != "" {
			target += " (`" + truncateStr(a.Endpoint, 60) + "`)"
		}
		status := "Detected"
		if a.HTTPStatus > 0 {
			status = fmt.Sprintf("HTTP %d", a.HTTPStatus)
		} else if ctx.AlertCategory == "cve" {
			status = nonEmptyStr(a.VulnSeverity, "Vulnerable")
		}
		detail := nonEmptyStr(a.RuleDescription, ctx.DominantVector)
		if a.UserAgent != "" {
			detail += " (UA: `" + SummarizeUserAgent(a.UserAgent) + "`)"
		}
		b.WriteString(fmt.Sprintf("| %s | %s | %s | %s | %s |\n", ts, escapeTableCellMD(src), escapeTableCellMD(target), status, escapeTableCellMD(detail)))
	}
	return strings.TrimSpace(b.String())
}

// BuildIOARows renders Section 4.1 ("Tipe IoA | Nilai | Keterangan") rows adapting to CVE/SSH/Web/System.
func BuildIOARows(ctx CaseContext, batch BatchParseResult, classification string) string {
	isFP := strings.EqualFold(classification, "False Positive")
	hashVal := "Tidak ditemukan indicator terkait"
	if len(batch.FileHashes) > 0 {
		hashVal = strings.Join(sliceCap(batch.FileHashes, 5), ", ")
	}

	if ctx.AlertCategory == "cve" {
		pkg := "N/A"
		if len(batch.VulnDetails) > 0 && batch.VulnDetails[0].PackageName != "" {
			pkg = fmt.Sprintf("`%s` versi `%s`", batch.VulnDetails[0].PackageName, nonEmptyStr(batch.VulnDetails[0].PackageVer, "-"))
		}
		cveList := nonEmptyStr(strings.Join(sliceCap(batch.CVEs, 8), ", "), "-")
		return strings.Join([]string{
			fmt.Sprintf("| Vulnerable Package | %s | Paket terpasang rentan terhadap publikasi celah keamanan (%s) |", pkg, escapeTableCellMD(cveList)),
			"| Payload / Pattern | N/A (Internal Vulnerability Audit) | Tidak ditemukan payload eksploitasi aktif pada sistem |",
			fmt.Sprintf("| Hash | %s | %s |", escapeTableCellMD(hashVal), terStr(len(batch.FileHashes) > 0, "Hash file teramati pada alert", "N/A")),
		}, "\n")
	}

	if ctx.IsSSHBruteForce {
		ports := nonEmptyStr(strings.Join(batch.DstPorts, "/"), "22")
		users := nonEmptyStr(strings.Join(sliceCap(batch.SrcUsers, 8), ", "), "invalid/root")
		return strings.Join([]string{
			fmt.Sprintf("| Layanan Target | TCP %s (OpenSSH Daemon / sshd) | Layanan autentikasi remote SSH yang menjadi target percobaan akses |", escapeTableCellMD(ports)),
			fmt.Sprintf("| Akun Target / Pola SSH | `%s` | Percobaan autentikasi berulang pada layanan SSH |", escapeTableCellMD(users)),
			fmt.Sprintf("| Hash | %s | %s |", escapeTableCellMD(hashVal), terStr(len(batch.FileHashes) > 0, "Hash file teramati pada alert", "N/A")),
		}, "\n")
	}

	if ctx.AlertCategory == "system" && len(batch.Endpoints) == 0 && len(batch.SourceIPs) == 0 {
		return strings.Join([]string{
			"| Event Sistem | `" + escapeTableCellMD(nonEmptyStr(batch.Primary.RuleDescription, ctx.DominantVector)) + "` | Deteksi operasional/audit internal host tanpa vektor serangan jaringan |",
			fmt.Sprintf("| Hash | %s | %s |", escapeTableCellMD(hashVal), terStr(len(batch.FileHashes) > 0, "Hash file teramati pada alert", "N/A")),
		}, "\n")
	}

	uris := nonEmptyStr(strings.Join(sliceCap(batch.Endpoints, 8), ", "), "N/A")
	uriNote := "Endpoint aplikasi yang menjadi target aktivitas serangan"
	if ctx.IsHTTP500 {
		uriNote = "Endpoint aplikasi yang mengalami kendala pemrosesan backend (HTTP 500)"
	} else if isFP {
		uriNote = "Endpoint aplikasi yang diakses oleh request; tidak ditemukan payload eksploitasi"
	}
	pattern := nonEmptyStr(SummarizeUserAgent(batch.Primary.UserAgent), nonEmptyStr(batch.Primary.HTTPMethod, "N/A"))
	patternNote := nonEmptyStr(batch.Primary.RuleDescription, ctx.DominantVector)
	return strings.Join([]string{
		fmt.Sprintf("| URL / Path | `%s` | %s |", escapeTableCellMD(truncateStr(uris, 180)), uriNote),
		fmt.Sprintf("| Request / Pattern | `%s` | %s |", escapeTableCellMD(pattern), escapeTableCellMD(patternNote)),
		fmt.Sprintf("| Hash | %s | %s |", escapeTableCellMD(hashVal), terStr(len(batch.FileHashes) > 0, "Hash file teramati pada alert", "N/A")),
	}, "\n")
}

// BuildIOCRows renders Section 4.2 ("Tipe IoC | Nilai | Negara (ASN) | AbuseIPDB | Keterangan") rows without table header.
func BuildIOCRows(ips []string, intelMap map[string]enrich.IPIntel, hashes []string, hashIntel map[string]enrich.HashIntel, origin SourceOriginInfo, classification string) string {
	isFP := strings.EqualFold(classification, "False Positive")
	var rows []string

	for _, rawIP := range ips {
		addr, err := netip.ParseAddr(strings.TrimSpace(rawIP))
		if err != nil {
			continue
		}
		ipStr := addr.Unmap().String()
		ipType := "IPv4"
		if addr.Is6() {
			ipType = "IPv6"
		}
		intel, ok := intelMap[ipStr]
		geo := "Unknown (N/A)"
		scoreStr := "0%"
		note := "Sumber aktivitas terdeteksi pada alert (diverifikasi True Positive oleh analisis SOC)"
		if isFP {
			note = "Sumber request teramati (bukan IoC aktif pada klasifikasi False Positive)"
		}
		if ok {
			geo = fmt.Sprintf("%s (%s)", nonEmptyStr(intel.Country, "Unknown"), nonEmptyStr(intel.ASN, "N/A"))
			scoreStr = fmt.Sprintf("%d%%", intel.Score)
			switch intel.ReputationSource {
			case "private":
				note = "Internal / RFC-1918"
			case "cdn_edge":
				note = "CDN Edge (Non-Origin)"
			default:
				if !isFP && intel.Score > 0 {
					note = fmt.Sprintf("Malicious Score (%s) — %s", intel.ReputationSource, note)
				} else if intel.ReputationSource == "virustotal" {
					note = "Verified via VirusTotal — " + note
				}
			}
		}
		if meta, hasMeta := origin.PerIP[ipStr]; hasMeta && meta.IsInternal && meta.Note != "" {
			note = meta.Note
		}
		rows = append(rows, fmt.Sprintf("| %s | %s | %s | %s | %s |", ipType, ipStr, escapeTableCellMD(geo), scoreStr, escapeTableCellMD(note)))
	}

	for _, rawHash := range hashes {
		h := strings.ToLower(strings.TrimSpace(rawHash))
		if h == "" {
			continue
		}
		hi, ok := hashIntel[h]
		hType := "File"
		rep := "VirusTotal: 0/0"
		note := "Observed File Hash"
		if ok {
			if hi.HashType != "" {
				hType = hi.HashType
			}
			if hi.TotalEngines > 0 {
				rep = fmt.Sprintf("VT: %d/%d", hi.Malicious, hi.TotalEngines)
			}
			if hi.Malicious > 0 {
				note = fmt.Sprintf("VirusTotal: %d malicious (%s)", hi.Malicious, nonEmptyStr(hi.MeaningfulName, "sample"))
			} else if hi.MeaningfulName != "" {
				note = fmt.Sprintf("File: %s (%s)", hi.MeaningfulName, hi.Source)
			}
		}
		rows = append(rows, fmt.Sprintf("| Hash (%s) | %s | - | %s | %s |", hType, h, rep, escapeTableCellMD(note)))
	}

	if len(rows) == 0 {
		rows = append(rows, "| IP | Tidak ditemukan indicator terkait | N/A | N/A | Event internal/sistem tanpa sumber IP eksternal |")
		rows = append(rows, "| Hash | Tidak ditemukan indicator terkait | N/A | N/A | N/A |")
	}
	return strings.Join(rows, "\n")
}

// BuildCVEAppendix renders 100% unique CVEs table for Section 5 when CVE findings exist.
func BuildCVEAppendix(batch BatchParseResult) string {
	if len(batch.VulnDetails) == 0 && len(batch.CVEs) == 0 {
		return ""
	}
	var b strings.Builder
	count := len(batch.VulnDetails)
	if count == 0 {
		count = len(batch.CVEs)
	}
	b.WriteString(fmt.Sprintf("**Daftar Seluruh Kerentanan Terdeteksi (%d CVE)**\n\n", count))
	b.WriteString("| No. | CVE ID | CVSS | Severity | Attack Vector | Keterangan / Komponen |\n")
	b.WriteString("| :---: | :--- | :---: | :--- | :--- | :--- |\n")
	if len(batch.VulnDetails) > 0 {
		for i, v := range batch.VulnDetails {
			cvssStr := "-"
			if v.CVSS > 0 {
				cvssStr = fmt.Sprintf("%.1f", v.CVSS)
			}
			comp := nonEmptyStr(v.Title, "-")
			if v.PackageName != "" {
				comp = fmt.Sprintf("`%s` %s — %s", v.PackageName, v.PackageVer, comp)
			}
			b.WriteString(fmt.Sprintf("| %d | `%s` | %s | %s | %s | %s |\n",
				i+1, v.CVEID, cvssStr, nonEmptyStr(v.Severity, "N/A"), nonEmptyStr(v.Vector, "N/A"), escapeTableCellMD(truncateStr(comp, 140))))
		}
	} else {
		for i, cve := range batch.CVEs {
			b.WriteString(fmt.Sprintf("| %d | `%s` | - | N/A | N/A | Terdeteksi pada alert Wazuh |\n", i+1, cve))
		}
	}
	return strings.TrimSpace(b.String())
}

func escapeTableCellMD(v string) string {
	s := strings.ReplaceAll(strings.TrimSpace(v), "|", "\\|")
	s = strings.ReplaceAll(s, "\r\n", "<br>")
	s = strings.ReplaceAll(s, "\n", "<br>")
	return s
}

func netipOK(ip string) bool {
	_, err := netip.ParseAddr(strings.TrimSpace(ip))
	return err == nil
}

func sliceCap(s []string, n int) []string {
	if len(s) <= n {
		return s
	}
	return s[:n]
}

func sliceCapMap(s []map[string]any, n int) []map[string]any {
	if len(s) <= n {
		return s
	}
	return s[:n]
}

func maxIntVal(a, b int) int {
	if a > b {
		return a
	}
	return b
}

func parseSimpleJSONMap(raw string) (map[string]any, bool) {
	var m map[string]any
	if err := json.Unmarshal([]byte(strings.TrimSpace(raw)), &m); err == nil && m != nil {
		return m, true
	}
	return nil, false
}

func terStr(cond bool, a, b string) string {
	if cond {
		return a
	}
	return b
}
