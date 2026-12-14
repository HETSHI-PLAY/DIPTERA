package db

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var wazuhIDPattern = regexp.MustCompile(`"_id"\s*:\s*"([^"]+)"`)

// EnqueueJobInput represents a single card submitted in a single or batch "Kirim Semua" request.
type EnqueueJobInput struct {
	ClientID       string         `json:"id"`
	Workspace      string         `json:"workspace"`
	Mode           string         `json:"mode"`
	GPUHostID      string         `json:"gpuProfile"`
	Tenant         string         `json:"tenant"`
	TicketNumber   string         `json:"ticketNumber"`
	IRISCaseID     string         `json:"irisCaseId"`
	RawAlert       string         `json:"rawAlert"`
	Values         map[string]any `json:"values"`
	RepeatOptions  map[string]any `json:"repeatOptions"`
	AutoNumber     *bool          `json:"autoNumber"`
	IsDryRun       *bool          `json:"isDryRun"`
	ForceDuplicate bool           `json:"forceDuplicate"`
	StageOverride  map[string]any `json:"stageModels"`
}

// EnqueueBatchInput represents the payload sent to POST /api/queue/enqueue.
type EnqueueBatchInput struct {
	Workspace  string            `json:"workspace"`
	GPUHostID  string            `json:"gpuProfile"`
	AutoNumber *bool             `json:"autoNumber"`
	IsDryRun   *bool             `json:"isDryRun"`
	Jobs       []EnqueueJobInput `json:"jobs"`
}

// EnqueueItemOutcome captures per-card status without blocking other cards in the batch.
type EnqueueItemOutcome struct {
	Index              int        `json:"index"`
	ClientID           string     `json:"clientId,omitempty"`
	Status             string     `json:"status"` // queued | skipped | error | duplicate_warning
	RunID              string     `json:"runId,omitempty"`
	TicketNumber       string     `json:"ticketNumber,omitempty"`
	GPUHostID          string     `json:"gpuHostId,omitempty"`
	IsDryRun           bool       `json:"isDryRun"`
	Reason             string     `json:"reason,omitempty"`
	Error              string     `json:"error,omitempty"`
	DuplicateRunID     string     `json:"duplicateRunId,omitempty"`
	DuplicateCreatedBy string     `json:"duplicateCreatedBy,omitempty"`
	DuplicateCreatedAt *time.Time `json:"duplicateCreatedAt,omitempty"`
}

// EnqueueBatchResult summarizes independent per-card results.
type EnqueueBatchResult struct {
	OK            bool                 `json:"ok"`
	EnqueuedCount int                  `json:"enqueuedCount"`
	SkippedCount  int                  `json:"skippedCount"`
	DuplicateCount int                 `json:"duplicateCount"`
	FailedCount   int                  `json:"failedCount"`
	Items         []EnqueueItemOutcome `json:"items"`
}

// PipelineRunSummary represents a run row in the server queue view.
type PipelineRunSummary struct {
	ID                  string         `json:"id"`
	Workspace           string         `json:"workspace"`
	Mode                string         `json:"mode"`
	Tenant              string         `json:"tenant"`
	TicketNumber        string         `json:"ticketNumber"`
	IRISCaseID          string         `json:"irisCaseId"`
	CaseName            string         `json:"caseName,omitempty"`
	Classification      string         `json:"classification,omitempty"`
	Severity            string         `json:"severity,omitempty"`
	GPUHostID           string         `json:"gpuHostId"`
	Status              string         `json:"status"`
	CurrentStep         string         `json:"currentStep"`
	IsDryRun            bool           `json:"isDryRun"`
	ErrorSummary        string         `json:"errorSummary,omitempty"`
	StageModelsSnapshot map[string]any `json:"stageModelsSnapshot,omitempty"`
	CreatedByUserID     string         `json:"createdByUserId,omitempty"`
	CreatedByName       string         `json:"createdByName,omitempty"`
	CreatedAt           time.Time      `json:"createdAt"`
	UpdatedAt           time.Time      `json:"updatedAt"`
}

