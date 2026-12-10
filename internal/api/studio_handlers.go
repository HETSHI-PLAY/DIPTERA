package api

import (
	"net/http"

	"github.com/HETSHI-PLAY/diptera/internal/audit"
	"github.com/HETSHI-PLAY/diptera/internal/auth"
	"github.com/HETSHI-PLAY/diptera/internal/studio"
	"github.com/go-chi/chi/v5"
)

func handleStudioOverview(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Studio == nil {
			return
		}
		ov, err := deps.Studio.Overview(r.Context())
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, ov)
	}
}

func handleStudioUpsertGPU(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Studio == nil {
			return
		}
		var body studio.GPUHostRecord
		if err := decodeJSON(w, r, &body, defaultMaxBodyBytes); err != nil {
			writeError(w, err)
			return
		}
		if idParam := chi.URLParam(r, "id"); idParam != "" {
			body.ID = idParam
		}
		saved, err := deps.Studio.UpsertGPUHost(r.Context(), body)
		if err != nil {
			writeError(w, err)
			return
		}
		user := auth.UserFromContext(r.Context())
		if deps.Audit != nil {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID: user.ID, ActorName: user.DisplayName,
				Action: "studio.gpu_saved", ResourceType: "gpu_host", ResourceID: saved.ID,
				After: map[string]any{"name": saved.Name, "baseUrl": saved.BaseURL, "concurrencyLimit": saved.ConcurrencyLimit},
				IPAddress: clientIP(r),
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "gpuHost": saved})
	}
}

func handleStudioDeleteGPU(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Studio == nil {
			return
		}
		id := chi.URLParam(r, "id")
		if err := deps.Studio.DeleteGPUHost(r.Context(), id); err != nil {
			writeError(w, err)
			return
		}
		user := auth.UserFromContext(r.Context())
		if deps.Audit != nil {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID: user.ID, ActorName: user.DisplayName,
				Action: "studio.gpu_deleted", ResourceType: "gpu_host", ResourceID: id, IPAddress: clientIP(r),
			})
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	}
}

func handleStudioUpsertPreset(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Studio == nil {
			return
		}
		var body studio.AIPresetRecord
		if err := decodeJSON(w, r, &body, defaultMaxBodyBytes); err != nil {
			writeError(w, err)
			return
		}
		if idParam := chi.URLParam(r, "id"); idParam != "" {
			body.ID = idParam
		}
		saved, err := deps.Studio.UpsertPreset(r.Context(), body)
		if err != nil {
			writeError(w, err)
			return
		}
		user := auth.UserFromContext(r.Context())
		if deps.Audit != nil {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID: user.ID, ActorName: user.DisplayName,
				Action: "studio.preset_saved", ResourceType: "ai_preset", ResourceID: saved.ID,
				After: map[string]any{"name": saved.Name, "gpuHostId": saved.GPUHostID}, IPAddress: clientIP(r),
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "preset": saved})
	}
}

func handleStudioDeletePreset(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Studio == nil {
			return
		}
		id := chi.URLParam(r, "id")
		if err := deps.Studio.DeletePreset(r.Context(), id); err != nil {
			writeError(w, err)
			return
		}
		user := auth.UserFromContext(r.Context())
		if deps.Audit != nil {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID: user.ID, ActorName: user.DisplayName,
				Action: "studio.preset_deleted", ResourceType: "ai_preset", ResourceID: id, IPAddress: clientIP(r),
			})
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	}
}

func handleStudioListWorkspaces(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Studio == nil {
			return
		}
		items, err := deps.Studio.ListWorkspaces(r.Context())
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"items": items})
	}
}

func handleStudioUpdateWorkspace(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Studio == nil {
			return
		}
		ws := chi.URLParam(r, "workspace")
		var body studio.WorkspaceProfileRecord
		if err := decodeJSON(w, r, &body, batchMaxBodyBytes); err != nil {
			writeError(w, err)
			return
		}
		updated, err := deps.Studio.UpdateWorkspace(r.Context(), ws, body)
		if err != nil {
			writeError(w, err)
			return
		}
		user := auth.UserFromContext(r.Context())
		if deps.Audit != nil {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID: user.ID, ActorName: user.DisplayName,
				Action: "studio.workspace_updated", ResourceType: "workspace_profile", ResourceID: ws, IPAddress: clientIP(r),
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "workspace": updated})
	}
}

func handleStudioListPipelineConfigs(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Studio == nil {
			return
		}
		items, err := deps.Studio.ListPipelineConfigs(r.Context())
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"configs": items})
	}
}

func handleStudioUpdatePipelineConfig(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Studio == nil {
			return
		}
		key := chi.URLParam(r, "key")
		var body struct {
			Value any `json:"value"`
		}
		if err := decodeJSON(w, r, &body, batchMaxBodyBytes); err != nil {
			writeError(w, err)
			return
		}
		user := auth.UserFromContext(r.Context())
		saved, err := deps.Studio.UpdatePipelineConfig(r.Context(), key, body.Value, user.DisplayName)
		if err != nil {
			writeError(w, err)
			return
		}
		if key == "runtime" && deps.Runtime != nil {
			if rtMap, ok := body.Value.(map[string]any); ok {
				if sb, hasSB := rtMap["sandboxMode"].(bool); hasSB {
					deps.Runtime.SetSandbox(sb)
					if deps.SSE != nil {
						deps.SSE.Publish("runtime.updated", map[string]any{"sandboxMode": sb, "actor": user.DisplayName})
					}
					if deps.Console != nil {
						deps.Console.Log("info", "runtime", "Global sandboxMode updated dynamically", map[string]any{"sandboxMode": sb, "actor": user.DisplayName})
					}
				}
			}
		}
		if deps.Audit != nil {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID: user.ID, ActorName: user.DisplayName,
				Action: "studio.config_updated", ResourceType: "pipeline_config", ResourceID: key, IPAddress: clientIP(r),
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "key": key, "value": saved})
	}
}

