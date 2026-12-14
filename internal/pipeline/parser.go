package pipeline

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// ParsedVuln captures normalized CVE metadata from Wazuh vulnerability-detector alerts.
type ParsedVuln struct {
	CVEID       string  `json:"cveId"`
	CVSS        float64 `json:"cvss"`
	Severity    string  `json:"severity"`
	PackageName string  `json:"packageName"`
	PackageVer  string  `json:"packageVersion"`
	Vector      string  `json:"attackVector"`
	Title       string  `json:"title"`
}

// ParsedAlert holds normalized fields extracted from a single Wazuh / OpenSearch alert event.
type ParsedAlert struct {
	ID              string         `json:"id"`
	Timestamp       string         `json:"timestamp"`
	RuleID          string         `json:"ruleId"`
	RuleLevel       int            `json:"ruleLevel"`
	RuleDescription string         `json:"ruleDescription"`
	RuleGroups      []string       `json:"ruleGroups"`
	MitreIDs        []string       `json:"mitreIds,omitempty"`
	MitreTechniques []string       `json:"mitreTechniques,omitempty"`
	MitreTactics    []string       `json:"mitreTactics,omitempty"`
	AgentName       string         `json:"agentName"`
	AgentIP         string         `json:"agentIp"`
	PredecoderHost  string         `json:"predecoderHost"`
	ManagerName     string         `json:"managerName"`
	Location        string         `json:"location"`
	SrcIP           string         `json:"srcIp"`
	SrcPort         string         `json:"srcPort"`
	DstIP           string         `json:"dstIp,omitempty"`
	DstPort         string         `json:"dstPort,omitempty"`
	SrcUser         string         `json:"srcUser,omitempty"`
	HTTPMethod      string         `json:"httpMethod"`
	Endpoint        string         `json:"endpoint"`
	HTTPStatus      int            `json:"httpStatus"`
	UserAgent       string         `json:"userAgent"`
	FullLog         string         `json:"fullLog"`
	CVEs            []string       `json:"cves"`
	PackageName     string         `json:"packageName,omitempty"`
	PackageVersion  string         `json:"packageVersion,omitempty"`
	CVSS            float64        `json:"cvss,omitempty"`
	VulnSeverity    string         `json:"vulnSeverity,omitempty"`
	VulnTitle       string         `json:"vulnTitle,omitempty"`
	VulnVector      string         `json:"vulnVector,omitempty"`
	RawMap          map[string]any `json:"-"`
}

// HAProxyClient holds parsed identity and HTTP fields from an HAProxy log line.
type HAProxyClient struct {
	SrcIP      string
	SrcPort    string
	HTTPStatus int
	Method     string
	Endpoint   string
}

// BatchParseResult summarizes parsed, deduplicated alerts and extracted indicators.
type BatchParseResult struct {
	Alerts           []ParsedAlert     `json:"alerts"`
	Primary          ParsedAlert       `json:"primary"`
	TotalInput       int               `json:"totalInput"`
	UniqueCount      int               `json:"uniqueCount"`
	DuplicateDropped int               `json:"duplicateDropped"`
	SourceIPs        []string          `json:"sourceIps"`
	SourceIPCounts   map[string]int    `json:"sourceIpCounts,omitempty"`
	TargetIPs        []string          `json:"targetIps,omitempty"`
	DstPorts         []string          `json:"dstPorts,omitempty"`
	SrcUsers         []string          `json:"srcUsers,omitempty"`
	Endpoints        []string          `json:"endpoints"`
	HTTPMethods      []string          `json:"httpMethods,omitempty"`
	HTTPStatusCounts map[int]int       `json:"httpStatusCounts,omitempty"`
	UserAgents       []string          `json:"userAgents,omitempty"`
	RuleIDs          []string          `json:"ruleIds"`
	RuleDescriptions []string          `json:"ruleDescriptions,omitempty"`
	RuleGroups       []string          `json:"ruleGroups,omitempty"`
	MaxRuleLevel     int               `json:"maxRuleLevel,omitempty"`
	MitreIDs         []string          `json:"mitreIds,omitempty"`
	MitreTechniques  []string          `json:"mitreTechniques,omitempty"`
	MitreTactics     []string          `json:"mitreTactics,omitempty"`
	CVEs             []string          `json:"cves"`
	VulnDetails      []ParsedVuln      `json:"vulnDetails,omitempty"`
	FileHashes       []string          `json:"fileHashes,omitempty"`
	AffectedAgents   []string          `json:"affectedAgents"`
	AffectedAgentIPs map[string]string `json:"affectedAgentIps,omitempty"`
	LogSources       []string          `json:"logSources,omitempty"`
	FirstTimestamp   string            `json:"firstTimestamp,omitempty"`
	LastTimestamp    string            `json:"lastTimestamp,omitempty"`
}