// EnqueueBatch processes each card independently: blank drafts are skipped, duplicates warn cleanly,
// and valid cards receive atomic counters and isolated per-GPU queuing.
func EnqueueBatch(ctx context.Context, pool *pgxpool.Pool, batch EnqueueBatchInput, actorID, actorName string, sandboxMode bool) (EnqueueBatchResult, error) {
	res := EnqueueBatchResult{OK: true, Items: make([]EnqueueItemOutcome, 0, len(batch.Jobs))}
	defaultWS := NormalizeWorkspace(batch.Workspace)
	defaultGPU := normalizeGPUID(batch.GPUHostID)

	for i, job := range batch.Jobs {
		ws := defaultWS
		if strings.TrimSpace(job.Workspace) != "" {
			ws = NormalizeWorkspace(job.Workspace)
		}
		gpu := defaultGPU
		if strings.TrimSpace(job.GPUHostID) != "" {
			gpu = normalizeGPUID(job.GPUHostID)
		}
		mode := "reporting"
		if ws == "asoc" && strings.EqualFold(strings.TrimSpace(job.Mode), "repeating") {
			mode = "repeating"
		}

		rawAlert := strings.TrimSpace(job.RawAlert)
		if rawAlert == "" && job.Values != nil {
			if v, ok := job.Values["field-3"].(string); ok {
				rawAlert = strings.TrimSpace(v)
			}
		}
		if rawAlert == "" {
			res.SkippedCount++
			res.Items = append(res.Items, EnqueueItemOutcome{
				Index:    i,
				ClientID: job.ClientID,
				Status:   "skipped",
				Reason:   "Draft kosong otomatis dilewati",
			})
			continue
		}

		tenant := strings.TrimSpace(job.Tenant)
		if tenant == "" && job.Values != nil {
			if v, ok := job.Values["field-1"].(string); ok {
				tenant = strings.TrimSpace(v)
			}
		}
		if tenant == "" {
			res.FailedCount++
			res.Items = append(res.Items, EnqueueItemOutcome{
				Index:    i,
				ClientID: job.ClientID,
				Status:   "error",
				Error:    "Tenant wajib dipilih",
			})
			continue
		}

		fingerprint := ComputeAlertFingerprint(rawAlert)
		if !job.ForceDuplicate {
			var dupID, dupBy string
			var dupAt time.Time
			err := pool.QueryRow(ctx, `
				SELECT id, COALESCE(created_by_name, 'Analis'), created_at
				FROM pipeline_runs
				WHERE tenant = $1 AND alert_fingerprint = $2
				  AND status NOT IN ('cancelled', 'deleted')
				  AND created_at > NOW() - INTERVAL '24 hours'
				ORDER BY created_at DESC
				LIMIT 1`, tenant, fingerprint).Scan(&dupID, &dupBy, &dupAt)
			if err == nil && dupID != "" {
				res.DuplicateCount++
				res.Items = append(res.Items, EnqueueItemOutcome{
					Index:              i,
					ClientID:           job.ClientID,
					Status:             "duplicate_warning",
					Reason:             fmt.Sprintf("Alert identik sudah diproses di %s oleh %s", dupID, dupBy),
					DuplicateRunID:     dupID,
					DuplicateCreatedBy: dupBy,
					DuplicateCreatedAt: &dupAt,
				})
				continue
			}
		}

		ticket := strings.TrimSpace(job.TicketNumber)
		if ticket == "" && job.Values != nil {
			if v, ok := job.Values["field-0"].(string); ok {
				ticket = strings.TrimSpace(v)
			}
		}
		caseID := strings.TrimSpace(job.IRISCaseID)
		if caseID == "" && job.Values != nil {
			if v, ok := job.Values["field-2"].(string); ok {
				caseID = strings.TrimSpace(v)
			}
		}

		wantAuto := true
		if batch.AutoNumber != nil {
			wantAuto = *batch.AutoNumber
		}
		if job.AutoNumber != nil {
			wantAuto = *job.AutoNumber
		}
		if mode == "reporting" && wantAuto && ticket == "" {
			reserved, err := ReserveCounter(ctx, pool, ReserveCounterInput{
				Workspace:  ws,
				Tenant:     tenant,
				WantTicket: true,
				WantCaseID: false,
			}, actorName)
			if err == nil {
				if ticket == "" && reserved.ReservedTicket != "" {
					ticket = reserved.ReservedTicket
				}
			}
		}

		runID := newRunID()
		stageSnap, _ := json.Marshal(job.StageOverride)
		if len(stageSnap) == 0 || string(stageSnap) == "null" {
			stageSnap = []byte("{}")
		}
		var repJSON any
		if job.RepeatOptions != nil {
			rb, _ := json.Marshal(job.RepeatOptions)
			repJSON = string(rb)
		}

		isDry := sandboxMode
		if !sandboxMode {
			if batch.IsDryRun != nil {
				isDry = *batch.IsDryRun
			}
			if job.IsDryRun != nil {
				isDry = *job.IsDryRun
			}
		}

		const qInsert = `
			INSERT INTO pipeline_runs (
				id, workspace, mode, tenant, ticket_number, iris_case_id,
				alert_fingerprint, gpu_host_id, stage_models_snapshot, repeat_options_json,
				raw_alert, status, current_step, is_dry_run, created_by_user_id, created_by_name
			)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11, 'queued', 'queued', $12, $13, $14)`
		if _, err := pool.Exec(ctx, qInsert,
			runID, ws, mode, tenant, nullIfEmptyStr(ticket), nullIfEmptyStr(caseID),
			fingerprint, gpu, string(stageSnap), repJSON,
			rawAlert, isDry, nullIfEmptyStr(actorID), nullIfEmptyStr(actorName),
		); err != nil {
			res.FailedCount++
			res.Items = append(res.Items, EnqueueItemOutcome{
				Index:    i,
				ClientID: job.ClientID,
				Status:   "error",
				Error:    "Gagal menyimpan job ke antrean server",
			})
			continue
		}

		alertCount := CountRawAlerts(rawAlert)
		if alertCount < 1 {
			alertCount = 1
		}
		_, _ = pool.Exec(ctx, `
			INSERT INTO pipeline_step_logs (run_id, step_key, attempt, status, gpu_used, input_redacted_json)
			VALUES ($1, 'intake_queued', 1, 'ok', $2, $3::jsonb)`,
			runID, gpu, fmt.Sprintf(`{"tenant":%q,"alertBytes":%d,"alertCount":%d}`, tenant, len(rawAlert), alertCount),
		)

		if actorID != "" {
			todayWIB := time.Now().In(wibLocation()).Format("2006-01-02")
			_, _ = pool.Exec(ctx, `
				INSERT INTO user_activity_days (user_id, activity_date, workspace, alerts_submitted, cases_created)
				VALUES ($1, $2, $3, $4, 1)
				ON CONFLICT (user_id, activity_date, workspace)
				DO UPDATE SET
					alerts_submitted = user_activity_days.alerts_submitted + $4,
					cases_created = user_activity_days.cases_created + 1,
					updated_at = NOW()`,
				actorID, todayWIB, ws, alertCount,
			)
		}

		res.EnqueuedCount++
		res.Items = append(res.Items, EnqueueItemOutcome{
			Index:        i,
			ClientID:     job.ClientID,
			Status:       "queued",
			RunID:        runID,
			TicketNumber: ticket,
			GPUHostID:    gpu,
			IsDryRun:     isDry,
		})
	}
	return res, nil
}

