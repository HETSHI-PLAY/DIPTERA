package api

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/HETSHI-PLAY/diptera/internal/config"
	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Dependencies groups runtime components needed by the HTTP router.
type Dependencies struct {
	Config config.Config
	Pool   *pgxpool.Pool
}

// NewRouter constructs the chi HTTP router with security headers, gzip, API routes, and SPA fallback.
func NewRouter(deps Dependencies) http.Handler {
	r := chi.NewRouter()
	r.Use(middleware.Recoverer)
	r.Use(SecurityHeaders)
	r.Use(Gzip)

	r.Get("/healthz", handleHealthz(deps))
	r.Get("/api/v3/meta", handleMeta(deps))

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
		if deps.Pool != nil {
			ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
			defer cancel()
			if err := deps.Pool.Ping(ctx); err != nil {
				writeJSON(w, http.StatusServiceUnavailable, map[string]any{
					"ok":          false,
					"service":     "diptera-v3",
					"db":          "error",
					"sandboxMode": deps.Config.SandboxMode,
				})
				return
			}
			dbStatus = "connected"
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":          true,
			"service":     "diptera-v3",
			"db":          dbStatus,
			"sandboxMode": deps.Config.SandboxMode,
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

		if deps.Pool != nil {
			ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
			defer cancel()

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
			"version":           "3.0.0-alpha.0",
			"sandboxMode":       deps.Config.SandboxMode,
			"neuropetraBaseUrl": deps.Config.NeuropetraURL,
			"ipIntelUrl":        deps.Config.IPIntelURL,
			"gotenbergUrl":      deps.Config.GotenbergURL,
			"irisBaseUrl":       deps.Config.IRISBaseURL,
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
