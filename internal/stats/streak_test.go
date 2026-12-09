package stats

import "testing"

func TestComputeWeekdayStreakWeekendBridge(t *testing.T) {
	// 2026-12-04 is Friday, 2026-12-07 is Monday, 2026-12-09 is Wednesday.
	dates := []string{"2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08"}
	res := ComputeWeekdayStreak(dates, "2026-12-09", 2)

	if res.CurrentStreak != 4 {
		t.Fatalf("expected CurrentStreak=4 bridging weekend, got %d", res.CurrentStreak)
	}
	if res.BestStreak != 4 {
		t.Fatalf("expected BestStreak=4, got %d", res.BestStreak)
	}
	if res.StreakStatus != "pending_today" {
		t.Fatalf("expected pending_today when today inactive on weekday, got %s", res.StreakStatus)
	}
	if len(res.WeekStrip) != 7 {
		t.Fatalf("expected 7 week strip cells, got %d", len(res.WeekStrip))
	}
}

func TestComputeWeekdayStreakGapAndPersistedBest(t *testing.T) {
	dates := []string{"2026-12-01", "2026-12-02", "2026-12-09"}
	res := ComputeWeekdayStreak(dates, "2026-12-09", 10)

	if res.CurrentStreak != 1 {
		t.Fatalf("expected CurrentStreak=1 after gap, got %d", res.CurrentStreak)
	}
	if res.BestComputed != 2 {
		t.Fatalf("expected BestComputed=2, got %d", res.BestComputed)
	}
	if res.BestStreak != 10 {
		t.Fatalf("expected persistedBest=10 retained, got %d", res.BestStreak)
	}
	if res.StreakStatus != "lit" {
		t.Fatalf("expected lit when today active, got %s", res.StreakStatus)
	}
}
