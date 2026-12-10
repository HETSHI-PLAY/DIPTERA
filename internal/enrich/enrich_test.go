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

func TestEnrichIPsBatchCachedAndAbuseCheck(t *testing.T) {
	var sawBatchQuery, sawAbusePost, sawCacheWrite bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodGet && r.URL.Path == "/ip-intel" && r.URL.Query().Get("ips") != "" {
			sawBatchQuery = true
			_, _ = w.Write([]byte(`{"cached":{"45.33.32.156":{"ip":"45.33.32.156","abuse_score":75,"country_code":"US","isp":"Linode","reputation_source":"abuseipdb"}}}`))
			return
		}
		if r.Method == http.MethodPost && r.URL.Path == "/ip-intel/abuse-check" {
			sawAbusePost = true
			_, _ = w.Write([]byte(`{"ok":true,"data":{"ipAddress":"91.92.240.10","abuseConfidenceScore":92,"countryCode":"NL","isp":"HostRoyale"}}`))
			return
		}
		if r.Method == http.MethodPost && r.URL.Path == "/ip-intel" {
			sawCacheWrite = true
			_, _ = w.Write([]byte(`{"ok":true}`))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer srv.Close()

	e := NewEnricher(srv.URL, false)
	e.SetAbuseKeyResolver(func(context.Context) string { return "abuse-test-key" })

	res, maxScore := e.EnrichIPs(context.Background(), []string{"45.33.32.156", "91.92.240.10"})
	if !sawBatchQuery || !sawAbusePost || !sawCacheWrite {
		t.Fatalf("expected batch + live abuse-check + cache write, got batch=%v post=%v cache=%v", sawBatchQuery, sawAbusePost, sawCacheWrite)
	}
	if res["45.33.32.156"].Score != 75 || res["45.33.32.156"].Country != "US" {
		t.Fatalf("unexpected cached enrichment: %+v", res["45.33.32.156"])
	}
	if res["91.92.240.10"].Score != 92 || res["91.92.240.10"].Country != "NL" {
		t.Fatalf("unexpected live abuse-check enrichment: %+v", res["91.92.240.10"])
	}
	if maxScore != 92 {
		t.Fatalf("expected maxScore=92, got %d", maxScore)
	}
}

func TestSyncIPTelemetryDryAndLive(t *testing.T) {
	var posted bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path == "/ip-intel" {
			posted = true
			_, _ = w.Write([]byte(`{"ok":true}`))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer srv.Close()

	e := NewEnricher(srv.URL, false)
	// Dry-run must NOT post
	if err := e.SyncIPTelemetry(WithDryRun(context.Background(), true), IPTelemetryPayload{IP: "185.220.101.44"}); err != nil {
		t.Fatal(err)
	}
	if posted {
		t.Fatalf("dry-run should skip SyncIPTelemetry POST")
	}
	// Private IP must NOT post
	if err := e.SyncIPTelemetry(context.Background(), IPTelemetryPayload{IP: "10.20.100.5"}); err != nil {
		t.Fatal(err)
	}
	if posted {
		t.Fatalf("private IP should skip SyncIPTelemetry POST")
	}
	// Live public IP must post
	if err := e.SyncIPTelemetry(context.Background(), IPTelemetryPayload{IP: "185.220.101.44", AttackTypes: []string{"SSH Brute Force"}}); err != nil {
		t.Fatal(err)
	}
	if !posted {
		t.Fatalf("expected live public IP SyncIPTelemetry POST")
	}
}

func TestVirusTotalIPFallbackAndFileHashes(t *testing.T) {
	var sidecarCached bool
	sidecarSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodGet && r.URL.Path == "/ip-intel" && r.URL.Query().Get("ips") != "" {
			_, _ = w.Write([]byte(`{"cached":{}}`))
			return
		}
		if r.Method == http.MethodPost && r.URL.Path == "/ip-intel" {
			sidecarCached = true
			_, _ = w.Write([]byte(`{"ok":true}`))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer sidecarSrv.Close()

	vtSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("x-apikey") != "vt-secret-key" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/ip_addresses/198.51.100.77" {
			_, _ = w.Write([]byte(`{"data":{"attributes":{"country":"RU","asn":49505,"as_owner":"Selectel","last_analysis_stats":{"malicious":4,"suspicious":1,"harmless":60,"undetected":25}}}}`))
			return
		}
		if r.URL.Path == "/files/44d88612fea8a8f36de82e1278abb02f" {
			_, _ = w.Write([]byte(`{"data":{"attributes":{"meaningful_name":"eicar.com","last_analysis_stats":{"malicious":58,"suspicious":0,"harmless":2,"undetected":10}}}}`))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer vtSrv.Close()

	e := NewEnricher(sidecarSrv.URL, false)
	e.SetVirusTotalKeyResolver(func(context.Context) string { return "vt-secret-key" })
	e.SetVirusTotalBaseURL(vtSrv.URL)

	res, maxScore := e.EnrichIPs(context.Background(), []string{"198.51.100.77"})
	gotIP := res["198.51.100.77"]
	if gotIP.ReputationSource != "virustotal" || gotIP.Country != "RU" || gotIP.Score < 60 || !sidecarCached {
		t.Fatalf("expected VT IP fallback + sidecar write-through, got %+v maxScore=%d cached=%v", gotIP, maxScore, sidecarCached)
	}

	hashRes := e.EnrichHashes(context.Background(), []string{"44D88612FEA8A8F36DE82E1278ABB02F", "not-a-hash"})
	if len(hashRes) != 1 {
		t.Fatalf("expected 1 valid hash, got %d", len(hashRes))
	}
	gotHash := hashRes["44d88612fea8a8f36de82e1278abb02f"]
	if gotHash.HashType != "MD5" || gotHash.Source != "virustotal" || gotHash.Malicious != 58 || gotHash.TotalEngines != 70 || gotHash.MeaningfulName != "eicar.com" {
		t.Fatalf("unexpected hash enrichment: %+v", gotHash)
	}

	// Dry-run must return fallback without HTTP call
	dryHashes := e.EnrichHashes(WithDryRun(context.Background(), true), []string{"44d88612fea8a8f36de82e1278abb02f"})
	if dryHashes["44d88612fea8a8f36de82e1278abb02f"].Source != "fallback" {
		t.Fatalf("expected dry-run hash fallback, got %+v", dryHashes["44d88612fea8a8f36de82e1278abb02f"])
	}
}
