package wazuh

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestQueryHitsAggregationOnly(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, "/_search") {
			t.Fatalf("unexpected path: %s", r.URL.Path)
		}
		raw, _ := io.ReadAll(r.Body)
		var q map[string]any
		if err := json.Unmarshal(raw, &q); err != nil {
			t.Fatalf("invalid search JSON: %v", err)
		}
		if q["size"] != float64(0) {
			t.Fatalf("expected size=0 (no raw rows), got %v", q["size"])
		}
		if q["track_total_hits"] != true {
			t.Fatalf("expected track_total_hits=true")
		}

		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(r.URL.Path, "petra") {
			_, _ = w.Write([]byte(`{"hits":{"total":{"value":42}}}`))
			return
		}
		_, _ = w.Write([]byte(`{"hits":{"total":{"value":18}}}`))
	}))
	defer srv.Close()

	client := NewClient(Config{
		IndexerURL: srv.URL,
		TenantIndexers: []TenantIndexer{
			{ID: "petra", Name: "Petra", Pattern: "wazuh-alerts-*4.x-petra-*"},
			{ID: "sgu", Name: "SGU", Pattern: "wazuh-alerts-*4.x-sgu-*"},
		},
	})

	resp, err := client.QueryHits(context.Background(), HitsRequest{
		Severities: []string{"high", "critical"},
		From:       "2026-12-09T00:00",
	})
	if err != nil {
		t.Fatalf("QueryHits failed: %v", err)
	}
	if resp.Total != 60 {
		t.Fatalf("expected total 60, got %d", resp.Total)
	}
	if len(resp.Tenants) != 2 || resp.Tenants[0].Count != 42 || resp.Tenants[1].Count != 18 {
		t.Fatalf("unexpected tenant breakdown: %+v", resp.Tenants)
	}
}

func TestQueryHitsAggsGroupAndFormattedSummary(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var q map[string]any
		if err := json.Unmarshal(raw, &q); err != nil {
			t.Fatal(err)
		}
		if q["size"] != float64(0) {
			t.Fatalf("size must remain 0, got %v", q["size"])
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{
			"hits":{"total":{"value":15}},
			"aggregations":{
				"by_severity":{"buckets":[
					{"key":"low","doc_count":2},
					{"key":"medium","doc_count":5},
					{"key":"high","doc_count":6},
					{"key":"critical","doc_count":2}
				]},
				"top_agents":{"buckets":[{"key":"web-01","doc_count":10}]},
				"top_rules":{"buckets":[{"key":"5710","doc_count":9,"desc":{"buckets":[{"key":"SSH Auth Failed"}]}}]}
			}
		}`))
	}))
	defer srv.Close()

	client := NewClient(Config{
		IndexerURL: srv.URL,
		TenantIndexers: []TenantIndexer{
			{ID: "petra", Name: "Petra", Pattern: "wazuh-alerts-*4.x-petra-*"},
			{ID: "sgu", Name: "SGU", Pattern: "wazuh-alerts-*4.x-sgu-*"},
		},
		TenantGroups: []TenantGroup{
			{ID: "grp-1", Name: "Kampus Barat", TenantIDs: []string{"sgu"}},
		},
	})

	resp, err := client.QueryHits(context.Background(), HitsRequest{
		SelectionMode: "group",
		GroupID:       "grp-1",
	})
	if err != nil {
		t.Fatalf("QueryHits group failed: %v", err)
	}
	if resp.Total != 15 || resp.GroupName != "Kampus Barat" || len(resp.Tenants) != 1 {
		t.Fatalf("unexpected group response: %+v", resp)
	}
	if resp.BySeverity.High != 6 || resp.BySeverity.Critical != 2 {
		t.Fatalf("unexpected severity breakdown: %+v", resp.BySeverity)
	}
	if len(resp.TopAgents) != 1 || resp.TopAgents[0].Key != "web-01" {
		t.Fatalf("unexpected topAgents: %+v", resp.TopAgents)
	}
	if len(resp.TopRules) != 1 || resp.TopRules[0].Label != "SSH Auth Failed" {
		t.Fatalf("unexpected topRules: %+v", resp.TopRules)
	}
	if !strings.Contains(resp.FormattedShort, "Crit:2") {
		t.Fatalf("unexpected formattedShort: %q", resp.FormattedShort)
	}
}

func TestTestConnectionCountAndTLS(t *testing.T) {
	var seenPath string
	var seenQuery string
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenPath = r.URL.Path
		seenQuery = r.URL.RawQuery
		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(r.URL.Path, "err-index") {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"error":{"reason":"invalid index expression"}}`))
			return
		}
		_, _ = w.Write([]byte(`{"count":9558941}`))
	}))
	defer srv.Close()

	// Strict VerifyTLS=true must fail against self-signed/node certificate.
	strictClient := NewClient(Config{
		IndexerURL:   srv.URL,
		IndexPattern: "wazuh-alerts-4.x-*",
		VerifyTLS:    true,
	})
	if _, err := strictClient.TestConnection(context.Background()); err == nil {
		t.Fatalf("expected TLS verification failure when VerifyTLS=true")
	}

	// VerifyTLS=false must connect cleanly via /_count?ignore_unavailable=true&allow_no_indices=true.
	insecureClient := NewClient(Config{
		IndexerURL:   srv.URL,
		IndexPattern: "wazuh-alerts-4.x-*",
		VerifyTLS:    false,
	})
	cnt, err := insecureClient.TestConnection(context.Background())
	if err != nil {
		t.Fatalf("expected TestConnection to succeed with VerifyTLS=false: %v", err)
	}
	if cnt != 9558941 {
		t.Fatalf("expected count 9558941, got %d", cnt)
	}
	if seenPath != "/wazuh-alerts-4.x-*/_count" {
		t.Fatalf("expected _count path, got %q", seenPath)
	}
	if !strings.Contains(seenQuery, "ignore_unavailable=true") || !strings.Contains(seenQuery, "allow_no_indices=true") {
		t.Fatalf("expected ignore_unavailable & allow_no_indices query params, got %q", seenQuery)
	}

	errClient := NewClient(Config{
		IndexerURL:   srv.URL,
		IndexPattern: "err-index-*",
		VerifyTLS:    false,
	})
	if _, err := errClient.TestConnection(context.Background()); err == nil || !strings.Contains(err.Error(), "invalid index expression") {
		t.Fatalf("expected OpenSearch error.reason in error, got %v", err)
	}
}
