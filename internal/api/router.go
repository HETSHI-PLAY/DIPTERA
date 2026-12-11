package api

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/HETSHI-PLAY/diptera/internal/ai"
	"github.com/HETSHI-PLAY/diptera/internal/approval"
	"github.com/HETSHI-PLAY/diptera/internal/audit"
	"github.com/HETSHI-PLAY/diptera/internal/auth"
	"github.com/HETSHI-PLAY/diptera/internal/config"
	"github.com/HETSHI-PLAY/diptera/internal/console"
	"github.com/HETSHI-PLAY/diptera/internal/delivery"
	"github.com/HETSHI-PLAY/diptera/internal/enrich"
	"github.com/HETSHI-PLAY/diptera/internal/health"
	"github.com/HETSHI-PLAY/diptera/internal/iris"
	"github.com/HETSHI-PLAY/diptera/internal/pipeline"
	"github.com/HETSHI-PLAY/diptera/internal/retention"
	"github.com/HETSHI-PLAY/diptera/internal/secrets"
	"github.com/HETSHI-PLAY/diptera/internal/sse"
	"github.com/HETSHI-PLAY/diptera/internal/studio"
	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Dependencies groups runtime components needed by the HTTP router.
type Dependencies struct {
	Config        config.Config
	Runtime       *config.RuntimeState
	Pool          *pgxpool.Pool
	Auth          *auth.Store
	Audit         *audit.Recorder
	SSE           *sse.Hub
	GPUSched      *ai.GPUScheduler
	Ollama        *ai.OllamaClient
	Enricher      *enrich.Enricher
	IRIS          *iris.Client
	Worker        *pipeline.Worker
	Approvals     *approval.Service
	DeadlineSched *approval.DeadlineScheduler
	Delivery      *delivery.Orchestrator
	GoogleOAuth   *delivery.GoogleOAuthManager
	Secrets       *secrets.Store
	Studio        *studio.Service
	Console       *console.RingBuffer
	HealthChecker *health.Checker
	Pruner        *retention.Pruner
}

// IsSandbox returns the current live global sandbox flag cleanly.
func (d Dependencies) IsSandbox() bool {
	if d.Runtime != nil {
		return d.Runtime.IsSandbox()
	}
	return d.Config.SandboxMode
}