// ListQueueRuns returns active and recent pipeline runs optionally filtered by workspace and GPU host.
func ListQueueRuns(ctx context.Context, pool *pgxpool.Pool, workspace, gpuHostID string, limit int) ([]PipelineRunSummary, error) {
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	where := []string{"queue_dismissed_at IS NULL"}
	args := []any{}
	idx := 1

	ws := strings.TrimSpace(strings.ToLower(workspace))
	if ws != "" && ws != "all" {
		where = append(where, fmt.Sprintf("workspace = $%d", idx))
		args = append(args, NormalizeWorkspace(ws))
		idx++
	}
	if gpu := strings.TrimSpace(strings.ToLower(gpuHostID)); gpu != "" && gpu != "all" {
		where = append(where, fmt.Sprintf("gpu_host_id = $%d", idx))
		args = append(args, normalizeGPUID(gpu))
		idx++
	}
	args = append(args, limit)

	q := fmt.Sprintf(`
		SELECT id, workspace, mode, COALESCE(tenant,''), COALESCE(ticket_number,''), COALESCE(iris_case_id,''),
		       COALESCE(case_name,''), COALESCE(classification,''), COALESCE(severity,''),
		       COALESCE(gpu_host_id,'a30'), status, COALESCE(current_step,''), is_dry_run,
		       COALESCE(error_summary,''), stage_models_snapshot, COALESCE(created_by_user_id,''),
		       COALESCE(created_by_name,''), created_at, updated_at
		FROM pipeline_runs
		WHERE %s
		ORDER BY created_at DESC
		LIMIT $%d`, strings.Join(where, " AND "), idx)

	rows, err := pool.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []PipelineRunSummary{}
	for rows.Next() {
		var r PipelineRunSummary
		var snapRaw []byte
		if err := rows.Scan(
			&r.ID, &r.Workspace, &r.Mode, &r.Tenant, &r.TicketNumber, &r.IRISCaseID,
			&r.CaseName, &r.Classification, &r.Severity,
			&r.GPUHostID, &r.Status, &r.CurrentStep, &r.IsDryRun,
			&r.ErrorSummary, &snapRaw, &r.CreatedByUserID, &r.CreatedByName, &r.CreatedAt, &r.UpdatedAt,
		); err != nil {
			return nil, err
		}
		if len(snapRaw) > 0 {
			_ = json.Unmarshal(snapRaw, &r.StageModelsSnapshot)
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// CancelledRunDraft carries the original intake inputs of a cancelled queue job
// so the frontend can restore them back into the editable Queue form.
type CancelledRunDraft struct {
	ID            string         `json:"id"`
	Workspace     string         `json:"workspace"`
	Mode          string         `json:"mode"`
	GPUHostID     string         `json:"gpuHostId"`
	Tenant        string         `json:"tenant"`
	TicketNumber  string         `json:"ticketNumber"`
	IRISCaseID    string         `json:"irisCaseId"`
	RawAlert      string         `json:"rawAlert"`
	RepeatOptions map[string]any `json:"repeatOptions,omitempty"`
	IsDryRun      bool           `json:"isDryRun"`
}

// CancelQueueRun cancels a queued or running job and returns its intake fields for form recovery.
func CancelQueueRun(ctx context.Context, pool *pgxpool.Pool, runID string) (*CancelledRunDraft, bool, error) {
	var d CancelledRunDraft
	var repRaw []byte
	err := pool.QueryRow(ctx, `
		UPDATE pipeline_runs
		SET status = 'cancelled', current_step = 'cancelled', finished_at = NOW(), updated_at = NOW()
		WHERE id = $1 AND status IN ('queued', 'running')
		RETURNING id, workspace, COALESCE(mode,'reporting'), COALESCE(gpu_host_id,'a30'),
		          COALESCE(tenant,''), COALESCE(ticket_number,''), COALESCE(iris_case_id,''),
		          COALESCE(raw_alert,''), repeat_options_json, is_dry_run`, runID).
		Scan(&d.ID, &d.Workspace, &d.Mode, &d.GPUHostID, &d.Tenant, &d.TicketNumber, &d.IRISCaseID, &d.RawAlert, &repRaw, &d.IsDryRun)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	if len(repRaw) > 0 {
		_ = json.Unmarshal(repRaw, &d.RepeatOptions)
	}
	return &d, true, nil
}

// RetryQueueRun requeues a failed, cancelled, or already-queued job idempotently.
func RetryQueueRun(ctx context.Context, pool *pgxpool.Pool, runID string) (bool, error) {
	tag, err := pool.Exec(ctx, `
		UPDATE pipeline_runs
		SET status = 'queued', error_summary = NULL, locked_by = NULL, lease_expires_at = NULL,
		    finished_at = NULL, queue_dismissed_at = NULL, updated_at = NOW()
		WHERE id = $1 AND status IN ('failed', 'cancelled', 'queued')`, runID)
	return tag.RowsAffected() > 0, err
}

// DismissQueueRun hides a non-active run from Antrean Server without deleting database history or DFIR-IRIS cases.
func DismissQueueRun(ctx context.Context, pool *pgxpool.Pool, runID string) (bool, error) {
	tag, err := pool.Exec(ctx, `
		UPDATE pipeline_runs
		SET queue_dismissed_at = NOW(), updated_at = NOW()
		WHERE id = $1
		  AND queue_dismissed_at IS NULL
		  AND status NOT IN ('queued', 'running', 'delivering')`, runID)
	return tag.RowsAffected() > 0, err
}

// PurgeQueueRuns deletes runs for a workspace (or all) and returns deleted row count.
func PurgeQueueRuns(ctx context.Context, pool *pgxpool.Pool, workspace string) (int64, error) {
	ws := strings.TrimSpace(strings.ToLower(workspace))
	if ws == "" || ws == "all" {
		tag, err := pool.Exec(ctx, `DELETE FROM pipeline_runs`)
		return tag.RowsAffected(), err
	}
	tag, err := pool.Exec(ctx, `DELETE FROM pipeline_runs WHERE workspace = $1`, NormalizeWorkspace(ws))
	return tag.RowsAffected(), err
}

// ComputeAlertFingerprint extracts Wazuh _id when present or hashes normalized alert text.
func ComputeAlertFingerprint(rawAlert string) string {
	if m := wazuhIDPattern.FindStringSubmatch(rawAlert); len(m) == 2 && strings.TrimSpace(m[1]) != "" {
		sum := sha256.Sum256([]byte("wazuh_id:" + strings.TrimSpace(m[1])))
		return hex.EncodeToString(sum[:])
	}
	norm := strings.Join(strings.Fields(rawAlert), " ")
	sum := sha256.Sum256([]byte(norm))
	return hex.EncodeToString(sum[:])
}

// CountRawAlerts returns the number of individual alert events enclosed in a raw payload
// (supporting OpenSearch hits.hits, JSON arrays, single JSON objects, sequential JSON streams,
// NDJSON lines, and plain-text fallback).
func CountRawAlerts(raw string) int {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return 0
	}

	var single any
	if err := json.Unmarshal([]byte(trimmed), &single); err == nil {
		return countJSONAlertObjects(single)
	}

	dec := json.NewDecoder(strings.NewReader(trimmed))
	count := 0
	streamOK := true
	for dec.More() {
		var val any
		if err := dec.Decode(&val); err != nil {
			streamOK = false
			break
		}
		count += countJSONAlertObjects(val)
	}

	if !streamOK || count == 0 {
		salvaged := 0
		for _, line := range strings.Split(trimmed, "\n") {
			lt := strings.TrimSpace(line)
			if lt == "" || (!strings.HasPrefix(lt, "{") && !strings.HasPrefix(lt, "[")) {
				continue
			}
			var val any
			if err := json.Unmarshal([]byte(lt), &val); err == nil {
				salvaged += countJSONAlertObjects(val)
			}
		}
		if salvaged > count {
			count = salvaged
		}
	}

	if count > 0 {
		return count
	}
	return 1
}

func countJSONAlertObjects(val any) int {
	switch tv := val.(type) {
	case []any:
		total := 0
		for _, item := range tv {
			total += countJSONAlertObjects(item)
		}
		return total
	case map[string]any:
		if hitsWrap, ok := tv["hits"].(map[string]any); ok {
			if hitList, ok := hitsWrap["hits"].([]any); ok {
				return len(hitList)
			}
		}
		return 1
	default:
		return 0
	}
}

func normalizeGPUID(raw string) string {
	g := strings.ToLower(strings.TrimSpace(raw))
	if g == "" {
		return "a30"
	}
	return g
}

func newRunID() string {
	buf := make([]byte, 5)
	_, _ = rand.Read(buf)
	return "run_" + time.Now().UTC().Format("20060102150405") + "_" + hex.EncodeToString(buf)
}

func wibLocation() *time.Location {
	return time.FixedZone("WIB", 7*3600)
}
