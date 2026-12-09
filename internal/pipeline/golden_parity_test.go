package pipeline

import (
	"fmt"
	"strings"
	"testing"

	"github.com/HETSHI-PLAY/diptera/internal/enrich"
)

func TestGoldenParityPartialBatchNDJSONSalvage(t *testing.T) {
	payload := `{"_id":"n1","agent":{"name":"web-1"},"rule":{"id":"31103","level":10,"description":"SQL injection"},"data":{"srcip":"185.220.101.44"}}` + "\n" +
		`THIS_LINE_IS_CORRUPT_NOT_JSON` + "\n" +
		`{"_id":"n2","agent":{"name":"web-2"},"rule":{"id":"31104","level":12,"description":"XSS attack"},"data":{"srcip":"203.0.113.55"}}`

	res, err := ParseRawAlerts(payload)
	if err != nil {
		t.Fatalf("expected partial batch salvage to succeed, got err: %v", err)
	}
	if res.UniqueCount != 2 || len(res.SourceIPs) != 2 {
		t.Fatalf("expected 2 salvaged alerts and 2 IPs, got unique=%d ips=%v", res.UniqueCount, res.SourceIPs)
	}
}

func TestGoldenParityECSHostAndStringAgent(t *testing.T) {
	ecs := `{"_id":"ecs1","host":{"name":"ecs-node-04"},"rule":{"id":"5763","level":10,"description":"sshd: brute force"},"source":{"ip":"198.51.100.12"}}`
	res1, err := ParseRawAlerts(ecs)
	if err != nil {
		t.Fatalf("ParseRawAlerts ECS: %v", err)
	}
	if h := ResolveHost(res1.Primary, "petra"); h != "ecs-node-04" {
		t.Fatalf("expected ecs-node-04, got %q", h)
	}

	strAgent := `{"_id":"str1","agent":"srv-string-09","rule":{"id":"31103","level":10,"description":"Probe"},"data":{"srcip":"198.51.100.13"}}`
	res2, err := ParseRawAlerts(strAgent)
	if err != nil {
		t.Fatalf("ParseRawAlerts string agent: %v", err)
	}
	if h := ResolveHost(res2.Primary, "sgu"); h != "srv-string-09" {
		t.Fatalf("expected srv-string-09, got %q", h)
	}
}

func TestGoldenParity15CVEsWithoutAgentID(t *testing.T) {
	var items []string
	for i := 1; i <= 15; i++ {
		items = append(items, fmt.Sprintf(
			`{"_id":"cve_%d","host":{"name":"vuln-host"},"rule":{"id":"23505","level":10,"description":"Vulnerability detected"},"vulnerability":{"cve":"CVE-2024-%04d"}}`,
			i, 1000+i,
		))
	}
	payload := "[" + strings.Join(items, ",") + "]"
	res, err := ParseRawAlerts(payload)
	if err != nil {
		t.Fatalf("ParseRawAlerts 15 CVEs failed: %v", err)
	}
	if len(res.CVEs) != 15 {
		t.Fatalf("expected all 15 unique CVEs preserved, got %d (%v)", len(res.CVEs), res.CVEs)
	}
	ctx := ClassifyBatch("praditauniversity", res, 0)
	if ctx.AlertType != "cve" || ctx.Classification != "True Positive" {
		t.Fatalf("expected cve True Positive, got %+v", ctx)
	}
}

