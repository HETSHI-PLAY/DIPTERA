package api

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/HETSHI-PLAY/diptera/internal/approval"
	"github.com/HETSHI-PLAY/diptera/internal/audit"
	"github.com/HETSHI-PLAY/diptera/internal/auth"
	"github.com/HETSHI-PLAY/diptera/internal/delivery"
	"github.com/go-chi/chi/v5"
)

func handleApprovalsList(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Approvals == nil {
			return
		}
		q := r.URL.Query()
		limit, _ := strconv.Atoi(q.Get("limit"))
		offset, _ := strconv.Atoi(q.Get("offset"))
		if limit <= 0 {
			limit = 10
		}
		if offset < 0 {
			offset = 0
		}
		res, err := deps.Approvals.ListFiltered(r.Context(), approval.ApprovalListFilter{
			Workspace:      q.Get("workspace"),
			Status:         q.Get("status"),
			Query:          q.Get("q"),
			Tenant:         q.Get("tenant"),
			Severity:       q.Get("severity"),
			Classification: q.Get("classification"),
			Creator:        q.Get("creator"),
			From:           q.Get("from"),
			To:             q.Get("to"),
			SortBy:         q.Get("sortBy"),
			SortDir:        q.Get("sortDir"),
			Limit:          limit,
			Offset:         offset,
		})
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, res)
	}
}

func handleApprovalGet(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Approvals == nil {
			return
		}
		item, err := deps.Approvals.Get(r.Context(), chi.URLParam(r, "id"))
		if err != nil {
			writeError(w, err)
			return
		}
		if item == nil {
			writeError(w, &auth.APIError{Status: http.StatusNotFound, Message: "Approval tidak ditemukan"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "approval": item})
	}
}

func handleApprovalUpdateInline(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Approvals == nil {
			return
		}
		user := auth.UserFromContext(r.Context())
		var body approval.InlineUpdateInput
		if err := decodeJSON(w, r, &body, batchMaxBodyBytes); err != nil {
			writeError(w, err)
			return
		}
		updated, err := deps.Approvals.UpdateInline(r.Context(), chi.URLParam(r, "id"), body, user.ID, user.DisplayName, clientIP(r))
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "approval": updated})
	}
}

func handleApprovalClassificationSync(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Approvals == nil {
			return
		}
		user := auth.UserFromContext(r.Context())
		var body struct {
			Classification string `json:"classification"`
			Severity       string `json:"severity"`
		}
		if err := decodeJSON(w, r, &body, defaultMaxBodyBytes); err != nil {
			writeError(w, err)
			return
		}
		in := approval.InlineUpdateInput{}
		if strings.TrimSpace(body.Classification) != "" {
			in.Classification = &body.Classification
		}
		if strings.TrimSpace(body.Severity) != "" {
			in.Severity = &body.Severity
		}
		updated, err := deps.Approvals.UpdateInline(r.Context(), chi.URLParam(r, "id"), in, user.ID, user.DisplayName, clientIP(r))
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "approval": updated})
	}
}

func handleApprovalDecide(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Approvals == nil {
			return
		}
		user := auth.UserFromContext(r.Context())
		var body approval.DecideInput
		if err := decodeJSON(w, r, &body, defaultMaxBodyBytes); err != nil {
			writeError(w, err)
			return
		}
		res, err := deps.Approvals.Decide(r.Context(), chi.URLParam(r, "id"), body, user.ID, user.DisplayName, clientIP(r))
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "approval": res})
	}
}

func handleApprovalCheckDeadlines(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.DeadlineSched == nil {
			return
		}
		res, err := deps.DeadlineSched.ProcessExpiredApprovals(r.Context(), time.Now())
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "result": res})
	}
}

func handleApprovalDelete(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Approvals == nil {
			return
		}
		user := auth.UserFromContext(r.Context())
		var body struct {
			ConfirmPhrase string `json:"confirmPhrase"`
		}
		_ = decodeJSON(w, r, &body, defaultMaxBodyBytes)
		if strings.TrimSpace(body.ConfirmPhrase) == "" {
			body.ConfirmPhrase = r.URL.Query().Get("confirmPhrase")
		}
		res, err := deps.Approvals.DeleteCase(r.Context(), chi.URLParam(r, "id"), body.ConfirmPhrase, user.ID, user.DisplayName, clientIP(r))
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, res)
	}
}