func handleStudioListPrompts(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Studio == nil {
			return
		}
		items, err := deps.Studio.ListPrompts(r.Context())
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"items": items})
	}
}

func handleStudioUpdatePrompt(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Studio == nil {
			return
		}
		key := chi.URLParam(r, "key")
		var body struct {
			Content    string `json:"content"`
			ChangeNote string `json:"changeNote"`
		}
		if err := decodeJSON(w, r, &body, batchMaxBodyBytes); err != nil {
			writeError(w, err)
			return
		}
		user := auth.UserFromContext(r.Context())
		updated, _, err := deps.Studio.UpdatePrompt(r.Context(), key, body.Content, body.ChangeNote, user.DisplayName)
		if err != nil {
			writeError(w, err)
			return
		}
		if deps.Audit != nil {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID: user.ID, ActorName: user.DisplayName,
				Action: "studio.prompt_updated", ResourceType: "prompt_template", ResourceID: key,
				After: map[string]any{"version": updated.CurrentVersion, "changeNote": body.ChangeNote},
				IPAddress: clientIP(r),
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "prompt": updated})
	}
}

func handleStudioPromptVersions(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Studio == nil {
			return
		}
		key := chi.URLParam(r, "key")
		versions, err := deps.Studio.ListPromptVersions(r.Context(), key)
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"key": key, "items": versions})
	}
}

func handleStudioRollbackPrompt(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Studio == nil {
			return
		}
		key := chi.URLParam(r, "key")
		var body struct {
			VersionNum int    `json:"versionNum"`
			Reason     string `json:"reason"`
		}
		if err := decodeJSON(w, r, &body, defaultMaxBodyBytes); err != nil {
			writeError(w, err)
			return
		}
		user := auth.UserFromContext(r.Context())
		updated, restoredFrom, err := deps.Studio.RollbackPrompt(r.Context(), key, body.VersionNum, body.Reason, user.DisplayName)
		if err != nil {
			writeError(w, err)
			return
		}
		if deps.Audit != nil {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID: user.ID, ActorName: user.DisplayName,
				Action: "studio.prompt_rolled_back", ResourceType: "prompt_template", ResourceID: key,
				After: map[string]any{"restoredFromVersion": restoredFrom, "newVersion": updated.CurrentVersion},
				Reason: body.Reason, IPAddress: clientIP(r),
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "prompt": updated, "restoredFromVersion": restoredFrom})
	}
}

func handleStudioResetPrompt(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Studio == nil {
			return
		}
		key := chi.URLParam(r, "key")
		user := auth.UserFromContext(r.Context())
		updated, err := deps.Studio.ResetPromptToDefault(r.Context(), key, user.DisplayName)
		if err != nil {
			writeError(w, err)
			return
		}
		if deps.Audit != nil {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID: user.ID, ActorName: user.DisplayName,
				Action: "studio.prompt_reset", ResourceType: "prompt_template", ResourceID: key,
				After: map[string]any{"newVersion": updated.CurrentVersion}, IPAddress: clientIP(r),
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "prompt": updated})
	}
}

func handleStudioListSecrets(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Secrets == nil {
			return
		}
		items, err := deps.Secrets.ListMetadata(r.Context())
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"items": items})
	}
}

func handleStudioPutSecret(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Secrets == nil {
			return
		}
		key := chi.URLParam(r, "key")
		var body struct {
			Value       string `json:"value"`
			Description string `json:"description"`
		}
		if err := decodeJSON(w, r, &body, defaultMaxBodyBytes); err != nil {
			writeError(w, err)
			return
		}
		if body.Value == "" {
			writeError(w, &auth.APIError{Status: http.StatusBadRequest, Message: "Nilai secret tidak boleh kosong"})
			return
		}
		user := auth.UserFromContext(r.Context())
		if err := deps.Secrets.Set(r.Context(), key, body.Value, body.Description, user.DisplayName); err != nil {
			writeError(w, err)
			return
		}
		if deps.Audit != nil {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID: user.ID, ActorName: user.DisplayName,
				Action: "studio.secret_updated", ResourceType: "encrypted_secret", ResourceID: key, IPAddress: clientIP(r),
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "key": key})
	}
}

func handleStudioDeleteSecret(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Secrets == nil {
			return
		}
		key := chi.URLParam(r, "key")
		if err := deps.Secrets.Delete(r.Context(), key); err != nil {
			writeError(w, err)
			return
		}
		user := auth.UserFromContext(r.Context())
		if deps.Audit != nil {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID: user.ID, ActorName: user.DisplayName,
				Action: "studio.secret_deleted", ResourceType: "encrypted_secret", ResourceID: key, IPAddress: clientIP(r),
			})
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	}
}

func handleStudioExport(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Studio == nil {
			return
		}
		bundle, err := deps.Studio.ExportBundle(r.Context())
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, bundle)
	}
}

func handleStudioImport(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Studio == nil {
			return
		}
		var bundle studio.ConfigBundle
		if err := decodeJSON(w, r, &bundle, batchMaxBodyBytes); err != nil {
			writeError(w, err)
			return
		}
		user := auth.UserFromContext(r.Context())
		counts, err := deps.Studio.ImportBundle(r.Context(), bundle, user.DisplayName)
		if err != nil {
			writeError(w, err)
			return
		}
		if deps.Audit != nil {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID: user.ID, ActorName: user.DisplayName,
				Action: "studio.config_imported", ResourceType: "config_bundle", After: map[string]any{"counts": counts}, IPAddress: clientIP(r),
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "imported": counts})
	}
}
