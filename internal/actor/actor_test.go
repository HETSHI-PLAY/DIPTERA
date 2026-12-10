package actor

import "testing"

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
