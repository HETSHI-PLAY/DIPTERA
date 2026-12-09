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
	"strings"
	"time"
)

// TenantIndexer maps a Diptera tenant to a Wazuh OpenSearch index pattern.
type TenantIndexer struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Pattern string `json:"pattern"`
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
	Password       string          `json:"password"`
	IndexPattern   string          `json:"indexPattern"`
	VerifyTLS      bool            `json:"verifyTls"`
	TenantIndexers []TenantIndexer `json:"tenantIndexers"`
}

// HitsRequest defines query parameters for aggregation-only hit counting (no raw logs).
type HitsRequest struct {
	From       string   `json:"from"`
	To         string   `json:"to"`
	Severities []string `json:"severities"`
	MinLevel   *int     `json:"minLevel"`
	MaxLevel   *int     `json:"maxLevel"`
	Agent      string   `json:"agentFilter"`
	RuleID     string   `json:"ruleId"`
	TenantIDs  []string `json:"tenantIds"`
}

// TenantHitResult holds aggregated hit count for one tenant.
type TenantHitResult struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Pattern string `json:"pattern"`
	Count   int64  `json:"count"`
	Error   string `json:"error,omitempty"`
}

// HitsResponse summarizes total and per-tenant Wazuh alert counts.
type HitsResponse struct {
	OK              bool              `json:"ok"`
	Total           int64             `json:"total"`
	SeveritySummary string            `json:"severitySummary"`
	Tenants         []TenantHitResult `json:"tenants"`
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
	}
	return body, sevSummary, nil
}

// TestConnection checks OpenSearch cluster reachability via a size=0 query.
func (c *Client) TestConnection(ctx context.Context) (int64, error) {
	if err := c.validateURL(); err != nil {
		return 0, err
	}
	body := map[string]any{"size": 0, "track_total_hits": true, "query": map[string]any{"match_all": map[string]any{}}}
	return c.queryIndexTotal(ctx, c.cfg.IndexPattern, body)
}

// QueryHits aggregates total alert hits across selected tenant index patterns without fetching raw rows.
func (c *Client) QueryHits(ctx context.Context, req HitsRequest) (HitsResponse, error) {
	if err := c.validateURL(); err != nil {
		return HitsResponse{}, err
	}
	body, sevSummary, err := BuildHitQuery(req)
	if err != nil {
		return HitsResponse{}, err
	}

	targets := c.resolveTargets(req.TenantIDs)
	results := make([]TenantHitResult, 0, len(targets))
	var grandTotal int64

	for _, t := range targets {
		cnt, err := c.queryIndexTotal(ctx, t.Pattern, body)
		row := TenantHitResult{
			ID:      t.ID,
			Name:    t.Name,
			Pattern: t.Pattern,
			Count:   cnt,
		}
		if err != nil {
			row.Error = err.Error()
		} else {
			grandTotal += cnt
		}
		results = append(results, row)
	}

	return HitsResponse{
		OK:              true,
		Total:           grandTotal,
		SeveritySummary: sevSummary,
		Tenants:         results,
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

func (c *Client) queryIndexTotal(ctx context.Context, pattern string, body map[string]any) (int64, error) {
	if !indexPatternRe.MatchString(pattern) {
		return 0, fmt.Errorf("pola indeks tidak valid: %s", pattern)
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return 0, err
	}
	endpoint := strings.TrimRight(c.cfg.IndexerURL, "/") + "/" + pattern + "/_search"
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

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1024*1024))
	if err != nil {
		return 0, err
	}
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return 0, errors.New("autentikasi wazuh ditolak")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return 0, fmt.Errorf("wazuh HTTP %d", resp.StatusCode)
	}

	var parsed struct {
		Hits struct {
			Total struct {
				Value int64 `json:"value"`
			} `json:"total"`
		} `json:"hits"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return 0, fmt.Errorf("respons wazuh bukan JSON valid")
	}
	return parsed.Hits.Total.Value, nil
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
