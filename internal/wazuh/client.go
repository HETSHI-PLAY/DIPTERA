package wazuh

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"
)

// TenantIndexer maps a Diptera tenant to a Wazuh OpenSearch index pattern.
type TenantIndexer struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Pattern string `json:"pattern"`
}

// TenantGroup defines a named reusable group of tenant IDs for Wazuh Hit queries.
type TenantGroup struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	TenantIDs []string `json:"tenantIds"`
}

// DefaultTenantIndexers matches Diptera v2's 6 production tenant index patterns.
var DefaultTenantIndexers = []TenantIndexer{
	{ID: "ikmicirebon", Name: "IKMI Cirebon", Pattern: "wazuh-alerts-*4.x-ikmicirebon-*"},
	{ID: "instikibali", Name: "INSTIKI Bali", Pattern: "wazuh-alerts-*4.x-instikibali-*"},
	{ID: "petra", Name: "Petra", Pattern: "wazuh-alerts-*4.x-petra-*"},
	{ID: "praditauniversity", Name: "Pradita University", Pattern: "wazuh-alerts-*4.x-praditauniversity-*"},
	{ID: "sgu", Name: "SGU", Pattern: "wazuh-alerts-*4.x-sgu-*"},
	{ID: "wicida", Name: "WICIDA", Pattern: "wazuh-alerts-*4.x-wicida-*"},
}

type severityRange struct {
	Label string
	Min   int
	Max   *int
}

func intPtr(v int) *int { return &v }

var severityPresets = map[string]severityRange{
	"low":      {Label: "Low (0–6)", Min: 0, Max: intPtr(6)},
	"medium":   {Label: "Medium (7–11)", Min: 7, Max: intPtr(11)},
	"high":     {Label: "High (12–14)", Min: 12, Max: intPtr(14)},
	"critical": {Label: "Critical (15+)", Min: 15, Max: nil},
}

