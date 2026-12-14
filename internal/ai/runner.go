package ai

import (
	"context"
	"fmt"
	"strings"
)

// GPUHost defines an Ollama server endpoint and concurrency policy.
type GPUHost struct {
	ID               string
	Name             string
	BaseURL          string
	ConcurrencyLimit int
	AutoFailover     bool
	FallbackGPUID    string
}

// StageConfig controls one stage of the 3-AI pipeline.
type StageConfig struct {
	Enabled        bool    `json:"enabled"`
	Model          string  `json:"model"`
	Temperature    float64 `json:"temperature"`
	NumCtx         int     `json:"numCtx"`
	NumPredict     int     `json:"numPredict,omitempty"`
	TopP           float64 `json:"topP,omitempty"`
	TopK           int     `json:"topK,omitempty"`
	MinP           float64 `json:"minP,omitempty"`
	RepeatPenalty  float64 `json:"repeatPenalty,omitempty"`
	KeepAlive      string  `json:"keepAlive,omitempty"`
	JSONMode       bool    `json:"jsonMode"`
	StripThinkTags bool    `json:"stripThinkTags"`
	Think          *bool   `json:"think,omitempty"`
}

// StageOutcome records execution telemetry for one AI stage.
type StageOutcome struct {
	StepKey      string  `json:"stepKey"`
	Status       string  `json:"status"` // ok | skipped | sandbox_simulated | failed
	GPUUsed      string  `json:"gpuUsed"`
	ModelUsed    string  `json:"modelUsed"`
	DurationMS   int64   `json:"durationMs"`
	TokensPerSec float64 `json:"tokensPerSec"`
	PromptSent   string  `json:"promptSent"`
	Output       string  `json:"output"`
	Error        string  `json:"error,omitempty"`
}

// Pipeline3StageInput holds rendered prompts and runtime flags for the 3-stage AI runner.
type Pipeline3StageInput struct {
	PrimaryGPU          GPUHost
	FallbackGPU         *GPUHost
	AlertType           string // attack | system | cve
	SandboxMode         bool
	ForceLiveAI         bool
	Stage1              StageConfig
	Stage2              StageConfig
	Stage3              StageConfig
	Stage1System        string
	Stage1Prompt        string
	Stage2System        string
	Stage2Prompt        string
	Stage2Builder       func(threatIntent string) string
	Stage2Format        any
	Stage3System         string
	Stage3Builder        func(draftMarkdown string) string
	Stage3Format         any
	CachedStage1Output   string
	CachedStage2Output   string
	OverrideStage1Prompt string
	OverrideStage2Prompt string
	OverrideStage3Prompt string
	SandboxDraft         string
	SandboxStage2Output string
	SandboxStage3Output string
	OnStage             func(StageOutcome)
}

// Pipeline3StageResult aggregates all 3 stage outcomes and final markdown text.
type Pipeline3StageResult struct {
	Stages        []StageOutcome
	ThreatIntent  string
	Stage2Output  string
	Stage3Output  string
	FinalMarkdown string
}

