package pipeline

import (
	"fmt"
	"strings"
	"testing"

	"github.com/HETSHI-PLAY/diptera/internal/enrich"
)

func TestBuildCompactEvidenceDossier_N8NIPCappingAndSizeBudget(t *testing.T) {
	t.Run("caps malicious IPs and omits non-malicious IPs under 15KB budget", func(t *testing.T) {
		var rawAlerts []string
		ipIntel := map[string]enrich.IPIntel{}
		sourceCounts := map[string]int{}
		sourceIPs := make([]string, 0, 300)

		for i := 0; i < 300; i++ {
			ip := fmt.Sprintf("198.51.%d.%d", i/250+1, i%250+1)
			sourceIPs = append(sourceIPs, ip)
			hits := 1 + (i % 7)
			sourceCounts[ip] = hits

			score := 10
			if i < 200 {
				// 200 malicious IPs (scores 50..100)
				score = 50 + (i % 51)
			}
			ipIntel[ip] = enrich.IPIntel{
				IP:               ip,
				Score:            score,
				Country:          "US",
				ASN:              fmt.Sprintf("AS%d", 10000+i),
				ISP:              fmt.Sprintf("Provider-%d Long Hosting Corporation LLC", i),
				ReputationSource: "abuseipdb",
			}
			if i < 10 {
				rawAlerts = append(rawAlerts, fmt.Sprintf(
					`{"timestamp":"2026-12-14T10:%02d:00+07:00","rule":{"id":"31104","level":10,"description":"Web attack attempt"},"agent":{"id":"001","name":"web-01","ip":"10.10.10.10"},"data":{"srcip":%q,"dstip":"10.10.10.10","url":"/wp-login.php?q=%s","status":"403"},"full_log":"%s"}`,
					i, ip, strings.Repeat("a", 120), strings.Repeat("PAYLOAD_SAMPLE_", 30),
				))
			}
		}

		batch := BatchParseResult{
			TotalInput:     300,
			UniqueCount:    300,
			SourceIPs:      sourceIPs,
			SourceIPCounts: sourceCounts,
			TargetIPs:      []string{"10.10.10.10"},
			AffectedAgents: []string{"web-01"},
			AffectedAgentIPs: map[string]string{
				"web-01": "10.10.10.10",
			},
			RuleIDs:          []string{"31104"},
			RuleDescriptions: []string{"Web attack attempt"},
			RuleGroups:       []string{"web", "attack"},
			MaxRuleLevel:     10,
			LogSources:       []string{"/var/log/nginx/access.log"},
			Endpoints:        []string{"/wp-login.php"},
			HTTPMethods:      []string{"POST"},
			HTTPStatusCounts: map[int]int{403: 300},
		}
		// Add a few realistic sample alerts
		parsedSamples, err := ParseRawAlerts("[" + strings.Join(rawAlerts, ",") + "]")
		if err != nil {
			t.Fatalf("ParseRawAlerts failed: %v", err)
		}
		batch.Alerts = parsedSamples.Alerts

		clsCtx := ClassifyBatch("wicida", batch, 100)
		origin := ClassifySourceAddresses(batch.SourceIPs, batch.TargetIPs)

		dossier, serialized := BuildCompactEvidenceDossier("WICIDA", clsCtx, batch, origin, ipIntel, nil, nil, "")

		if len(serialized) > 15000 {
			t.Fatalf("expected serialized dossier <= 15000 bytes, got %d", len(serialized))
		}

		ipSummary, ok := dossier["ip_intelligence_summary"].(map[string]any)
		if !ok {
			t.Fatalf("missing ip_intelligence_summary")
		}
		if _, hasOldKey := ipSummary["other_ips"]; hasOldKey {
			t.Fatalf("unbounded other_ips key must not be present")
		}
		if _, hasNonMalicious := ipSummary["top_non_malicious_ips"]; hasNonMalicious {
			t.Fatalf("top_non_malicious_ips must be omitted when malicious IPs exist")
		}

		malList, ok := ipSummary["malicious_ips"].([]map[string]any)
		if !ok {
			t.Fatalf("expected malicious_ips slice, got %T", ipSummary["malicious_ips"])
		}
		if len(malList) == 0 || len(malList) > 25 {
			t.Fatalf("expected 1..25 capped malicious_ips, got %d", len(malList))
		}
		// Must be sorted descending by score
		if firstScore, _ := malList[0]["score"].(int); firstScore != 100 {
			t.Fatalf("expected highest score 100 first, got %v", malList[0]["score"])
		}
		expectedAdditional := 200 - len(malList)
		if gotAdd, _ := ipSummary["additional_malicious_ips_in_ioc_table"].(int); gotAdd != expectedAdditional {
			t.Fatalf("expected additional_malicious_ips_in_ioc_table=%d, got %v", expectedAdditional, ipSummary["additional_malicious_ips_in_ioc_table"])
		}
		if gotMalCount, _ := ipSummary["malicious_ip_count_gte_50"].(int); gotMalCount != 200 {
			t.Fatalf("expected malicious_ip_count_gte_50=200, got %v", gotMalCount)
		}
	})

	t.Run("caps top_non_malicious_ips to 6 when no malicious IPs exist", func(t *testing.T) {
		ipIntel := map[string]enrich.IPIntel{}
		sourceCounts := map[string]int{}
		sourceIPs := make([]string, 0, 50)
		for i := 0; i < 50; i++ {
			ip := fmt.Sprintf("203.0.113.%d", i+1)
			sourceIPs = append(sourceIPs, ip)
			sourceCounts[ip] = i + 1
			ipIntel[ip] = enrich.IPIntel{
				IP:               ip,
				Score:            i % 20, // all < 50
				Country:          "ID",
				ASN:              "AS7713",
				ReputationSource: "abuseipdb",
			}
		}

		batch := BatchParseResult{
			TotalInput:     100,
			UniqueCount:    50,
			SourceIPs:      sourceIPs,
			SourceIPCounts: sourceCounts,
			TargetIPs:      []string{"10.10.10.10"},
		}
		clsCtx := ClassifyBatch("wicida", batch, 19)
		origin := ClassifySourceAddresses(batch.SourceIPs, batch.TargetIPs)

		dossier, serialized := BuildCompactEvidenceDossier("WICIDA", clsCtx, batch, origin, ipIntel, nil, nil, "")
		if len(serialized) > 15000 {
			t.Fatalf("expected serialized dossier <= 15000 bytes, got %d", len(serialized))
		}
		ipSummary := dossier["ip_intelligence_summary"].(map[string]any)
		if malList, _ := ipSummary["malicious_ips"].([]map[string]any); len(malList) != 0 {
			t.Fatalf("expected 0 malicious_ips, got %d", len(malList))
		}
		topClean, ok := ipSummary["top_non_malicious_ips"].([]map[string]any)
		if !ok {
			t.Fatalf("expected top_non_malicious_ips when no malicious IPs exist")
		}
		if len(topClean) != 6 {
			t.Fatalf("expected top_non_malicious_ips capped at 6, got %d", len(topClean))
		}
		if totalUnique, _ := ipSummary["total_unique_ips"].(int); totalUnique != 50 {
			t.Fatalf("expected total_unique_ips=50, got %v", totalUnique)
		}
	})
}
