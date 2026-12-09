package approval

import (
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
	if !ShouldPreserveClosedIRISCase(iris.CaseDetails{StatusID: 1, StateName: "Open"}) {
		t.Fatalf("expected StatusID=1 to be preserved")
	}
	if ShouldPreserveClosedIRISCase(iris.CaseDetails{StatusID: 0, StateName: "In Progress"}) {
		t.Fatalf("did not expect In Progress open case to be preserved")
	}
}

func TestRecomputeCaseNamePrefix(t *testing.T) {
	got := RecomputeCaseName("[MEDIUM] [False Positive] Web scan on srv-1", "High", "True Positive")
	want := "[HIGH] [True Positive] Web scan on srv-1"
	if got != want {
		t.Fatalf("RecomputeCaseName = %q, want %q", got, want)
	}
}
