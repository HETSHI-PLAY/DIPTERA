package iris

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"time"

	"github.com/HETSHI-PLAY/diptera/internal/stats"
)

type dryRunCtxKey struct{}
type workspaceCtxKey struct{}

// WithDryRun marks a context to execute DFIR-IRIS operations in dry-run simulation mode.
func WithDryRun(ctx context.Context, dry bool) context.Context {
	return context.WithValue(ctx, dryRunCtxKey{}, dry)
}

// IsDryRun reports whether the context explicitly requests dry-run simulation.
func IsDryRun(ctx context.Context) bool {
	if ctx == nil {
		return false
	}
	v, _ := ctx.Value(dryRunCtxKey{}).(bool)
	return v
}

// WithWorkspace tags a context with the target Diptera workspace ("asoc" or "soc").
func WithWorkspace(ctx context.Context, workspace string) context.Context {
	ws := "asoc"
	if strings.EqualFold(strings.TrimSpace(workspace), "soc") {
		ws = "soc"
	}
	return context.WithValue(ctx, workspaceCtxKey{}, ws)
}

// WorkspaceFromContext returns the normalized workspace ("asoc" or "soc") stored in ctx.
func WorkspaceFromContext(ctx context.Context) string {
	if ctx == nil {
		return "asoc"
	}
	if v, ok := ctx.Value(workspaceCtxKey{}).(string); ok && strings.EqualFold(v, "soc") {
		return "soc"
	}
	return "asoc"
}

// Client calls DFIR-IRIS REST APIs or simulates responses cleanly in SandboxMode.
type Client struct {
	baseURL     string
	apiKey      string
	sandboxMode bool
	sandboxFn   func() bool
	apiKeyFn    func(context.Context) string
	baseURLFn   func(context.Context, string) string
	httpClient  *http.Client
	simSeq      atomic.Int64
}

// CreateCaseInput matches POST /manage/cases/add payload.
type CreateCaseInput struct {
	CaseSocID   string `json:"case_soc_id"`
	CustomerID  int    `json:"case_customer"`
	CaseName    string `json:"case_name"`
	Description string `json:"case_description"`
	SeverityID  int    `json:"severity_id"`
}

// CaseDetails represents essential DFIR-IRIS case metadata returned by GET /manage/cases/{id}.
type CaseDetails struct {
	CaseID     int64  `json:"case_id"`
	CaseName   string `json:"case_name"`
	CustomerID int    `json:"customer_id"`
	StateName  string `json:"state_name"`
	StateID    int    `json:"state_id"`
	StatusID   int    `json:"status_id"`
	CloseDate  string `json:"close_date"`
	State      *struct {
		StateID   int    `json:"state_id"`
		StateName string `json:"state_name"`
	} `json:"state,omitempty"`
}

// NewClient initializes a DFIR-IRIS API client.
func NewClient(baseURL, apiKey string, sandboxMode bool) *Client {
	c := &Client{
		baseURL:     strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		apiKey:      strings.TrimSpace(apiKey),
		sandboxMode: sandboxMode,
		httpClient: &http.Client{
			Timeout: 15 * time.Second,
			Transport: &http.Transport{
				TLSClientConfig: &tls.Config{InsecureSkipVerify: true},
			},
		},
	}
	c.simSeq.Store(900000)
	return c
}

// SetSandboxResolver wires a dynamic global sandbox state lookup.
func (c *Client) SetSandboxResolver(fn func() bool) {
	if c != nil {
		c.sandboxFn = fn
	}
}

// SetAPIKeyResolver wires a dynamic API key lookup (e.g. encrypted_secrets -> env fallback).
func (c *Client) SetAPIKeyResolver(fn func(context.Context) string) {
	if c != nil {
		c.apiKeyFn = fn
	}
}

// SetBaseURLResolver wires a dynamic DFIR-IRIS Base URL lookup per workspace ("asoc" | "soc").
func (c *Client) SetBaseURLResolver(fn func(context.Context, string) string) {
	if c != nil {
		c.baseURLFn = fn
	}
}

func (c *Client) isDry(ctx context.Context) bool {
	if IsDryRun(ctx) {
		return true
	}
	if c.sandboxFn != nil {
		return c.sandboxFn()
	}
	return c.sandboxMode
}

