package pipeline

import (
	"context"
	"testing"

	"github.com/HETSHI-PLAY/diptera/internal/config"
)

func TestWorkerCancelActiveRunAndStageMerge(t *testing.T) {
	w := NewWorker(nil, config.Config{}, nil, nil, nil, nil, nil)
	ctx, cancel := context.WithCancel(context.Background())
	w.activeMu.Lock()
	w.activeRuns["run_test_1"] = cancel
	w.activeMu.Unlock()

	if !w.CancelActiveRun("run_test_1") {
		t.Fatalf("expected active run to cancel")
	}
	if ctx.Err() == nil {
		t.Fatalf("expected context cancelled after CancelActiveRun")
	}
	if w.CancelActiveRun("run_missing") {
		t.Fatalf("missing run should return false")
	}

	merged := mergeStageMaps(
		map[string]any{
			"stage1": map[string]any{"enabled": false, "model": "gtx-base"},
			"stage3": map[string]any{"enabled": true, "model": "qwen3.5:9b"},
		},
		map[string]any{
			"stage3": map[string]any{"model": "gemma4:12b"},
		},
	)
	s1, _, s3 := resolveStageConfigs(merged)
	if s1.Enabled {
		t.Fatalf("expected stage1 disabled from GTX GPU default preset")
	}
	if s3.Model != "gemma4:12b" {
		t.Fatalf("expected stage3 override gemma4:12b, got %q", s3.Model)
	}
	if !isStageEnabled(map[string]bool{"ai1": false}, "ai3") {
		t.Fatalf("missing key in stageEnabled map should default true")
	}
	if isStageEnabled(map[string]bool{"ai1": false}, "ai1") {
		t.Fatalf("expected ai1 disabled")
	}
}

func TestQueueFailsafeHaltAndResume(t *testing.T) {
	w := NewWorker(nil, config.Config{}, nil, nil, nil, nil, nil)
	ctx := context.Background()

	st := w.GetFailsafeState(ctx)
	if !st.HaltOnFailure || st.Halted {
		t.Fatalf("expected default haltOnFailure=true and halted=false, got %+v", st)
	}

	w.haltOnRunFailure(ctx, claimedRun{
		ID:           "run_fail_1",
		TicketNumber: "SGU-0042",
		Tenant:       "sgu",
	}, "ollama timeout")

	halted := w.GetFailsafeState(ctx)
	if !halted.Halted || halted.HaltedByRunID != "run_fail_1" || halted.HaltedTicket != "SGU-0042" || halted.PausedBy != "failsafe" {
		t.Fatalf("expected queue halted with failing run metadata, got %+v", halted)
	}

	// drainQueue must return immediately while halted even without DB pool.
	w.drainQueue(ctx)

	resumed, err := w.ResumeQueue(ctx, "Administrator")
	if err != nil {
		t.Fatalf("ResumeQueue failed: %v", err)
	}
	if resumed.Halted || resumed.HaltedByRunID != "" || resumed.HaltedReason != "" {
		t.Fatalf("expected halted state cleared after resume, got %+v", resumed)
	}

	if _, err := w.SetHaltOnFailure(ctx, false, "Administrator"); err != nil {
		t.Fatalf("SetHaltOnFailure(false) failed: %v", err)
	}
	w.haltOnRunFailure(ctx, claimedRun{ID: "run_fail_2"}, "transient")
	if w.GetFailsafeState(ctx).Halted {
		t.Fatalf("expected no automatic halt when haltOnFailure=false")
	}

	if _, err := w.PauseQueue(ctx, "Analyst", "Maintenance GPU"); err != nil {
		t.Fatalf("PauseQueue failed: %v", err)
	}
	paused := w.GetFailsafeState(ctx)
	if !paused.Halted || paused.PausedBy != "Analyst" || paused.HaltedReason != "Maintenance GPU" {
		t.Fatalf("unexpected manual pause state: %+v", paused)
	}
}
