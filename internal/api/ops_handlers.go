package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"github.com/HETSHI-PLAY/diptera/internal/approval"
	"github.com/HETSHI-PLAY/diptera/internal/audit"
	"github.com/HETSHI-PLAY/diptera/internal/auth"
	"github.com/HETSHI-PLAY/diptera/internal/db"
	"github.com/HETSHI-PLAY/diptera/internal/iris"
	"github.com/HETSHI-PLAY/diptera/internal/pipeline"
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
		resp := map[string]any{"items": items, "count": len(items)}
		if deps.Worker != nil {
			resp["failsafe"] = deps.Worker.GetFailsafeState(r.Context())
		}
		writeJSON(w, http.StatusOK, resp)
	}
}

func handleQueueResume(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if deps.Worker == nil {
			writeError(w, &auth.APIError{Status: http.StatusServiceUnavailable, Message: "Worker belum aktif"})
			return
		}
		user := auth.UserFromContext(r.Context())
		state, err := deps.Worker.ResumeQueue(r.Context(), user.DisplayName)
		if err != nil {
			writeError(w, err)
			return
		}
		if deps.Audit != nil {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID:      user.ID,
				ActorName:    user.DisplayName,
				Action:       "queue.resumed",
				ResourceType: "pipeline_config",
				ResourceID:   "queue_failsafe",
				After:        failsafeAuditMap(state),
				IPAddress:    clientIP(r),
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "failsafe": state})
	}
}

func handleQueuePause(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if deps.Worker == nil {
			writeError(w, &auth.APIError{Status: http.StatusServiceUnavailable, Message: "Worker belum aktif"})
			return
		}
		user := auth.UserFromContext(r.Context())
		var body struct {
			Reason string `json:"reason"`
		}
		_ = decodeJSON(w, r, &body, defaultMaxBodyBytes)
		state, err := deps.Worker.PauseQueue(r.Context(), user.DisplayName, body.Reason)
		if err != nil {
			writeError(w, err)
			return
		}
		if deps.Audit != nil {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID:      user.ID,
				ActorName:    user.DisplayName,
				Action:       "queue.paused",
				ResourceType: "pipeline_config",
				ResourceID:   "queue_failsafe",
				After:        failsafeAuditMap(state),
				IPAddress:    clientIP(r),
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "failsafe": state})
	}
}

func handleQueueFailsafeConfig(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if deps.Worker == nil {
			writeError(w, &auth.APIError{Status: http.StatusServiceUnavailable, Message: "Worker belum aktif"})
			return
		}
		user := auth.UserFromContext(r.Context())
		var body struct {
			HaltOnFailure bool `json:"haltOnFailure"`
		}
		if err := decodeJSON(w, r, &body, defaultMaxBodyBytes); err != nil {
			writeError(w, err)
			return
		}
		state, err := deps.Worker.SetHaltOnFailure(r.Context(), body.HaltOnFailure, user.DisplayName)
		if err != nil {
			writeError(w, err)
			return
		}
		if deps.Audit != nil {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID:      user.ID,
				ActorName:    user.DisplayName,
				Action:       "queue.failsafe_updated",
				ResourceType: "pipeline_config",
				ResourceID:   "queue_failsafe",
				After:        failsafeAuditMap(state),
				IPAddress:    clientIP(r),
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "failsafe": state})
	}
}

