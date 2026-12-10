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
	return g.ConvertHTMLBundle(ctx, PDFRenderBundle{IndexHTML: htmlDoc}, sandboxMode)
}

// ConvertHTMLBundle sends index.html along with optional header.html and footer.html
// to POST /forms/chromium/convert/html matching n8n's exact Gotenberg 8 parameters.
func (g *GotenbergClient) ConvertHTMLBundle(ctx context.Context, bundle PDFRenderBundle, sandboxMode bool) ([]byte, bool, error) {
	if g.baseURL == "" {
		if sandboxMode {
			return []byte("%PDF-1.4\n%diptera-v3-sandbox\n"), true, nil
		}
		return nil, false, fmt.Errorf("gotenberg baseURL is empty")
	}

	var body bytes.Buffer
	mw := multipart.NewWriter(&body)

	addFile := func(filename, content string) error {
		fw, err := mw.CreateFormFile("files", filename)
		if err != nil {
			return err
		}
		_, err = fw.Write([]byte(content))
		return err
	}

	if err := addFile("index.html", bundle.IndexHTML); err != nil {
		return nil, false, err
	}
	if strings.TrimSpace(bundle.HeaderHTML) != "" {
		if err := addFile("header.html", bundle.HeaderHTML); err != nil {
			return nil, false, err
		}
	}
	if strings.TrimSpace(bundle.FooterHTML) != "" {
		if err := addFile("footer.html", bundle.FooterHTML); err != nil {
			return nil, false, err
		}
	}

	fields := map[string]string{
		"paperWidth":           "8.27",
		"paperHeight":          "11.69",
		"marginTop":            "33mm",
		"marginBottom":         "25mm",
		"marginLeft":           "20mm",
		"marginRight":          "20mm",
		"printBackground":      "true",
		"emulatedMediaType":    "print",
		"skipNetworkIdleEvent": "true",
		"waitDelay":            "0s",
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
