package pipeline

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"regexp"
	"strconv"
	"strings"
)

// ParsedAlert holds normalized fields extracted from a single Wazuh / OpenSearch alert event.
type ParsedAlert struct {
	ID              string         `json:"id"`
	Timestamp       string         `json:"timestamp"`
	RuleID          string         `json:"ruleId"`
	RuleLevel       int            `json:"ruleLevel"`
	RuleDescription string         `json:"ruleDescription"`
	RuleGroups      []string       `json:"ruleGroups"`
	AgentName       string         `json:"agentName"`
	AgentIP         string         `json:"agentIp"`
	PredecoderHost  string         `json:"predecoderHost"`
	ManagerName     string         `json:"managerName"`
	Location        string         `json:"location"`
	SrcIP           string         `json:"srcIp"`
	SrcPort         string         `json:"srcPort"`
	HTTPMethod      string         `json:"httpMethod"`
	Endpoint        string         `json:"endpoint"`
	HTTPStatus      int            `json:"httpStatus"`
	UserAgent       string         `json:"userAgent"`
	FullLog         string         `json:"fullLog"`
	CVEs            []string       `json:"cves"`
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
	Alerts           []ParsedAlert `json:"alerts"`
	Primary          ParsedAlert   `json:"primary"`
	TotalInput       int           `json:"totalInput"`
	UniqueCount      int           `json:"uniqueCount"`
	DuplicateDropped int           `json:"duplicateDropped"`
	SourceIPs        []string      `json:"sourceIps"`
	Endpoints        []string      `json:"endpoints"`
	RuleIDs          []string      `json:"ruleIds"`
	CVEs             []string      `json:"cves"`
	FileHashes       []string      `json:"fileHashes,omitempty"`
	AffectedAgents   []string      `json:"affectedAgents"`
}

var (
	haproxyRe      = regexp.MustCompile(`(?i)haproxy\[\d+\]:\s*(?:\[([0-9a-fA-F:.]+)\]|((?:\d{1,3}\.){3}\d{1,3})):(\d{1,5})\s+\[[^\]]+\]\s+\S+\s+\S+\s+\S+\s+(\d{3})\s+\d+\s+.*?"([A-Z]+)\s+([^"\s]+)`)
	combinedHTTPRe = regexp.MustCompile(`"(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)\s+([^"\s]+)\s+HTTP/[^"]+"\s+(\d{3})\s+\d+(?:\s+"[^"]*"\s+"([^"]*)")?`)
	cveRe          = regexp.MustCompile(`(?i)\bCVE-\d{4}-\d{4,7}\b`)
	uaHeaderRe     = regexp.MustCompile(`(?i)user-agent[:=]\s*([^\r\n"]+)`)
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
	endpointSet := map[string]struct{}{}
	ruleSet := map[string]struct{}{}
	cveSet := map[string]struct{}{}
	hashSet := map[string]struct{}{}
	agentSet := map[string]struct{}{}

	var res BatchParseResult
	res.TotalInput = len(rawObjects)

	for _, obj := range rawObjects {
		p := normalizeSingleAlert(obj)
		sig := alertSignature(p)
		if _, dup := seenAlerts[sig]; dup {
			res.DuplicateDropped++
			continue
		}
		seenAlerts[sig] = struct{}{}
		alerts = append(alerts, p)

		if p.SrcIP != "" {
			if _, ok := ipSet[p.SrcIP]; !ok {
				ipSet[p.SrcIP] = struct{}{}
				res.SourceIPs = append(res.SourceIPs, p.SrcIP)
			}
		}
		if p.Endpoint != "" {
			if _, ok := endpointSet[p.Endpoint]; !ok {
				endpointSet[p.Endpoint] = struct{}{}
				res.Endpoints = append(res.Endpoints, p.Endpoint)
			}
		}
		if p.RuleID != "" {
			if _, ok := ruleSet[p.RuleID]; !ok {
				ruleSet[p.RuleID] = struct{}{}
				res.RuleIDs = append(res.RuleIDs, p.RuleID)
			}
		}
		for _, cve := range p.CVEs {
			if _, ok := cveSet[cve]; !ok {
				cveSet[cve] = struct{}{}
				res.CVEs = append(res.CVEs, cve)
			}
		}
		if p.AgentName != "" {
			if _, ok := agentSet[p.AgentName]; !ok {
				agentSet[p.AgentName] = struct{}{}
				res.AffectedAgents = append(res.AffectedAgents, p.AgentName)
			}
		}
		for _, h := range extractAlertHashes(obj) {
			if _, ok := hashSet[h]; !ok {
				hashSet[h] = struct{}{}
				res.FileHashes = append(res.FileHashes, h)
			}
		}
	}

	if len(alerts) == 0 {
		return BatchParseResult{}, errors.New("all alerts filtered out")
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
	predecMap := mapVal(m, "predecoder")
	mgrMap := mapVal(m, "manager")
	vulMap := mapVal(dataMap, "vulnerability")
	topVulMap := mapVal(m, "vulnerability")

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

	srcPort := firstNonEmpty(strVal(dataMap, "srcport"), strVal(m, "srcport"))
	if srcPort == "" && haproxy != nil {
		srcPort = haproxy.SrcPort
	}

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
		AgentName:       firstNonEmpty(strVal(agentMap, "name"), strVal(m, "agent"), strVal(m, "agent_name"), strVal(hostMap, "name"), strVal(m, "hostname")),
		AgentIP:         strVal(agentMap, "ip"),
		PredecoderHost:  strVal(predecMap, "hostname"),
		ManagerName:     strVal(mgrMap, "name"),
		Location:        strVal(m, "location"),
		SrcIP:           srcIP,
		SrcPort:         srcPort,
		HTTPMethod:      method,
		Endpoint:        endpoint,
		HTTPStatus:      httpStatus,
		UserAgent:       userAgent,
		FullLog:         fullLog,
		CVEs:            cves,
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

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}
