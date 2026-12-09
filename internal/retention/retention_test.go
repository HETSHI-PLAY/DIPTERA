package retention

import "testing"

func TestNormalizeRetentionDaysBounds(t *testing.T) {
	if got := NormalizeRetentionDays(0); got != 30 {
		t.Fatalf("expected default 30, got %d", got)
	}
	if got := NormalizeRetentionDays(-5); got != 30 {
		t.Fatalf("expected default 30 for negative, got %d", got)
	}
	if got := NormalizeRetentionDays(90); got != 90 {
		t.Fatalf("expected 90, got %d", got)
	}
	if got := NormalizeRetentionDays(99999); got != 3650 {
		t.Fatalf("expected capped 3650, got %d", got)
	}
}
