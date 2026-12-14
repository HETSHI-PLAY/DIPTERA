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

// RankedIPIndicator captures a ranked source IP with its alert volume and threat intelligence metadata.
type RankedIPIndicator struct {
	IP         string `json:"ip"`
	Hits       int    `json:"hits"`
	AbuseScore int    `json:"abuseScore"`
	Country    string `json:"country,omitempty"`
	IsExternal bool   `json:"isExternal"`
	IsTarget   bool   `json:"isTarget,omitempty"`
	Reputation string `json:"reputation,omitempty"`
}

// RankAttackerIPs orders source IPs by threat severity and alert volume so the primary attacker IP
// always appears first across case indicators, Section 2 detail, Section 4 IoC table, and UI chips.
func RankAttackerIPs(batch BatchParseResult, intelMap map[string]enrich.IPIntel) ([]string, []RankedIPIndicator) {
	if len(batch.SourceIPs) == 0 {
		return nil, nil
	}

	targetSet := map[string]struct{}{}
	for _, rawT := range batch.TargetIPs {
		if addr, err := netip.ParseAddr(strings.TrimSpace(rawT)); err == nil {
			targetSet[addr.Unmap().String()] = struct{}{}
		}
	}
	for _, rawT := range batch.AffectedAgentIPs {
		if addr, err := netip.ParseAddr(strings.TrimSpace(rawT)); err == nil {
			targetSet[addr.Unmap().String()] = struct{}{}
		}
	}

	seen := map[string]struct{}{}
	candidates := make([]RankedIPIndicator, 0, len(batch.SourceIPs))
	hasNonTargetExternal := false

	for _, rawIP := range batch.SourceIPs {
		trimmed := strings.TrimSpace(rawIP)
		if trimmed == "" {
			continue
		}
		norm := trimmed
		var addr netip.Addr
		hasAddr := false
		if parsed, err := netip.ParseAddr(trimmed); err == nil {
			addr = parsed.Unmap()
			norm = addr.String()
			hasAddr = true
		}
		if _, dup := seen[norm]; dup {
			continue
		}
		seen[norm] = struct{}{}

		_, isTarget := targetSet[norm]
		intel, hasIntel := intelMap[norm]
		if !hasIntel && norm != trimmed {
			intel, hasIntel = intelMap[trimmed]
		}

		isPrivateAddr := hasAddr && (addr.IsPrivate() || addr.IsLoopback() || addr.IsLinkLocalUnicast() || addr.IsUnspecified())
		isExternal := hasAddr && !isPrivateAddr && intel.ReputationSource != "private"

		hits := batch.SourceIPCounts[norm]
		if hits == 0 && norm != trimmed {
			hits = batch.SourceIPCounts[trimmed]
		}
		if hits <= 0 {
			hits = 1
		}

		if isExternal && !isTarget {
			hasNonTargetExternal = true
		}

		candidates = append(candidates, RankedIPIndicator{
			IP:         norm,
			Hits:       hits,
			AbuseScore: intel.Score,
			Country:    intel.Country,
			IsExternal: isExternal,
			IsTarget:   isTarget,
			Reputation: intel.ReputationSource,
		})
	}

	if hasNonTargetExternal {
		filtered := make([]RankedIPIndicator, 0, len(candidates))
		for _, c := range candidates {
			if c.IsTarget {
				continue
			}
			filtered = append(filtered, c)
		}
		if len(filtered) > 0 {
			candidates = filtered
		}
	}

	isHighThreat := func(c RankedIPIndicator) bool {
		return c.AbuseScore >= 50 || (c.Reputation == "virustotal" && c.AbuseScore > 0)
	}

	sort.SliceStable(candidates, func(i, j int) bool {
		a, b := candidates[i], candidates[j]
		aExtNonTarget := a.IsExternal && !a.IsTarget
		bExtNonTarget := b.IsExternal && !b.IsTarget
		if aExtNonTarget != bExtNonTarget {
			return aExtNonTarget
		}
		if a.IsTarget != b.IsTarget {
			return !a.IsTarget
		}
		aHigh := isHighThreat(a)
		bHigh := isHighThreat(b)
		if aHigh != bHigh {
			return aHigh
		}
		if a.AbuseScore != b.AbuseScore {
			return a.AbuseScore > b.AbuseScore
		}
		if a.Hits != b.Hits {
			return a.Hits > b.Hits
		}
		return a.IP < b.IP
	})

	ordered := make([]string, len(candidates))
	for i, c := range candidates {
		ordered[i] = c.IP
	}
	return ordered, candidates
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

	type scoredIP struct {
		score       int
		hits        int
		ip          string
		isMalicious bool
		entry       map[string]any
	}
	var allCandidates []scoredIP
	maxAbuseScore := 0
	for _, ip := range origin.All {
		intel, ok := ipIntel[ip]
		hits := batch.SourceIPCounts[ip]
		entry := map[string]any{
			"ip":     ip,
			"origin": origin.PerIP[ip].Kind,
			"score":  0,
		}
		if hits > 0 {
			entry["hits"] = hits
		}
		isMalicious := false
		if ok {
			entry["score"] = intel.Score
			if intel.Score > maxAbuseScore {
				maxAbuseScore = intel.Score
			}
			if c := strings.TrimSpace(intel.Country); c != "" {
				entry["country"] = c
			}
			if a := strings.TrimSpace(intel.ASN); a != "" {
				entry["asn"] = a
			}
			if isp := strings.TrimSpace(intel.ISP); isp != "" {
				entry["isp"] = truncateStr(isp, 64)
			}
			if src := strings.TrimSpace(intel.ReputationSource); src != "" {
				entry["source"] = src
			}
			isMalicious = intel.Score >= 50 || (intel.ReputationSource == "virustotal" && intel.Score > 0)
		}
		allCandidates = append(allCandidates, scoredIP{
			score:       intel.Score,
			hits:        hits,
			ip:          ip,
			isMalicious: isMalicious,
			entry:       entry,
		})
	}
	sort.SliceStable(allCandidates, func(i, j int) bool {
		if allCandidates[i].score != allCandidates[j].score {
			return allCandidates[i].score > allCandidates[j].score
		}
		if allCandidates[i].hits != allCandidates[j].hits {
			return allCandidates[i].hits > allCandidates[j].hits
		}
		return allCandidates[i].ip < allCandidates[j].ip
	})

	allIPEntries := make([]map[string]any, 0, len(allCandidates))
	maliciousOnly := make([]map[string]any, 0, len(allCandidates))
	for _, c := range allCandidates {
		allIPEntries = append(allIPEntries, c.entry)
		if c.isMalicious {
			maliciousOnly = append(maliciousOnly, c.entry)
		}
	}

	const maxPromptMaliciousIPs = 25
	maliciousCapped := sliceCapMap(maliciousOnly, maxPromptMaliciousIPs)
	ipIntelSummary := map[string]any{
		"total_unique_ips":          len(origin.All),
		"public_ip_count":           len(origin.External),
		"internal_ip_count":         len(origin.Internal),
		"malicious_ip_count_gte_50": len(maliciousOnly),
		"max_abuse_score":           maxAbuseScore,
		"malicious_ips":             maliciousCapped,
		"note":                      "Seluruh 100% daftar IP beserta enrichment AbuseIPDB/VirusTotal/ASN sudah otomatis ditampilkan lengkap pada Tabel IoC (Section 4) oleh sistem.",
	}
	if len(maliciousOnly) > len(maliciousCapped) {
		ipIntelSummary["additional_malicious_ips_in_ioc_table"] = len(maliciousOnly) - len(maliciousCapped)
	}
	if len(maliciousOnly) == 0 && len(allIPEntries) > 0 {
		ipIntelSummary["top_non_malicious_ips"] = sliceCapMap(allIPEntries, 6)
	}
	if strings.TrimSpace(origin.Notes) != "" {
		ipIntelSummary["origin_notes"] = truncateStr(origin.Notes, 400)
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
		"incident_metadata":       meta,
		"ip_intelligence_summary": ipIntelSummary,
		"priority_alert_samples":  samples,
	}
	var httpPatterns map[string]any
	if len(batch.HTTPMethods) > 0 || len(batch.Endpoints) > 0 || len(batch.UserAgents) > 0 {
		shortUAs := make([]string, 0, len(batch.UserAgents))
		for _, ua := range sliceCap(batch.UserAgents, 6) {
			if s := SummarizeUserAgent(ua); s != "" {
				shortUAs = append(shortUAs, s)
			}
		}
		httpPatterns = map[string]any{
			"methods":             batch.HTTPMethods,
			"endpoints_sample":    sliceCap(batch.Endpoints, 15),
			"status_distribution": gatewayResp,
			"user_agents":         shortUAs,
		}
		dossier["http_patterns"] = httpPatterns
	}
	if ctx.IsSSHBruteForce {
		dossier["ssh_auth_patterns"] = map[string]any{
			"service":         "sshd (TCP Port " + formatPortList(batch.DstPorts, 15, "22") + ")",
			"total_events":    batch.TotalInput,
			"attempted_users": sliceCap(batch.SrcUsers, 20),
			"dst_ports":       batch.DstPorts,
		}
	}
	if len(batch.CVEs) > 0 {
		cveRows := make([]map[string]any, 0, min(10, len(batch.CVEs)))
		for i, cve := range batch.CVEs {
			if i >= 10 {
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
		hashKeys := make([]string, 0, len(hashIntel))
		for k := range hashIntel {
			hashKeys = append(hashKeys, k)
		}
		sort.Strings(hashKeys)
		if len(hashKeys) > 10 {
			hashKeys = hashKeys[:10]
		}
		cappedHashes := make(map[string]enrich.HashIntel, len(hashKeys))
		for _, k := range hashKeys {
			cappedHashes[k] = hashIntel[k]
		}
		dossier["file_hashes"] = cappedHashes
		if len(hashIntel) > len(cappedHashes) {
			dossier["total_file_hashes"] = len(hashIntel)
		}
	}
	if strings.TrimSpace(phase1Intent) != "" && ctx.AlertCategory == "attack" {
		if parsedIntent, ok := parseSimpleJSONMap(phase1Intent); ok {
			if pb, err := json.Marshal(parsedIntent); err == nil && len(pb) <= 2000 {
				dossier["phase1_mapreduce_intent_analysis"] = parsedIntent
			} else {
				dossier["phase1_mapreduce_intent_analysis"] = truncateStr(phase1Intent, 1800)
			}
		} else {
			dossier["phase1_mapreduce_intent_analysis"] = truncateStr(phase1Intent, 1800)
		}
	}

	const maxCompactDossierChars = 15000
	b, _ := json.Marshal(dossier)
	serialized := string(b)

	// Pass 1: compact alert samples (matching n8n Build IRIS Markdown Prompt.js)
	if len(serialized) > maxCompactDossierChars {
		for i := range samples {
			if fl, ok := samples[i]["full_log"].(string); ok {
				samples[i]["full_log"] = truncateStr(fl, 220)
			}
			if ep, ok := samples[i]["endpoint"].(string); ok {
				samples[i]["endpoint"] = truncateStr(ep, 160)
			}
		}
		samples = sliceCapMap(samples, 5)
		dossier["priority_alert_samples"] = samples
		b, _ = json.Marshal(dossier)
		serialized = string(b)
	}

	// Pass 2: shrink malicious_ips to 12 when payload still exceeds 15KB
	if len(serialized) > maxCompactDossierChars && len(maliciousCapped) > 12 {
		maliciousCapped = maliciousCapped[:12]
		ipIntelSummary["malicious_ips"] = maliciousCapped
		ipIntelSummary["additional_malicious_ips_in_ioc_table"] = len(maliciousOnly) - len(maliciousCapped)
		b, _ = json.Marshal(dossier)
		serialized = string(b)
	}

	// Pass 3: aggressive compaction if payload still exceeds 15KB
	if len(serialized) > maxCompactDossierChars {
		for i := range samples {
			if fl, ok := samples[i]["full_log"].(string); ok {
				samples[i]["full_log"] = truncateStr(fl, 140)
			}
		}
		samples = sliceCapMap(samples, 3)
		dossier["priority_alert_samples"] = samples
		if len(maliciousCapped) > 8 {
			maliciousCapped = maliciousCapped[:8]
			ipIntelSummary["malicious_ips"] = maliciousCapped
			ipIntelSummary["additional_malicious_ips_in_ioc_table"] = len(maliciousOnly) - len(maliciousCapped)
		}
		if httpPatterns != nil {
			httpPatterns["endpoints_sample"] = sliceCap(batch.Endpoints, 8)
		}
		if _, hasPhase1 := dossier["phase1_mapreduce_intent_analysis"]; hasPhase1 {
			dossier["phase1_mapreduce_intent_analysis"] = truncateStr(phase1Intent, 1000)
		}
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
			formatPortList(batch.DstPorts, 15, "22"), users)
	}
	return ""
}

// FormatDisplayAgentHeader formats the plain header agent label matching n8n displayAgentHeader.
func FormatDisplayAgentHeader(ctx CaseContext, batch BatchParseResult) string {
	if len(batch.AffectedAgents) > 1 {
		return fmt.Sprintf("%d host (%s)", len(batch.AffectedAgents), strings.Join(sliceCap(batch.AffectedAgents, 6), ", "))
	}
	if len(batch.AffectedAgents) == 1 && strings.TrimSpace(batch.AffectedAgents[0]) != "" {
		return strings.TrimSpace(batch.AffectedAgents[0])
	}
	if s := strings.TrimSpace(batch.Primary.AgentName); s != "" {
		return s
	}
	return nonEmptyStr(ctx.Host, "Unknown Host")
}

// FormatDisplayAgentDetail formats Section 2 "Agent Terdampak" matching n8n displayAgentDetail.
func FormatDisplayAgentDetail(ctx CaseContext, batch BatchParseResult) string {
	if len(batch.AffectedAgents) > 0 {
		parts := make([]string, 0, len(batch.AffectedAgents))
		for _, ag := range sliceCap(batch.AffectedAgents, 8) {
			ip := nonEmptyStr(batch.AffectedAgentIPs[ag], nonEmptyStr(strings.Join(batch.TargetIPs, ", "), "N/A"))
			parts = append(parts, fmt.Sprintf("%s (IP: %s)", ag, ip))
		}
		return strings.Join(parts, "; ")
	}
	return fmt.Sprintf("%s (IP: %s)", nonEmptyStr(batch.Primary.AgentName, nonEmptyStr(ctx.Host, "Unknown Host")), nonEmptyStr(strings.Join(batch.TargetIPs, ", "), "N/A"))
}

// affectedTargetIPText resolves unique affected target/agent IPs (matching n8n affectedIpText, never tenant name).
func affectedTargetIPText(batch BatchParseResult) string {
	seen := map[string]struct{}{}
	var ips []string
	for _, ag := range batch.AffectedAgents {
		ip := strings.TrimSpace(batch.AffectedAgentIPs[ag])
		if ip != "" && ip != "N/A" {
			if _, ok := seen[ip]; !ok {
				seen[ip] = struct{}{}
				ips = append(ips, ip)
			}
		}
	}
	for _, ip := range batch.TargetIPs {
		ip = strings.TrimSpace(ip)
		if ip != "" && ip != "N/A" {
			if _, ok := seen[ip]; !ok {
				seen[ip] = struct{}{}
				ips = append(ips, ip)
			}
		}
	}
	if len(ips) > 0 {
		return strings.Join(ips, ", ")
	}
	return "N/A"
}

// BuildDetailAlertRows renders Section 2 ("Field | Detail") rows matching n8n Build IRIS Markdown Prompt.js.
func BuildDetailAlertRows(ctx CaseContext, batch BatchParseResult, origin SourceOriginInfo) string {
	ruleIDs := nonEmptyStr(strings.Join(batch.RuleIDs, ", "), "-")
	ruleDescs := nonEmptyStr(strings.Join(sliceCap(batch.RuleDescriptions, 5), "; "), ctx.DominantVector)
	ruleGroups := nonEmptyStr(strings.Join(sliceCap(batch.RuleGroups, 10), ", "), "-")
	lvl := maxIntVal(ctx.MaxRuleLevel, batch.MaxRuleLevel)
	lvlDisp := "N/A"
	if lvl > 0 {
		lvlDisp = strconv.Itoa(lvl)
	}

	agentDetails := FormatDisplayAgentDetail(ctx, batch)

	lastWIB := FormatWIB(batch.LastTimestamp)
	srcIPs := nonEmptyStr(strings.Join(origin.All, ", "), "N/A")
	if ctx.AlertCategory == "cve" {
		srcIPs = "N/A (Internal Vulnerability Detection)"
	}
	dstIPs := affectedTargetIPText(batch)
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
		endpointVal = "sshd (TCP Port " + formatPortList(batch.DstPorts, 15, "22") + ")"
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

// BuildChronologyRows renders Section 3 ("Tanggal & Waktu | Sumber | Target | Status | Detail") rows
// matching n8n Build IRIS Markdown Prompt.js (grouped by srcIp + status, RAW IP, affected agent target IP).
func BuildChronologyRows(ctx CaseContext, batch BatchParseResult) string {
	fallbackIP := affectedTargetIPText(batch)
	if fallbackIP == "N/A" {
		fallbackIP = firstNonEmpty(batch.Primary.AgentIP, batch.Primary.DstIP, batch.Primary.AgentName)
	}
	if len(batch.Alerts) == 0 {
		targetDisp := nonEmptyStr(fallbackIP, "N/A")
		if ctx.IsSSHBruteForce {
			targetDisp = nonEmptyStr(fallbackIP, "Target") + ":22 (sshd)"
			return fmt.Sprintf("| %s | Sumber tidak tersedia | %s | SSH Auth Failure | Terdeteksi percobaan autentikasi SSH (sshd) berdasarkan bukti pada alert. |", NowWIBFormatted(), escapeTableCellMD(targetDisp))
		}
		if ctx.AlertCategory == "cve" {
			return fmt.Sprintf("| %s | Wazuh Agent (%s) | %s | Vulnerable | Terdeteksi kerentanan paket berdasarkan inventaris CVE pada alert. |", NowWIBFormatted(), escapeTableCellMD(FormatDisplayAgentHeader(ctx, batch)), escapeTableCellMD(targetDisp))
		}
		return fmt.Sprintf("| %s | Sumber tidak tersedia | %s | N/A | %s |", NowWIBFormatted(), escapeTableCellMD(targetDisp), escapeTableCellMD(ctx.DominantVector))
	}

	type pathCount struct {
		path  string
		count int
	}
	type chronoStat struct {
		src         string
		status      string
		count       int
		hasFirst    bool
		firstTime   time.Time
		lastTime    time.Time
		firstRaw    string
		lastRaw     string
		targets     []string
		targetSet   map[string]struct{}
		pathCounts  map[string]int
		pathOrder   []string
		isSSH       bool
		sshUsers    map[string]int
		sshRuleIDs  []string
		sshRuleSet  map[string]struct{}
		sshEvents   []string
		sshEventSet map[string]struct{}
		alerts      []ParsedAlert
	}

	var statsOrder []*chronoStat
	statsMap := map[string]*chronoStat{}

	for _, a := range batch.Alerts {
		combined := strings.ToLower(strings.Join([]string{a.RuleDescription, a.Endpoint, a.FullLog, strings.Join(a.RuleGroups, " ")}, " "))
		isSSHAlert := ctx.IsSSHBruteForce || sshBruteRe.MatchString(combined) || a.RuleID == "5763" || a.RuleID == "5712" || a.RuleID == "5503"

		src := strings.TrimSpace(a.SrcIP)
		if src == "" {
			if ctx.AlertCategory == "cve" {
				src = "Wazuh Agent (" + nonEmptyStr(a.AgentName, FormatDisplayAgentHeader(ctx, batch)) + ")"
			} else if len(batch.SourceIPs) > 0 && !isSystemOnlyAlert(a) {
				src = batch.SourceIPs[0]
			} else {
				src = nonEmptyStr(a.Location, "Wazuh Agent")
			}
		}

		// Target column MUST represent affected target/agent IP (never tenant name or endpoint URL path).
		tgtIP := firstNonEmpty(a.AgentIP, a.DstIP, fallbackIP, a.AgentName)
		if tgtIP == "" {
			tgtIP = "N/A"
		}
		tgtDisplay := tgtIP
		if isSSHAlert {
			p := firstNonEmpty(a.DstPort, formatPortList(batch.DstPorts, 6, "22"))
			tgtDisplay = fmt.Sprintf("%s:%s (sshd)", tgtIP, p)
		} else if strings.TrimSpace(a.DstPort) != "" {
			tgtDisplay = tgtIP + ":" + strings.TrimSpace(a.DstPort)
		}

		statusStr := "N/A"
		if isSSHAlert {
			statusStr = inferSSHStatus(a)
		} else if a.HTTPStatus > 0 {
			statusStr = strconv.Itoa(a.HTTPStatus)
		} else if ctx.AlertCategory == "cve" {
			statusStr = nonEmptyStr(a.VulnSeverity, "Vulnerable")
		}

		statKey := src + "\x00" + statusStr
		st, ok := statsMap[statKey]
		if !ok {
			st = &chronoStat{
				src:         src,
				status:      statusStr,
				targetSet:   map[string]struct{}{},
				pathCounts:  map[string]int{},
				sshUsers:    map[string]int{},
				sshRuleSet:  map[string]struct{}{},
				sshEventSet: map[string]struct{}{},
			}
			statsMap[statKey] = st
			statsOrder = append(statsOrder, st)
		}
		st.count++
		st.alerts = append(st.alerts, a)
		if isSSHAlert {
			st.isSSH = true
		}

		if tgtDisplay != "" && tgtDisplay != "N/A" {
			if _, exists := st.targetSet[tgtDisplay]; !exists {
				st.targetSet[tgtDisplay] = struct{}{}
				st.targets = append(st.targets, tgtDisplay)
			}
		}

		if tParsed, okT := parseAlertTimestamp(a.Timestamp); okT {
			if !st.hasFirst {
				st.hasFirst = true
				st.firstTime = tParsed
				st.lastTime = tParsed
				st.firstRaw = a.Timestamp
				st.lastRaw = a.Timestamp
			} else {
				if tParsed.Before(st.firstTime) {
					st.firstTime = tParsed
					st.firstRaw = a.Timestamp
				}
				if tParsed.After(st.lastTime) {
					st.lastTime = tParsed
					st.lastRaw = a.Timestamp
				}
			}
		} else if !st.hasFirst && st.firstRaw == "" {
			st.firstRaw = a.Timestamp
			st.lastRaw = a.Timestamp
		}

		if isSSHAlert {
			user := firstNonEmpty(a.SrcUser, "root")
			st.sshUsers[user]++
			if a.RuleID != "" {
				if _, exists := st.sshRuleSet[a.RuleID]; !exists {
					st.sshRuleSet[a.RuleID] = struct{}{}
					st.sshRuleIDs = append(st.sshRuleIDs, a.RuleID)
				}
			}
			if _, exists := st.sshEventSet[statusStr]; !exists {
				st.sshEventSet[statusStr] = struct{}{}
				st.sshEvents = append(st.sshEvents, statusStr)
			}
		} else if ctx.AlertCategory == "cve" {
			pkg := nonEmptyStr(a.PackageName, "paket sistem")
			if _, exists := st.pathCounts[pkg]; !exists {
				st.pathOrder = append(st.pathOrder, pkg)
			}
			st.pathCounts[pkg]++
		} else {
			uri := nonEmptyStr(strings.TrimSpace(a.Endpoint), "/")
			if _, exists := st.pathCounts[uri]; !exists {
				st.pathOrder = append(st.pathOrder, uri)
			}
			st.pathCounts[uri]++
		}
	}

	var b strings.Builder
	for _, st := range statsOrder {
		firstWIB := FormatWIB(st.firstRaw)
		lastWIB := FormatWIB(st.lastRaw)
		if !st.hasFirst && st.firstRaw == "" {
			firstWIB = FormatWIB(batch.FirstTimestamp)
			lastWIB = FormatWIB(batch.LastTimestamp)
		}
		timeStr := firstWIB
		if st.count > 1 || (st.hasFirst && !st.firstTime.Equal(st.lastTime)) || firstWIB != lastWIB {
			timeStr = firstWIB + " s/d " + lastWIB
		}

		rowTarget := strings.Join(st.targets, ", ")
		if rowTarget == "" {
			rowTarget = nonEmptyStr(fallbackIP, "N/A")
		}

		var detail string
		if st.isSSH {
			type uc struct {
				u string
				c int
			}
			var users []uc
			for u, c := range st.sshUsers {
				users = append(users, uc{u: u, c: c})
			}
			sort.SliceStable(users, func(i, j int) bool {
				if users[i].c != users[j].c {
					return users[i].c > users[j].c
				}
				return users[i].u < users[j].u
			})
			var userParts []string
			for i, item := range users {
				if i >= 6 {
					break
				}
				userParts = append(userParts, fmt.Sprintf("`%s` (%dx)", item.u, item.c))
			}
			userStr := "`root` / akun tidak valid"
			if len(userParts) > 0 {
				userStr = strings.Join(userParts, ", ")
			}
			evLabel := st.status
			if len(st.sshEvents) > 0 {
				evLabel = strings.Join(st.sshEvents, ", ")
			}
			ruleSuffix := ""
			if len(st.sshRuleIDs) > 0 {
				ruleSuffix = "; Rule " + strings.Join(st.sshRuleIDs, "/")
			}
			detail = fmt.Sprintf("%d event percobaan autentikasi SSH (sshd) — akun: %s (%s%s).", st.count, userStr, evLabel, ruleSuffix)
		} else if ctx.AlertCategory == "cve" {
			var pkgs []string
			for i, p := range st.pathOrder {
				if i >= 5 {
					break
				}
				pkgs = append(pkgs, fmt.Sprintf("`%s` (%dx)", p, st.pathCounts[p]))
			}
			detail = fmt.Sprintf("%d temuan kerentanan CVE pada paket: %s.", st.count, nonEmptyStr(strings.Join(pkgs, ", "), "`N/A`"))
		} else {
			pcs := make([]pathCount, 0, len(st.pathOrder))
			for _, p := range st.pathOrder {
				pcs = append(pcs, pathCount{path: p, count: st.pathCounts[p]})
			}
			sort.SliceStable(pcs, func(i, j int) bool {
				return pcs[i].count > pcs[j].count
			})
			var pathParts []string
			for i, pc := range pcs {
				if i >= 6 {
					break
				}
				pathParts = append(pathParts, fmt.Sprintf("`%s` (%dx)", truncateStr(pc.path, 120), pc.count))
			}
			targetDetails := "`N/A (tidak ada path HTTP)`"
			if len(pathParts) > 0 {
				targetDetails = strings.Join(pathParts, ", ")
			}
			perIpLabel := classifyPerIPActivityLabel(ctx, st.alerts)
			detail = fmt.Sprintf("%d event berindikasi %s: %s.", st.count, perIpLabel, targetDetails)
		}

		b.WriteString(fmt.Sprintf("| %s | %s | %s | %s | %s |\n",
			escapeTableCellMD(timeStr),
			escapeTableCellMD(st.src),
			escapeTableCellMD(rowTarget),
			escapeTableCellMD(st.status),
			escapeTableCellMD(detail),
		))
	}
	return strings.TrimSpace(b.String())
}

func parseAlertTimestamp(ts string) (time.Time, bool) {
	s := strings.TrimSpace(ts)
	if s == "" {
		return time.Time{}, false
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02T15:04:05.000-0700", "2006-01-02T15:04:05-0700", "2006-01-02 15:04:05"} {
		if t, err := time.Parse(layout, s); err == nil {
			return t, true
		}
	}
	return time.Time{}, false
}

func isSystemOnlyAlert(a ParsedAlert) bool {
	return a.HTTPMethod == "" && a.Endpoint == "" && a.HTTPStatus == 0 && a.SrcIP == ""
}

func inferSSHStatus(a ParsedAlert) string {
	low := strings.ToLower(a.RuleDescription + " " + a.FullLog)
	switch {
	case strings.Contains(low, "invalid user"):
		return "Invalid User"
	case strings.Contains(low, "maximum authentication"):
		return "Max Auth Attempts"
	case strings.Contains(low, "failed password"):
		return "Failed Password"
	default:
		return "SSH Auth Failure"
	}
}

func classifyPerIPActivityLabel(ctx CaseContext, alerts []ParsedAlert) string {
	if ctx.IsHTTP500 {
		return "anomali aplikasi web (HTTP 500)"
	}
	var hasSQLi, hasXSS, hasTraversal, hasCmdInj, hasRCE, hasScanner, hasWebScan bool
	for _, a := range alerts {
		blob := strings.ToLower(strings.Join([]string{a.RuleDescription, a.Endpoint, a.UserAgent, a.FullLog}, " "))
		switch {
		case strings.Contains(blob, "sql injection") || strings.Contains(blob, "union select") || strings.Contains(blob, "or 1=1"):
			hasSQLi = true
		case strings.Contains(blob, "<script") || strings.Contains(blob, "xss") || strings.Contains(blob, "onerror="):
			hasXSS = true
		case strings.Contains(blob, "../") || strings.Contains(blob, "/etc/passwd") || strings.Contains(blob, "traversal"):
			hasTraversal = true
		case strings.Contains(blob, "cmd.exe") || strings.Contains(blob, "/bin/sh") || strings.Contains(blob, "xp_cmdshell"):
			hasCmdInj = true
		case strings.Contains(blob, "${jndi:") || strings.Contains(blob, "rce") || strings.Contains(blob, "remote code execution"):
			hasRCE = true
		}
		if scannerUARe.MatchString(a.UserAgent) || scannerUARe.MatchString(a.FullLog) {
			hasScanner = true
		}
		if a.HTTPStatus == 400 || a.HTTPStatus == 403 || a.HTTPStatus == 404 || webScanRe.MatchString(blob) || strings.TrimSpace(a.Endpoint) != "" {
			hasWebScan = true
		}
	}
	switch {
	case hasRCE:
		return "percobaan Remote Code Execution / exploit probe"
	case hasSQLi:
		return "percobaan SQL Injection"
	case hasCmdInj:
		return "percobaan Command Injection"
	case hasXSS:
		return "percobaan Cross-Site Scripting (XSS)"
	case hasTraversal:
		return "percobaan Directory Traversal"
	case hasScanner || hasWebScan:
		return "pemindaian endpoint web"
	default:
		return nonEmptyStr(strings.ToLower(ctx.DominantVector), "aktivitas terdeteksi")
	}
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
		ports := formatPortList(batch.DstPorts, 15, "22")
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

// BuildIOCRows renders Section 4.2 ("Tipe IoC | Nilai | Negara (ASN) | AbuseIPDB | Keterangan") rows
// matching Alpha Reporter n8n while preserving IPv4/IPv6 distinction, sorting public malicious IPs first,
// keeping internal/private IPs at the bottom, and always including a Hash row (even when empty).
func BuildIOCRows(ips []string, ipCounts map[string]int, intelMap map[string]enrich.IPIntel, hashes []string, hashIntel map[string]enrich.HashIntel, origin SourceOriginInfo, classification string) string {
	isFP := strings.EqualFold(classification, "False Positive")

	type iocCandidate struct {
		ipStr      string
		ipType     string
		isInternal bool
		enriched   bool
		score      int
		hits       int
		intel      enrich.IPIntel
		meta       SourceOriginMeta
	}

	seenIPs := map[string]struct{}{}
	candidates := make([]iocCandidate, 0, len(ips))
	for _, rawIP := range ips {
		trimmed := strings.TrimSpace(rawIP)
		if trimmed == "" {
			continue
		}
		addr, err := netip.ParseAddr(trimmed)
		if err != nil {
			continue
		}
		unmapped := addr.Unmap()
		ipStr := unmapped.String()
		if _, dup := seenIPs[ipStr]; dup {
			continue
		}
		seenIPs[ipStr] = struct{}{}

		ipType := "IPv4"
		if unmapped.Is6() {
			ipType = "IPv6"
		}

		intel, ok := intelMap[ipStr]
		if !ok && ipStr != trimmed {
			intel, ok = intelMap[trimmed]
		}
		meta := origin.PerIP[ipStr]

		isInternal := meta.IsInternal || unmapped.IsPrivate() || unmapped.IsLoopback() || unmapped.IsLinkLocalUnicast() || unmapped.IsUnspecified() || intel.ReputationSource == "private"
		enriched := ok && (intel.ReputationSource != "" || intel.Country != "" || intel.ASN != "" || intel.ISP != "" || intel.Score > 0)
		hits := 0
		if ipCounts != nil {
			hits = ipCounts[ipStr]
			if hits == 0 && ipStr != trimmed {
				hits = ipCounts[trimmed]
			}
		}

		candidates = append(candidates, iocCandidate{
			ipStr:      ipStr,
			ipType:     ipType,
			isInternal: isInternal,
			enriched:   enriched,
			score:      intel.Score,
			hits:       hits,
			intel:      intel,
			meta:       meta,
		})
	}

	// Sort: non-internal before internal; among public: score desc -> enriched -> hits desc -> IP asc;
	// among internal: hits desc -> IP asc.
	sort.SliceStable(candidates, func(i, j int) bool {
		a, b := candidates[i], candidates[j]
		if a.isInternal != b.isInternal {
			return !a.isInternal
		}
		if !a.isInternal {
			if a.score != b.score {
				return a.score > b.score
			}
			if a.enriched != b.enriched {
				return a.enriched
			}
		}
		if a.hits != b.hits {
			return a.hits > b.hits
		}
		return a.ipStr < b.ipStr
	})

	var rows []string
	ipRowCount := 0
	for _, c := range candidates {
		ipRowCount++
		if c.isInternal {
			geo := "Internal / Private Network"
			note := "Internal / RFC-1918"
			switch c.meta.Kind {
			case "loopback":
				geo = "Loopback / Local Host"
				note = "Loopback / Local Host (request lokal atau reverse proxy)"
			case "same_subnet":
				geo = "Internal / Adjacent Network"
				note = "IP dalam subnet /24 target; bukan sumber eksternal"
			case "target_self":
				geo = "Internal / Target Host"
				note = "IP target sendiri (request lokal)"
			default:
				if strings.TrimSpace(c.meta.Note) != "" {
					note = c.meta.Note
				}
			}
			rows = append(rows, fmt.Sprintf("| %s | %s | %s | N/A | %s |", c.ipType, c.ipStr, escapeTableCellMD(geo), escapeTableCellMD(note)))
			continue
		}

		if c.intel.ReputationSource == "cdn_edge" {
			geo := formatGeoASN(c.intel)
			cdnName := nonEmptyStr(c.intel.ISP, nonEmptyStr(c.intel.ASN, "CDN"))
			note := fmt.Sprintf("CDN Edge (%s); sumber asli di header CF-Connecting-IP / X-Forwarded-For", cdnName)
			rows = append(rows, fmt.Sprintf("| %s | %s | %s | N/A | %s |", c.ipType, c.ipStr, escapeTableCellMD(geo), escapeTableCellMD(note)))
			continue
		}

		if c.enriched {
			geo := formatGeoASN(c.intel)
			srcLabel := "AbuseIPDB"
			if strings.EqualFold(c.intel.ReputationSource, "virustotal") {
				srcLabel = "VirusTotal"
			}
			threatLabel := classifyThreatScore(c.intel.Score, true)
			abuseCell := fmt.Sprintf("%d%% [%s]", c.intel.Score, threatLabel)
			if srcLabel == "VirusTotal" {
				abuseCell = fmt.Sprintf("VirusTotal: %d%% [%s]", c.intel.Score, threatLabel)
			}
			note := fmt.Sprintf("Threat Intel %s: %s", srcLabel, threatLabel)
			if isFP {
				note = "Bukan IoC pada klasifikasi False Positive; tetap dicatat sebagai sumber request"
			}
			rows = append(rows, fmt.Sprintf("| %s | %s | %s | %s | %s |", c.ipType, c.ipStr, escapeTableCellMD(geo), abuseCell, escapeTableCellMD(note)))
			continue
		}

		note := "External Source IP [Reputation Not Enriched]"
		if isFP {
			note = "Bukan IoC pada klasifikasi False Positive; " + note
		}
		rows = append(rows, fmt.Sprintf("| %s | %s | External Network | N/A | %s |", c.ipType, c.ipStr, escapeTableCellMD(note)))
	}

	if ipRowCount == 0 {
		rows = append(rows, "| IP | Tidak ditemukan indicator terkait | N/A | N/A | N/A |")
	}

	seenHashes := map[string]struct{}{}
	hashRowCount := 0
	for _, rawHash := range hashes {
		h := strings.ToLower(strings.TrimSpace(rawHash))
		if h == "" {
			continue
		}
		if _, dup := seenHashes[h]; dup {
			continue
		}
		seenHashes[h] = struct{}{}
		hashRowCount++

		hi, ok := hashIntel[h]
		note := "Hash Terdeteksi [VirusTotal Not Enriched]"
		if ok {
			if hi.TotalEngines > 0 {
				note = fmt.Sprintf("VirusTotal Detections: %d/%d", hi.Malicious, hi.TotalEngines)
				if hi.MeaningfulName != "" {
					note += " (" + hi.MeaningfulName + ")"
				}
			} else if hi.MeaningfulName != "" {
				note = fmt.Sprintf("File: %s (%s)", hi.MeaningfulName, nonEmptyStr(hi.Source, "VirusTotal"))
			}
		}
		rows = append(rows, fmt.Sprintf("| Hash | %s | N/A | N/A | %s |", h, escapeTableCellMD(note)))
	}

	if hashRowCount == 0 {
		rows = append(rows, "| Hash | Tidak ditemukan indicator terkait | N/A | N/A | N/A |")
	}

	return strings.Join(rows, "\n")
}

func formatPortList(ports []string, maxShow int, fallback string) string {
	if maxShow <= 0 {
		maxShow = 15
	}
	seen := map[string]struct{}{}
	clean := make([]string, 0, len(ports))
	for _, raw := range ports {
		p := strings.TrimSpace(raw)
		if p == "" {
			continue
		}
		if _, ok := seen[p]; ok {
			continue
		}
		seen[p] = struct{}{}
		clean = append(clean, p)
	}
	if len(clean) == 0 {
		return fallback
	}
	if len(clean) <= maxShow {
		return strings.Join(clean, ", ")
	}
	return fmt.Sprintf("%s (+%d lainnya)", strings.Join(clean[:maxShow], ", "), len(clean)-maxShow)
}

func classifyThreatScore(score int, enriched bool) string {
	if !enriched {
		return "Not Enriched"
	}
	if score >= 70 {
		return "Malicious / High Risk"
	}
	if score >= 20 {
		return "Suspicious / Moderate Risk"
	}
	if score == 0 {
		return "Clean / 0% Abuse Confidence"
	}
	return "Low Reported Abuse Score"
}

var countryCodeMap = map[string]string{
	"AD": "Andorra", "AE": "United Arab Emirates", "AF": "Afghanistan", "AL": "Albania", "AM": "Armenia",
	"AO": "Angola", "AR": "Argentina", "AT": "Austria", "AU": "Australia", "AUS": "Australia", "AZ": "Azerbaijan",
	"BA": "Bosnia and Herzegovina", "BD": "Bangladesh", "BE": "Belgium", "BG": "Bulgaria", "BH": "Bahrain",
	"BO": "Bolivia", "BR": "Brazil", "BRA": "Brazil", "BY": "Belarus", "CA": "Canada", "CAN": "Canada",
	"CH": "Switzerland", "CL": "Chile", "CN": "China", "CHN": "China", "CO": "Colombia", "CR": "Costa Rica",
	"CY": "Cyprus", "CZ": "Czechia", "DE": "Germany", "DEU": "Germany", "DK": "Denmark", "DO": "Dominican Republic",
	"DZ": "Algeria", "EC": "Ecuador", "EE": "Estonia", "EG": "Egypt", "ES": "Spain", "FI": "Finland",
	"FR": "France", "FRA": "France", "GB": "United Kingdom", "GBR": "United Kingdom", "GE": "Georgia", "GR": "Greece",
	"HK": "Hong Kong", "HR": "Croatia", "HU": "Hungary", "ID": "Indonesia", "IDN": "Indonesia", "IE": "Ireland",
	"IL": "Israel", "IN": "India", "IND": "India", "IQ": "Iraq", "IR": "Iran", "IS": "Iceland", "IT": "Italy",
	"JP": "Japan", "JPN": "Japan", "KE": "Kenya", "KH": "Cambodia", "KR": "South Korea", "KOR": "South Korea",
	"KW": "Kuwait", "KZ": "Kazakhstan", "LA": "Laos", "LK": "Sri Lanka", "LT": "Lithuania", "LU": "Luxembourg",
	"LV": "Latvia", "MA": "Morocco", "MD": "Moldova", "MK": "North Macedonia", "MM": "Myanmar", "MN": "Mongolia",
	"MO": "Macau", "MX": "Mexico", "MY": "Malaysia", "MYS": "Malaysia", "NG": "Nigeria", "NL": "Netherlands",
	"NLD": "Netherlands", "NO": "Norway", "NP": "Nepal", "NZ": "New Zealand", "OM": "Oman", "PA": "Panama",
	"PE": "Peru", "PH": "Philippines", "PK": "Pakistan", "PL": "Poland", "PT": "Portugal", "QA": "Qatar",
	"RO": "Romania", "RS": "Serbia", "RU": "Russia", "RUS": "Russia", "SA": "Saudi Arabia", "SE": "Sweden",
	"SG": "Singapore", "SGP": "Singapore", "SI": "Slovenia", "SK": "Slovakia", "TH": "Thailand", "THA": "Thailand",
	"TN": "Tunisia", "TR": "Turkey", "TUR": "Turkey", "TW": "Taiwan", "TWN": "Taiwan", "UA": "Ukraine",
	"UK": "United Kingdom", "US": "United States", "USA": "United States", "UY": "Uruguay", "UZ": "Uzbekistan",
	"VE": "Venezuela", "VN": "Vietnam", "VNM": "Vietnam", "ZA": "South Africa",
}

func fullCountryName(codeOrName string) string {
	trimmed := strings.TrimSpace(codeOrName)
	if trimmed == "" || strings.EqualFold(trimmed, "unknown") || strings.EqualFold(trimmed, "n/a") {
		return "Unknown"
	}
	if full, ok := countryCodeMap[strings.ToUpper(trimmed)]; ok {
		return full
	}
	return trimmed
}

func formatGeoASN(intel enrich.IPIntel) string {
	country := fullCountryName(intel.Country)
	asn := strings.TrimSpace(intel.ASN)
	isp := strings.TrimSpace(intel.ISP)

	var detail string
	switch {
	case asn != "" && isp != "":
		if strings.Contains(strings.ToLower(asn), strings.ToLower(isp)) {
			detail = asn
		} else if strings.Contains(strings.ToLower(isp), strings.ToLower(asn)) {
			detail = isp
		} else {
			detail = asn + " " + isp
		}
	case asn != "":
		detail = asn
	case isp != "":
		detail = isp
	default:
		detail = "N/A"
	}
	return fmt.Sprintf("%s (%s)", country, detail)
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