var (
	indexPatternRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._*,-]*$`)
	naiveTSRe      = regexp.MustCompile(`^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?`)
)

// Config holds Wazuh Indexer connection settings.
type Config struct {
	IndexerURL     string          `json:"indexerUrl"`
	Username       string          `json:"username"`
	Password       string          `json:"password,omitempty"`
	HasPassword    bool            `json:"hasPassword,omitempty"`
	IndexPattern   string          `json:"indexPattern"`
	VerifyTLS      bool            `json:"verifyTls"`
	TenantIndexers []TenantIndexer `json:"tenantIndexers"`
	TenantGroups   []TenantGroup   `json:"tenantGroups,omitempty"`
}

// HitsRequest defines query parameters for aggregation-only hit counting (no raw logs).
type HitsRequest struct {
	From          string   `json:"from"`
	To            string   `json:"to"`
	Severities    []string `json:"severities"`
	MinLevel      *int     `json:"minLevel"`
	MaxLevel      *int     `json:"maxLevel"`
	Agent         string   `json:"agentFilter"`
	RuleID        string   `json:"ruleId"`
	SelectionMode string   `json:"selectionMode"` // all | tenants | group
	GroupID       string   `json:"groupId"`
	TenantIDs     []string `json:"tenantIds"`
}

// TenantHitResult holds aggregated hit count for one tenant.
type TenantHitResult struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Pattern string `json:"pattern"`
	Count   int64  `json:"count"`
	Error   string `json:"error,omitempty"`
}

// SeverityBreakdown summarizes OpenSearch rule.level buckets across queried indices.
type SeverityBreakdown struct {
	Low      int64 `json:"low"`
	Medium   int64 `json:"medium"`
	High     int64 `json:"high"`
	Critical int64 `json:"critical"`
}

// TopBucket summarizes top agents or top rules aggregated via OpenSearch terms aggs (size=0).
type TopBucket struct {
	Key   string `json:"key"`
	Label string `json:"label,omitempty"`
	Count int64  `json:"count"`
}

// HitsResponse summarizes total, per-tenant, severity, top agents, top rules, and copyable report text.
type HitsResponse struct {
	OK              bool              `json:"ok"`
	Total           int64             `json:"total"`
	SeveritySummary string            `json:"severitySummary"`
	SelectionMode   string            `json:"selectionMode"`
	GroupName       string            `json:"groupName,omitempty"`
	Tenants         []TenantHitResult `json:"tenants"`
	BySeverity      SeverityBreakdown `json:"bySeverity"`
	TopAgents       []TopBucket       `json:"topAgents"`
	TopRules        []TopBucket       `json:"topRules"`
	FormattedFull   string            `json:"formattedFull"`
	FormattedShort  string            `json:"formattedShort"`
	QueriedAt       time.Time         `json:"queriedAt"`
}

// Client queries OpenSearch _search with size=0 and track_total_hits=true only.
type Client struct {
	cfg        Config
	httpClient *http.Client
}

// NewClient initializes a Wazuh Indexer aggregation client.
func NewClient(cfg Config) *Client {
	if len(cfg.TenantIndexers) == 0 {
		cfg.TenantIndexers = append([]TenantIndexer(nil), DefaultTenantIndexers...)
	}
	if strings.TrimSpace(cfg.IndexPattern) == "" {
		cfg.IndexPattern = "wazuh-alerts-*"
	}
	tr := &http.Transport{
		TLSClientConfig: &tls.Config{InsecureSkipVerify: !cfg.VerifyTLS},
	}
	return &Client{
		cfg: cfg,
		httpClient: &http.Client{
			Timeout:   25 * time.Second,
			Transport: tr,
		},
	}
}

// BuildHitQuery constructs an aggregation-only OpenSearch _search body (size=0).
func BuildHitQuery(req HitsRequest) (map[string]any, string, error) {
	var must []any

	fromISO, err := normalizeTimestamp(req.From)
	if err != nil {
		return nil, "", err
	}
	toISO, err := normalizeTimestamp(req.To)
	if err != nil {
		return nil, "", err
	}
	if fromISO != "" || toISO != "" {
		tsRange := map[string]any{}
		if fromISO != "" {
			tsRange["gte"] = fromISO
		}
		if toISO != "" {
			tsRange["lte"] = toISO
		}
		must = append(must, map[string]any{"range": map[string]any{"timestamp": tsRange}})
	}

	sevSummary := "Semua Severity (level >= 0)"
	if req.MinLevel != nil || req.MaxLevel != nil {
		minLv := 0
		if req.MinLevel != nil {
			minLv = *req.MinLevel
		}
		if req.MaxLevel != nil && minLv > *req.MaxLevel {
			return nil, "", errors.New("minLevel tidak boleh lebih besar dari maxLevel")
		}
		lr := map[string]any{"gte": minLv}
		if req.MaxLevel != nil {
			lr["lte"] = *req.MaxLevel
			sevSummary = fmt.Sprintf("Custom Level %d–%d", minLv, *req.MaxLevel)
		} else {
			sevSummary = fmt.Sprintf("Custom Level >= %d", minLv)
		}
		must = append(must, map[string]any{"range": map[string]any{"rule.level": lr}})
	} else if len(req.Severities) > 0 {
		var should []any
		var labels []string
		for _, s := range req.Severities {
			p, ok := severityPresets[strings.ToLower(strings.TrimSpace(s))]
			if !ok {
				return nil, "", fmt.Errorf("severity tidak dikenal: %s", s)
			}
			lr := map[string]any{"gte": p.Min}
			if p.Max != nil {
				lr["lte"] = *p.Max
			}
			should = append(should, map[string]any{"range": map[string]any{"rule.level": lr}})
			labels = append(labels, p.Label)
		}
		must = append(must, map[string]any{"bool": map[string]any{"should": should, "minimum_should_match": 1}})
		sevSummary = strings.Join(labels, " + ")
	}

	if agent := strings.TrimSpace(req.Agent); agent != "" {
		must = append(must, map[string]any{
			"bool": map[string]any{
				"should": []any{
					map[string]any{"wildcard": map[string]any{"agent.name": map[string]any{"value": "*" + agent + "*", "case_insensitive": true}}},
					map[string]any{"match_phrase": map[string]any{"agent.name": agent}},
				},
				"minimum_should_match": 1,
			},
		})
	}
	if ruleID := strings.TrimSpace(req.RuleID); ruleID != "" {
		must = append(must, map[string]any{"term": map[string]any{"rule.id": ruleID}})
	}

	var q any = map[string]any{"match_all": map[string]any{}}
	if len(must) == 1 {
		q = must[0]
	} else if len(must) > 1 {
		q = map[string]any{"bool": map[string]any{"must": must}}
	}

	body := map[string]any{
		"size":             0,
		"track_total_hits": true,
		"query":            q,
		"aggs": map[string]any{
			"by_severity": map[string]any{
				"range": map[string]any{
					"field": "rule.level",
					"ranges": []map[string]any{
						{"key": "low", "from": 0, "to": 7},
						{"key": "medium", "from": 7, "to": 12},
						{"key": "high", "from": 12, "to": 15},
						{"key": "critical", "from": 15},
					},
				},
			},
			"top_agents": map[string]any{
				"terms": map[string]any{
					"field": "agent.name",
					"size":  5,
				},
			},
			"top_rules": map[string]any{
				"terms": map[string]any{
					"field": "rule.id",
					"size":  5,
				},
				"aggs": map[string]any{
					"desc": map[string]any{
						"terms": map[string]any{
							"field": "rule.description",
							"size":  1,
						},
					},
				},
			},
		},
	}
	return body, sevSummary, nil
}

// TestConnection checks OpenSearch cluster reachability via a lightweight _count query (matching Diptera v2/Arbiter).
func (c *Client) TestConnection(ctx context.Context) (int64, error) {
	if err := c.validateURL(); err != nil {
		return 0, err
	}
	pattern := strings.TrimSpace(c.cfg.IndexPattern)
	if pattern == "" {
		pattern = "wazuh-alerts-*"
	}
	if !indexPatternRe.MatchString(pattern) {
		return 0, fmt.Errorf("pola indeks tidak valid: %s", pattern)
	}
	body := map[string]any{"query": map[string]any{"match_all": map[string]any{}}}
	payload, err := json.Marshal(body)
	if err != nil {
		return 0, err
	}
	endpoint := strings.TrimRight(c.cfg.IndexerURL, "/") + "/" + encodeIndexPattern(pattern) + "/_count?ignore_unavailable=true&allow_no_indices=true"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return 0, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	if c.cfg.Username != "" {
		req.SetBasicAuth(c.cfg.Username, c.cfg.Password)
	}

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return 0, fmt.Errorf("koneksi wazuh gagal: %w", err)
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 2*1024*1024))
	if err != nil {
		return 0, err
	}
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return 0, errors.New("autentikasi wazuh ditolak")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		if reason := extractOpenSearchError(raw); reason != "" {
			return 0, fmt.Errorf("wazuh HTTP %d (%s)", resp.StatusCode, reason)
		}
		return 0, fmt.Errorf("wazuh HTTP %d", resp.StatusCode)
	}

	var parsed struct {
		Count *int64 `json:"count"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil || parsed.Count == nil {
		return 0, errors.New("respons wazuh _count bukan JSON yang valid")
	}
	if *parsed.Count < 0 {
		return 0, nil
	}
	return *parsed.Count, nil
}

