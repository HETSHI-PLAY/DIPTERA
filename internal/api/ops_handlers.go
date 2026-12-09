package api

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/HETSHI-PLAY/diptera/internal/audit"
	"github.com/HETSHI-PLAY/diptera/internal/auth"
	"github.com/HETSHI-PLAY/diptera/internal/db"
	"github.com/HETSHI-PLAY/diptera/internal/wazuh"
	"github.com/go-chi/chi/v5"
)

func handleGetCounters(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		ws := r.URL.Query().Get("workspace")
		if strings.EqualFold(ws, "all") || ws == "" {
			asoc, err := db.GetCounters(r.Context(), deps.Pool, "asoc")
			if err != nil {
				writeError(w, err)
				return
			}
			soc, err := db.GetCounters(r.Context(), deps.Pool, "soc")
			if err != nil {
				writeError(w, err)
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"asoc": asoc, "soc": soc})
			return
		}
		snap, err := db.GetCounters(r.Context(), deps.Pool, ws)
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, snap)
	}
}

func handleReserveCounter(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		user := auth.UserFromContext(r.Context())
		var in db.ReserveCounterInput
		if err := decodeJSON(w, r, &in, defaultMaxBodyBytes); err != nil {
			writeError(w, err)
			return
		}
		res, err := db.ReserveCounter(r.Context(), deps.Pool, in, user.DisplayName)
		if err != nil {
			writeError(w, err)
			return
		}
		if deps.SSE != nil {
			deps.SSE.Publish("counters.updated", res.Counters)
		}
		writeJSON(w, http.StatusOK, res)
	}
}

func handleSyncCounter(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		user := auth.UserFromContext(r.Context())
		var body struct {
			Workspace       string            `json:"workspace"`
			LastIrisCaseID  string            `json:"lastIrisCaseId"`
			TicketsByTenant map[string]string `json:"ticketsByTenant"`
			Tenants         []string          `json:"tenants"`
		}
		if err := decodeJSON(w, r, &body, defaultMaxBodyBytes); err != nil {
			writeError(w, err)
			return
		}
		snap, err := db.SyncCounter(r.Context(), deps.Pool, body.Workspace, body.LastIrisCaseID, body.TicketsByTenant, body.Tenants, user.DisplayName)
		if err != nil {
			writeError(w, err)
			return
		}
		if deps.SSE != nil {
			deps.SSE.Publish("counters.updated", snap)
		}
		writeJSON(w, http.StatusOK, snap)
	}
}

func handleQueueList(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		ws := r.URL.Query().Get("workspace")
		gpu := r.URL.Query().Get("gpu")
		limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
		items, err := db.ListQueueRuns(r.Context(), deps.Pool, ws, gpu, limit)
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"items": items, "count": len(items)})
	}
}

func handleQueueEnqueue(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		user := auth.UserFromContext(r.Context())
		var batch db.EnqueueBatchInput
		if err := decodeJSON(w, r, &batch, batchMaxBodyBytes); err != nil {
			writeError(w, err)
			return
		}
		if len(batch.Jobs) == 0 {
			writeError(w, &auth.APIError{Status: http.StatusBadRequest, Message: "Minimal satu form harus dikirim"})
			return
		}

		res, err := db.EnqueueBatch(r.Context(), deps.Pool, batch, user.ID, user.DisplayName, deps.Config.SandboxMode)
		if err != nil {
			writeError(w, err)
			return
		}
		if deps.SSE != nil && res.EnqueuedCount > 0 {
			deps.SSE.Publish("queue.updated", map[string]any{
				"enqueuedCount": res.EnqueuedCount,
				"actor":         user.DisplayName,
			})
		}
		if deps.Worker != nil && res.EnqueuedCount > 0 {
			deps.Worker.Kick()
		}
		if deps.Audit != nil && res.EnqueuedCount > 0 {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID:      user.ID,
				ActorName:    user.DisplayName,
				Action:       "queue.enqueued",
				ResourceType: "pipeline_run",
				After: map[string]any{
					"enqueuedCount":  res.EnqueuedCount,
					"skippedCount":   res.SkippedCount,
					"duplicateCount": res.DuplicateCount,
					"failedCount":    res.FailedCount,
				},
				IPAddress: clientIP(r),
			})
		}
		writeJSON(w, http.StatusCreated, res)
	}
}

