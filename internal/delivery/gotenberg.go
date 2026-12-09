package delivery

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"strings"
	"time"
)

// GotenbergClient converts HTML reports into print-ready A4 PDFs via Gotenberg Chromium API.
type GotenbergClient struct {
	baseURL    string
	httpClient *http.Client
}

// NewGotenbergClient initializes a Gotenberg HTTP client.
func NewGotenbergClient(baseURL string) *GotenbergClient {
	return &GotenbergClient{
		baseURL:    strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		httpClient: &http.Client{Timeout: 30 * time.Second},
	}
}

// ConvertHTML sends index.html to POST /forms/chromium/convert/html and returns raw PDF bytes.
// In sandboxMode, if Gotenberg is unreachable it cleanly falls back to a simulated PDF stub.
func (g *GotenbergClient) ConvertHTML(ctx context.Context, htmlDoc string, sandboxMode bool) ([]byte, bool, error) {
	if g.baseURL == "" {
		if sandboxMode {
			return []byte("%PDF-1.4\n%diptera-v3-sandbox\n"), true, nil
		}
		return nil, false, fmt.Errorf("gotenberg baseURL is empty")
	}

	var body bytes.Buffer
	mw := multipart.NewWriter(&body)

	fw, err := mw.CreateFormFile("files", "index.html")
	if err != nil {
		return nil, false, err
	}
	if _, err := fw.Write([]byte(htmlDoc)); err != nil {
		return nil, false, err
	}
	fields := map[string]string{
		"paperWidth":      "8.27",
		"paperHeight":     "11.69",
		"marginTop":       "0.55",
		"marginBottom":    "0.55",
		"marginLeft":      "0.47",
		"marginRight":     "0.47",
		"printBackground": "true",
	}
	for k, v := range fields {
		_ = mw.WriteField(k, v)
	}
	if err := mw.Close(); err != nil {
		return nil, false, err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, g.baseURL+"/forms/chromium/convert/html", &body)
	if err != nil {
		return nil, false, err
	}
	req.Header.Set("Content-Type", mw.FormDataContentType())

	resp, err := g.httpClient.Do(req)
	if err != nil {
		if sandboxMode {
			return []byte("%PDF-1.4\n%diptera-v3-sandbox\n"), true, nil
		}
		return nil, false, fmt.Errorf("gotenberg request failed: %w", err)
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 25*1024*1024))
	if err != nil {
		return nil, false, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		if sandboxMode {
			return []byte("%PDF-1.4\n%diptera-v3-sandbox\n"), true, nil
		}
		return nil, false, fmt.Errorf("gotenberg HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	if !bytes.HasPrefix(raw, []byte("%PDF-")) {
		return nil, false, fmt.Errorf("gotenberg returned invalid PDF signature")
	}
	return raw, false, nil
}
