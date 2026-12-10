package api

import (
	"compress/gzip"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/HETSHI-PLAY/diptera/internal/auth"
	"github.com/HETSHI-PLAY/diptera/internal/config"
)

func TestHealthzAndSecurityHeaders(t *testing.T) {
	cfg := config.Load()
	cfg.StaticDir = ""
	router := NewRouter(Dependencies{Config: cfg, Auth: auth.NewStore(nil, 168)})

	req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if rec.Header().Get("X-Frame-Options") != "SAMEORIGIN" {
		t.Fatalf("missing X-Frame-Options SAMEORIGIN")
	}
	if rec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("missing X-Content-Type-Options nosniff")
	}
	if !strings.Contains(rec.Header().Get("Content-Security-Policy"), "default-src 'self'") {
		t.Fatalf("missing strict CSP header")
	}

	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("invalid json response: %v", err)
	}
	if body["ok"] != true || body["service"] != "diptera-v3" {
		t.Fatalf("unexpected healthz body: %v", body)
	}
}

func TestProtectedEndpointsRequireAuth(t *testing.T) {
	cfg := config.Load()
	cfg.StaticDir = ""
	cfg.AuthEnabled = true
	router := NewRouter(Dependencies{Config: cfg, Auth: auth.NewStore(nil, 168)})

	for _, path := range []string{"/api/auth/me", "/api/queue", "/api/users"} {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("expected 401 on unauthenticated %s, got %d", path, rec.Code)
		}
	}
}

func TestGzipAndSPAFallback(t *testing.T) {
	tmpDir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(tmpDir, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(tmpDir, "index.html"), []byte("<!doctype html><html><body>Diptera v3</body></html>"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(tmpDir, "assets", "app.js"), []byte("console.log('ok');"), 0o644); err != nil {
		t.Fatal(err)
	}

	cfg := config.Load()
	cfg.StaticDir = tmpDir
	router := NewRouter(Dependencies{Config: cfg, Auth: auth.NewStore(nil, 168)})

	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if rec.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected gzip Content-Encoding, got %q", rec.Header().Get("Content-Encoding"))
	}
	gr, err := gzip.NewReader(rec.Body)
	if err != nil {
		t.Fatalf("gzip reader failed: %v", err)
	}
	defer gr.Close()
	unzipped, err := io.ReadAll(gr)
	if err != nil {
		t.Fatalf("read gzip body failed: %v", err)
	}
	if !strings.Contains(string(unzipped), "Diptera v3") {
		t.Fatalf("unexpected HTML payload: %s", string(unzipped))
	}

	assetReq := httptest.NewRequest(http.MethodGet, "/assets/app.js", nil)
	assetRec := httptest.NewRecorder()
	router.ServeHTTP(assetRec, assetReq)
	if !strings.Contains(assetRec.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("expected immutable cache control on assets, got %q", assetRec.Header().Get("Cache-Control"))
	}
}

func TestMergeWazuhConfigVerifyTLSOverride(t *testing.T) {
	deps := Dependencies{
		Config: config.Config{
			WazuhIndexerURL:   "https://10.20.100.100:9200",
			WazuhUsername:     "llm_reader_asoc",
			WazuhPassword:     "env-secret",
			WazuhIndexPattern: "wazuh-alerts-4.x-*",
			WazuhVerifyTLS:    true,
		},
	}

	falseVal := false
	merged := mergeWazuhConfig(t.Context(), deps, wazuhConfigOverride{
		VerifyTLS:     &falseVal,
		ClearPassword: true,
	})
	if merged.VerifyTLS {
		t.Fatalf("expected VerifyTLS=false override to take precedence over persisted/env true")
	}
	if merged.Password != "" {
		t.Fatalf("expected ClearPassword=true to clear password when no replacement passed")
	}

	kept := mergeWazuhConfig(t.Context(), deps, wazuhConfigOverride{})
	if !kept.VerifyTLS {
		t.Fatalf("expected nil VerifyTLS override to keep baseline VerifyTLS=true")
	}
	if kept.Password != "env-secret" {
		t.Fatalf("expected baseline password retained when ClearPassword=false")
	}
}