func (c *Client) resolveBaseURL(ctx context.Context) string {
	if c.baseURLFn != nil {
		if u := strings.TrimRight(strings.TrimSpace(c.baseURLFn(ctx, WorkspaceFromContext(ctx))), "/"); u != "" {
			return u
		}
	}
	return strings.TrimRight(strings.TrimSpace(c.baseURL), "/")
}

func (c *Client) resolveAPIKey(ctx context.Context) string {
	if c.apiKeyFn != nil {
		if k := strings.TrimSpace(c.apiKeyFn(ctx)); k != "" {
			return k
		}
	}
	return strings.TrimSpace(c.apiKey)
}

// HasAPIKey reports whether an API key is currently available (from UI secrets or env).
func (c *Client) HasAPIKey(ctx context.Context) bool {
	if c == nil {
		return false
	}
	return c.resolveAPIKey(ctx) != ""
}

// HasAPIKeyForWorkspace reports whether an API key is configured for the specified workspace.
func (c *Client) HasAPIKeyForWorkspace(ctx context.Context, workspace string) bool {
	return c.HasAPIKey(WithWorkspace(ctx, workspace))
}

// CurrentAPIKey returns the resolved API key for health probe or diagnostics.
func (c *Client) CurrentAPIKey(ctx context.Context) string {
	if c == nil {
		return ""
	}
	return c.resolveAPIKey(ctx)
}

// CurrentAPIKeyForWorkspace returns the resolved API key for the given workspace.
func (c *Client) CurrentAPIKeyForWorkspace(ctx context.Context, workspace string) string {
	return c.CurrentAPIKey(WithWorkspace(ctx, workspace))
}

// CreateCase creates a case in DFIR-IRIS and returns its numeric string case ID.
func (c *Client) CreateCase(ctx context.Context, in CreateCaseInput) (string, error) {
	if c.isDry(ctx) {
		id := c.simSeq.Add(1)
		return fmt.Sprintf("%d", id), nil
	}
	var resp struct {
		Data struct {
			CaseID int64 `json:"case_id"`
		} `json:"data"`
	}
	if err := c.doJSON(ctx, http.MethodPost, "/manage/cases/add", in, &resp); err != nil {
		return "", err
	}
	if resp.Data.CaseID <= 0 {
		return "", fmt.Errorf("iris create case returned empty case_id")
	}
	return fmt.Sprintf("%d", resp.Data.CaseID), nil
}

// UpdateCaseSummary updates case summary markdown via POST /case/summary/update?cid={id}.
func (c *Client) UpdateCaseSummary(ctx context.Context, caseID, markdown string) error {
	if c.isDry(ctx) {
		return nil
	}
	return c.doJSON(ctx, http.MethodPost, "/case/summary/update?cid="+caseID, map[string]string{
		"case_description": markdown,
	}, nil)
}

// UpdateCaseMetadata updates case name, severity_id, and optionally status_id (1=FP, 3=TP).
func (c *Client) UpdateCaseMetadata(ctx context.Context, caseID, caseName string, severityID int, statusID ...int) error {
	if c.isDry(ctx) {
		return nil
	}
	payload := map[string]any{
		"case_name":   caseName,
		"severity_id": severityID,
	}
	if len(statusID) > 0 && statusID[0] > 0 {
		payload["status_id"] = statusID[0]
	}
	return c.doJSON(ctx, http.MethodPost, "/manage/cases/update/"+caseID, payload, nil)
}

// GetCaseDetails retrieves current case state from DFIR-IRIS.
func (c *Client) GetCaseDetails(ctx context.Context, caseID string) (CaseDetails, error) {
	if c.isDry(ctx) {
		return CaseDetails{CaseName: "[SANDBOX] Case " + caseID, StateName: "Open", CustomerID: 1}, nil
	}
	var resp struct {
		Data CaseDetails `json:"data"`
	}
	if err := c.doJSON(ctx, http.MethodGet, "/manage/cases/"+caseID, nil, &resp); err != nil {
		return CaseDetails{}, err
	}
	return resp.Data, nil
}

