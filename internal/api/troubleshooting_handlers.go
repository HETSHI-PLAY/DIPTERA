package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/HETSHI-PLAY/diptera/internal/audit"
	"github.com/HETSHI-PLAY/diptera/internal/auth"
	"github.com/HETSHI-PLAY/diptera/internal/delivery"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

func handleRunDetail(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		runID := chi.URLParam(r, "id")

		var detail struct {
			ID             string         `json:"id"`
			Workspace      string         `json:"workspace"`
			Mode           string         `json:"mode"`
			Tenant         string         `json:"tenant"`
			TicketNumber   string         `json:"ticketNumber"`
			IRISCaseID     string         `json:"irisCaseId"`
			CaseName       string         `json:"caseName,omitempty"`
			Classification string         `json:"classification,omitempty"`
			Severity       string         `json:"severity,omitempty"`
			GPUHostID      string         `json:"gpuHostId"`
			Status         string         `json:"status"`
			CurrentStep    string         `json:"currentStep"`
			IsDryRun       bool           `json:"isDryRun"`
			ErrorSummary   string         `json:"errorSummary,omitempty"`
			ReportMarkdown string         `json:"reportMarkdown,omitempty"`
			CreatedByName  string         `json:"createdByName,omitempty"`
			CreatedAt      time.Time      `json:"createdAt"`
			UpdatedAt      time.Time      `json:"updatedAt"`
			ParsedContext  map[string]any `json:"parsedContext,omitempty"`
		}
		var ctxRaw []byte
		err := deps.Pool.QueryRow(r.Context(), `
			SELECT id, workspace, mode, COALESCE(tenant,''), COALESCE(ticket_number,''), COALESCE(iris_case_id,''),
			       COALESCE(case_name,''), COALESCE(classification,''), COALESCE(severity,''), COALESCE(gpu_host_id,''),
			       status, COALESCE(current_step,''), is_dry_run, COALESCE(error_summary,''),
			       COALESCE(report_markdown,''), COALESCE(created_by_name,''), parsed_context_json, created_at, updated_at
			FROM pipeline_runs WHERE id = $1`, runID).Scan(
			&detail.ID, &detail.Workspace, &detail.Mode, &detail.Tenant, &detail.TicketNumber, &detail.IRISCaseID,
			&detail.CaseName, &detail.Classification, &detail.Severity, &detail.GPUHostID,
			&detail.Status, &detail.CurrentStep, &detail.IsDryRun, &detail.ErrorSummary,
			&detail.ReportMarkdown, &detail.CreatedByName, &ctxRaw, &detail.CreatedAt, &detail.UpdatedAt,
		)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				writeError(w, &auth.APIError{Status: http.StatusNotFound, Message: "Pipeline run tidak ditemukan"})
				return
			}
			writeError(w, err)
			return
		}
		if len(ctxRaw) > 0 {
			_ = json.Unmarshal(ctxRaw, &detail.ParsedContext)
		}

		// Step logs
		type stepLog struct {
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
		steps := []stepLog{}
		rows, sErr := deps.Pool.Query(r.Context(), `
			SELECT id, step_key, attempt, status, duration_ms, COALESCE(gpu_used,''),
			       COALESCE(model_used,''), tokens_per_sec, input_redacted_json,
			       COALESCE(prompt_sent,''), COALESCE(raw_output,''), COALESCE(error_message,''), created_at
			FROM pipeline_step_logs WHERE run_id = $1 ORDER BY id ASC`, runID)
		if sErr == nil {
			for rows.Next() {
				var s stepLog
				var inRaw []byte
				if rows.Scan(&s.ID, &s.StepKey, &s.Attempt, &s.Status, &s.DurationMS, &s.GPUUsed, &s.ModelUsed, &s.TokensPerSec, &inRaw, &s.PromptSent, &s.RawOutput, &s.ErrorMessage, &s.CreatedAt) == nil {
					if len(inRaw) > 0 {
						_ = json.Unmarshal(inRaw, &s.Input)
					}
					steps = append(steps, s)
				}
			}
			rows.Close()
		}

		var channels []delivery.ChannelState
		if deps.Delivery != nil {
			channels, _ = deps.Delivery.ListChannelStates(r.Context(), runID)
		}

		var approvalObj any
		if deps.Approvals != nil {
			var aprID string
			if deps.Pool.QueryRow(r.Context(), `SELECT id FROM approvals WHERE job_id = $1 ORDER BY created_at DESC LIMIT 1`, runID).Scan(&aprID) == nil {
				approvalObj, _ = deps.Approvals.Get(r.Context(), aprID)
			}
		}

		writeJSON(w, http.StatusOK, map[string]any{
			"run":              detail,
			"steps":            steps,
			"deliveryChannels": channels,
			"approval":         approvalObj,
		})
	}
}

