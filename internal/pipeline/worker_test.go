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