func handleQueueCancel(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		id := chi.URLParam(r, "id")
		ok, err := db.CancelQueueRun(r.Context(), deps.Pool, id)
		if err != nil {
			writeError(w, err)
			return
		}
		if !ok {
			writeError(w, &auth.APIError{Status: http.StatusNotFound, Message: "Job antrean aktif tidak ditemukan"})
			return
		}
		if deps.SSE != nil {
			deps.SSE.Publish("queue.updated", map[string]any{"cancelledRunId": id})
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	}
}

func handleQueueRetry(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		id := chi.URLParam(r, "id")
		ok, err := db.RetryQueueRun(r.Context(), deps.Pool, id)
		if err != nil {
			writeError(w, err)
			return
		}
		if !ok {
			writeError(w, &auth.APIError{Status: http.StatusNotFound, Message: "Job tidak ditemukan atau tidak berstatus failed/cancelled"})
			return
		}
		if deps.SSE != nil {
			deps.SSE.Publish("queue.updated", map[string]any{"retriedRunId": id})
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	}
}

func handleQueuePurge(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		user := auth.UserFromContext(r.Context())
		var body struct {
			Workspace     string `json:"workspace"`
			ConfirmPhrase string `json:"confirmPhrase"`
		}
		if err := decodeJSON(w, r, &body, defaultMaxBodyBytes); err != nil {
			writeError(w, err)
			return
		}
		if strings.TrimSpace(body.ConfirmPhrase) != "PURGE ANTRIAN" {
			writeError(w, &auth.APIError{Status: http.StatusBadRequest, Message: `Frasa konfirmasi harus persis "PURGE ANTRIAN"`})
			return
		}
		deleted, err := db.PurgeQueueRuns(r.Context(), deps.Pool, body.Workspace)
		if err != nil {
			writeError(w, err)
			return
		}
		if deps.Audit != nil {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID:      user.ID,
				ActorName:    user.DisplayName,
				Action:       "queue.purged",
				ResourceType: "pipeline_run",
				After:        map[string]any{"workspace": body.Workspace, "deletedCount": deleted},
				IPAddress:    clientIP(r),
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "deleted": deleted})
	}
}

func handleHistoryList(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		q := r.URL.Query()
		limit, _ := strconv.Atoi(q.Get("limit"))
		offset, _ := strconv.Atoi(q.Get("offset"))
		items, err := db.ListHistory(r.Context(), deps.Pool, q.Get("workspace"), q.Get("tenant"), q.Get("q"), limit, offset)
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"items": items})
	}
}

func handleHistoryGet(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		item, err := db.GetHistory(r.Context(), deps.Pool, chi.URLParam(r, "id"))
		if err != nil {
			writeError(w, err)
			return
		}
		if item == nil {
			writeError(w, &auth.APIError{Status: http.StatusNotFound, Message: "Riwayat tidak ditemukan"})
			return
		}
		writeJSON(w, http.StatusOK, item)
	}
}

func handleHistoryUpsert(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		user := auth.UserFromContext(r.Context())
		var in db.HistoryEntry
		if err := decodeJSON(w, r, &in, batchMaxBodyBytes); err != nil {
			writeError(w, err)
			return
		}
		if in.CreatedByUserID == "" {
			in.CreatedByUserID = user.ID
			in.CreatedByName = user.DisplayName
		}
		saved, err := db.UpsertHistory(r.Context(), deps.Pool, in)
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "item": saved})
	}
}

func handleHistoryDelete(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		user := auth.UserFromContext(r.Context())
		id := chi.URLParam(r, "id")
		reason := strings.TrimSpace(r.URL.Query().Get("reason"))
		prev, err := db.DeleteHistory(r.Context(), deps.Pool, id)
		if err != nil {
			writeError(w, err)
			return
		}
		if prev == nil {
			writeError(w, &auth.APIError{Status: http.StatusNotFound, Message: "Riwayat tidak ditemukan"})
			return
		}
		if deps.Audit != nil {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID:      user.ID,
				ActorName:    user.DisplayName,
				Action:       "history.deleted",
				ResourceType: "history_entry",
				ResourceID:   id,
				Before: map[string]any{
					"workspace":  prev.Workspace,
					"tenant":     prev.Tenant,
					"irisCaseId": prev.IRISCaseID,
					"caseName":   prev.CaseName,
				},
				Reason:    reason,
				IPAddress: clientIP(r),
			})
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	}
}

