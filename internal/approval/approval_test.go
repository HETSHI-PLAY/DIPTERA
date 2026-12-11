package approval

import (
	"strings"
	"testing"
	"time"

	"github.com/HETSHI-PLAY/diptera/internal/iris"
	"github.com/HETSHI-PLAY/diptera/internal/stats"
)

func TestComputeDeadlineWIBBeforeAndAfterCutoff(t *testing.T) {
	wib := stats.WIBLocation()

	morning := time.Date(2026, 12, 9, 10, 15, 0, 0, wib)
	dlMorning := ComputeDeadlineWIB(morning, "18:00")
	wantMorning := time.Date(2026, 12, 9, 18, 0, 0, 0, wib)
	if !dlMorning.Equal(wantMorning) {
		t.Fatalf("morning deadline got %v, want %v", dlMorning, wantMorning)
	}

	evening := time.Date(2026, 12, 9, 18, 5, 0, 0, wib)
	dlEvening := ComputeDeadlineWIB(evening, "18:00")
	wantEvening := time.Date(2026, 12, 10, 18, 0, 0, 0, wib)
	if !dlEvening.Equal(wantEvening) {
		t.Fatalf("evening deadline got %v, want %v", dlEvening, wantEvening)
	}

	exact := time.Date(2026, 12, 9, 18, 0, 0, 0, wib)
	dlExact := ComputeDeadlineWIB(exact, "18:00")
	if !dlExact.Equal(wantEvening) {
		t.Fatalf("exact 18:00 submission should target next day 18:00 WIB, got %v", dlExact)
	}
}

func TestPreDeleteGuardClosedIRISPreserved(t *testing.T) {
	if !ShouldPreserveClosedIRISCase(iris.CaseDetails{StateName: "Closed"}) {
		t.Fatalf("expected Closed IRIS state to be preserved")
	}
	if !ShouldPreserveClosedIRISCase(iris.CaseDetails{StateID: 9, StateName: "Open"}) {
		t.Fatalf("expected StateID=9 to be preserved")
	}
	if !ShouldPreserveClosedIRISCase(iris.CaseDetails{CloseDate: "2026-12-09T12:00:00"}) {
		t.Fatalf("expected non-empty CloseDate to be preserved")
	}
	if ShouldPreserveClosedIRISCase(iris.CaseDetails{StatusID: 1, StateName: "In Progress"}) {
		t.Fatalf("StatusID=1 (False Positive) on an open case must not be treated as closed")
	}
}

func TestRecomputeCaseNamePrefix(t *testing.T) {
	got := RecomputeCaseName("[MEDIUM] [False Positive] Web scan on srv-1", "High", "True Positive")
	want := "[HIGH] Web scan on srv-1"
	if got != want {
		t.Fatalf("RecomputeCaseName = %q, want %q", got, want)
	}
	if id := severityToID("Medium"); id != 1 {
		t.Fatalf("expected n8n Medium IRIS severity ID=1, got %d", id)
	}
	if id := severityToID("Low"); id != 4 {
		t.Fatalf("expected n8n Low IRIS severity ID=4, got %d", id)
	}
	if id := severityToID("High"); id != 5 {
		t.Fatalf("expected n8n High IRIS severity ID=5, got %d", id)
	}
	if id := severityToID("Critical"); id != 6 {
		t.Fatalf("expected n8n Critical IRIS severity ID=6, got %d", id)
	}
}

func TestSyncMarkdownClassification(t *testing.T) {
	sample := "| **Nama Agent** | srv-1 | **Klasifikasi** | False Positive |\n| Klasifikasi Final | **False Positive** |"
	out := syncMarkdownClassification(sample, "True Positive")
	if !strings.Contains(out, "| **Klasifikasi** | True Positive |") {
		t.Fatalf("4-col header classification not updated: %s", out)
	}
	if !strings.Contains(out, "| Klasifikasi Final | **True Positive** |") {
		t.Fatalf("section 8 classification not updated: %s", out)
	}
}

func TestBuildApprovalQueryPartsFilterAndSafeSort(t *testing.T) {
	where, orderSQL, args, nextIdx := buildApprovalQueryParts(ApprovalListFilter{
		Workspace:      "asoc",
		Status:         "pending",
		Tenant:         "sgu",
		Severity:       "High",
		Classification: "True Positive",
		Creator:        "usr_1",
		From:           "2026-12-09T17:00",
		To:             "2026-12-10T17:00",
		Query:          "brute force",
		SortBy:         "severity; DROP TABLE approvals", // SQLi attempt must fall back safely
		SortDir:        "ASC",
	})
	if strings.Contains(orderSQL, "DROP TABLE") {
		t.Fatalf("unsafe sort expression leaked: %s", orderSQL)
	}
	if orderSQL != "created_at ASC" {
		t.Fatalf("expected fallback safe orderSQL=created_at ASC, got %q", orderSQL)
	}
	if !strings.Contains(where, "LIKE '%true%'") || !strings.Contains(where, "created_at >=") || len(args) != 9 || nextIdx != 10 {
		t.Fatalf("unexpected where/args: %s (len=%d, nextIdx=%d)", where, len(args), nextIdx)
	}

	_, sevOrder, _, _ := buildApprovalQueryParts(ApprovalListFilter{SortBy: "severity", SortDir: "desc"})
	if !strings.Contains(sevOrder, "WHEN 'critical' THEN 4") || !strings.Contains(sevOrder, "DESC") {
		t.Fatalf("unexpected severity orderSQL: %s", sevOrder)
	}
}
