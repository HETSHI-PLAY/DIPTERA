package api

import (
	"net/http"
	"strconv"

	"github.com/HETSHI-PLAY/diptera/internal/actor"
	"github.com/HETSHI-PLAY/diptera/internal/audit"
	"github.com/HETSHI-PLAY/diptera/internal/auth"
)

func handleActorSearch(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		q := r.URL.Query()
		limit, _ := strconv.Atoi(q.Get("limit"))
		res, err := actor.Search(r.Context(), deps.Pool, deps.Enricher, deps.Config.NeuropetraURL, actor.SearchParams{
			Query:     q.Get("q"),
			Workspace: q.Get("workspace"),
			Tenant:    q.Get("tenant"),
			Limit:     limit,
		})
		if err != nil {
			writeError(w, &auth.APIError{Status: http.StatusBadRequest, Message: err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, res)
	}
}

func handleActorBackfill(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		res, err := actor.BackfillFromHistory(r.Context(), deps.Pool)
		if err != nil {
			writeError(w, err)
			return
		}
		user := auth.UserFromContext(r.Context())
		if deps.Audit != nil {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID: user.ID, ActorName: user.DisplayName,
				Action: "actor.backfill_executed", ResourceType: "case_indicators",
				After: map[string]any{"scanned": res.ScannedHistory, "inserted": res.InsertedIndicators, "skipped": res.SkippedExisting},
				IPAddress: clientIP(r),
			})
		}
		if deps.Console != nil {
			deps.Console.Log("info", "actor", "Actor backfill executed", map[string]any{"inserted": res.InsertedIndicators, "scanned": res.ScannedHistory})
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "result": res})
	}
}
