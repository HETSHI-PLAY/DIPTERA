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

func TestBuildIOCRows_N8NParityOrderingAndMandatoryHashRow(t *testing.T) {
	ips := []string{"192.168.1.50", "203.0.113.10", "34.128.104.90", "2001:db8::5"}
	ipCounts := map[string]int{
		"192.168.1.50":  10,
		"203.0.113.10":  2,
		"34.128.104.90": 1,
		"2001:db8::5":   5,
	}
	intel := map[string]enrich.IPIntel{
		"34.128.104.90": {
			IP:               "34.128.104.90",
			Score:            36,
			Country:          "ID",
			ASN:              "AS396982",
			ISP:              "Google LLC",
			ReputationSource: "abuseipdb",
		},
		"203.0.113.10": {
			IP:               "203.0.113.10",
			Score:            0,
			Country:          "US",
			ASN:              "AS13335",
			ISP:              "Cloudflare",
			ReputationSource: "abuseipdb",
		},
		"2001:db8::5": {
			IP:               "2001:db8::5",
			Score:            92,
			Country:          "DE",
			ASN:              "AS24940",
			ISP:              "Hetzner",
			ReputationSource: "abuseipdb",
		},
	}
	origin := ClassifySourceAddresses(ips, []string{"10.0.0.5"})

	out := BuildIOCRows(ips, ipCounts, intel, nil, nil, origin, "True Positive")
	lines := strings.Split(out, "\n")
	if len(lines) != 5 {
		t.Fatalf("expected 5 IoC rows (4 IPs + 1 mandatory Hash), got %d:\n%s", len(lines), out)
	}
	// Row 0: highest malicious public IP (IPv6 92%)
	if !strings.HasPrefix(lines[0], "| IPv6 | 2001:db8::5 | Germany (AS24940 Hetzner) | 92% [Malicious / High Risk] | Threat Intel AbuseIPDB: Malicious / High Risk |") {
		t.Fatalf("unexpected row 0: %s", lines[0])
	}
	// Row 1: next public score 36% (Indonesia + Google LLC + Suspicious / Moderate Risk)
	if !strings.HasPrefix(lines[1], "| IPv4 | 34.128.104.90 | Indonesia (AS396982 Google LLC) | 36% [Suspicious / Moderate Risk] | Threat Intel AbuseIPDB: Suspicious / Moderate Risk |") {
		t.Fatalf("unexpected row 1: %s", lines[1])
	}
	// Row 2: benign public IP 0%
	if !strings.HasPrefix(lines[2], "| IPv4 | 203.0.113.10 | United States (AS13335 Cloudflare) | 0% [Clean / 0% Abuse Confidence] |") {
		t.Fatalf("unexpected row 2: %s", lines[2])
	}
	// Row 3: internal IP at bottom before Hash
	if !strings.HasPrefix(lines[3], "| IPv4 | 192.168.1.50 | Internal / Private Network | N/A |") {
		t.Fatalf("expected internal IP below public IPs, got row 3: %s", lines[3])
	}
	// Row 4: mandatory Hash empty row
	if lines[4] != "| Hash | Tidak ditemukan indicator terkait | N/A | N/A | N/A |" {
		t.Fatalf("expected mandatory empty Hash row, got: %s", lines[4])
	}
}

func TestBuildSSHPortSeparatorsUseCommaSpace(t *testing.T) {
	batch := BatchParseResult{
		TotalInput:  4,
		UniqueCount: 4,
		DstPorts:    []string{"22", "2222", "2022"},
		SrcUsers:    []string{"root", "admin"},
		TargetIPs:   []string{"10.10.10.10"},
	}
	ctx := CaseContext{
		Host:            "ssh-bastion-01",
		IsSSHBruteForce: true,
		DominantVector:  "SSH Brute Force",
	}
	origin := ClassifySourceAddresses([]string{"185.220.101.1"}, batch.TargetIPs)

	detail := BuildDetailAlertRows(ctx, batch, origin)
	if !strings.Contains(detail, "sshd (TCP Port 22, 2222, 2022)") || strings.Contains(detail, "22/2222") {
		t.Fatalf("expected ', ' port separator in detail rows, got:\n%s", detail)
	}
	ioa := BuildIOARows(ctx, batch, "True Positive")
	if !strings.Contains(ioa, "| Layanan Target | TCP 22, 2222, 2022 (OpenSSH Daemon / sshd) |") || strings.Contains(ioa, "22/2222") {
		t.Fatalf("expected ', ' port separator in IoA rows, got:\n%s", ioa)
	}
}