// QueryHits aggregates total alert hits, severity breakdown, top 5 agents, and top 5 rules across selected tenant indices (strictly size=0).
func (c *Client) QueryHits(ctx context.Context, req HitsRequest) (HitsResponse, error) {
	if err := c.validateURL(); err != nil {
		return HitsResponse{}, err
	}
	body, sevSummary, err := BuildHitQuery(req)
	if err != nil {
		return HitsResponse{}, err
	}

	mode := strings.ToLower(strings.TrimSpace(req.SelectionMode))
	if mode == "" {
		if len(req.TenantIDs) > 0 {
			mode = "tenants"
		} else {
			mode = "all"
		}
	}
	selectedIDs := req.TenantIDs
	groupName := ""
	if mode == "group" && strings.TrimSpace(req.GroupID) != "" {
		for _, g := range c.cfg.TenantGroups {
			if strings.EqualFold(g.ID, strings.TrimSpace(req.GroupID)) {
				selectedIDs = g.TenantIDs
				groupName = g.Name
				break
			}
		}
	} else if mode == "all" {
		selectedIDs = nil
	}

	targets := c.resolveTargets(selectedIDs)
	results := make([]TenantHitResult, 0, len(targets))
	var grandTotal int64
	var sevTot SeverityBreakdown
	agentTotals := map[string]int64{}
	ruleTotals := map[string]int64{}
	ruleLabels := map[string]string{}

	for _, t := range targets {
		aggRes, err := c.queryIndexAggs(ctx, t.Pattern, body)
		row := TenantHitResult{
			ID:      t.ID,
			Name:    t.Name,
			Pattern: t.Pattern,
			Count:   aggRes.total,
		}
		if err != nil {
			row.Error = err.Error()
		} else {
			grandTotal += aggRes.total
			sevTot.Low += aggRes.sev.Low
			sevTot.Medium += aggRes.sev.Medium
			sevTot.High += aggRes.sev.High
			sevTot.Critical += aggRes.sev.Critical
			for k, v := range aggRes.agents {
				agentTotals[k] += v
			}
			for k, v := range aggRes.rules {
				ruleTotals[k] += v
				if lbl := aggRes.ruleLabels[k]; lbl != "" && ruleLabels[k] == "" {
					ruleLabels[k] = lbl
				}
			}
		}
		results = append(results, row)
	}

	topAgents := rankBuckets(agentTotals, nil, 5)
	topRules := rankBuckets(ruleTotals, ruleLabels, 5)
	queriedAt := time.Now().UTC()

	scopeLabel := "Semua Tenant"
	if groupName != "" {
		scopeLabel = "Grup: " + groupName
	} else if mode == "tenants" && len(results) > 0 {
		names := make([]string, 0, len(results))
		for _, r := range results {
			names = append(names, r.Name)
		}
		scopeLabel = strings.Join(names, ", ")
	}

	var sbFull strings.Builder
	fmt.Fprintf(&sbFull, "Wazuh Hit Summary (%s)\n", scopeLabel)
	fmt.Fprintf(&sbFull, "Total Hit: %d | Severity: %s\n", grandTotal, sevSummary)
	if req.From != "" || req.To != "" {
		fmt.Fprintf(&sbFull, "Rentang: %s -> %s (WIB)\n", nonEmptyWazuh(req.From, "-"), nonEmptyWazuh(req.To, "now"))
	}
	fmt.Fprintf(&sbFull, "Breakdown Severity: Low=%d, Medium=%d, High=%d, Critical=%d\n", sevTot.Low, sevTot.Medium, sevTot.High, sevTot.Critical)
	for _, r := range results {
		if r.Error != "" {
			fmt.Fprintf(&sbFull, "- %s: ERROR (%s)\n", r.Name, r.Error)
		} else {
			fmt.Fprintf(&sbFull, "- %s: %d\n", r.Name, r.Count)
		}
	}
	shortStr := fmt.Sprintf("[%s] Total %d alert (%s) | Crit:%d High:%d Med:%d Low:%d",
		scopeLabel, grandTotal, sevSummary, sevTot.Critical, sevTot.High, sevTot.Medium, sevTot.Low)

	return HitsResponse{
		OK:              true,
		Total:           grandTotal,
		SeveritySummary: sevSummary,
		SelectionMode:   mode,
		GroupName:       groupName,
		Tenants:         results,
		BySeverity:      sevTot,
		TopAgents:       topAgents,
		TopRules:        topRules,
		FormattedFull:   strings.TrimSpace(sbFull.String()),
		FormattedShort:  shortStr,
		QueriedAt:       queriedAt,
	}, nil
}