func failsafeAuditMap(st pipeline.QueueFailsafeState) map[string]any {
	return map[string]any{
		"haltOnFailure": st.HaltOnFailure,
		"halted":        st.Halted,
		"haltedByRunId": st.HaltedByRunID,
		"haltedTicket":  st.HaltedTicket,
		"haltedTenant":  st.HaltedTenant,
		"haltedReason":  st.HaltedReason,
		"pausedBy":      st.PausedBy,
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

		res, err := db.EnqueueBatch(r.Context(), deps.Pool, batch, user.ID, user.DisplayName, deps.IsSandbox())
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
		user := auth.UserFromContext(r.Context())
		if deps.Worker != nil {
			deps.Worker.CancelActiveRun(id)
		}
		draft, ok, err := db.CancelQueueRun(r.Context(), deps.Pool, id)
		if err != nil {
			writeError(w, err)
			return
		}
		if !ok {
			writeError(w, &auth.APIError{Status: http.StatusNotFound, Message: "Job antrean aktif tidak ditemukan"})
			return
		}
		var actorID, actorName string
		if user != nil {
			actorID = user.ID
			actorName = user.DisplayName
		}
		_, _ = deps.Pool.Exec(r.Context(), `
			UPDATE rejections
			SET status = 'completed',
			    completed_by_user_id = NULLIF($1,''),
			    completed_by = NULLIF($2,''),
			    updated_at = NOW()
			WHERE job_id = $3 AND status = 'open'`, actorID, actorName, id)
		if deps.SSE != nil {
			deps.SSE.Publish("queue.updated", map[string]any{"cancelledRunId": id, "runId": id, "status": "cancelled"})
			deps.SSE.Publish("rejection.updated", map[string]any{"runId": id, "status": "completed"})
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "draft": draft})
	}
}

func handleQueueDismiss(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		id := chi.URLParam(r, "id")
		ok, err := db.DismissQueueRun(r.Context(), deps.Pool, id)
		if err != nil {
			writeError(w, err)
			return
		}
		if !ok {
			writeError(w, &auth.APIError{Status: http.StatusNotFound, Message: "Job tidak ditemukan atau masih berjalan (batalkan dulu sebelum menghilangkan)"})
			return
		}
		if deps.SSE != nil {
			deps.SSE.Publish("queue.updated", map[string]any{"dismissedRunId": id})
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
			writeError(w, &auth.APIError{Status: http.StatusNotFound, Message: "Job tidak ditemukan atau tidak berstatus failed/cancelled/queued"})
			return
		}
		if deps.Worker != nil {
			deps.Worker.Kick()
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
		ws := strings.ToLower(strings.TrimSpace(body.Workspace))
		qRuns := `SELECT id, workspace, COALESCE(iris_case_id,''), is_dry_run FROM pipeline_runs`
		qArgs := []any{}
		if ws != "" && ws != "all" {
			qRuns += " WHERE workspace = $1"
			qArgs = append(qArgs, db.NormalizeWorkspace(ws))
		}
		irisDeleted := 0
		irisPreserved := 0
		if rows, qErr := deps.Pool.Query(r.Context(), qRuns, qArgs...); qErr == nil {
			type runRef struct {
				id, workspace, irisID string
				isDry                 bool
			}
			var refs []runRef
			for rows.Next() {
				var rr runRef
				if rows.Scan(&rr.id, &rr.workspace, &rr.irisID, &rr.isDry) == nil {
					refs = append(refs, rr)
				}
			}
			rows.Close()
			for _, rr := range refs {
				if deps.Worker != nil {
					deps.Worker.CancelActiveRun(rr.id)
				}
				if rr.irisID != "" && deps.IRIS != nil {
					irisCtx := iris.WithWorkspace(iris.WithDryRun(r.Context(), rr.isDry || deps.IsSandbox()), rr.workspace)
					if det, gErr := deps.IRIS.GetCaseDetails(irisCtx, rr.irisID); gErr == nil && approval.ShouldPreserveClosedIRISCase(det) {
						irisPreserved++
					} else if dErr := deps.IRIS.DeleteCase(irisCtx, rr.irisID); dErr == nil {
						irisDeleted++
					}
				}
			}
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
				After:        map[string]any{"workspace": body.Workspace, "deletedCount": deleted, "irisDeleted": irisDeleted, "irisPreserved": irisPreserved},
				IPAddress:    clientIP(r),
			})
		}
		if deps.Console != nil {
			deps.Console.Log("warn", "queue", fmt.Sprintf("Purge antrian selesai (%d job dihapus, %d IRIS dihapus)", deleted, irisDeleted), map[string]any{
				"workspace": body.Workspace, "actor": user.DisplayName,
			})
		}
		if deps.SSE != nil {
			deps.SSE.Publish("queue.updated", map[string]any{"purged": true, "workspace": body.Workspace})
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "deleted": deleted, "irisDeleted": irisDeleted, "irisPreserved": irisPreserved})
	}
}