func handleRunRetryStep(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Worker == nil {
			return
		}
		runID := chi.URLParam(r, "id")
		var body struct {
			StepKey string `json:"stepKey"`
		}
		_ = decodeJSON(w, r, &body, defaultMaxBodyBytes)

		user := auth.UserFromContext(r.Context())
		if strings.HasPrefix(body.StepKey, "delivery_") && deps.Delivery != nil {
			channel := strings.TrimPrefix(body.StepKey, "delivery_")
			res, err := deps.Delivery.RetryChannel(r.Context(), runID, channel)
			if err != nil {
				if errors.Is(err, delivery.ErrAlreadySent) {
					writeError(w, &auth.APIError{Status: http.StatusConflict, Message: err.Error()})
					return
				}
				writeError(w, err)
				return
			}
			if deps.Audit != nil {
				_ = deps.Audit.Record(r.Context(), audit.Entry{
					ActorID: user.ID, ActorName: user.DisplayName,
					Action: "run.step_retried", ResourceType: "pipeline_run", ResourceID: runID,
					After: map[string]any{"stepKey": body.StepKey, "status": res.Status}, IPAddress: clientIP(r),
				})
			}
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "channel": res})
			return
		}

		res, err := deps.Worker.RetryFromFailedStep(r.Context(), runID, body.StepKey)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				writeError(w, &auth.APIError{Status: http.StatusNotFound, Message: "Pipeline run tidak ditemukan"})
				return
			}
			writeError(w, err)
			return
		}
		if deps.Audit != nil {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID: user.ID, ActorName: user.DisplayName,
				Action: "run.step_retried", ResourceType: "pipeline_run", ResourceID: runID,
				After: map[string]any{"retriedStep": res.RetriedStep, "resumedDirectly": res.ResumedDirectly, "status": res.Status},
				IPAddress: clientIP(r),
			})
		}
		if deps.Console != nil {
			deps.Console.Log("info", "pipeline", "Retried pipeline run "+runID, map[string]any{"step": res.RetriedStep, "resumedDirectly": res.ResumedDirectly})
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "result": res})
	}
}

func handleHealthMatrix(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if deps.HealthChecker == nil {
			writeError(w, &auth.APIError{Status: http.StatusServiceUnavailable, Message: "Health checker belum aktif"})
			return
		}
		report := deps.HealthChecker.CheckAll(r.Context())
		if deps.Console != nil {
			deps.Console.Log("info", "health", "Health Matrix probe completed", map[string]any{"overall": report.Overall, "services": len(report.Services)})
		}
		writeJSON(w, http.StatusOK, report)
	}
}

func handleConsoleRecent(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if deps.Console == nil {
			writeJSON(w, http.StatusOK, map[string]any{"items": []any{}})
			return
		}
		q := r.URL.Query()
		limit, _ := strconv.Atoi(q.Get("limit"))
		items := deps.Console.Recent(limit, q.Get("level"), q.Get("component"))
		writeJSON(w, http.StatusOK, map[string]any{"items": items, "count": len(items)})
	}
}

func handleRetentionPrune(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Pruner == nil {
			return
		}
		var body struct {
			Days int `json:"days"`
		}
		_ = decodeJSON(w, r, &body, defaultMaxBodyBytes)
		res, err := deps.Pruner.RunOnce(r.Context(), body.Days)
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "result": res})
	}
}