func TestGoldenParityHAProxyPreviousOutputIsolationAndIPv6(t *testing.T) {
	payload := `{
		"hits": {"hits": [{
			"_id": "hap_iso_1",
			"_source": {
				"timestamp": "2026-12-09T11:00:00+07:00",
				"agent": {"name": "lb-edge-01"},
				"rule": {"id": "31103", "level": 12, "description": "SQL injection attempt"},
				"full_log": "Dec 9 11:00:00 lb haproxy[99]: [2001:db8:85a3::8a2e]:44321 [09/Dec/2026:11:00:00.100] https~ backend/srv 0/0/1/2/3 403 512 - - ---- 1/1/0/0/0 0/0 \"GET /login?id=1%20UNION%20SELECT HTTP/1.1\" \"sqlmap/1.8\"\nPrevious output:\nDec 9 10:59:00 lb haproxy[98]: 1.2.3.4:1111 [09/Dec/2026:10:59:00.000] https~ backend/srv 0/0/1/2/3 500 100 - - ---- 1/1/0/0/0 0/0 \"GET /health HTTP/1.1\""
			}
		}]}
	}`

	res, err := ParseRawAlerts(payload)
	if err != nil {
		t.Fatalf("ParseRawAlerts HAProxy isolation: %v", err)
	}
	if res.Primary.SrcIP != "2001:db8:85a3::8a2e" || res.Primary.HTTPStatus != 403 {
		t.Fatalf("previous output poisoned current HAProxy event: %+v", res.Primary)
	}

	ioc := BuildIOCTable(res.SourceIPs, map[string]enrich.IPIntel{
		"2001:db8:85a3::8a2e": {IP: "2001:db8:85a3::8a2e", Country: "DE", ASN: "AS205100", Score: 90, ReputationSource: "abuseipdb"},
	})
	if !strings.Contains(ioc, "2001:db8:85a3::8a2e") || strings.Contains(ioc, "[:]") {
		t.Fatalf("expected raw IPv6 in IoC table without [:], got:\n%s", ioc)
	}

	ctx := ClassifyBatch("petra", res, 90)
	dirty := "| Klasifikasi | **True Positive** |\n\nIndikasi koneksi dari 2001[:]db8[:]85a3::8a2e hxxps://evil.example"
	cleaned, _ := CleanAndValidateMarkdown(dirty, ctx, "")
	for _, bad := range []string{"[:]", "[.]", "hxxps://", "hxxp://"} {
		if strings.Contains(cleaned, bad) {
			t.Fatalf("negative test failed: found %q in:\n%s", bad, cleaned)
		}
	}
	if !strings.Contains(cleaned, "2001:db8:85a3::8a2e") || !strings.Contains(cleaned, EndOfDocumentMarker) {
		t.Fatalf("missing raw IPv6 or end marker:\n%s", cleaned)
	}
}

func TestGoldenParitySixTenantsCustomerIDsAndHeaders(t *testing.T) {
	expected := map[string]int{
		"praditauniversity": 2,
		"ikmicirebon":       3,
		"petra":             4,
		"sgu":               5,
		"wicida":            6,
		"instikibali":       7,
	}
	for tenant, wantID := range expected {
		if got := ResolveCustomerID(tenant); got != wantID {
			t.Fatalf("ResolveCustomerID(%q) = %d, want %d", tenant, got, wantID)
		}
	}

	asocHdr := RenderTemplate("# Laporan Insiden ASOC — {{ticket_number}} (IRIS #{{iris_case_id}})", map[string]string{
		"ticket_number": "PETRA-0010", "iris_case_id": "9001",
	})
	socHdr := RenderTemplate("# Laporan Insiden SOC — {{ticket_number}} (#{{case_id}})", map[string]string{
		"ticket_number": "SOC-0010", "case_id": "#1042",
	})
	if !strings.Contains(asocHdr, "ASOC") || !strings.Contains(socHdr, "SOC —") {
		t.Fatalf("unexpected headers: asoc=%q soc=%q", asocHdr, socHdr)
	}
}

func TestGoldenParitySSHBruteForceAndMultiVectorCorrelation(t *testing.T) {
	sshPayload := `[
		{"_id":"ssh1","agent":{"name":"bastion-01"},"rule":{"id":"5763","level":12,"description":"sshd: brute force trying to get access to the system","groups":["sshd","authentication_failed"]},"data":{"srcip":"185.220.101.44"},"full_log":"Failed password for invalid user admin from 185.220.101.44 port 55211 ssh2"},
		{"_id":"web1","agent":{"name":"web-02"},"rule":{"id":"31103","level":10,"description":"Web scan 404"},"data":{"srcip":"185.220.101.44"},"full_log":"185.220.101.44 GET /wp-login.php 404"}
	]`
	batch, err := ParseRawAlerts(sshPayload)
	if err != nil {
		t.Fatalf("ParseRawAlerts multi-vector: %v", err)
	}
	if len(batch.AffectedAgents) != 2 {
		t.Fatalf("expected 2 affected agents, got %v", batch.AffectedAgents)
	}
	ctx := ClassifyBatch("sgu", batch, 0)
	if ctx.Classification != "True Positive" || !strings.Contains(ctx.DominantVector, "SSH Brute Force") {
		t.Fatalf("expected SSH Brute Force True Positive without web fallback, got %+v", ctx)
	}
}