var (
	haproxyRe      = regexp.MustCompile(`(?i)haproxy\[\d+\]:\s*(?:\[([0-9a-fA-F:.]+)\]|((?:\d{1,3}\.){3}\d{1,3})):(\d{1,5})\s+\[[^\]]+\]\s+\S+\s+\S+\s+\S+\s+(\d{3})\s+\d+\s+.*?"([A-Z]+)\s+([^"\s]+)`)
	combinedHTTPRe = regexp.MustCompile(`"(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)\s+([^"\s]+)\s+HTTP/[^"]+"\s+(\d{3})\s+\d+(?:\s+"[^"]*"\s+"([^"]*)")?`)
	cveRe          = regexp.MustCompile(`(?i)\bCVE-\d{4}-\d{4,7}\b`)
	uaHeaderRe     = regexp.MustCompile(`(?i)user-agent[:=]\s*([^\r\n"]+)`)
	sshUserRe      = regexp.MustCompile(`(?i)(?:invalid user|for (?:invalid user )?)\s*([A-Za-z0-9._@-]+)\s+from\b`)
	sshPortRe      = regexp.MustCompile(`(?i)\bport\s+(\d{1,5})\b`)
	hexHashRe      = regexp.MustCompile(`^[0-9a-fA-F]{32,64}$`)
)

// ParseHAProxyClient extracts client IP (IPv4 or bracketed IPv6), port, status, method, and endpoint.
func ParseHAProxyClient(rawLog string) *HAProxyClient {
	m := haproxyRe.FindStringSubmatch(rawLog)
	if len(m) != 7 {
		return nil
	}
	ipRaw := strings.TrimSpace(m[1])
	if ipRaw == "" {
		ipRaw = strings.TrimSpace(m[2])
	}
	addr, err := netip.ParseAddr(ipRaw)
	if err != nil {
		return nil
	}
	status, _ := strconv.Atoi(m[4])
	return &HAProxyClient{
		SrcIP:      addr.String(),
		SrcPort:    m[3],
		HTTPStatus: status,
		Method:     strings.ToUpper(m[5]),
		Endpoint:   m[6],
	}
}

