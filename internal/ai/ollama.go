package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"time"
)

var thinkTagRe = regexp.MustCompile(`(?is)<think>[\s\S]*?</think>`)

// ModelDiscoveryResult returns installed (/api/tags) and active VRAM (/api/ps) models.
type ModelDiscoveryResult struct {
	GPUID       string   `json:"gpuId"`
	BaseURL     string   `json:"baseUrl"`
	Reachable   bool     `json:"reachable"`
	Models      []string `json:"models"`
	LoadedVRAM  []string `json:"loadedVram"`
	Error       string   `json:"error,omitempty"`
}

// GenerateRequest configures one Ollama /api/generate call.
type GenerateRequest struct {
	Model          string  `json:"model"`
	Prompt         string  `json:"prompt"`
	Temperature    float64 `json:"temperature"`
	NumCtx         int     `json:"numCtx"`
	KeepAlive      string  `json:"keepAlive,omitempty"`
	JSONMode       bool    `json:"jsonMode"`
	StripThinkTags bool    `json:"stripThinkTags"`
}

// GenerateResponse contains raw model output and throughput metrics.
type GenerateResponse struct {
	Response     string  `json:"response"`
	EvalCount    int64   `json:"evalCount"`
	TokensPerSec float64 `json:"tokensPerSec"`
	DurationMS   int64   `json:"durationMs"`
}

// OllamaClient interacts with Ollama REST APIs (/api/tags, /api/ps, /api/generate).
type OllamaClient struct {
	httpClient *http.Client
}

// NewOllamaClient creates an HTTP client tuned for Ollama inference (2s TCP dial, long inference timeout).
func NewOllamaClient(timeout time.Duration) *OllamaClient {
	if timeout <= 0 {
		timeout = 180 * time.Second
	}
	return &OllamaClient{
		httpClient: &http.Client{
			Timeout: timeout,
			Transport: &http.Transport{
				DialContext: (&net.Dialer{Timeout: 2 * time.Second}).DialContext,
			},
		},
	}
}

// StripThinkTags removes reasoning <think>...</think> blocks cleanly.
func StripThinkTags(raw string) string {
	return strings.TrimSpace(thinkTagRe.ReplaceAllString(raw, ""))
}

// DiscoverModels queries /api/tags and /api/ps on an Ollama server.
func (c *OllamaClient) DiscoverModels(ctx context.Context, gpuID, baseURL string) ModelDiscoveryResult {
	base := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	res := ModelDiscoveryResult{GPUID: gpuID, BaseURL: base, Models: []string{}, LoadedVRAM: []string{}}
	if base == "" {
		res.Error = "URL GPU kosong"
		return res
	}

	reqCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()

	tagsReq, _ := http.NewRequestWithContext(reqCtx, http.MethodGet, base+"/api/tags", nil)
	tagsResp, err := c.httpClient.Do(tagsReq)
	if err != nil {
		res.Error = err.Error()
		return res
	}
	defer tagsResp.Body.Close()

	if tagsResp.StatusCode < 200 || tagsResp.StatusCode >= 300 {
		res.Error = fmt.Sprintf("Ollama /api/tags HTTP %d", tagsResp.StatusCode)
		return res
	}
	var tagsBody struct {
		Models []struct {
			Name string `json:"name"`
		} `json:"models"`
	}
	if err := json.NewDecoder(io.LimitReader(tagsResp.Body, 2*1024*1024)).Decode(&tagsBody); err != nil {
		res.Error = "invalid /api/tags JSON"
		return res
	}
	res.Reachable = true
	for _, m := range tagsBody.Models {
		if m.Name != "" {
			res.Models = append(res.Models, m.Name)
		}
	}

	psReq, _ := http.NewRequestWithContext(reqCtx, http.MethodGet, base+"/api/ps", nil)
	if psResp, err := c.httpClient.Do(psReq); err == nil {
		defer psResp.Body.Close()
		var psBody struct {
			Models []struct {
				Name string `json:"name"`
			} `json:"models"`
		}
		if json.NewDecoder(io.LimitReader(psResp.Body, 512*1024)).Decode(&psBody) == nil {
			for _, m := range psBody.Models {
				if m.Name != "" {
					res.LoadedVRAM = append(res.LoadedVRAM, m.Name)
				}
			}
		}
	}

	return res
}

// Generate calls Ollama /api/generate with stream=false and returns response + tokens/sec.
func (c *OllamaClient) Generate(ctx context.Context, baseURL string, req GenerateRequest) (GenerateResponse, error) {
	base := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if base == "" {
		return GenerateResponse{}, fmt.Errorf("ollama baseURL empty")
	}
	payload := map[string]any{
		"model":  req.Model,
		"prompt": req.Prompt,
		"stream": false,
		"options": map[string]any{
			"temperature": req.Temperature,
			"num_ctx":     maxInt(req.NumCtx, 4096),
		},
	}
	if req.KeepAlive != "" {
		payload["keep_alive"] = req.KeepAlive
	}
	if req.JSONMode {
		payload["format"] = "json"
	}

	bodyBytes, _ := json.Marshal(payload)
	start := time.Now()
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/api/generate", bytes.NewReader(bodyBytes))
	if err != nil {
		return GenerateResponse{}, err
	}
	httpReq.Header.Set("Content-Type", "application/json")

	resp, err := c.httpClient.Do(httpReq)
	if err != nil {
		return GenerateResponse{}, err
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 8*1024*1024))
	if err != nil {
		return GenerateResponse{}, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return GenerateResponse{}, fmt.Errorf("ollama HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}

	var parsed struct {
		Response     string `json:"response"`
		EvalCount    int64  `json:"eval_count"`
		EvalDuration int64  `json:"eval_duration"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return GenerateResponse{}, fmt.Errorf("invalid ollama response JSON: %w", err)
	}

	outText := strings.TrimSpace(parsed.Response)
	if req.StripThinkTags {
		outText = StripThinkTags(outText)
	}

	tokPerSec := 0.0
	if parsed.EvalCount > 0 && parsed.EvalDuration > 0 {
		tokPerSec = float64(parsed.EvalCount) / (float64(parsed.EvalDuration) / 1e9)
	}
	return GenerateResponse{
		Response:     outText,
		EvalCount:    parsed.EvalCount,
		TokensPerSec: tokPerSec,
		DurationMS:   time.Since(start).Milliseconds(),
	}, nil
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

// unused guard to keep httptest import explicit in tests
var _ = httptest.NewServer
