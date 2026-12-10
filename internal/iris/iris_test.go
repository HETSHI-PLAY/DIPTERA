package iris

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestIRISClientLiveAndSandbox(t *testing.T) {
	// 1. Sandbox mode never touches network
	sbx := NewClient("", "", true)
	id1, err := sbx.CreateCase(context.Background(), CreateCaseInput{CaseName: "Test"})
	if err != nil || !strings.HasPrefix(id1, "90000") {
		t.Fatalf("expected sandbox case ID 900001+, got %q err=%v", id1, err)
	}
	if err := sbx.UpdateCaseSummary(context.Background(), id1, "## Report"); err != nil {
		t.Fatalf("sandbox UpdateCaseSummary failed: %v", err)
	}

	// 2. Live HTTP contract check
	var sawAuth, sawCreate, sawSummary bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") == "Bearer test-iris-key" {
			sawAuth = true
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/manage/cases/add":
			sawCreate = true
			_, _ = w.Write([]byte(`{"data":{"case_id":1499}}`))
		case "/case/summary/update":
			sawSummary = true
			_, _ = w.Write([]byte(`{"status":"success"}`))
		}
	}))
	defer srv.Close()

	live := NewClient(srv.URL, "test-iris-key", false)
	cid, err := live.CreateCase(context.Background(), CreateCaseInput{CaseSocID: "PETRA-1", CustomerID: 4, CaseName: "SQLi", SeverityID: 4})
	if err != nil || cid != "1499" {
		t.Fatalf("expected 1499, got %q err=%v", cid, err)
	}
	if err := live.UpdateCaseSummary(context.Background(), cid, "summary"); err != nil {
		t.Fatalf("UpdateCaseSummary failed: %v", err)
	}
	if !sawAuth || !sawCreate || !sawSummary {
		t.Fatalf("expected Bearer auth + create + summary calls, got auth=%v create=%v sum=%v", sawAuth, sawCreate, sawSummary)
	}

	// 3. Per-context WithDryRun skips network even on live client & missing API key fails cleanly
	dryCtx := WithDryRun(context.Background(), true)
	noKeyLive := NewClient(srv.URL, "", false)
	simID, err := noKeyLive.CreateCase(dryCtx, CreateCaseInput{CaseName: "Dry"})
	if err != nil || !strings.HasPrefix(simID, "90000") {
		t.Fatalf("expected dry context to simulate case, got %q err=%v", simID, err)
	}
	if _, err := noKeyLive.CreateCase(context.Background(), CreateCaseInput{CaseName: "LiveWithoutKey"}); err == nil {
		t.Fatalf("expected error when calling live IRIS without API key")
	}
}

func TestIRISClientWorkspaceRouting(t *testing.T) {
	var asocHits, socHits int
	asocSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer key-asoc" {
			t.Errorf("asoc expected key-asoc, got %q", r.Header.Get("Authorization"))
		}
		asocHits++
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":{"case_id":101}}`))
	}))
	defer asocSrv.Close()

	socSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer key-soc" {
			t.Errorf("soc expected key-soc, got %q", r.Header.Get("Authorization"))
		}
		socHits++
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":{"case_id":202}}`))
	}))
	defer socSrv.Close()

	c := NewClient(asocSrv.URL, "", false)
	c.SetBaseURLResolver(func(_ context.Context, ws string) string {
		if ws == "soc" {
			return socSrv.URL
		}
		return asocSrv.URL
	})
	c.SetAPIKeyResolver(func(ctx context.Context) string {
		if WorkspaceFromContext(ctx) == "soc" {
			return "key-soc"
		}
		return "key-asoc"
	})

	idA, err := c.CreateCase(WithWorkspace(context.Background(), "asoc"), CreateCaseInput{CaseName: "ASOC Case"})
	if err != nil || idA != "101" {
		t.Fatalf("expected ASOC case ID 101, got %q err=%v", idA, err)
	}
	idS, err := c.CreateCase(WithWorkspace(context.Background(), "soc"), CreateCaseInput{CaseName: "SOC Case"})
	if err != nil || idS != "202" {
		t.Fatalf("expected SOC case ID 202, got %q err=%v", idS, err)
	}
	if asocHits != 1 || socHits != 1 {
		t.Fatalf("expected 1 ASOC hit and 1 SOC hit, got asoc=%d soc=%d", asocHits, socHits)
	}
}