// Run3Stage executes the 3-stage AI pipeline under the target GPU's concurrency slot.
func Run3Stage(ctx context.Context, sched *GPUScheduler, client *OllamaClient, in Pipeline3StageInput) (Pipeline3StageResult, error) {
	release, err := sched.Acquire(ctx, in.PrimaryGPU.ID, in.PrimaryGPU.ConcurrencyLimit)
	if err != nil {
		return Pipeline3StageResult{}, fmt.Errorf("acquire gpu slot %s: %w", in.PrimaryGPU.ID, err)
	}
	defer release()

	var res Pipeline3StageResult

	// Stage 1: Threat Intent (Attack alerts only, and optional bypass)
	if !in.Stage1.Enabled || in.AlertType != "attack" {
		reason := "Stage 1 bypassed by configuration"
		if in.AlertType != "attack" {
			reason = "Stage 1 bypassed (non-attack alert)"
		}
		st1 := StageOutcome{
			StepKey:   "ai_stage_1",
			Status:    "skipped",
			GPUUsed:   in.PrimaryGPU.ID,
			ModelUsed: in.Stage1.Model,
			Output:    reason,
		}
		res.Stages = append(res.Stages, st1)
		if in.OnStage != nil {
			in.OnStage(st1)
		}
	} else if strings.TrimSpace(in.CachedStage1Output) != "" {
		res.ThreatIntent = in.CachedStage1Output
	} else {
		prompt1 := in.Stage1Prompt
		if strings.TrimSpace(in.OverrideStage1Prompt) != "" {
			prompt1 = in.OverrideStage1Prompt
		}
		st1, err := callStageWithOptionalFailover(ctx, client, in.PrimaryGPU, in.FallbackGPU, "ai_stage_1", in.Stage1, in.Stage1System, prompt1, nil, in.SandboxMode, in.ForceLiveAI, `{"attacker_intent":{"actor_typology_and_tooling":{"profile_archetype":"Automated Web Vulnerability Scanner","probable_toolchain":"Unknown","sophistication":"automated_tool"},"operational_motive":{"primary_objective":"Probing layanan target","intended_impact":"Enumerasi kerentanan","targeting_strategy":"opportunistic"},"attack_methodology":{"technique_summary":"Automated scanning","payload_characteristics":["Probe request"],"behavioral_indicators":["Automated probe"]},"targeted_assets_and_paths":["/"],"tailored_recommendations":["Perketat WAF dan rate-limit pada gateway tenant."],"confidence_assessment":{"level":"medium","basis":"Observed in log telemetry"}}}`)
		res.Stages = append(res.Stages, st1)
		if in.OnStage != nil {
			in.OnStage(st1)
		}
		if err != nil {
			return res, err
		}
		res.ThreatIntent = st1.Output
	}

	// Stage 2: Report Synthesis (skipped only on direct Stage-3 revision when existing draft is provided)
	var draft string
	if !in.Stage2.Enabled && in.SandboxDraft != "" {
		st2 := StageOutcome{
			StepKey:   "ai_stage_2",
			Status:    "skipped",
			GPUUsed:   in.PrimaryGPU.ID,
			ModelUsed: in.Stage2.Model,
			Output:    "Stage 2 bypassed (revising existing draft)",
		}
		res.Stages = append(res.Stages, st2)
		if in.OnStage != nil {
			in.OnStage(st2)
		}
		draft = in.SandboxDraft
	} else if strings.TrimSpace(in.CachedStage2Output) != "" {
		draft = in.CachedStage2Output
		res.Stage2Output = in.CachedStage2Output
	} else {
		var prompt2 string
		if strings.TrimSpace(in.OverrideStage2Prompt) != "" {
			prompt2 = in.OverrideStage2Prompt
		} else if in.Stage2Builder != nil {
			prompt2 = in.Stage2Builder(res.ThreatIntent)
		} else {
			prompt2 = strings.ReplaceAll(in.Stage2Prompt, "{{red_sage_intent}}", nonEmptyOr(res.ThreatIntent, "Tidak ada profil intent tambahan."))
		}
		sbStage2 := nonEmptyOr(in.SandboxStage2Output, in.SandboxDraft)
		var fmt2 any
		if in.Stage2.JSONMode {
			fmt2 = in.Stage2Format
		}
		st2, err := callStageWithOptionalFailover(ctx, client, in.PrimaryGPU, in.FallbackGPU, "ai_stage_2", in.Stage2, in.Stage2System, prompt2, fmt2, in.SandboxMode, in.ForceLiveAI, sbStage2)
		res.Stages = append(res.Stages, st2)
		if in.OnStage != nil {
			in.OnStage(st2)
		}
		if err != nil {
			return res, err
		}
		draft = st2.Output
		res.Stage2Output = st2.Output
	}

	// Stage 3: Editor & Revision (Optional bypass)
	if !in.Stage3.Enabled {
		st3 := StageOutcome{
			StepKey:   "ai_stage_3",
			Status:    "skipped",
			GPUUsed:   in.PrimaryGPU.ID,
			ModelUsed: in.Stage3.Model,
			Output:    "Stage 3 bypassed by configuration",
		}
		res.Stages = append(res.Stages, st3)
		if in.OnStage != nil {
			in.OnStage(st3)
		}
		res.FinalMarkdown = draft
		return res, nil
	}

	var prompt3 string
	if strings.TrimSpace(in.OverrideStage3Prompt) != "" {
		prompt3 = in.OverrideStage3Prompt
	} else if in.Stage3Builder != nil {
		prompt3 = in.Stage3Builder(draft)
	}
	sbStage3 := nonEmptyOr(in.SandboxStage3Output, draft)
	var fmt3 any
	if in.Stage3.JSONMode {
		fmt3 = in.Stage3Format
	}
	st3, err := callStageWithOptionalFailover(ctx, client, in.PrimaryGPU, in.FallbackGPU, "ai_stage_3", in.Stage3, in.Stage3System, prompt3, fmt3, in.SandboxMode, in.ForceLiveAI, sbStage3)
	res.Stages = append(res.Stages, st3)
	if in.OnStage != nil {
		in.OnStage(st3)
	}
	if err != nil {
		return res, err
	}
	res.Stage3Output = st3.Output
	res.FinalMarkdown = st3.Output
	return res, nil
}