func handleApprovalCancel(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Approvals == nil {
			return
		}
		user := auth.UserFromContext(r.Context())
		var body struct {
			ConfirmPhrase string `json:"confirmPhrase"`
		}
		_ = decodeJSON(w, r, &body, defaultMaxBodyBytes)
		if strings.TrimSpace(body.ConfirmPhrase) == "" {
			body.ConfirmPhrase = r.URL.Query().Get("confirmPhrase")
		}
		res, err := deps.Approvals.CancelCase(r.Context(), chi.URLParam(r, "id"), body.ConfirmPhrase, user.ID, user.DisplayName, clientIP(r))
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, res)
	}
}

func handleApprovalPurge(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Approvals == nil {
			return
		}
		user := auth.UserFromContext(r.Context())
		var body struct {
			Workspace     string `json:"workspace"`
			Status        string `json:"status"`
			ConfirmPhrase string `json:"confirmPhrase"`
		}
		if err := decodeJSON(w, r, &body, defaultMaxBodyBytes); err != nil {
			writeError(w, err)
			return
		}
		res, err := deps.Approvals.Purge(r.Context(), body.Workspace, body.Status, body.ConfirmPhrase, user.ID, user.DisplayName, clientIP(r))
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "result": res})
	}
}

func handleRunDeliveryList(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Delivery == nil {
			return
		}
		runID := chi.URLParam(r, "id")
		items, err := deps.Delivery.ListChannelStates(r.Context(), runID)
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"runId": runID, "items": items})
	}
}

func handleRunDeliveryRetry(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.Delivery == nil {
			return
		}
		user := auth.UserFromContext(r.Context())
		runID := chi.URLParam(r, "id")
		channel := chi.URLParam(r, "channel")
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
				ActorID:      user.ID,
				ActorName:    user.DisplayName,
				Action:       "delivery.channel_retried",
				ResourceType: "pipeline_run",
				ResourceID:   runID,
				After:        map[string]any{"channel": channel, "status": res.Status},
				IPAddress:    clientIP(r),
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "channel": res})
	}
}

func handleGoogleOAuthStatus(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if deps.GoogleOAuth == nil {
			writeJSON(w, http.StatusOK, delivery.GoogleOAuthStatus{})
			return
		}
		writeJSON(w, http.StatusOK, deps.GoogleOAuth.Status(r.Context()))
	}
}

func handleGoogleOAuthSaveConfig(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.GoogleOAuth == nil {
			return
		}
		user := auth.UserFromContext(r.Context())
		var body delivery.GoogleOAuthClientConfig
		if err := decodeJSON(w, r, &body, defaultMaxBodyBytes); err != nil {
			writeError(w, err)
			return
		}
		if err := deps.GoogleOAuth.SaveClientConfig(r.Context(), body, user.DisplayName); err != nil {
			writeError(w, &auth.APIError{Status: http.StatusBadRequest, Message: err.Error()})
			return
		}
		if deps.Audit != nil {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID:      user.ID,
				ActorName:    user.DisplayName,
				Action:       "integration.google_config_updated",
				ResourceType: "encrypted_secret",
				ResourceID:   "google_oauth_client",
				IPAddress:    clientIP(r),
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "status": deps.GoogleOAuth.Status(r.Context())})
	}
}

func handleGoogleOAuthAuthURL(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if deps.GoogleOAuth == nil {
			writeError(w, &auth.APIError{Status: http.StatusServiceUnavailable, Message: "Google OAuth manager belum aktif"})
			return
		}
		u, err := deps.GoogleOAuth.BuildAuthURL(r.Context())
		if err != nil {
			writeError(w, &auth.APIError{Status: http.StatusBadRequest, Message: err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "url": u})
	}
}

func handleGoogleOAuthCallback(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if deps.GoogleOAuth == nil {
			writeError(w, &auth.APIError{Status: http.StatusServiceUnavailable, Message: "Google OAuth manager belum aktif"})
			return
		}
		q := r.URL.Query()
		if errStr := q.Get("error"); errStr != "" {
			writeError(w, &auth.APIError{Status: http.StatusBadRequest, Message: "Google OAuth ditolak: " + errStr})
			return
		}
		st, err := deps.GoogleOAuth.HandleCallback(r.Context(), q.Get("state"), q.Get("code"))
		if err != nil {
			writeError(w, &auth.APIError{Status: http.StatusBadRequest, Message: err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "status": st})
	}
}

func handleGoogleOAuthDisconnect(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) || deps.GoogleOAuth == nil {
			return
		}
		user := auth.UserFromContext(r.Context())
		if err := deps.GoogleOAuth.Disconnect(r.Context()); err != nil {
			writeError(w, err)
			return
		}
		if deps.Audit != nil {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID:      user.ID,
				ActorName:    user.DisplayName,
				Action:       "integration.google_disconnected",
				ResourceType: "encrypted_secret",
				ResourceID:   "google_oauth_tokens",
				IPAddress:    clientIP(r),
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	}
}
