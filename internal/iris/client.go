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
)

// Client calls DFIR-IRIS REST APIs or simulates responses cleanly in SandboxMode.
type Client struct {
	baseURL     string
	apiKey      string
	sandboxMode bool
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
	StatusID   int    `json:"status_id"`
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

// CreateCase creates a case in DFIR-IRIS and returns its numeric string case ID.
func (c *Client) CreateCase(ctx context.Context, in CreateCaseInput) (string, error) {
	if c.sandboxMode {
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
	if c.sandboxMode {
		return nil
	}
	return c.doJSON(ctx, http.MethodPost, "/case/summary/update?cid="+caseID, map[string]string{
		"case_description": markdown,
	}, nil)
}

// UpdateCaseMetadata updates case name and severity_id.
func (c *Client) UpdateCaseMetadata(ctx context.Context, caseID, caseName string, severityID int) error {
	if c.sandboxMode {
		return nil
	}
	return c.doJSON(ctx, http.MethodPost, "/manage/cases/update/"+caseID, map[string]any{
		"case_name":   caseName,
		"severity_id": severityID,
	}, nil)
}

// GetCaseDetails retrieves current case state from DFIR-IRIS.
func (c *Client) GetCaseDetails(ctx context.Context, caseID string) (CaseDetails, error) {
	if c.sandboxMode {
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

// CloseCase marks a DFIR-IRIS case as closed (status_id / state_id).
func (c *Client) CloseCase(ctx context.Context, caseID string, statusID int) error {
	if c.sandboxMode {
		return nil
	}
	return c.doJSON(ctx, http.MethodPost, "/manage/cases/update/"+caseID, map[string]any{
		"status_id": statusID,
	}, nil)
}

// DeleteCase removes an expired DFIR-IRIS case.
func (c *Client) DeleteCase(ctx context.Context, caseID string) error {
	if c.sandboxMode {
		return nil
	}
	return c.doJSON(ctx, http.MethodPost, "/manage/cases/delete/"+caseID, nil, nil)
}

// LogTimeline appends an operational timeline event to the DFIR-IRIS case.
func (c *Client) LogTimeline(ctx context.Context, caseID, title, rawDesc string) error {
	if c.sandboxMode {
		return nil
	}
	return c.doJSON(ctx, http.MethodPost, "/case/timeline/events/add?cid="+caseID, map[string]any{
		"event_title":  title,
		"event_raw":    rawDesc,
		"event_source": "Diptera v3 Standalone",
		"event_assets": []any{},
		"event_iocs":   []any{},
	}, nil)
}

func (c *Client) doJSON(ctx context.Context, method, path string, body any, dst any) error {
	if c.baseURL == "" {
		return fmt.Errorf("iris base URL empty")
	}
	var reader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, reader)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if c.apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+c.apiKey)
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