// ParseRawAlerts parses single JSON, JSON arrays, OpenSearch hits.hits, or NDJSON/sequential objects.
func ParseRawAlerts(raw string) (BatchParseResult, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return BatchParseResult{}, errors.New("raw alert payload is empty")
	}

	rawObjects, err := extractRawObjects(trimmed)
	if err != nil {
		return BatchParseResult{}, err
	}
	if len(rawObjects) == 0 {
		return BatchParseResult{}, errors.New("no valid alert objects found in payload")
	}

	seenAlerts := make(map[string]struct{}, len(rawObjects))
	alerts := make([]ParsedAlert, 0, len(rawObjects))
	ipSet := map[string]struct{}{}
	targetIPSet := map[string]struct{}{}
	dstPortSet := map[string]struct{}{}
	srcUserSet := map[string]struct{}{}
	endpointSet := map[string]struct{}{}
	methodSet := map[string]struct{}{}
	uaSet := map[string]struct{}{}
	ruleSet := map[string]struct{}{}
	ruleDescSet := map[string]struct{}{}
	ruleGroupSet := map[string]struct{}{}
	mitreIDSet := map[string]struct{}{}
	mitreTechSet := map[string]struct{}{}
	mitreTacticSet := map[string]struct{}{}
	cveSet := map[string]struct{}{}
	vulnMap := map[string]ParsedVuln{}
	hashSet := map[string]struct{}{}
	agentSet := map[string]struct{}{}
	logSourceSet := map[string]struct{}{}

	res := BatchParseResult{
		TotalInput:       len(rawObjects),
		SourceIPCounts:   map[string]int{},
		HTTPStatusCounts: map[int]int{},
		AffectedAgentIPs: map[string]string{},
	}

	appendUnique := func(dst *[]string, seen map[string]struct{}, val string) {
		v := strings.TrimSpace(val)
		if v == "" {
			return
		}
		if _, ok := seen[v]; !ok {
			seen[v] = struct{}{}
			*dst = append(*dst, v)
		}
	}

	for _, obj := range rawObjects {
		p := normalizeSingleAlert(obj)
		if sip := strings.TrimSpace(p.SrcIP); sip != "" {
			res.SourceIPCounts[sip]++
		}
		sig := alertSignature(p)
		if _, dup := seenAlerts[sig]; dup {
			res.DuplicateDropped++
			continue
		}
		seenAlerts[sig] = struct{}{}
		alerts = append(alerts, p)

		if p.RuleLevel > res.MaxRuleLevel {
			res.MaxRuleLevel = p.RuleLevel
		}
		if p.Timestamp != "" {
			if res.FirstTimestamp == "" || p.Timestamp < res.FirstTimestamp {
				res.FirstTimestamp = p.Timestamp
			}
			if res.LastTimestamp == "" || p.Timestamp > res.LastTimestamp {
				res.LastTimestamp = p.Timestamp
			}
		}
		appendUnique(&res.SourceIPs, ipSet, p.SrcIP)
		appendUnique(&res.TargetIPs, targetIPSet, p.DstIP)
		appendUnique(&res.TargetIPs, targetIPSet, p.AgentIP)
		appendUnique(&res.DstPorts, dstPortSet, p.DstPort)
		appendUnique(&res.SrcUsers, srcUserSet, p.SrcUser)
		appendUnique(&res.Endpoints, endpointSet, p.Endpoint)
		appendUnique(&res.HTTPMethods, methodSet, p.HTTPMethod)
		if p.HTTPStatus > 0 {
			res.HTTPStatusCounts[p.HTTPStatus]++
		}
		appendUnique(&res.UserAgents, uaSet, p.UserAgent)
		appendUnique(&res.RuleIDs, ruleSet, p.RuleID)
		appendUnique(&res.RuleDescriptions, ruleDescSet, p.RuleDescription)
		for _, g := range p.RuleGroups {
			appendUnique(&res.RuleGroups, ruleGroupSet, g)
		}
		for _, m := range p.MitreIDs {
			appendUnique(&res.MitreIDs, mitreIDSet, m)
		}
		for _, m := range p.MitreTechniques {
			appendUnique(&res.MitreTechniques, mitreTechSet, m)
		}
		for _, m := range p.MitreTactics {
			appendUnique(&res.MitreTactics, mitreTacticSet, m)
		}
		for _, cve := range p.CVEs {
			appendUnique(&res.CVEs, cveSet, cve)
			prev, exists := vulnMap[cve]
			if !exists || p.CVSS > prev.CVSS {
				vulnMap[cve] = ParsedVuln{
					CVEID:       cve,
					CVSS:        p.CVSS,
					Severity:    nonEmptyStr(p.VulnSeverity, prev.Severity),
					PackageName: nonEmptyStr(p.PackageName, prev.PackageName),
					PackageVer:  nonEmptyStr(p.PackageVersion, prev.PackageVer),
					Vector:      nonEmptyStr(p.VulnVector, prev.Vector),
					Title:       nonEmptyStr(p.VulnTitle, prev.Title),
				}
			}
		}
		if p.AgentName != "" {
			appendUnique(&res.AffectedAgents, agentSet, p.AgentName)
			if p.AgentIP != "" {
				res.AffectedAgentIPs[p.AgentName] = p.AgentIP
			}
		}
		appendUnique(&res.LogSources, logSourceSet, p.Location)
		for _, h := range extractAlertHashes(obj) {
			appendUnique(&res.FileHashes, hashSet, h)
		}
	}

	if len(alerts) == 0 {
		return BatchParseResult{}, errors.New("all alerts filtered out")
	}

	if len(vulnMap) > 0 {
		res.VulnDetails = make([]ParsedVuln, 0, len(vulnMap))
		for _, v := range vulnMap {
			res.VulnDetails = append(res.VulnDetails, v)
		}
		sort.SliceStable(res.VulnDetails, func(i, j int) bool {
			if res.VulnDetails[i].CVSS != res.VulnDetails[j].CVSS {
				return res.VulnDetails[i].CVSS > res.VulnDetails[j].CVSS
			}
			return res.VulnDetails[i].CVEID < res.VulnDetails[j].CVEID
		})
	}

	res.Alerts = alerts
	res.Primary = alerts[0]
	res.UniqueCount = len(alerts)
	return res, nil
}

