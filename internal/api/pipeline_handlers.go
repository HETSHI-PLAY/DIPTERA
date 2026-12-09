package api

import (
	"encoding/json"
	"net/http"
	"time"

	"github.com/HETSHI-PLAY/diptera/internal/ai"
	"github.com/HETSHI-PLAY/diptera/internal/auth"
	"github.com/go-chi/chi/v5"
)

func handleListGPUs(deps Dependencies) http.HandlerFunc {
	type gpuRow struct {
		ID               string          `json:"id"`
		Name             string          `json:"name"`
		BaseURL          string          `json:"baseUrl"`
		ConcurrencyLimit int             `json:"concurrencyLimit"`
		IsActive         bool            `json:"isActive"`
		IsDefault        bool            `json:"isDefault"`
		AutoFailover     bool            `json:"autoFailover"`
		FallbackGPUID    string          `json:"fallbackGpuId,omitempty"`
		QueueStat        ai.GPUQueueStat `json:"queueStat"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		rows, err := deps.Pool.Query(r.Context(), `
			SELECT id, name, base_url, concurrency_limit, is_active, is_default, auto_failover, COALESCE(fallback_gpu_id,'')
			FROM gpu_hosts ORDER BY is_default DESC, id ASC`)
		if err != nil {
			writeError(w, err)
			return
		}
		defer rows.Close()

		var snap map[string]ai.GPUQueueStat
		if deps.GPUSched != nil {
			snap = deps.GPUSched.Snapshot()
		}

		items := []gpuRow{}
		for rows.Next() {
			var g gpuRow
			if err := rows.Scan(&g.ID, &g.Name, &g.BaseURL, &g.ConcurrencyLimit, &g.IsActive, &g.IsDefault, &g.AutoFailover, &g.FallbackGPUID); err != nil {
				writeError(w, err)
				return
			}
			if st, ok := snap[g.ID]; ok {
				g.QueueStat = st
			} else {
				g.QueueStat = ai.GPUQueueStat{GPUID: g.ID, ConcurrencyLimit: g.ConcurrencyLimit}
			}
			items = append(items, g)
		}
		writeJSON(w, http.StatusOK, map[string]any{"items": items})
	}
}

func handleDiscoverGPUModels(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		gpuID := chi.URLParam(r, "id")
		var baseURL string
		if err := deps.Pool.QueryRow(r.Context(), `SELECT base_url FROM gpu_hosts WHERE id = $1`, gpuID).Scan(&baseURL); err != nil {
			writeError(w, &auth.APIError{Status: http.StatusNotFound, Message: "GPU host tidak ditemukan"})
			return
		}
		ollama := deps.Ollama
		if ollama == nil {
			ollama = ai.NewOllamaClient(5 * time.Second)
		}
		res := ollama.DiscoverModels(r.Context(), gpuID, baseURL)
		writeJSON(w, http.StatusOK, res)
	}
}

func handleListPresets(deps Dependencies) http.HandlerFunc {
	type presetRow struct {
		ID          string         `json:"id"`
		Name        string         `json:"name"`
		GPUHostID   string         `json:"gpuHostId"`
		Description string         `json:"description"`
		Stages      map[string]any `json:"stages"`
		IsDefault   bool           `json:"isDefault"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		rows, err := deps.Pool.Query(r.Context(), `
			SELECT id, name, gpu_host_id, COALESCE(description,''), stages_json, is_default
			FROM ai_presets ORDER BY is_default DESC, id ASC`)
		if err != nil {
			writeError(w, err)
			return
		}
		defer rows.Close()

		items := []presetRow{}
		for rows.Next() {
			var p presetRow
			var raw []byte
			if err := rows.Scan(&p.ID, &p.Name, &p.GPUHostID, &p.Description, &raw, &p.IsDefault); err != nil {
				writeError(w, err)
				return
			}
			_ = json.Unmarshal(raw, &p.Stages)
			items = append(items, p)
		}
		writeJSON(w, http.StatusOK, map[string]any{"items": items})
	}
}

func handleRunSteps(deps Dependencies) http.HandlerFunc {
	type stepRow struct {
		ID           int64          `json:"id"`
		StepKey      string         `json:"stepKey"`
		Attempt      int            `json:"attempt"`
		Status       string         `json:"status"`
		DurationMS   int64          `json:"durationMs"`
		GPUUsed      string         `json:"gpuUsed,omitempty"`
		ModelUsed    string         `json:"modelUsed,omitempty"`
		TokensPerSec *float64       `json:"tokensPerSec,omitempty"`
		Input        map[string]any `json:"input,omitempty"`
		PromptSent   string         `json:"promptSent,omitempty"`
		RawOutput    string         `json:"rawOutput,omitempty"`
		ErrorMessage string         `json:"errorMessage,omitempty"`
		CreatedAt    time.Time      `json:"createdAt"`
	}
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		runID := chi.URLParam(r, "id")
		rows, err := deps.Pool.Query(r.Context(), `
			SELECT id, step_key, attempt, status, duration_ms, COALESCE(gpu_used,''),
			       COALESCE(model_used,''), tokens_per_sec, input_redacted_json,
			       COALESCE(prompt_sent,''), COALESCE(raw_output,''), COALESCE(error_message,''), created_at
			FROM pipeline_step_logs
			WHERE run_id = $1
			ORDER BY id ASC`, runID)
		if err != nil {
			writeError(w, err)
			return
		}
		defer rows.Close()

		items := []stepRow{}
		for rows.Next() {
			var s stepRow
			var inRaw []byte
			if err := rows.Scan(
				&s.ID, &s.StepKey, &s.Attempt, &s.Status, &s.DurationMS, &s.GPUUsed,
				&s.ModelUsed, &s.TokensPerSec, &inRaw, &s.PromptSent, &s.RawOutput,
				&s.ErrorMessage, &s.CreatedAt,
			); err != nil {
				writeError(w, err)
				return
			}
			if len(inRaw) > 0 {
				_ = json.Unmarshal(inRaw, &s.Input)
			}
			items = append(items, s)
		}
		writeJSON(w, http.StatusOK, map[string]any{"runId": runID, "items": items})
	}
}
