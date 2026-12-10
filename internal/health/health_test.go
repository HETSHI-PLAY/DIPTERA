package health

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/HETSHI-PLAY/diptera/internal/config"
)

func TestHealthMatrixProbesMockServices(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/tags":
			_, _ = w.Write([]byte(`{"models":[{"name":"qwen3.5:9b"}]}`))
		case "/api/ps":
			_, _ = w.Write([]byte(`{"models":[]}`))
		default:
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"status":"up"}`))
		}
	}))
	defer srv.Close()

	// IP-Intel sidecar responds 404 JSON on unknown routes such as /health when alive.
	ipSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"detail":"Not Found"}`))
	}))
	defer ipSrv.Close()

	cfg := config.Config{
		SandboxMode:    true,
		A30OllamaURL:   srv.URL,
		GTXOllamaURL:   srv.URL,
		GotenbergURL:   srv.URL,
		IPIntelURL:     ipSrv.URL,
		NeuropetraURL:  srv.URL,
		IRISBaseURL:    srv.URL,
		SOCIRISBaseURL: srv.URL,
	}

	checker := NewChecker(nil, cfg, nil, nil)
	report := checker.CheckAll(context.Background())

	byKey := map[string]ServiceHealth{}
	for _, s := range report.Services {
		byKey[s.Service] = s
	}

	for _, req := range []string{"gpu_a30", "gpu_gtx", "gotenberg", "ip_intel", "neuropetra"} {
		if byKey[req].Status != "ok" {
			t.Fatalf("expected %s ok, got %+v", req, byKey[req])
		}
	}
	for _, irisKey := range []string{"dfir_iris_asoc", "dfir_iris_soc"} {
		if byKey[irisKey].Status != "sandbox" {
			t.Fatalf("expected %s sandbox, got %+v", irisKey, byKey[irisKey])
		}
	}
}