func (c *Client) validateURL() error {
	raw := strings.TrimSpace(c.cfg.IndexerURL)
	if raw == "" {
		return errors.New("WAZUH_INDEXER_URL belum dikonfigurasi")
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return errors.New("WAZUH_INDEXER_URL tidak valid")
	}
	return nil
}

func (c *Client) resolveTargets(selected []string) []TenantIndexer {
	if len(selected) == 0 {
		return c.cfg.TenantIndexers
	}
	want := make(map[string]struct{}, len(selected))
	for _, id := range selected {
		want[strings.ToLower(strings.TrimSpace(id))] = struct{}{}
	}
	var out []TenantIndexer
	for _, t := range c.cfg.TenantIndexers {
		if _, ok := want[strings.ToLower(t.ID)]; ok {
			out = append(out, t)
		}
	}
	if len(out) == 0 {
		return c.cfg.TenantIndexers
	}
	return out
}

type indexAggResult struct {
	total      int64
	sev        SeverityBreakdown
	agents     map[string]int64
	rules      map[string]int64
	ruleLabels map[string]string
}

func (c *Client) queryIndexAggs(ctx context.Context, pattern string, body map[string]any) (indexAggResult, error) {
	out := indexAggResult{
		agents:     map[string]int64{},
		rules:      map[string]int64{},
		ruleLabels: map[string]string{},
	}
	if !indexPatternRe.MatchString(pattern) {
		return out, fmt.Errorf("pola indeks tidak valid: %s", pattern)
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return out, err
	}
	endpoint := strings.TrimRight(c.cfg.IndexerURL, "/") + "/" + encodeIndexPattern(pattern) + "/_search?ignore_unavailable=true&allow_no_indices=true"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return out, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	if c.cfg.Username != "" {
		req.SetBasicAuth(c.cfg.Username, c.cfg.Password)
	}

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return out, fmt.Errorf("koneksi wazuh gagal: %w", err)
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 2*1024*1024))
	if err != nil {
		return out, err
	}
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return out, errors.New("autentikasi wazuh ditolak")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		if reason := extractOpenSearchError(raw); reason != "" {
			return out, fmt.Errorf("wazuh HTTP %d (%s)", resp.StatusCode, reason)
		}
		return out, fmt.Errorf("wazuh HTTP %d", resp.StatusCode)
	}

	var parsed struct {
		Hits struct {
			Total struct {
				Value int64 `json:"value"`
			} `json:"total"`
		} `json:"hits"`
		Aggregations struct {
			BySeverity struct {
				Buckets []struct {
					Key      string `json:"key"`
					DocCount int64  `json:"doc_count"`
				} `json:"buckets"`
			} `json:"by_severity"`
			TopAgents struct {
				Buckets []struct {
					Key      string `json:"key"`
					DocCount int64  `json:"doc_count"`
				} `json:"buckets"`
			} `json:"top_agents"`
			TopRules struct {
				Buckets []struct {
					Key      string `json:"key"`
					DocCount int64  `json:"doc_count"`
					Desc     struct {
						Buckets []struct {
							Key string `json:"key"`
						} `json:"buckets"`
					} `json:"desc"`
				} `json:"buckets"`
			} `json:"top_rules"`
		} `json:"aggregations"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return out, fmt.Errorf("respons wazuh bukan JSON valid")
	}
	out.total = parsed.Hits.Total.Value
	for _, b := range parsed.Aggregations.BySeverity.Buckets {
		switch b.Key {
		case "low":
			out.sev.Low += b.DocCount
		case "medium":
			out.sev.Medium += b.DocCount
		case "high":
			out.sev.High += b.DocCount
		case "critical":
			out.sev.Critical += b.DocCount
		}
	}
	for _, b := range parsed.Aggregations.TopAgents.Buckets {
		if strings.TrimSpace(b.Key) != "" {
			out.agents[b.Key] += b.DocCount
		}
	}
	for _, b := range parsed.Aggregations.TopRules.Buckets {
		if strings.TrimSpace(b.Key) != "" {
			out.rules[b.Key] += b.DocCount
			if len(b.Desc.Buckets) > 0 && b.Desc.Buckets[0].Key != "" {
				out.ruleLabels[b.Key] = b.Desc.Buckets[0].Key
			}
		}
	}
	return out, nil
}

func rankBuckets(counts map[string]int64, labels map[string]string, limit int) []TopBucket {
	out := make([]TopBucket, 0, len(counts))
	for k, v := range counts {
		lbl := ""
		if labels != nil {
			lbl = labels[k]
		}
		out = append(out, TopBucket{Key: k, Label: lbl, Count: v})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Count != out[j].Count {
			return out[i].Count > out[j].Count
		}
		return out[i].Key < out[j].Key
	})
	if len(out) > limit {
		return out[:limit]
	}
	return out
}

func nonEmptyWazuh(s, fallback string) string {
	if strings.TrimSpace(s) == "" {
		return fallback
	}
	return strings.TrimSpace(s)
}

func encodeIndexPattern(pattern string) string {
	esc := url.PathEscape(strings.TrimSpace(pattern))
	esc = strings.ReplaceAll(esc, "%2A", "*")
	esc = strings.ReplaceAll(esc, "%2C", ",")
	return esc
}

func extractOpenSearchError(raw []byte) string {
	var parsed struct {
		Error any `json:"error"`
	}
	if json.Unmarshal(raw, &parsed) != nil || parsed.Error == nil {
		return ""
	}
	if s, ok := parsed.Error.(string); ok {
		return strings.TrimSpace(s)
	}
	if m, ok := parsed.Error.(map[string]any); ok {
		if reason, ok := m["reason"].(string); ok && strings.TrimSpace(reason) != "" {
			return strings.TrimSpace(reason)
		}
		if rc, ok := m["root_cause"].([]any); ok && len(rc) > 0 {
			if first, ok := rc[0].(map[string]any); ok {
				if reason, ok := first["reason"].(string); ok && strings.TrimSpace(reason) != "" {
					return strings.TrimSpace(reason)
				}
			}
		}
	}
	return ""
}

func normalizeTimestamp(raw string) (string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", nil
	}
	if strings.EqualFold(s, "now") {
		return time.Now().UTC().Format(time.RFC3339), nil
	}
	if m := naiveTSRe.FindStringSubmatch(s); len(m) == 7 && !strings.ContainsAny(s, "Z+") {
		sec := m[6]
		if sec == "" {
			sec = "00"
		}
		return fmt.Sprintf("%s-%s-%sT%s:%s:%s+07:00", m[1], m[2], m[3], m[4], m[5], sec), nil
	}
	return s, nil
}