func callStageWithOptionalFailover(
	ctx context.Context,
	client *OllamaClient,
	primary GPUHost,
	fallback *GPUHost,
	stepKey string,
	cfg StageConfig,
	systemPrompt string,
	prompt string,
	format any,
	sandboxMode bool,
	forceLiveAI bool,
	sandboxOutput string,
) (StageOutcome, error) {
	if sandboxMode && !forceLiveAI {
		return StageOutcome{
			StepKey:      stepKey,
			Status:       "sandbox_simulated",
			GPUUsed:      primary.ID,
			ModelUsed:    cfg.Model,
			DurationMS:   8,
			TokensPerSec: 0,
			PromptSent:   prompt,
			Output:       sandboxOutput,
		}, nil
	}

	req := GenerateRequest{
		Model:          cfg.Model,
		System:         systemPrompt,
		Prompt:         prompt,
		Format:         format,
		Think:          cfg.Think,
		Temperature:    cfg.Temperature,
		NumCtx:         cfg.NumCtx,
		NumPredict:     cfg.NumPredict,
		TopP:           cfg.TopP,
		TopK:           cfg.TopK,
		MinP:           cfg.MinP,
		RepeatPenalty:  cfg.RepeatPenalty,
		KeepAlive:      cfg.KeepAlive,
		JSONMode:       cfg.JSONMode,
		StripThinkTags: cfg.StripThinkTags,
	}

	resp, err := client.Generate(ctx, primary.BaseURL, req)
	usedGPU := primary.ID
	if err != nil && primary.AutoFailover && fallback != nil && fallback.BaseURL != "" {
		if fbResp, fbErr := client.Generate(ctx, fallback.BaseURL, req); fbErr == nil {
			resp = fbResp
			err = nil
			usedGPU = fallback.ID
		}
	}

	if err != nil {
		if sandboxMode {
			return StageOutcome{
				StepKey:      stepKey,
				Status:       "sandbox_simulated",
				GPUUsed:      usedGPU,
				ModelUsed:    cfg.Model,
				DurationMS:   12,
				TokensPerSec: 0,
				PromptSent:   prompt,
				Output:       sandboxOutput,
			}, nil
		}
		return StageOutcome{
			StepKey:    stepKey,
			Status:     "failed",
			GPUUsed:    usedGPU,
			ModelUsed:  cfg.Model,
			PromptSent: prompt,
			Error:      err.Error(),
		}, err
	}

	return StageOutcome{
		StepKey:      stepKey,
		Status:       "ok",
		GPUUsed:      usedGPU,
		ModelUsed:    cfg.Model,
		DurationMS:   resp.DurationMS,
		TokensPerSec: resp.TokensPerSec,
		PromptSent:   prompt,
		Output:       resp.Response,
	}, nil
}

func nonEmptyOr(s, fallback string) string {
	if strings.TrimSpace(s) == "" {
		return fallback
	}
	return s
}
