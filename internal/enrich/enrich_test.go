package enrich

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestEnrichIPsPrivateCDNAndSidecar(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ip := r.URL.Query().Get("ip")
		w.Header().Set("Content-Type", "application/json")
		if ip == "185.220.101.42" {
			_, _ = w.Write([]byte(`{"ip":"185.220.101.42","abuse_score":100,"countryCode":"DE","asn":"AS205100","isp":"Tor Exit","reputation_source":"abuseipdb"}`))
			return
		}
		if ip == "104.16.132.229" {
			_, _ = w.Write([]byte(`{"ip":"104.16.132.229","abuse_score":5,"countryCode":"US","asn":"AS13335","isp":"Cloudflare, Inc."}`))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer srv.Close()

	e := NewEnricher(srv.URL, true)
	res, maxScore := e.EnrichIPs(context.Background(), []string{"192.168.1.50", "185.220.101.42", "104.16.132.229"})

	if !res["192.168.1.50"].IsPrivate || res["192.168.1.50"].ReputationSource != "private" {
		t.Fatalf("expected RFC-1918 private skip: %+v", res["192.168.1.50"])
	}
	if res["185.220.101.42"].Score != 100 || !res["185.220.101.42"].CacheHit {
		t.Fatalf("expected sidecar score 100: %+v", res["185.220.101.42"])
	}
	if res["104.16.132.229"].ReputationSource != "cdn_edge" {
		t.Fatalf("expected Cloudflare marked cdn_edge: %+v", res["104.16.132.229"])
	}
	if maxScore != 100 {
		t.Fatalf("expected maxScore=100, got %d", maxScore)
	}
}
