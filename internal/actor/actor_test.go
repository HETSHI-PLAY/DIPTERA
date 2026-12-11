package actor

import (
	"context"
	"fmt"
	"strings"
	"testing"
)

func TestParseActorQueryAndNeuropetraURL(t *testing.T) {
	norm, qType, err := ParseActorQuery(" 185.220.101.44 ")
	if err != nil || norm != "185.220.101.44" || qType != "ipv4" {
		t.Fatalf("unexpected ipv4 parse: norm=%q type=%q err=%v", norm, qType, err)
	}

	norm6, qType6, err := ParseActorQuery("2001:0db8:0000:0000::1")
	if err != nil || norm6 != "2001:db8::1" || qType6 != "ipv6" {
		t.Fatalf("unexpected ipv6 parse: norm=%q type=%q err=%v", norm6, qType6, err)
	}

	cidr, qTypeC, err := ParseActorQuery("185.220.101.44/24")
	if err != nil || cidr != "185.220.101.0/24" || qTypeC != "cidr" {
		t.Fatalf("unexpected cidr parse: cidr=%q type=%q err=%v", cidr, qTypeC, err)
	}

	if _, _, err := ParseActorQuery("not-an-ip"); err == nil {
		t.Fatalf("expected error on invalid IP query")
	}

	u := BuildNeuropetraURL("http://10.20.100.117:3000/", "185.220.101.44")
	if u != "http://10.20.100.117:3000/ip/185.220.101.44" {
		t.Fatalf("unexpected Neuropetra URL: %q", u)
	}
}

func TestExtractIPsFromHistoryHandlesLegacyDefangedAndSourceIPs(t *testing.T) {
	data := map[string]any{
		"sourceIps":      []any{"185.220.101.44", "185.220.101.44"},
		"reportMarkdown": "Attacker 185[.]220[.]101[.]44 and 203.0.113.77 probed internal 10.20.100.5",
	}
	ips := ExtractIPsFromHistory(data)
	if len(ips) != 2 || ips[0] != "185.220.101.44" || ips[1] != "203.0.113.77" {
		t.Fatalf("unexpected extracted IPs: %v", ips)
	}

	v2Data := map[string]any{
		"markdown": "Legacy report from 198.51.100.22 targeting portal",
	}
	v2IPs := ExtractIPsFromHistory(v2Data)
	if len(v2IPs) != 1 || v2IPs[0] != "198.51.100.22" {
		t.Fatalf("expected IP extracted from v2 markdown field, got %v", v2IPs)
	}
}

func TestBuildActorAnalyticsSummary(t *testing.T) {
	matches := []IndicatorMatch{
		{Tenant: "SGU", Classification: "True Positive", RuleDescription: "SSH brute force login attempt"},
		{Tenant: "SGU", Classification: "True Positive", RuleDescription: "SSH brute force login attempt"},
		{Tenant: "Petra", Classification: "True Positive", RuleDescription: "Web SQLi probe"},
	}
	an := BuildActorAnalytics(matches, nil, SearchSummary{TotalMatches: 3, UniqueCases: 3})
	if len(an.TargetTenants) != 2 || an.TargetTenants[0].Tenant != "SGU" || an.TargetTenants[0].Count != 2 {
		t.Fatalf("unexpected targetTenants: %+v", an.TargetTenants)
	}
	if len(an.TopRules) == 0 || an.TopRules[0].Name != "SSH brute force login attempt" {
		t.Fatalf("unexpected topRules: %+v", an.TopRules)
	}
	if an.IntentSummary == "" {
		t.Fatalf("expected non-empty intentSummary")
	}
}

func TestParseMultiActorQueriesAndTruncation(t *testing.T) {
	raw := `
		185.220.101.44, 185.220.101.44:443
		Attacker 203[.]0[.]113[.]77 and [2001:db8::1]:8080 -> target 10.20.30.0/24
		"srcip":"198.51.100.22" invalid-token 999.999.999.999 12:34:56
	`
	targets, truncated := ParseMultiActorQueries(raw, nil, MaxBatchActors)
	if truncated != 0 {
		t.Fatalf("expected truncated=0, got %d", truncated)
	}
	want := []string{"185.220.101.44", "203.0.113.77", "2001:db8::1", "10.20.30.0/24", "198.51.100.22"}
	if len(targets) != len(want) {
		t.Fatalf("expected %d unique targets %v, got %+v", len(want), want, targets)
	}
	for i, w := range want {
		if targets[i].Normalized != w {
			t.Fatalf("target[%d]: want %q, got %q", i, w, targets[i].Normalized)
		}
	}

	// Verify >50 cap + truncation count
	var sb strings.Builder
	for i := 1; i <= 55; i++ {
		sb.WriteString(fmt.Sprintf("198.51.100.%d\n", i))
	}
	capped, trunc := ParseMultiActorQueries(sb.String(), nil, MaxBatchActors)
	if len(capped) != 50 || trunc != 5 {
		t.Fatalf("expected len=50 truncated=5, got len=%d truncated=%d", len(capped), trunc)
	}
}

func TestSearchBatchNoDBEnrichment(t *testing.T) {
	res, err := SearchBatch(context.Background(), nil, nil, "http://10.20.100.117:3000", BatchSearchParams{
		Raw: "185.220.101.44, 185.220.101.0/24",
	})
	if err != nil {
		t.Fatalf("unexpected SearchBatch error: %v", err)
	}
	if res.Totals.TotalTargets != 2 || len(res.Items) != 2 {
		t.Fatalf("unexpected batch totals/items: %+v", res)
	}
	if res.Items[0].NeuropetraURL == "" {
		t.Fatalf("expected neuropetraUrl for exact IP item")
	}
	if _, err := SearchBatch(context.Background(), nil, nil, "", BatchSearchParams{Raw: "not-an-ip"}); err == nil {
		t.Fatalf("expected validation error when no valid IP/CIDR exists")
	}
}