func handleHistoryList(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		q := r.URL.Query()
		limit, _ := strconv.Atoi(q.Get("limit"))
		if limit <= 0 || limit > 200 {
			limit = 10
		}
		offset, _ := strconv.Atoi(q.Get("offset"))
		if offset < 0 {
			offset = 0
		}
		items, total, err := db.ListHistoryPaginated(r.Context(), deps.Pool, db.HistoryFilter{
			Workspace: q.Get("workspace"),
			Tenant:    q.Get("tenant"),
			Mode:      q.Get("mode"),
			Creator:   q.Get("creator"),
			Query:     q.Get("q"),
			From:      q.Get("from"),
			To:        q.Get("to"),
			Limit:     limit,
			Offset:    offset,
		})
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"items":  items,
			"total":  total,
			"limit":  limit,
			"offset": offset,
		})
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

func handleHistoryLog(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		rawLog, ok, err := db.GetHistoryRawLog(r.Context(), deps.Pool, chi.URLParam(r, "id"))
		if err != nil {
			writeError(w, err)
			return
		}
		if !ok {
			writeError(w, &auth.APIError{Status: http.StatusNotFound, Message: "Raw log alert tidak tersedia atau sudah dibersihkan"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "rawLog": rawLog})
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
		user := auth.UserFromContext(r.Context())
		q := r.URL.Query()
		data, err := db.GetStats(r.Context(), deps.Pool, q.Get("workspace"), q.Get("period"), user.ID)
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

func handleWazuhGetConfig(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		cfg := loadPersistedWazuhConfig(r.Context(), deps, false)
		hasPass := strings.TrimSpace(loadPersistedWazuhPassword(r.Context(), deps)) != ""
		cfg.Password = ""
		cfg.HasPassword = hasPass
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "config": cfg})
	}
}

type wazuhConfigOverride struct {
	IndexerURL     string                `json:"indexerUrl"`
	Username       string                `json:"username"`
	Password       string                `json:"password,omitempty"`
	ClearPassword  bool                  `json:"clearPassword,omitempty"`
	IndexPattern   string                `json:"indexPattern"`
	VerifyTLS      *bool                 `json:"verifyTls"`
	TenantIndexers []wazuh.TenantIndexer `json:"tenantIndexers"`
	TenantGroups   []wazuh.TenantGroup   `json:"tenantGroups,omitempty"`
}

func handleWazuhSaveConfig(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Studio == nil {
			return
		}
		var rawIn struct {
			wazuh.Config
			ClearPassword bool `json:"clearPassword"`
		}
		if err := decodeJSON(w, r, &rawIn, batchMaxBodyBytes); err != nil {
			writeError(w, err)
			return
		}
		in := rawIn.Config
		user := auth.UserFromContext(r.Context())
		pass := strings.TrimSpace(in.Password)
		in.Password = ""
		in.HasPassword = false

		if pass != "" && deps.Secrets != nil {
			if err := deps.Secrets.Set(r.Context(), "wazuh_password", pass, "Wazuh Indexer Password", user.DisplayName); err != nil {
				writeError(w, err)
				return
			}
		} else if rawIn.ClearPassword && deps.Secrets != nil {
			if err := deps.Secrets.Delete(r.Context(), "wazuh_password"); err != nil {
				writeError(w, err)
				return
			}
		}
		if len(in.TenantIndexers) == 0 {
			in.TenantIndexers = append([]wazuh.TenantIndexer(nil), wazuh.DefaultTenantIndexers...)
		}
		if _, err := deps.Studio.UpdatePipelineConfig(r.Context(), "wazuh_config", in, user.DisplayName); err != nil {
			writeError(w, err)
			return
		}
		if deps.Audit != nil {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID: user.ID, ActorName: user.DisplayName,
				Action: "wazuh.config_updated", ResourceType: "pipeline_config", ResourceID: "wazuh_config",
				After:     map[string]any{"indexerUrl": in.IndexerURL, "verifyTls": in.VerifyTLS, "clearPassword": rawIn.ClearPassword, "tenants": len(in.TenantIndexers), "groups": len(in.TenantGroups)},
				IPAddress: clientIP(r),
			})
		}
		if !rawIn.ClearPassword {
			in.HasPassword = pass != "" || strings.TrimSpace(loadPersistedWazuhPassword(r.Context(), deps)) != ""
		} else {
			in.HasPassword = pass != "" || strings.TrimSpace(deps.Config.WazuhPassword) != ""
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "config": in})
	}
}