// NewRouter constructs the chi HTTP router with security headers, gzip, API routes, and SPA fallback.
func NewRouter(deps Dependencies) http.Handler {
	r := chi.NewRouter()
	r.Use(middleware.Recoverer)
	r.Use(SecurityHeaders)
	r.Use(Gzip)

	// Public endpoints
	r.Get("/healthz", handleHealthz(deps))
	r.Get("/api/v3/meta", handleMeta(deps))
	r.Post("/api/auth/login", handleLogin(deps))
	r.Post("/api/auth/logout", handleLogout(deps))
	r.Get("/api/integrations/google/callback", handleGoogleOAuthCallback(deps))

	// Authenticated routes (Admin + Analyst)
	r.Group(func(pr chi.Router) {
		pr.Use(auth.RequireAuth(deps.Auth, deps.Config.AuthEnabled))

		pr.Get("/api/auth/me", handleAuthMe(deps))
		pr.Get("/api/users/directory", handleUserDirectory(deps))
		pr.Post("/api/auth/password", handleChangePassword(deps))
		pr.Get("/api/auth/avatar", handleGetAvatar(deps))
		pr.Put("/api/auth/avatar", handlePutAvatar(deps))
		pr.Delete("/api/auth/avatar", handleDeleteAvatar(deps))

		if deps.SSE != nil {
			pr.Get("/api/v3/events", deps.SSE.ServeHTTP)
		}

		pr.Get("/api/counters", handleGetCounters(deps))
		pr.Post("/api/counters/reserve", handleReserveCounter(deps))
		pr.Post("/api/counters/sync", handleSyncCounter(deps))

		pr.Get("/api/queue", handleQueueList(deps))
		pr.Post("/api/queue/enqueue", handleQueueEnqueue(deps))
		pr.Post("/api/v3/queue/enqueue", handleQueueEnqueue(deps))
		pr.Post("/api/queue/resume", handleQueueResume(deps))
		pr.Post("/api/queue/pause", handleQueuePause(deps))
		pr.Put("/api/queue/failsafe", handleQueueFailsafeConfig(deps))
		pr.Post("/api/queue/{id}/cancel", handleQueueCancel(deps))
		pr.Post("/api/queue/{id}/retry", handleQueueRetry(deps))
		pr.Post("/api/queue/{id}/dismiss", handleQueueDismiss(deps))
		pr.Post("/api/queue/purge", handleQueuePurge(deps))

		pr.Get("/api/history", handleHistoryList(deps))
		pr.Post("/api/history", handleHistoryUpsert(deps))
		pr.Get("/api/history/{id}", handleHistoryGet(deps))
		pr.Get("/api/history/{id}/log", handleHistoryLog(deps))
		pr.Delete("/api/history/{id}", handleHistoryDelete(deps))

		pr.Get("/api/rejections", handleRejectionsList(deps))
		pr.Post("/api/rejections", handleRejectionCreate(deps))
		pr.Post("/api/rejections/{id}/complete", handleRejectionComplete(deps))

		pr.Get("/api/stats", handleStats(deps))
		pr.Get("/api/audit", handleAuditList(deps))

		pr.Get("/api/gpus", handleListGPUs(deps))
		pr.Get("/api/gpus/{id}/models", handleDiscoverGPUModels(deps))
		pr.Get("/api/presets", handleListPresets(deps))
		pr.Get("/api/runs/{id}", handleRunDetail(deps))
		pr.Get("/api/runs/{id}/steps", handleRunSteps(deps))
		pr.Post("/api/runs/{id}/retry-step", handleRunRetryStep(deps))
		pr.Get("/api/runs/{id}/delivery", handleRunDeliveryList(deps))
		pr.Post("/api/runs/{id}/delivery/{channel}/retry", handleRunDeliveryRetry(deps))

		pr.Get("/api/approvals", handleApprovalsList(deps))
		pr.Post("/api/approvals/purge", handleApprovalPurge(deps))
		pr.Get("/api/approvals/{id}", handleApprovalGet(deps))
		pr.Patch("/api/approvals/{id}", handleApprovalUpdateInline(deps))
		pr.Delete("/api/approvals/{id}", handleApprovalDelete(deps))
		pr.Post("/api/approvals/{id}/classification", handleApprovalClassificationSync(deps))
		pr.Post("/api/approvals/{id}/decide", handleApprovalDecide(deps))
		pr.Post("/api/approvals/{id}/cancel", handleApprovalCancel(deps))
		pr.Post("/api/approvals/check-deadlines", handleApprovalCheckDeadlines(deps))

		pr.Get("/api/reports/{source}/{id}/pdf", handleReportPDF(deps))
		pr.Get("/api/reports/{source}/{id}/docx", handleReportDOCX(deps))

		pr.Get("/api/actors/search", handleActorSearch(deps))
		pr.Post("/api/actors/search-batch", handleActorSearchBatch(deps))
		pr.Get("/api/studio/overview", handleStudioOverview(deps))
		pr.Get("/api/troubleshooting/health-matrix", handleHealthMatrix(deps))

		pr.Get("/api/integrations/google/status", handleGoogleOAuthStatus(deps))

		pr.Get("/api/wazuh/config", handleWazuhGetConfig(deps))
		pr.Post("/api/wazuh/hits", handleWazuhHits(deps))
		pr.Post("/api/wazuh/test", handleWazuhTest(deps))

		// Admin-only routes
		pr.Group(func(ar chi.Router) {
			ar.Use(auth.RequireAdmin)
			ar.Put("/api/wazuh/config", handleWazuhSaveConfig(deps))
			ar.Get("/api/users", handleListUsers(deps))
			ar.Post("/api/users", handleCreateUser(deps))
			ar.Put("/api/users/{id}", handleUpdateUser(deps))
			ar.Delete("/api/users/{id}", handleDeleteUser(deps))

			ar.Post("/api/integrations/google/config", handleGoogleOAuthSaveConfig(deps))
			ar.Get("/api/integrations/google/auth-url", handleGoogleOAuthAuthURL(deps))
			ar.Post("/api/integrations/google/disconnect", handleGoogleOAuthDisconnect(deps))

			ar.Post("/api/studio/gpus", handleStudioUpsertGPU(deps))
			ar.Put("/api/studio/gpus/{id}", handleStudioUpsertGPU(deps))
			ar.Delete("/api/studio/gpus/{id}", handleStudioDeleteGPU(deps))
			ar.Post("/api/studio/presets", handleStudioUpsertPreset(deps))
			ar.Put("/api/studio/presets/{id}", handleStudioUpsertPreset(deps))
			ar.Delete("/api/studio/presets/{id}", handleStudioDeletePreset(deps))
			ar.Get("/api/studio/workspaces", handleStudioListWorkspaces(deps))
			ar.Put("/api/studio/workspaces/{workspace}", handleStudioUpdateWorkspace(deps))
			ar.Get("/api/studio/pipeline-configs", handleStudioListPipelineConfigs(deps))
			ar.Put("/api/studio/pipeline-configs/{key}", handleStudioUpdatePipelineConfig(deps))
			ar.Get("/api/studio/prompts", handleStudioListPrompts(deps))
			ar.Put("/api/studio/prompts/{key}", handleStudioUpdatePrompt(deps))
			ar.Get("/api/studio/prompts/{key}/versions", handleStudioPromptVersions(deps))
			ar.Post("/api/studio/prompts/{key}/rollback", handleStudioRollbackPrompt(deps))
			ar.Post("/api/studio/prompts/{key}/reset", handleStudioResetPrompt(deps))
			ar.Post("/api/studio/prompts/preview-pdf", handleStudioPreviewPromptPDF(deps))
			ar.Get("/api/studio/secrets", handleStudioListSecrets(deps))
			ar.Put("/api/studio/secrets/{key}", handleStudioPutSecret(deps))
			ar.Delete("/api/studio/secrets/{key}", handleStudioDeleteSecret(deps))
			ar.Get("/api/studio/export", handleStudioExport(deps))
			ar.Post("/api/studio/import", handleStudioImport(deps))

			ar.Post("/api/actors/backfill", handleActorBackfill(deps))
			ar.Post("/api/troubleshooting/health-matrix/test", handleHealthMatrix(deps))
			ar.Get("/api/troubleshooting/console/recent", handleConsoleRecent(deps))
			ar.Post("/api/troubleshooting/prune", handleRetentionPrune(deps))
		})
	})

	if deps.Config.StaticDir != "" {
		if info, err := os.Stat(deps.Config.StaticDir); err == nil && info.IsDir() {
			r.Handle("/*", spaHandler(deps.Config.StaticDir))
		}
	}

	return r
}

