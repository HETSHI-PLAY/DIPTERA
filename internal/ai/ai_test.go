package ai

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestStripThinkTagsAndGenerateMetrics(t *testing.T) {
	cleaned := StripThinkTags("<think>internal reasoning</think>\nFinal Answer")
	if cleaned != "Final Answer" {
		t.Fatalf("expected 'Final Answer', got %q", cleaned)
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/tags":
			_, _ = w.Write([]byte(`{"models":[{"name":"red-sage:8b"},{"name":"qwen3.5:9b"}]}`))
		case "/api/ps":
			_, _ = w.Write([]byte(`{"models":[{"name":"qwen3.5:9b"}]}`))
		case "/api/generate":
			_, _ = w.Write([]byte(`{"response":"<think>check</think>Laporan siap.","eval_count":100,"eval_duration":2000000000}`))
		}
	}))
	defer srv.Close()

	client := NewOllamaClient(5 * time.Second)
	disc := client.DiscoverModels(context.Background(), "a30", srv.URL)
	if !disc.Reachable || len(disc.Models) != 2 || len(disc.LoadedVRAM) != 1 {
		t.Fatalf("unexpected discovery: %+v", disc)
	}

	gen, err := client.Generate(context.Background(), srv.URL, GenerateRequest{
		Model:          "qwen3.5:9b",
		Prompt:         "test",
		StripThinkTags: true,
	})
	if err != nil {
		t.Fatalf("Generate failed: %v", err)
	}
	if gen.Response != "Laporan siap." {
		t.Fatalf("expected stripped response, got %q", gen.Response)
	}
	if gen.TokensPerSec != 50.0 {
		t.Fatalf("expected 50.0 tok/s, got %v", gen.TokensPerSec)
	}
}

func TestPerGPUSchedulerIsolation(t *testing.T) {
	sched := NewGPUScheduler()
	var a30Active, a30Max atomic.Int64
	var gtxEnteredEarly atomic.Bool

	rel1, err := sched.Acquire(context.Background(), "a30", 1)
	if err != nil {
		t.Fatal(err)
	}
	a30Active.Add(1)
	a30Max.Store(1)

	var wg sync.WaitGroup
	wg.Add(2)

	// Second A30 job must wait until rel1() is called
	go func() {
		defer wg.Done()
		rel2, err := sched.Acquire(context.Background(), "a30", 1)
		if err != nil {
			t.Error(err)
			return
		}
		cur := a30Active.Add(1)
		if cur > a30Max.Load() {
			a30Max.Store(cur)
		}
		a30Active.Add(-1)
		rel2()
	}()

	// GTX job must acquire immediately without waiting for A30!
	go func() {
		defer wg.Done()
		relGtx, err := sched.Acquire(context.Background(), "gtx", 1)
		if err != nil {
			t.Error(err)
			return
		}
		gtxEnteredEarly.Store(true)
		relGtx()
	}()

	time.Sleep(40 * time.Millisecond)
	if !gtxEnteredEarly.Load() {
		t.Fatalf("GTX job was blocked by A30 queue!")
	}
	a30Active.Add(-1)
	rel1()
	wg.Wait()

	if a30Max.Load() != 1 {
		t.Fatalf("expected A30 max concurrency = 1, observed %d", a30Max.Load())
	}
}

func TestRun3StageSandboxDryRunAndOnStageCallback(t *testing.T) {
	var httpCalled atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		httpCalled.Store(true)
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer srv.Close()

	sched := NewGPUScheduler()
	client := NewOllamaClient(2 * time.Second)
	var seen []string

	res, err := Run3Stage(context.Background(), sched, client, Pipeline3StageInput{
		PrimaryGPU:   GPUHost{ID: "a30", BaseURL: srv.URL, ConcurrencyLimit: 1},
		AlertType:    "attack",
		SandboxMode:  true,
		ForceLiveAI:  false,
		Stage1:       StageConfig{Enabled: true, Model: "hf.co/mradermacher/RedSage-Qwen3-8B-DPO-GGUF:Q4_K_M"},
		Stage2:       StageConfig{Enabled: true, Model: "hf.co/fdtn-ai/Foundation-Sec-8B-Reasoning-Q4_K_M-GGUF:latest"},
		Stage3:       StageConfig{Enabled: true, Model: "qwen3.5:9b"},
		Stage1Prompt: "p1",
		Stage2Prompt: "p2 {{red_sage_intent}}",
		Stage3Builder: func(draft string) string {
			return "p3 " + draft
		},
		SandboxDraft: "# Draft",
		OnStage: func(st StageOutcome) {
			seen = append(seen, st.StepKey+":"+st.Status)
		},
	})
	if err != nil {
		t.Fatalf("Run3Stage sandbox failed: %v", err)
	}
	if httpCalled.Load() {
		t.Fatalf("SandboxMode without ForceLiveAI must not hit live Ollama HTTP server")
	}
	if len(seen) != 3 || seen[0] != "ai_stage_1:sandbox_simulated" || seen[1] != "ai_stage_2:sandbox_simulated" || seen[2] != "ai_stage_3:sandbox_simulated" {
		t.Fatalf("unexpected OnStage callbacks: %v", seen)
	}
	if res.FinalMarkdown != "# Draft" {
		t.Fatalf("expected '# Draft', got %q", res.FinalMarkdown)
	}
}

func TestOllamaStructuredSchemaThinkAndParseJSONSafe(t *testing.T) {
	var captured map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &captured)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"response":      "<reasoning>internal</reasoning>\n```json\n{\"verdict\":{\"classification\":\"True Positive\"}}\n```",
			"thinking":      "deep check",
			"eval_count":    20,
			"eval_duration": 1000000000,
		})
	}))
	defer srv.Close()

	thinkFlag := true
	schema := map[string]any{"type": "object", "required": []string{"verdict"}}
	client := NewOllamaClient(3 * time.Second)
	res, err := client.Generate(context.Background(), srv.URL, GenerateRequest{
		Model:          "gemma4",
		System:         "Senior SOC Auditor",
		Prompt:         "audit",
		Format:         schema,
		Think:          &thinkFlag,
		NumCtx:         16384,
		NumPredict:     4096,
		TopP:           0.9,
		KeepAlive:      "0",
		StripThinkTags: true,
	})
	if err != nil {
		t.Fatalf("Generate failed: %v", err)
	}
	if captured["system"] != "Senior SOC Auditor" || captured["think"] != true || captured["keep_alive"] != "0" {
		t.Fatalf("expected system/think/keep_alive in Ollama payload, got %+v", captured)
	}
	if _, ok := captured["format"].(map[string]any); !ok {
		t.Fatalf("expected object format schema in Ollama payload, got %T", captured["format"])
	}
	opts, _ := captured["options"].(map[string]any)
	if opts["num_predict"] != float64(4096) || opts["top_p"] != 0.9 {
		t.Fatalf("expected num_predict=4096 and top_p=0.9, got %+v", opts)
	}
	if res.Thinking != "deep check" {
		t.Fatalf("expected Thinking='deep check', got %q", res.Thinking)
	}
	obj, ok := ParseJSONSafe(res.Response)
	if !ok {
		t.Fatalf("ParseJSONSafe failed on fenced JSON: %q", res.Response)
	}
	if _, hasVerdict := obj["verdict"]; !hasVerdict {
		t.Fatalf("expected verdict key in parsed JSON, got %+v", obj)
	}
}
