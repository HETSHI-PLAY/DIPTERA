package pipeline

import "testing"

func TestParseRawAlertsMultiFormatAndHAProxy(t *testing.T) {
	// 1. OpenSearch hits.hits with HAProxy IPv4 and bracketed IPv6 + duplicate _id
	osPayload := `{
		"hits": {
			"hits": [
				{
					"_id": "h1",
					"_source": {
						"timestamp": "2026-12-09T10:00:00+07:00",
						"agent": {"name": "web-prod-01", "ip": "10.10.1.5"},
						"rule": {"id": "31104", "level": 12, "description": "SQL injection attempt"},
						"full_log": "Dec 9 10:00:00 lb haproxy[1234]: 185.220.101.42:51234 [09/Dec/2026:10:00:00.123] https~ backend/srv 0/0/1/2/3 403 512 - - ---- 1/1/0/0/0 0/0 \"GET /api/v2/auth?id=1%20UNION%20SELECT HTTP/1.1\" \"sqlmap/1.8\""
					}
				},
				{
					"_id": "h1",
					"_source": {
						"timestamp": "2026-12-09T10:00:00+07:00",
						"agent": {"name": "web-prod-01"},
						"rule": {"id": "31104", "level": 12, "description": "SQL injection attempt"},
						"full_log": "duplicate"
					}
				},
				{
					"_id": "h2",
					"_source": {
						"timestamp": "2026-12-09T10:00:05+07:00",
						"agent": {"name": "web-prod-01"},
						"rule": {"id": "31104", "level": 12, "description": "SQL injection attempt"},
						"full_log": "Dec 9 10:00:05 lb haproxy[1234]: [2001:db8:85a3::8a2e]:44321 [09/Dec/2026:10:00:05.100] https~ backend/srv 0/0/1/2/3 403 512 - - ---- 1/1/0/0/0 0/0 \"POST /login HTTP/1.1\""
					}
				}
			]
		}
	}`

	res, err := ParseRawAlerts(osPayload)
	if err != nil {
		t.Fatalf("ParseRawAlerts failed: %v", err)
	}
	if res.TotalInput != 3 || res.UniqueCount != 2 || res.DuplicateDropped != 1 {
		t.Fatalf("unexpected dedup counts: total=%d unique=%d dropped=%d", res.TotalInput, res.UniqueCount, res.DuplicateDropped)
	}
	if res.Alerts[0].SrcIP != "185.220.101.42" || res.Alerts[0].SrcPort != "51234" {
		t.Fatalf("unexpected HAProxy IPv4 extraction: %+v", res.Alerts[0])
	}
	if res.Alerts[1].SrcIP != "2001:db8:85a3::8a2e" || res.Alerts[1].SrcPort != "44321" {
		t.Fatalf("unexpected HAProxy IPv6 extraction: %+v", res.Alerts[1])
	}
	if res.Alerts[0].Endpoint != "/api/v2/auth?id=1%20UNION%20SELECT" {
		t.Fatalf("unexpected endpoint: %q", res.Alerts[0].Endpoint)
	}

	// 2. NDJSON Rule 31162 with Dart/3.11 User-Agent
	ndjson := "{\"_id\":\"r1\",\"rule\":{\"id\":\"31162\",\"level\":7,\"description\":\"Web server 500 error code\"},\"agent\":{\"name\":\"app-srv\"},\"data\":{\"srcip\":\"103.145.22.18\"},\"full_log\":\"103.145.22.18 - - [09/Dec/2026] \\\"GET /korti/validasi HTTP/1.1\\\" 500 214 \\\"-\\\" \\\"Dart/3.11 (dart:io)\\\"\"}\n" +
		"{\"_id\":\"r2\",\"rule\":{\"id\":\"23504\",\"level\":10,\"description\":\"CVE-2024-23897 detected\"},\"agent\":{\"name\":\"jenkins-01\"}}"
	res2, err := ParseRawAlerts(ndjson)
	if err != nil {
		t.Fatalf("NDJSON parse failed: %v", err)
	}
	if res2.UniqueCount != 2 {
		t.Fatalf("expected 2 NDJSON alerts, got %d", res2.UniqueCount)
	}
	if res2.Alerts[0].UserAgent != "Dart/3.11 (dart:io)" || res2.Alerts[0].HTTPStatus != 500 {
		t.Fatalf("unexpected Rule 31162 UA/status: ua=%q status=%d", res2.Alerts[0].UserAgent, res2.Alerts[0].HTTPStatus)
	}
	if len(res2.CVEs) != 1 || res2.CVEs[0] != "CVE-2024-23897" {
		t.Fatalf("expected CVE-2024-23897, got %v", res2.CVEs)
	}
}