func handleHealthz(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		dbStatus := "disabled"
		sandbox := deps.IsSandbox()
		if deps.Pool != nil {
			ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
			defer cancel()
			if err := deps.Pool.Ping(ctx); err != nil {
				writeJSON(w, http.StatusServiceUnavailable, map[string]any{
					"ok":          false,
					"service":     "diptera-v3",
					"db":          "error",
					"sandboxMode": sandbox,
				})
				return
			}
			dbStatus = "connected"
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":          true,
			"service":     "diptera-v3",
			"db":          dbStatus,
			"sandboxMode": sandbox,
		})
	}
}

func handleMeta(deps Dependencies) http.HandlerFunc {
	type gpuSummary struct {
		ID               string `json:"id"`
		Name             string `json:"name"`
		BaseURL          string `json:"baseUrl"`
		ConcurrencyLimit int    `json:"concurrencyLimit"`
		IsDefault        bool   `json:"isDefault"`
		AutoFailover     bool   `json:"autoFailover"`
	}
	type wsSummary struct {
		Workspace    string `json:"workspace"`
		DisplayName  string `json:"displayName"`
		CaseIDMode   string `json:"caseIdMode"`
		HasRepeating bool   `json:"hasRepeating"`
		TenantCount  int    `json:"tenantCount"`
	}

	return func(w http.ResponseWriter, r *http.Request) {
		gpus := []gpuSummary{}
		workspaces := []wsSummary{}
		neuropetraURL := deps.Config.NeuropetraURL
		ipIntelURL := deps.Config.IPIntelURL
		gotenbergURL := deps.Config.GotenbergURL
		irisBaseURL := deps.Config.IRISBaseURL
		socIrisBaseURL := deps.Config.SOCIRISBaseURL

		if deps.Pool != nil {
			ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
			defer cancel()

			var rtRaw []byte
			if err := deps.Pool.QueryRow(ctx, `SELECT value_json FROM pipeline_configs WHERE key = 'runtime'`).Scan(&rtRaw); err == nil && len(rtRaw) > 0 {
				var rt struct {
					NeuropetraBaseURL string `json:"neuropetraBaseUrl"`
					IPIntelURL        string `json:"ipIntelUrl"`
					GotenbergURL      string `json:"gotenbergUrl"`
					IRISBaseURL       string `json:"irisBaseUrl"`
					SOCIRISBaseURL    string `json:"socIrisBaseUrl"`
				}
				if json.Unmarshal(rtRaw, &rt) == nil {
					if v := strings.TrimRight(strings.TrimSpace(rt.NeuropetraBaseURL), "/"); v != "" {
						neuropetraURL = v
					}
					if v := strings.TrimRight(strings.TrimSpace(rt.IPIntelURL), "/"); v != "" {
						ipIntelURL = v
					}
					if v := strings.TrimRight(strings.TrimSpace(rt.GotenbergURL), "/"); v != "" {
						gotenbergURL = v
					}
					if v := strings.TrimRight(strings.TrimSpace(rt.IRISBaseURL), "/"); v != "" {
						irisBaseURL = v
					}
					if v := strings.TrimRight(strings.TrimSpace(rt.SOCIRISBaseURL), "/"); v != "" {
						socIrisBaseURL = v
					}
				}
			}

			rows, err := deps.Pool.Query(ctx, `SELECT id, name, base_url, concurrency_limit, is_default, auto_failover FROM gpu_hosts ORDER BY is_default DESC, id ASC`)
			if err == nil {
				for rows.Next() {
					var g gpuSummary
					if err := rows.Scan(&g.ID, &g.Name, &g.BaseURL, &g.ConcurrencyLimit, &g.IsDefault, &g.AutoFailover); err == nil {
						gpus = append(gpus, g)
					}
				}
				rows.Close()
			}

			wRows, err := deps.Pool.Query(ctx, `SELECT workspace, display_name, case_id_mode, has_repeating, jsonb_array_length(tenants_json) FROM workspace_profiles ORDER BY workspace ASC`)
			if err == nil {
				for wRows.Next() {
					var ws wsSummary
					if err := wRows.Scan(&ws.Workspace, &ws.DisplayName, &ws.CaseIDMode, &ws.HasRepeating, &ws.TenantCount); err == nil {
						workspaces = append(workspaces, ws)
					}
				}
				wRows.Close()
			}
		}

		writeJSON(w, http.StatusOK, map[string]any{
			"version":           "3.0.0",
			"sandboxMode":       deps.IsSandbox(),
			"neuropetraBaseUrl": neuropetraURL,
			"ipIntelUrl":        ipIntelURL,
			"gotenbergUrl":      gotenbergURL,
			"irisBaseUrl":       irisBaseURL,
			"socIrisBaseUrl":    socIrisBaseURL,
			"gpuHosts":          gpus,
			"workspaces":        workspaces,
		})
	}
}

func spaHandler(staticDir string) http.HandlerFunc {
	absRoot, _ := filepath.Abs(staticDir)
	indexPath := filepath.Join(absRoot, "index.html")

	return func(w http.ResponseWriter, r *http.Request) {
		clean := filepath.Clean("/" + r.URL.Path)
		if strings.HasPrefix(clean, "/api/") {
			http.NotFound(w, r)
			return
		}
		target := filepath.Join(absRoot, clean)
		if !strings.HasPrefix(target, absRoot) {
			http.NotFound(w, r)
			return
		}
		if info, err := os.Stat(target); err == nil && !info.IsDir() {
			if strings.HasPrefix(clean, "/assets/") {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			} else if strings.HasPrefix(clean, "/mascot/") {
				w.Header().Set("Cache-Control", "public, max-age=86400")
			} else {
				w.Header().Set("Cache-Control", "no-cache")
			}
			http.ServeFile(w, r, target)
			return
		}
		w.Header().Set("Cache-Control", "no-cache")
		http.ServeFile(w, r, indexPath)
	}
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}
