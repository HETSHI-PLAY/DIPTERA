package delivery

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/HETSHI-PLAY/diptera/internal/stats"
)

// MTTDRow models the exact 9-column SOC/ASOC MTTD tracker row.
type MTTDRow struct {
	DateWIB          string
	WazuhID          string
	Tenant           string
	WazuhTimestamp   time.Time
	DetectedTime     time.Time
	IRISCaseID       string
	IRISClosedTime   time.Time
}

// FormatMTTDRow formats an MTTDRow into the exact 9-column string slice for Google Sheets.
func FormatMTTDRow(r MTTDRow) []string {
	wib := stats.WIBLocation()
	dateStr := r.DateWIB
	if dateStr == "" && !r.DetectedTime.IsZero() {
		dateStr = r.DetectedTime.In(wib).Format("2006-01-02")
	}

	wazuhTS := "-"
	if !r.WazuhTimestamp.IsZero() {
		wazuhTS = r.WazuhTimestamp.In(wib).Format("2006-01-02 15:04:05")
	}
	detTS := "-"
	if !r.DetectedTime.IsZero() {
		detTS = r.DetectedTime.In(wib).Format("2006-01-02 15:04:05")
	}
	closedTS := "-"
	if !r.IRISClosedTime.IsZero() {
		closedTS = r.IRISClosedTime.In(wib).Format("2006-01-02 15:04:05")
	}

	mttd := "-"
	if !r.WazuhTimestamp.IsZero() && !r.DetectedTime.IsZero() && r.DetectedTime.After(r.WazuhTimestamp) {
		mttd = formatDurationMMSS(r.DetectedTime.Sub(r.WazuhTimestamp))
	}
	mttr := "-"
	if !r.DetectedTime.IsZero() && !r.IRISClosedTime.IsZero() && r.IRISClosedTime.After(r.DetectedTime) {
		mttr = formatDurationMMSS(r.IRISClosedTime.Sub(r.DetectedTime))
	}

	return []string{
		nonEmptyDelivery(dateStr, "-"),
		nonEmptyDelivery(r.WazuhID, "-"),
		nonEmptyDelivery(r.Tenant, "-"),
		wazuhTS,
		detTS,
		nonEmptyDelivery(r.IRISCaseID, "-"),
		closedTS,
		mttd,
		mttr,
	}
}

func formatDurationMMSS(d time.Duration) string {
	totalSec := int(d.Round(time.Second).Seconds())
	if totalSec < 0 {
		totalSec = 0
	}
	h := totalSec / 3600
	m := (totalSec % 3600) / 60
	s := totalSec % 60
	return fmt.Sprintf("%02d:%02d:%02d", h, m, s)
}

func nonEmptyDelivery(s, fallback string) string {
	if strings.TrimSpace(s) == "" {
		return fallback
	}
	return strings.TrimSpace(s)
}

// GoogleSheetsClient appends 9-column MTTD tracker rows and triggers ascending sort by IRIS ID.
type GoogleSheetsClient struct {
	baseURL    string
	httpClient *http.Client
}

// NewGoogleSheetsClient initializes a Google Sheets v4 API client.
func NewGoogleSheetsClient(baseURL string) *GoogleSheetsClient {
	if strings.TrimSpace(baseURL) == "" {
		baseURL = "https://sheets.googleapis.com"
	}
	return &GoogleSheetsClient{
		baseURL:    strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		httpClient: &http.Client{Timeout: 20 * time.Second},
	}
}

// AppendAndSort appends one 9-column MTTD row to sheetName and sorts rows ascending by column F (IRIS ID).
func (s *GoogleSheetsClient) AppendAndSort(
	ctx context.Context,
	accessToken string,
	spreadsheetID string,
	sheetName string,
	row []string,
	sandboxMode bool,
) (externalRef string, simulated bool, err error) {
	if len(row) != 9 {
		return "", sandboxMode, fmt.Errorf("kolom MTTD harus tepat 9, diterima %d", len(row))
	}
	if sandboxMode {
		return fmt.Sprintf("sandbox:sheets:%s/%s:iris=%s", spreadsheetID, sheetName, row[5]), true, nil
	}
	if strings.TrimSpace(accessToken) == "" {
		return "", false, fmt.Errorf("access token Google kosong")
	}
	if strings.TrimSpace(spreadsheetID) == "" || strings.TrimSpace(sheetName) == "" {
		return "", false, fmt.Errorf("spreadsheetId / sheetName kosong")
	}

	rng := url.PathEscape(fmt.Sprintf("%s!A:I", sheetName))
	appendURL := fmt.Sprintf("%s/v4/spreadsheets/%s/values/%s:append?valueInputOption=USER_ENTERED", s.baseURL, spreadsheetID, rng)
	payload, _ := json.Marshal(map[string]any{
		"values": [][]string{row},
	})

	if err := s.postJSON(ctx, accessToken, appendURL, payload, nil); err != nil {
		return "", false, fmt.Errorf("sheets append: %w", err)
	}

	sheetID, _ := s.lookupSheetID(ctx, accessToken, spreadsheetID, sheetName)
	sortURL := fmt.Sprintf("%s/v4/spreadsheets/%s:batchUpdate", s.baseURL, spreadsheetID)
	sortBody, _ := json.Marshal(map[string]any{
		"requests": []map[string]any{
			{
				"sortRange": map[string]any{
					"range": map[string]any{
						"sheetId":          sheetID,
						"startRowIndex":    1,
						"startColumnIndex": 0,
						"endColumnIndex":   9,
					},
					"sortSpecs": []map[string]any{
						{
							"dimensionIndex": 5,
							"sortOrder":      "ASCENDING",
						},
					},
				},
			},
		},
	})
	_ = s.postJSON(ctx, accessToken, sortURL, sortBody, nil)
	return fmt.Sprintf("https://docs.google.com/spreadsheets/d/%s", spreadsheetID), false, nil
}

func (s *GoogleSheetsClient) lookupSheetID(ctx context.Context, accessToken, spreadsheetID, sheetName string) (int64, error) {
	u := fmt.Sprintf("%s/v4/spreadsheets/%s?fields=sheets.properties", s.baseURL, spreadsheetID)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return 0, err
	}
	req.Header.Set("Authorization", "Bearer "+accessToken)
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return 0, fmt.Errorf("sheets metadata HTTP %d", resp.StatusCode)
	}
	var out struct {
		Sheets []struct {
			Properties struct {
				SheetID int64  `json:"sheetId"`
				Title   string `json:"title"`
			} `json:"properties"`
		} `json:"sheets"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 256*1024)).Decode(&out); err != nil {
		return 0, err
	}
	for _, sh := range out.Sheets {
		if strings.EqualFold(sh.Properties.Title, sheetName) {
			return sh.Properties.SheetID, nil
		}
	}
	return 0, nil
}

func (s *GoogleSheetsClient) postJSON(ctx context.Context, accessToken, u string, body []byte, dst any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+accessToken)
	req.Header.Set("Content-Type", "application/json")
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	if dst != nil && len(raw) > 0 {
		return json.Unmarshal(raw, dst)
	}
	return nil
}