func extractRawObjects(trimmed string) ([]map[string]any, error) {
	// 1. Try single JSON value (object, array, or OpenSearch wrapper)
	var single any
	if err := json.Unmarshal([]byte(trimmed), &single); err == nil {
		return unwrapJSONValue(single), nil
	}

	// 2. Sequential / NDJSON stream decoder + line-by-line salvage if corrupt lines exist in middle
	dec := json.NewDecoder(strings.NewReader(trimmed))
	var out []map[string]any
	streamOK := true
	for dec.More() {
		var val any
		if err := dec.Decode(&val); err != nil {
			streamOK = false
			break
		}
		out = append(out, unwrapJSONValue(val)...)
	}
	if !streamOK || len(out) == 0 {
		var salvaged []map[string]any
		for _, line := range strings.Split(trimmed, "\n") {
			lt := strings.TrimSpace(line)
			if lt == "" || (!strings.HasPrefix(lt, "{") && !strings.HasPrefix(lt, "[")) {
				continue
			}
			var val any
			if err := json.Unmarshal([]byte(lt), &val); err == nil {
				salvaged = append(salvaged, unwrapJSONValue(val)...)
			}
		}
		if len(salvaged) > len(out) {
			out = salvaged
		}
	}
	if len(out) > 0 {
		return out, nil
	}
	return nil, fmt.Errorf("invalid alert JSON payload")
}

func unwrapJSONValue(val any) []map[string]any {
	switch tv := val.(type) {
	case []any:
		var out []map[string]any
		for _, item := range tv {
			out = append(out, unwrapJSONValue(item)...)
		}
		return out
	case map[string]any:
		// OpenSearch { hits: { hits: [...] } }
		if hitsWrap, ok := tv["hits"].(map[string]any); ok {
			if hitList, ok := hitsWrap["hits"].([]any); ok {
				var out []map[string]any
				for _, h := range hitList {
					hm, ok := h.(map[string]any)
					if !ok {
						continue
					}
					doc := unwrapOpenSearchHit(hm)
					if doc != nil {
						out = append(out, doc)
					}
				}
				return out
			}
		}
		return []map[string]any{unwrapOpenSearchHit(tv)}
	default:
		return nil
	}
}