func handleRejectionsList(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		q := r.URL.Query()
		items, err := db.ListRejections(r.Context(), deps.Pool, q.Get("workspace"), q.Get("status"))
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"items": items})
	}
}

func handleRejectionCreate(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		user := auth.UserFromContext(r.Context())
		var in db.RejectionItem
		if err := decodeJSON(w, r, &in, defaultMaxBodyBytes); err != nil {
			writeError(w, err)
			return
		}
		if in.DecidedBy == "" {
			in.DecidedBy = user.DisplayName
		}
		created, err := db.CreateRejection(r.Context(), deps.Pool, in)
		if err != nil {
			writeError(w, err)
			return
		}
		if deps.SSE != nil {
			deps.SSE.Publish("rejection.updated", created)
		}
		writeJSON(w, http.StatusCreated, map[string]any{"ok": true, "item": created})
	}
}

func handleRejectionComplete(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		user := auth.UserFromContext(r.Context())
		id := chi.URLParam(r, "id")
		ok, err := db.CompleteRejection(r.Context(), deps.Pool, id, user.ID, user.DisplayName)
		if err != nil {
			writeError(w, err)
			return
		}
		if !ok {
			writeError(w, &auth.APIError{Status: http.StatusNotFound, Message: "Item penolakan tidak ditemukan atau sudah selesai"})
			return
		}
		if deps.SSE != nil {
			deps.SSE.Publish("rejection.updated", map[string]any{"id": id, "status": "completed"})
		}
		if deps.Audit != nil {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID:      user.ID,
				ActorName:    user.DisplayName,
				Action:       "rejection.completed",
				ResourceType: "rejection",
				ResourceID:   id,
				IPAddress:    clientIP(r),
			})
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	}
}

func handleStats(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		q := r.URL.Query()
		data, err := db.GetStats(r.Context(), deps.Pool, q.Get("workspace"), q.Get("period"))
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, data)
	}
}

func handleAuditList(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		q := r.URL.Query()
		limit, _ := strconv.Atoi(q.Get("limit"))
		items, err := deps.Audit.List(r.Context(), audit.ListFilter{
			Action:       q.Get("action"),
			ResourceType: q.Get("resourceType"),
			Actor:        q.Get("actor"),
			Limit:        limit,
		})
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"items": items})
	}
}

func handleWazuhTest(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Config wazuh.Config `json:"config"`
		}
		_ = decodeJSON(w, r, &body, defaultMaxBodyBytes)
		cfg := mergeWazuhConfig(deps, body.Config)
		client := wazuh.NewClient(cfg)
		total, err := client.TestConnection(r.Context())
		if err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "totalHits": total, "indexPattern": cfg.IndexPattern})
	}
}

func handleWazuhHits(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			wazuh.HitsRequest
			Config wazuh.Config `json:"config"`
		}
		if err := decodeJSON(w, r, &body, defaultMaxBodyBytes); err != nil {
			writeError(w, err)
			return
		}
		cfg := mergeWazuhConfig(deps, body.Config)
		client := wazuh.NewClient(cfg)
		resp, err := client.QueryHits(r.Context(), body.HitsRequest)
		if err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, resp)
	}
}

func mergeWazuhConfig(deps Dependencies, override wazuh.Config) wazuh.Config {
	cfg := wazuh.Config{
		IndexerURL:   deps.Config.WazuhIndexerURL,
		Username:     deps.Config.WazuhUsername,
		Password:     deps.Config.WazuhPassword,
		IndexPattern: deps.Config.WazuhIndexPattern,
		VerifyTLS:    deps.Config.WazuhVerifyTLS,
	}
	if strings.TrimSpace(override.IndexerURL) != "" {
		cfg.IndexerURL = strings.TrimRight(strings.TrimSpace(override.IndexerURL), "/")
	}
	if strings.TrimSpace(override.Username) != "" {
		cfg.Username = strings.TrimSpace(override.Username)
	}
	if override.Password != "" {
		cfg.Password = override.Password
	}
	if strings.TrimSpace(override.IndexPattern) != "" {
		cfg.IndexPattern = strings.TrimSpace(override.IndexPattern)
	}
	if len(override.TenantIndexers) > 0 {
		cfg.TenantIndexers = override.TenantIndexers
	}
	return cfg
}
