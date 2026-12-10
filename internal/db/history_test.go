package db

import (
	"strings"
	"testing"
	"time"
)

func TestNormalizeHistoryDataDualKey(t *testing.T) {
	v2 := NormalizeHistoryData(map[string]any{
		"markdown":       "## Laporan v2\nIP: 185.220.101.44",
		"classification": "True Positive",
	})
	if v2["reportMarkdown"] != "## Laporan v2\nIP: 185.220.101.44" {
		t.Fatalf("expected reportMarkdown mirrored from v2 markdown: %#v", v2)
	}
	if v2["reportClassification"] != "True Positive" {
		t.Fatalf("expected reportClassification mirrored from classification: %#v", v2)
	}

	v3 := NormalizeHistoryData(map[string]any{
		"reportMarkdown":       "## Laporan v3",
		"reportClassification": "False Positive",
	})
	if v3["markdown"] != "## Laporan v3" || v3["classification"] != "False Positive" {
		t.Fatalf("expected v2 mirror keys written cleanly: %#v", v3)
	}
}

func TestExtractReportSnippetAndWIBTime(t *testing.T) {
	md := "# Kasus Web\nSerangan brute-force dari user fuad pada endpoint /login berhasil diblokir firewall."
	snip := ExtractReportSnippet(md, "FuAd")
	if !strings.Contains(strings.ToLower(snip), "fuad") {
		t.Fatalf("expected snippet containing fuad, got %q", snip)
	}
	if ExtractReportSnippet(md, "tidakada") != "" {
		t.Fatalf("expected empty snippet when term missing")
	}

	parsed, ok := ParseFlexibleWIBTime("2026-12-10T09:30")
	if !ok {
		t.Fatalf("expected naive YYYY-MM-DDTHH:MM to parse")
	}
	_, off := parsed.Zone()
	if off != 7*3600 {
		t.Fatalf("expected WIB +07:00 offset, got %d", off)
	}
}

func TestPeriodSinceKey(t *testing.T) {
	now := time.Date(2026, 12, 10, 14, 0, 0, 0, time.FixedZone("WIB", 7*3600))
	if c, sk := PeriodSinceKey("today", now); c != "today" || sk != "2026-12-10" {
		t.Fatalf("today got (%q,%q)", c, sk)
	}
	if c, sk := PeriodSinceKey("7d", now); c != "week" || sk != "2026-12-04" {
		t.Fatalf("week got (%q,%q)", c, sk)
	}
	if c, sk := PeriodSinceKey("month", now); c != "month" || sk != "2026-11-11" {
		t.Fatalf("month got (%q,%q)", c, sk)
	}
	if c, sk := PeriodSinceKey("year", now); c != "year" || sk != "2025-12-11" {
		t.Fatalf("year got (%q,%q)", c, sk)
	}
}