func handleWazuhTest(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Config wazuhConfigOverride `json:"config"`
		}
		_ = decodeJSON(w, r, &body, defaultMaxBodyBytes)
		cfg := mergeWazuhConfig(r.Context(), deps, body.Config)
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
			Config wazuhConfigOverride `json:"config"`
		}
		if err := decodeJSON(w, r, &body, defaultMaxBodyBytes); err != nil {
			writeError(w, err)
			return
		}
		cfg := mergeWazuhConfig(r.Context(), deps, body.Config)
		client := wazuh.NewClient(cfg)
		resp, err := client.QueryHits(r.Context(), body.HitsRequest)
		if err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, resp)
	}
}

func loadPersistedWazuhPassword(ctx context.Context, deps Dependencies) string {
	if deps.Secrets != nil {
		if pw, ok, err := deps.Secrets.Get(ctx, "wazuh_password"); err == nil && ok && strings.TrimSpace(pw) != "" {
			return pw
		}
	}
	return deps.Config.WazuhPassword
}

func loadPersistedWazuhConfig(ctx context.Context, deps Dependencies, includeSecret bool) wazuh.Config {
	cfg := wazuh.Config{
		IndexerURL:     deps.Config.WazuhIndexerURL,
		Username:       deps.Config.WazuhUsername,
		IndexPattern:   deps.Config.WazuhIndexPattern,
		VerifyTLS:      deps.Config.WazuhVerifyTLS,
		TenantIndexers: append([]wazuh.TenantIndexer(nil), wazuh.DefaultTenantIndexers...),
		TenantGroups:   []wazuh.TenantGroup{},
	}
	if deps.Pool != nil {
		var raw []byte
		if err := deps.Pool.QueryRow(ctx, `SELECT value_json FROM pipeline_configs WHERE key = 'wazuh_config'`).Scan(&raw); err == nil && len(raw) > 0 {
			var saved wazuh.Config
			if json.Unmarshal(raw, &saved) == nil {
				if strings.TrimSpace(saved.IndexerURL) != "" {
					cfg.IndexerURL = strings.TrimRight(strings.TrimSpace(saved.IndexerURL), "/")
				}
				if strings.TrimSpace(saved.Username) != "" {
					cfg.Username = strings.TrimSpace(saved.Username)
				}
				if strings.TrimSpace(saved.IndexPattern) != "" {
					cfg.IndexPattern = strings.TrimSpace(saved.IndexPattern)
				}
				cfg.VerifyTLS = saved.VerifyTLS
				if len(saved.TenantIndexers) > 0 {
					cfg.TenantIndexers = saved.TenantIndexers
				}
				if len(saved.TenantGroups) > 0 {
					cfg.TenantGroups = saved.TenantGroups
				}
			}
		}
	}
	if includeSecret {
		cfg.Password = loadPersistedWazuhPassword(ctx, deps)
	}
	return cfg
}

func mergeWazuhConfig(ctx context.Context, deps Dependencies, override wazuhConfigOverride) wazuh.Config {
	cfg := loadPersistedWazuhConfig(ctx, deps, true)
	if strings.TrimSpace(override.IndexerURL) != "" {
		cfg.IndexerURL = strings.TrimRight(strings.TrimSpace(override.IndexerURL), "/")
	}
	if strings.TrimSpace(override.Username) != "" {
		cfg.Username = strings.TrimSpace(override.Username)
	}
	if override.Password != "" {
		cfg.Password = override.Password
	} else if override.ClearPassword {
		cfg.Password = ""
	}
	if strings.TrimSpace(override.IndexPattern) != "" {
		cfg.IndexPattern = strings.TrimSpace(override.IndexPattern)
	}
	if override.VerifyTLS != nil {
		cfg.VerifyTLS = *override.VerifyTLS
	}
	if len(override.TenantIndexers) > 0 {
		cfg.TenantIndexers = override.TenantIndexers
	}
	if len(override.TenantGroups) > 0 {
		cfg.TenantGroups = override.TenantGroups
	}
	return cfg
}