// CloseCase marks a DFIR-IRIS case classification status (if statusID > 0) and closes the case.
func (c *Client) CloseCase(ctx context.Context, caseID string, statusID int) error {
	if c.isDry(ctx) {
		return nil
	}
	if statusID > 0 {
		_ = c.doJSON(ctx, http.MethodPost, "/manage/cases/update/"+caseID, map[string]any{
			"status_id": statusID,
		}, nil)
	}
	if err := c.doJSON(ctx, http.MethodPost, "/manage/cases/close/"+caseID, map[string]any{}, nil); err != nil {
		if strings.Contains(err.Error(), "HTTP 404") || strings.Contains(err.Error(), "HTTP 405") {
			return c.doJSON(ctx, http.MethodPost, "/manage/cases/update/"+caseID, map[string]any{
				"state_id": 9,
			}, nil)
		}
		return err
	}
	return nil
}

// DeleteCase removes an expired DFIR-IRIS case.
func (c *Client) DeleteCase(ctx context.Context, caseID string) error {
	if c.isDry(ctx) {
		return nil
	}
	return c.doJSON(ctx, http.MethodPost, "/manage/cases/delete/"+caseID, nil, nil)
}

// LogTimeline appends an operational timeline event to the DFIR-IRIS case.
func (c *Client) LogTimeline(ctx context.Context, caseID, title, rawDesc string) error {
	if c.isDry(ctx) {
		return nil
	}
	eventDate := time.Now().In(stats.WIBLocation()).Format("2006-01-02T15:04:05.000")
	return c.doJSON(ctx, http.MethodPost, "/case/timeline/events/add?cid="+caseID, map[string]any{
		"event_title":            title,
		"event_raw":              rawDesc,
		"event_content":          rawDesc,
		"event_source":           "Diptera v3",
		"event_assets":           []any{},
		"event_iocs":             []any{},
		"event_category_id":      "6",
		"event_in_summary":       true,
		"event_in_graph":         false,
		"event_sync_iocs_assets": false,
		"event_date":             eventDate,
		"event_tz":               "+07:00",
	}, nil)
}

// GetCustomerContacts fetches customer contact email addresses from DFIR-IRIS (/manage/customers/{id}).
func (c *Client) GetCustomerContacts(ctx context.Context, customerID int) ([]string, error) {
	if c == nil || c.isDry(ctx) || customerID <= 0 {
		return nil, nil
	}
	var resp struct {
		Data struct {
			Contacts []struct {
				ContactEmail string `json:"contact_email"`
			} `json:"contacts"`
		} `json:"data"`
	}
	if err := c.doJSON(ctx, http.MethodGet, fmt.Sprintf("/manage/customers/%d", customerID), nil, &resp); err != nil {
		return nil, err
	}
	seen := map[string]struct{}{}
	out := make([]string, 0, len(resp.Data.Contacts))
	for _, ct := range resp.Data.Contacts {
		email := strings.TrimSpace(ct.ContactEmail)
		if email == "" || !strings.Contains(email, "@") {
			continue
		}
		lower := strings.ToLower(email)
		if _, ok := seen[lower]; ok {
			continue
		}
		seen[lower] = struct{}{}
		out = append(out, email)
	}
	return out, nil
}

func (c *Client) doJSON(ctx context.Context, method, path string, body any, dst any) error {
	baseURL := c.resolveBaseURL(ctx)
	if baseURL == "" {
		return fmt.Errorf("iris base URL empty")
	}
	ws := WorkspaceFromContext(ctx)
	key := c.resolveAPIKey(ctx)
	if !c.isDry(ctx) && key == "" {
		if ws == "soc" {
			return fmt.Errorf("SOC_IRIS_API_KEY belum dikonfigurasi (isi secret soc_iris_api_key di menu Pengaturan)")
		}
		return fmt.Errorf("IRIS_API_KEY belum dikonfigurasi (isi secret iris_api_key di menu Pengaturan)")
	}
	var reader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, baseURL+path, reader)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 2*1024*1024))
	if err != nil {
		return err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("iris HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	if dst != nil && len(raw) > 0 {
		return json.Unmarshal(raw, dst)
	}
	return nil
}
