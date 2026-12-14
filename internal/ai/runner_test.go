package ai

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestRun3StageCheckpointReuseAndPromptOverride(t *testing.T) {
	var mu sync.Mutex
	var recorded []struct {
		Model  string
		Prompt string
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var payload struct {
			Model  string `json:"model"`
			Prompt string `json:"prompt"`
		}
		_ = json.Unmarshal(raw, &payload)
		mu.Lock()
		recorded = append(recorded, struct {
			Model  string
			Prompt string
		}{Model: payload.Model, Prompt: payload.Prompt})
		mu.Unlock()

		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"response":      `{"status":"ok","model":"` + payload.Model + `"}`,
			"eval_count":    10,
			"eval_duration": 1000000000,
		})
	}))
	defer srv.Close()

	sched := NewGPUScheduler()
	client := NewOllamaClient(3 * time.Second)

	t.Run("reuse stage 1 checkpoint and override stage 2 prompt", func(t *testing.T) {
		mu.Lock()
		recorded = nil
		mu.Unlock()

		var stage2BuilderCalled bool
		var seenSteps []string
		res, err := Run3Stage(context.Background(), sched, client, Pipeline3StageInput{
			PrimaryGPU:         GPUHost{ID: "a30", BaseURL: srv.URL, ConcurrencyLimit: 1},
			AlertType:          "attack",
			Stage1:             StageConfig{Enabled: true, Model: "model-s1"},
			Stage2:             StageConfig{Enabled: true, Model: "model-s2"},
			Stage3:             StageConfig{Enabled: true, Model: "model-s3"},
			Stage1Prompt:       "unused-s1-prompt",
			CachedStage1Output: `{"intent":"cached-stage-1"}`,
			Stage2Builder: func(intent string) string {
				stage2BuilderCalled = true
				return "built-s2:" + intent
			},
			OverrideStage2Prompt: "custom-override-s2-prompt",
			Stage3Builder: func(draft string) string {
				return "built-s3:" + draft
			},
			OnStage: func(st StageOutcome) {
				seenSteps = append(seenSteps, st.StepKey)
			},
		})
		if err != nil {
			t.Fatalf("Run3Stage failed: %v", err)
		}
		if stage2BuilderCalled {
			t.Fatalf("expected Stage2Builder not to be called when OverrideStage2Prompt is provided")
		}
		if res.ThreatIntent != `{"intent":"cached-stage-1"}` {
			t.Fatalf("expected cached stage 1 output preserved, got %q", res.ThreatIntent)
		}
		if len(seenSteps) != 2 || seenSteps[0] != "ai_stage_2" || seenSteps[1] != "ai_stage_3" {
			t.Fatalf("expected only ai_stage_2 and ai_stage_3 OnStage calls, got %v", seenSteps)
		}
		mu.Lock()
		defer mu.Unlock()
		if len(recorded) != 2 {
			t.Fatalf("expected 2 Ollama HTTP calls, got %d (%+v)", len(recorded), recorded)
		}
		if recorded[0].Model != "model-s2" || recorded[0].Prompt != "custom-override-s2-prompt" {
			t.Fatalf("expected overridden stage 2 prompt sent to Ollama, got %+v", recorded[0])
		}
		if recorded[1].Model != "model-s3" || !strings.HasPrefix(recorded[1].Prompt, "built-s3:") {
			t.Fatalf("expected stage 3 builder prompt, got %+v", recorded[1])
		}
	})

	t.Run("reuse stage 1 and stage 2 checkpoints to run only stage 3", func(t *testing.T) {
		mu.Lock()
		recorded = nil
		mu.Unlock()

		var seenSteps []string
		res, err := Run3Stage(context.Background(), sched, client, Pipeline3StageInput{
			PrimaryGPU:         GPUHost{ID: "a30", BaseURL: srv.URL, ConcurrencyLimit: 1},
			AlertType:          "attack",
			Stage1:             StageConfig{Enabled: true, Model: "model-s1"},
			Stage2:             StageConfig{Enabled: true, Model: "model-s2"},
			Stage3:             StageConfig{Enabled: true, Model: "model-s3"},
			CachedStage1Output: `{"intent":"cached-s1"}`,
			CachedStage2Output: `{"draft":"cached-s2"}`,
			Stage3Builder: func(draft string) string {
				return "audit:" + draft
			},
			OnStage: func(st StageOutcome) {
				seenSteps = append(seenSteps, st.StepKey)
			},
		})
		if err != nil {
			t.Fatalf("Run3Stage failed: %v", err)
		}
		if res.Stage2Output != `{"draft":"cached-s2"}` {
			t.Fatalf("expected cached stage 2 output preserved, got %q", res.Stage2Output)
		}
		if len(seenSteps) != 1 || seenSteps[0] != "ai_stage_3" {
			t.Fatalf("expected only ai_stage_3 OnStage call, got %v", seenSteps)
		}
		mu.Lock()
		defer mu.Unlock()
		if len(recorded) != 1 || recorded[0].Model != "model-s3" || recorded[0].Prompt != `audit:{"draft":"cached-s2"}` {
			t.Fatalf("expected single stage 3 call with cached stage 2 draft, got %+v", recorded)
		}
	})
}