func unwrapOpenSearchHit(m map[string]any) map[string]any {
	src, hasSrc := m["_source"].(map[string]any)
	if !hasSrc {
		return m
	}
	cloned := make(map[string]any, len(src)+1)
	for k, v := range src {
		cloned[k] = v
	}
	if id, ok := m["_id"].(string); ok && strings.TrimSpace(id) != "" {
		if _, exists := cloned["_id"]; !exists {
			cloned["_id"] = id
		}
	}
	return cloned
}

func normalizeSingleAlert(m map[string]any) ParsedAlert {
	dataMap := mapVal(m, "data")
	ruleMap := mapVal(m, "rule")
	agentMap := mapVal(m, "agent")
	hostMap := mapVal(m, "host")
	sourceMap := mapVal(m, "source")
	destMap := mapVal(m, "destination")
	predecMap := mapVal(m, "predecoder")
	mgrMap := mapVal(m, "manager")
	vulMap := mapVal(dataMap, "vulnerability")
	topVulMap := mapVal(m, "vulnerability")
	if vulMap == nil {
		vulMap = topVulMap
	}
	pkgMap := mapVal(vulMap, "package")
	if pkgMap == nil {
		pkgMap = mapVal(topVulMap, "package")
	}

	fullLog := firstNonEmpty(strVal(m, "full_log"), strVal(m, "fullLog"), strVal(dataMap, "full_log"))
	// Strip previous_output section if present so HAProxy canonical IP comes only from current event
	currentLogEvidence := fullLog
	if idx := strings.Index(strings.ToLower(fullLog), "previous output:"); idx > 0 {
		currentLogEvidence = fullLog[:idx]
	}

	haproxy := ParseHAProxyClient(currentLogEvidence)

	structuredIP := firstNonEmpty(
		strVal(dataMap, "srcip"),
		strVal(dataMap, "src_ip"),
		strVal(sourceMap, "ip"),
		strVal(m, "srcip"),
		strVal(m, "src_ip"),
	)
	srcIP := ""
	if addr, err := netip.ParseAddr(strings.TrimSpace(structuredIP)); err == nil {
		srcIP = addr.String()
	} else if haproxy != nil {
		srcIP = haproxy.SrcIP
	}

	srcPort := firstNonEmpty(strVal(dataMap, "srcport"), strVal(dataMap, "src_port"), strVal(m, "srcport"))
	if srcPort == "" && haproxy != nil {
		srcPort = haproxy.SrcPort
	}
	dstIP := firstNonEmpty(strVal(dataMap, "dstip"), strVal(dataMap, "dst_ip"), strVal(destMap, "ip"), strVal(agentMap, "ip"))
	dstPort := firstNonEmpty(strVal(dataMap, "dstport"), strVal(dataMap, "dst_port"), strVal(destMap, "port"))
	if dstPort == "" {
		if pm := sshPortRe.FindStringSubmatch(currentLogEvidence); len(pm) == 2 {
			dstPort = pm[1]
		}
	}
	srcUser := firstNonEmpty(strVal(dataMap, "srcuser"), strVal(dataMap, "dstuser"), strVal(dataMap, "user"), strVal(m, "srcuser"))
	if srcUser == "" {
		if um := sshUserRe.FindStringSubmatch(currentLogEvidence); len(um) == 2 {
			srcUser = strings.TrimSpace(um[1])
		}
	}

	mitreMap := mapVal(ruleMap, "mitre")
	mitreIDs := strSliceVal(mitreMap, "id")
	mitreTechs := strSliceVal(mitreMap, "technique")
	mitreTactics := strSliceVal(mitreMap, "tactic")

	pkgName := firstNonEmpty(strVal(pkgMap, "name"), strVal(vulMap, "package_name"))
	pkgVer := firstNonEmpty(strVal(pkgMap, "version"), strVal(vulMap, "package_version"))
	cvssScore := floatVal(mapVal(mapVal(vulMap, "cvss"), "cvss3"), "base_score")
	if cvssScore == 0 {
		cvssScore = floatVal(mapVal(vulMap, "score"), "base")
	}
	if cvssScore == 0 {
		cvssScore = floatVal(vulMap, "cvss")
	}
	vulnSev := firstNonEmpty(strVal(vulMap, "severity"), strVal(topVulMap, "severity"))
	vulnTitle := firstNonEmpty(strVal(vulMap, "title"), strVal(vulMap, "rationale"), strVal(topVulMap, "description"))
	vulnVec := firstNonEmpty(
		strVal(mapVal(mapVal(mapVal(vulMap, "cvss"), "cvss3"), "vector"), "attack_vector"),
		strVal(vulMap, "attack_vector"),
	)

	method := firstNonEmpty(strVal(dataMap, "protocol"), strVal(m, "method"))
	endpoint := firstNonEmpty(strVal(dataMap, "url"), strVal(dataMap, "uri"), strVal(m, "url"))
	httpStatus := intVal(dataMap, "status")
	if httpStatus == 0 {
		httpStatus = intVal(dataMap, "http_status_code")
	}
	userAgent := firstNonEmpty(
		strVal(dataMap, "userAgent"),
		strVal(dataMap, "http_user_agent"),
		strVal(dataMap, "user_agent"),
		strVal(m, "userAgent"),
	)

	if mHTTP := combinedHTTPRe.FindStringSubmatch(currentLogEvidence); len(mHTTP) == 5 {
		if method == "" {
			method = mHTTP[1]
		}
		if endpoint == "" {
			endpoint = mHTTP[2]
		}
		if httpStatus == 0 {
			httpStatus, _ = strconv.Atoi(mHTTP[3])
		}
		if userAgent == "" && strings.TrimSpace(mHTTP[4]) != "" {
			userAgent = strings.TrimSpace(mHTTP[4])
		}
	}
	if haproxy != nil {
		if method == "" {
			method = haproxy.Method
		}
		if endpoint == "" {
			endpoint = haproxy.Endpoint
		}
		if httpStatus == 0 {
			httpStatus = haproxy.HTTPStatus
		}
	}
	if userAgent == "" {
		if uam := uaHeaderRe.FindStringSubmatch(currentLogEvidence); len(uam) == 2 {
			userAgent = strings.TrimSpace(uam[1])
		}
	}

	// Collect CVEs
	cveSet := map[string]struct{}{}
	var cves []string
	for _, candidate := range []string{strVal(vulMap, "cve"), strVal(topVulMap, "cve"), strVal(topVulMap, "id"), strVal(ruleMap, "description"), fullLog} {
		for _, hit := range cveRe.FindAllString(candidate, -1) {
			up := strings.ToUpper(hit)
			if _, ok := cveSet[up]; !ok {
				cveSet[up] = struct{}{}
				cves = append(cves, up)
			}
		}
	}

	var groups []string
	if rawGroups, ok := ruleMap["groups"].([]any); ok {
		for _, g := range rawGroups {
			if gs, ok := g.(string); ok && strings.TrimSpace(gs) != "" {
				groups = append(groups, strings.TrimSpace(gs))
			}
		}
	}

	return ParsedAlert{
		ID:              firstNonEmpty(strVal(m, "_id"), strVal(m, "id")),
		Timestamp:       firstNonEmpty(strVal(m, "timestamp"), strVal(m, "@timestamp")),
		RuleID:          firstNonEmpty(strVal(ruleMap, "id"), strVal(m, "rule_id")),
		RuleLevel:       intVal(ruleMap, "level"),
		RuleDescription: firstNonEmpty(strVal(ruleMap, "description"), strVal(m, "rule_description")),
		RuleGroups:      groups,
		MitreIDs:        mitreIDs,
		MitreTechniques: mitreTechs,
		MitreTactics:    mitreTactics,
		AgentName:       firstNonEmpty(strVal(agentMap, "name"), strVal(m, "agent"), strVal(m, "agent_name"), strVal(hostMap, "name"), strVal(m, "hostname")),
		AgentIP:         strVal(agentMap, "ip"),
		PredecoderHost:  strVal(predecMap, "hostname"),
		ManagerName:     strVal(mgrMap, "name"),
		Location:        strVal(m, "location"),
		SrcIP:           srcIP,
		SrcPort:         srcPort,
		DstIP:           dstIP,
		DstPort:         dstPort,
		SrcUser:         srcUser,
		HTTPMethod:      method,
		Endpoint:        endpoint,
		HTTPStatus:      httpStatus,
		UserAgent:       userAgent,
		FullLog:         fullLog,
		CVEs:            cves,
		PackageName:     pkgName,
		PackageVersion:  pkgVer,
		CVSS:            cvssScore,
		VulnSeverity:    vulnSev,
		VulnTitle:       vulnTitle,
		VulnVector:      vulnVec,
		RawMap:          m,
	}
}

func alertSignature(p ParsedAlert) string {
	if p.ID != "" {
		return "id:" + p.ID
	}
	raw := strings.Join([]string{p.Timestamp, p.RuleID, p.AgentName, p.SrcIP, p.Endpoint, p.FullLog}, "|")
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

func mapVal(m map[string]any, key string) map[string]any {
	if m == nil {
		return nil
	}
	v, _ := m[key].(map[string]any)
	return v
}

func strVal(m map[string]any, key string) string {
	if m == nil {
		return ""
	}
	switch v := m[key].(type) {
	case string:
		return strings.TrimSpace(v)
	case float64:
		return strconv.FormatInt(int64(v), 10)
	case int:
		return strconv.Itoa(v)
	default:
		return ""
	}
}

func intVal(m map[string]any, key string) int {
	if m == nil {
		return 0
	}
	switch v := m[key].(type) {
	case float64:
		return int(v)
	case int:
		return v
	case string:
		n, _ := strconv.Atoi(strings.TrimSpace(v))
		return n
	default:
		return 0
	}
}

func extractAlertHashes(m map[string]any) []string {
	dataMap := mapVal(m, "data")
	vtMap := mapVal(dataMap, "virustotal")
	vtSrcMap := mapVal(vtMap, "source")
	vtFileMap := mapVal(vtSrcMap, "file")
	dataFileMap := mapVal(dataMap, "file")
	syscheckMap := mapVal(m, "syscheck")

	candidates := []string{
		strVal(vtFileMap, "sha256"),
		strVal(vtFileMap, "sha1"),
		strVal(vtFileMap, "md5"),
		strVal(syscheckMap, "sha256_after"),
		strVal(syscheckMap, "sha1_after"),
		strVal(syscheckMap, "md5_after"),
		strVal(dataFileMap, "sha256"),
		strVal(dataFileMap, "hash"),
		strVal(dataMap, "hash"),
	}
	var out []string
	for _, c := range candidates {
		h := strings.ToLower(strings.TrimSpace(c))
		n := len(h)
		if (n == 32 || n == 40 || n == 64) && hexHashRe.MatchString(h) {
			out = append(out, h)
		}
	}
	return out
}

func floatVal(m map[string]any, key string) float64 {
	if m == nil {
		return 0
	}
	switch v := m[key].(type) {
	case float64:
		return v
	case int:
		return float64(v)
	case string:
		f, _ := strconv.ParseFloat(strings.TrimSpace(v), 64)
		return f
	default:
		return 0
	}
}

func strSliceVal(m map[string]any, key string) []string {
	if m == nil {
		return nil
	}
	switch v := m[key].(type) {
	case string:
		if s := strings.TrimSpace(v); s != "" {
			return []string{s}
		}
	case []any:
		out := make([]string, 0, len(v))
		for _, item := range v {
			if s, ok := item.(string); ok && strings.TrimSpace(s) != "" {
				out = append(out, strings.TrimSpace(s))
			}
		}
		return out
	case []string:
		return v
	}
	return nil
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}
