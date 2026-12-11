package approval

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/HETSHI-PLAY/diptera/internal/ai"
	"github.com/HETSHI-PLAY/diptera/internal/audit"
	"github.com/HETSHI-PLAY/diptera/internal/auth"
	"github.com/HETSHI-PLAY/diptera/internal/config"
	"github.com/HETSHI-PLAY/diptera/internal/console"
	"github.com/HETSHI-PLAY/diptera/internal/db"
	"github.com/HETSHI-PLAY/diptera/internal/delivery"
	"github.com/HETSHI-PLAY/diptera/internal/iris"
	"github.com/HETSHI-PLAY/diptera/internal/pipeline"
	"github.com/HETSHI-PLAY/diptera/internal/sse"
	"github.com/HETSHI-PLAY/diptera/internal/stats"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var casePrefixRe = regexp.MustCompile(`^(?:\[[^\]]+\]\s*)+`)

// ApprovalCounts summarizes approval queue counts across states.
type ApprovalCounts struct {
	Pending   int `json:"pending"`
	Approved  int `json:"approved"`
	Rejected  int `json:"rejected"`
	Expired   int `json:"expired"`
	Cancelled int `json:"cancelled"`
}

// ApprovalItem represents one approval record with optional post-approval channel states.
type ApprovalItem struct {
	ID               string                  `json:"id"`
	Workspace        string                  `json:"workspace"`
	Status           string                  `json:"status"`
	JobID            string                  `json:"jobId,omitempty"`
	IRISCaseID       string                  `json:"irisCaseId,omitempty"`
	CaseName         string                  `json:"caseName,omitempty"`
	Tenant           string                  `json:"tenant,omitempty"`
	Severity         string                  `json:"severity,omitempty"`
	CreatedByUserID  string                  `json:"createdByUserId,omitempty"`
	CreatedByName    string                  `json:"createdByName,omitempty"`
	DecidedByUserID  string                  `json:"decidedByUserId,omitempty"`
	DecidedBy        string                  `json:"decidedBy,omitempty"`
	DecidedAt        *time.Time              `json:"decidedAt,omitempty"`
	Decision         string                  `json:"decision,omitempty"`
	Reason           string                  `json:"reason,omitempty"`
	DeadlineAt       *time.Time              `json:"deadlineAt,omitempty"`
	ExpiredAt        *time.Time              `json:"expiredAt,omitempty"`
	RevisionCount    int                     `json:"revisionCount"`
	Data             map[string]any          `json:"data"`
	DeliveryChannels []delivery.ChannelState `json:"deliveryChannels,omitempty"`
	CreatedAt        time.Time               `json:"createdAt"`
	UpdatedAt        time.Time               `json:"updatedAt"`
}

// ApprovalListResult mirrors the approval queue API response.
type ApprovalListResult struct {
	Items  []ApprovalItem `json:"items"`
	Total  int            `json:"total"`
	Limit  int            `json:"limit"`
	Offset int            `json:"offset"`
	Counts ApprovalCounts `json:"counts"`
}

// InlineUpdateInput allows analysts/leads to edit Markdown, Classification, or Severity inline before approving.
type InlineUpdateInput struct {
	ReportMarkdown *string `json:"reportMarkdown"`
	Classification *string `json:"classification"`
	Severity       *string `json:"severity"`
}

// DecideInput represents approve, reject, or reject+AI-revision requests.
type DecideInput struct {
	Decision     string `json:"decision"`
	Reason       string `json:"reason"`
	ReviseWithAI bool   `json:"reviseWithAi"`
	Sync         bool   `json:"sync"`
}

// Service implements Diptera v3 native approvals, inline IRIS sync, AI revision, 3FA delete/purge, and delivery orchestration.
type Service struct {
	pool      *pgxpool.Pool
	cfg       config.Config
	sandboxFn func() bool
	iris      *iris.Client
	delivery  *delivery.Orchestrator
	sched     *ai.GPUScheduler
	ollama    *ai.OllamaClient
	audit     *audit.Recorder
	sseHub    *sse.Hub
	worker    *pipeline.Worker
	console   *console.RingBuffer

	bgWg sync.WaitGroup
}

// SetWorker wires pipeline.Worker for active run cancellation during 3FA delete/purge.
func (s *Service) SetWorker(w *pipeline.Worker) {
	if s != nil {
		s.worker = w
	}
}

// SetConsole wires console.RingBuffer for operational error & revision logging.
func (s *Service) SetConsole(c *console.RingBuffer) {
	if s != nil {
		s.console = c
	}
}

// SetSandboxResolver wires a dynamic global sandbox lookup.
func (s *Service) SetSandboxResolver(fn func() bool) {
	if s != nil {
		s.sandboxFn = fn
	}
}

func (s *Service) isSandbox() bool {
	if s != nil && s.sandboxFn != nil {
		return s.sandboxFn()
	}
	if s != nil {
		return s.cfg.SandboxMode
	}
	return true
}

func (s *Service) isRunDry(ctx context.Context, cur *ApprovalItem) bool {
	if s.isSandbox() {
		return true
	}
	if cur != nil && cur.Data != nil {
		if v, ok := cur.Data["isDryRun"].(bool); ok {
			return v
		}
	}
	if cur != nil && cur.JobID != "" && s.pool != nil {
		var runDry bool
		if err := s.pool.QueryRow(ctx, `SELECT is_dry_run FROM pipeline_runs WHERE id = $1`, cur.JobID).Scan(&runDry); err == nil {
			return runDry
		}
	}
	return false
}

// NewService creates an Approval Service.
func NewService(
	pool *pgxpool.Pool,
	cfg config.Config,
	irisClient *iris.Client,
	deliv *delivery.Orchestrator,
	sched *ai.GPUScheduler,
	ollama *ai.OllamaClient,
	aud *audit.Recorder,
	sseHub *sse.Hub,
) *Service {
	return &Service{
		pool:     pool,
		cfg:      cfg,
		iris:     irisClient,
		delivery: deliv,
		sched:    sched,
		ollama:   ollama,
		audit:    aud,
		sseHub:   sseHub,
	}
}

// Wait waits for any detached async post-approval delivery goroutines on shutdown.
func (s *Service) Wait() {
	if s != nil {
		s.bgWg.Wait()
	}
}

// ApprovalListFilter controls filtering, sorting, and pagination on approvals.
type ApprovalListFilter struct {
	Workspace      string
	Status         string
	Query          string
	Tenant         string
	Severity       string
	Classification string
	Creator        string
	From           string
	To             string
	SortBy         string // "time" | "case" | "severity"
	SortDir        string // "desc" | "asc"
	Limit          int
	Offset         int
}

// List queries approvals filtered by workspace, status, and search query, plus status counts.
func (s *Service) List(ctx context.Context, workspace, status, qStr string, limit int) (ApprovalListResult, error) {
	return s.ListPaginated(ctx, workspace, status, qStr, limit, 0)
}

// ListPaginated queries approvals with server-side limit/offset pagination, filtered total count, and workspace status counts.
func (s *Service) ListPaginated(ctx context.Context, workspace, status, qStr string, limit, offset int) (ApprovalListResult, error) {
	return s.ListFiltered(ctx, ApprovalListFilter{
		Workspace: workspace,
		Status:    status,
		Query:     qStr,
		Limit:     limit,
		Offset:    offset,
	})
}

func buildApprovalQueryParts(f ApprovalListFilter) (string, string, []any, int) {
	where := []string{"1=1"}
	args := []any{}
	idx := 1

	ws := strings.ToLower(strings.TrimSpace(f.Workspace))
	if ws != "" && ws != "all" {
		where = append(where, fmt.Sprintf("workspace = $%d", idx))
		args = append(args, db.NormalizeWorkspace(ws))
		idx++
	}
	st := strings.ToLower(strings.TrimSpace(f.Status))
	if st == "expired" {
		where = append(where, "status IN ('expired', 'expired_preserved')")
	} else if st == "rejected" {
		where = append(where, "status IN ('rejected', 'denied')")
	} else if st != "" && st != "all" {
		where = append(where, fmt.Sprintf("status = $%d", idx))
		args = append(args, st)
		idx++
	}
	if t := strings.TrimSpace(f.Tenant); t != "" && !strings.EqualFold(t, "all") {
		where = append(where, fmt.Sprintf("LOWER(COALESCE(tenant,'')) = LOWER($%d)", idx))
		args = append(args, t)
		idx++
	}
	if sev := strings.TrimSpace(f.Severity); sev != "" && !strings.EqualFold(sev, "all") {
		where = append(where, fmt.Sprintf("LOWER(COALESCE(severity,'')) = LOWER($%d)", idx))
		args = append(args, sev)
		idx++
	}
	if cls := strings.ToLower(strings.TrimSpace(f.Classification)); cls != "" && cls != "all" {
		clsExpr := "LOWER(COALESCE(data->>'classification', data->>'lockedClassification', ''))"
		if cls == "tp" || strings.Contains(cls, "true") {
			where = append(where, clsExpr+" LIKE '%true%'")
		} else if cls == "fp" || strings.Contains(cls, "false") {
			where = append(where, clsExpr+" LIKE '%false%'")
		}
	}
	if cr := strings.TrimSpace(f.Creator); cr != "" && !strings.EqualFold(cr, "all") {
		if strings.EqualFold(cr, "unknown") {
			where = append(where, "(COALESCE(created_by_name,'') = '' AND COALESCE(created_by_user_id,'') = '')")
		} else {
			where = append(where, fmt.Sprintf("(LOWER(COALESCE(created_by_user_id,'')) = LOWER($%d) OR LOWER(COALESCE(created_by_name,'')) LIKE LOWER($%d))", idx, idx+1))
			args = append(args, cr, "%"+cr+"%")
			idx += 2
		}
	}
	if fromTS, ok := db.ParseFlexibleWIBTime(f.From); ok {
		where = append(where, fmt.Sprintf("created_at >= $%d", idx))
		args = append(args, fromTS)
		idx++
	}
	if toTS, ok := db.ParseFlexibleWIBTime(f.To); ok {
		where = append(where, fmt.Sprintf("created_at <= $%d", idx))
		args = append(args, toTS)
		idx++
	}
	if q := strings.TrimSpace(f.Query); q != "" {
		where = append(where, fmt.Sprintf(`(
			LOWER(COALESCE(case_name,'')) LIKE LOWER($%d) OR
			LOWER(COALESCE(iris_case_id,'')) LIKE LOWER($%d) OR
			LOWER(COALESCE(tenant,'')) LIKE LOWER($%d) OR
			LOWER(COALESCE(created_by_name,'')) LIKE LOWER($%d) OR
			LOWER(COALESCE(data->>'ticketNumber','')) LIKE LOWER($%d)
		)`, idx, idx, idx, idx, idx))
		args = append(args, "%"+q+"%")
		idx++
	}

	dir := "DESC"
	if strings.EqualFold(strings.TrimSpace(f.SortDir), "asc") {
		dir = "ASC"
	}
	var orderSQL string
	switch strings.ToLower(strings.TrimSpace(f.SortBy)) {
	case "case", "iris":
		orderSQL = fmt.Sprintf("NULLIF(regexp_replace(COALESCE(iris_case_id,''), '[^0-9]', '', 'g'), '')::bigint %s NULLS LAST, created_at %s", dir, dir)
	case "severity":
		orderSQL = fmt.Sprintf("CASE LOWER(COALESCE(severity,'')) WHEN 'critical' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 WHEN 'low' THEN 1 ELSE 0 END %s, created_at DESC", dir)
	default:
		orderSQL = fmt.Sprintf("created_at %s", dir)
	}
	return strings.Join(where, " AND "), orderSQL, args, idx
}

// ListFiltered queries approvals with full v2-parity filtering, safe allowlisted sorting, and pagination.
func (s *Service) ListFiltered(ctx context.Context, f ApprovalListFilter) (ApprovalListResult, error) {
	limit := f.Limit
	if limit <= 0 || limit > 200 {
		limit = 10
	}
	offset := f.Offset
	if offset < 0 {
		offset = 0
	}
	res := ApprovalListResult{Items: []ApprovalItem{}, Limit: limit, Offset: offset}

	whereSQL, orderSQL, args, idx := buildApprovalQueryParts(f)
	countQ := fmt.Sprintf(`SELECT COUNT(*) FROM approvals WHERE %s`, whereSQL)
	if err := s.pool.QueryRow(ctx, countQ, args...).Scan(&res.Total); err != nil {
		return res, err
	}

	queryArgs := append(append([]any(nil), args...), limit, offset)
	sqlQ := fmt.Sprintf(`
		SELECT id, workspace, status, COALESCE(job_id,''), COALESCE(iris_case_id,''), COALESCE(case_name,''),
		       COALESCE(tenant,''), COALESCE(severity,''), COALESCE(created_by_user_id,''), COALESCE(created_by_name,''),
		       COALESCE(decided_by_user_id,''), COALESCE(decided_by,''), decided_at, COALESCE(decision,''),
		       COALESCE(reason,''), deadline_at, expired_at, revision_count, data, created_at, updated_at
		FROM approvals
		WHERE %s
		ORDER BY %s
		LIMIT $%d OFFSET $%d`, whereSQL, orderSQL, idx, idx+1)

	rows, err := s.pool.Query(ctx, sqlQ, queryArgs...)
	if err != nil {
		return res, err
	}
	defer rows.Close()

	for rows.Next() {
		item, scanErr := scanApprovalRow(rows)
		if scanErr != nil {
			return res, scanErr
		}
		res.Items = append(res.Items, item)
	}
	if err := rows.Err(); err != nil {
		return res, err
	}

	ws := strings.ToLower(strings.TrimSpace(f.Workspace))
	countWhere := ""
	countArgs := []any{}
	if ws != "" && ws != "all" {
		countWhere = " WHERE workspace = $1"
		countArgs = append(countArgs, db.NormalizeWorkspace(ws))
	}
	cRows, err := s.pool.Query(ctx, `SELECT status, COUNT(*) FROM approvals`+countWhere+` GROUP BY status`, countArgs...)
	if err == nil {
		for cRows.Next() {
			var k string
			var cnt int
			if cRows.Scan(&k, &cnt) == nil {
				switch k {
				case "pending", "revising":
					res.Counts.Pending += cnt
				case "approved":
					res.Counts.Approved += cnt
				case "rejected", "denied":
					res.Counts.Rejected += cnt
				case "expired", "expired_preserved":
					res.Counts.Expired += cnt
				case "cancelled":
					res.Counts.Cancelled += cnt
				}
			}
		}
		cRows.Close()
	}
	return res, nil
}

// Get returns one approval record with its post-approval channel delivery states.
func (s *Service) Get(ctx context.Context, id string) (*ApprovalItem, error) {
	row := s.pool.QueryRow(ctx, `
		SELECT id, workspace, status, COALESCE(job_id,''), COALESCE(iris_case_id,''), COALESCE(case_name,''),
		       COALESCE(tenant,''), COALESCE(severity,''), COALESCE(created_by_user_id,''), COALESCE(created_by_name,''),
		       COALESCE(decided_by_user_id,''), COALESCE(decided_by,''), decided_at, COALESCE(decision,''),
		       COALESCE(reason,''), deadline_at, expired_at, revision_count, data, created_at, updated_at
		FROM approvals WHERE id = $1`, id)
	item, err := scanApprovalRow(row)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	if item.JobID != "" && s.delivery != nil {
		if ch, chErr := s.delivery.ListChannelStates(ctx, item.JobID); chErr == nil {
			item.DeliveryChannels = ch
		}
	}
	return &item, nil
}

// UpdateInline saves Markdown edits or Classification/Severity overrides, syncs DFIR-IRIS & history, and audits diffs.
func (s *Service) UpdateInline(ctx context.Context, id string, in InlineUpdateInput, actorID, actorName, ip string) (*ApprovalItem, error) {
	cur, err := s.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	if cur == nil {
		return nil, &auth.APIError{Status: 404, Message: "Approval tidak ditemukan"}
	}
	if cur.Status != "pending" && cur.Status != "revising" && cur.Status != "expired" && cur.Status != "expired_preserved" {
		return nil, &auth.APIError{Status: 409, Message: "Hanya approval berstatus pending atau kedaluwarsa yang dapat diedit"}
	}

	before := map[string]any{
		"severity":       cur.Severity,
		"classification": cur.Data["classification"],
		"caseName":       cur.CaseName,
	}

	newMD, _ := cur.Data["reportMarkdown"].(string)
	if in.ReportMarkdown != nil && strings.TrimSpace(*in.ReportMarkdown) != "" {
		newMD = pipeline.RefangIndicators(strings.TrimSpace(*in.ReportMarkdown))
	}

	newCls, _ := cur.Data["classification"].(string)
	if strings.TrimSpace(newCls) == "" {
		newCls = "True Positive"
	}
	if in.Classification != nil && strings.TrimSpace(*in.Classification) != "" {
		c := strings.TrimSpace(*in.Classification)
		switch strings.ToLower(c) {
		case "tp", "true positive":
			newCls = "True Positive"
		case "fp", "false positive":
			newCls = "False Positive"
		default:
			newCls = c
		}
	}

	newSev := nonEmptyStr(cur.Severity, "Medium")
	if in.Severity != nil && strings.TrimSpace(*in.Severity) != "" {
		newSev = normalizeSeverity(*in.Severity)
	}

	newCaseName := RecomputeCaseName(cur.CaseName, newSev, newCls)
	newMD = syncMarkdownClassification(newMD, newCls)

	cur.Data["reportMarkdown"] = newMD
	cur.Data["markdown"] = newMD
	cur.Data["classification"] = newCls
	cur.Data["reportClassification"] = newCls
	cur.Data["lockedClassification"] = newCls
	dataBytes, _ := json.Marshal(cur.Data)

	_, err = s.pool.Exec(ctx, `
		UPDATE approvals SET case_name = $1, severity = $2, data = $3::jsonb, updated_at = NOW() WHERE id = $4`,
		newCaseName, newSev, string(dataBytes), id)
	if err != nil {
		return nil, err
	}

	if cur.JobID != "" {
		_, _ = s.pool.Exec(ctx, `
			UPDATE pipeline_runs SET case_name = $1, severity = $2, classification = $3, report_markdown = $4, updated_at = NOW() WHERE id = $5`,
			newCaseName, newSev, newCls, newMD, cur.JobID)
		_, _ = s.pool.Exec(ctx, `
			UPDATE history_entries
			SET case_name = $1, severity = $2,
			    data = jsonb_set(jsonb_set(jsonb_set(data, '{reportMarkdown}', to_jsonb($3::text)), '{markdown}', to_jsonb($3::text)), '{reportClassification}', to_jsonb($4::text)),
			    updated_at = NOW()
			WHERE id = $5`, newCaseName, newSev, newMD, newCls, cur.JobID)
		_, _ = s.pool.Exec(ctx, `UPDATE case_indicators SET classification = $1, severity = $2 WHERE run_id = $3`, newCls, newSev, cur.JobID)
	}

	if cur.IRISCaseID != "" && s.iris != nil {
		irisCtx := iris.WithWorkspace(iris.WithDryRun(ctx, s.isRunDry(ctx, cur)), cur.Workspace)
		statusID := 3
		if strings.EqualFold(newCls, "False Positive") {
			statusID = 1
		}
		if sErr := s.iris.UpdateCaseSummary(irisCtx, cur.IRISCaseID, newMD); sErr != nil {
			return nil, &auth.APIError{Status: 502, Message: "Sinkronisasi summary DFIR-IRIS gagal: " + sErr.Error()}
		}
		if mErr := s.iris.UpdateCaseMetadata(irisCtx, cur.IRISCaseID, newCaseName, severityToID(newSev), statusID); mErr != nil {
			return nil, &auth.APIError{Status: 502, Message: "Sinkronisasi klasifikasi DFIR-IRIS gagal: " + mErr.Error()}
		}
	}

	action := "approval.edited"
	if in.Classification != nil || in.Severity != nil {
		action = "approval.classification_synced"
	}
	if s.audit != nil {
		_ = s.audit.Record(ctx, audit.Entry{
			ActorID:      actorID,
			ActorName:    actorName,
			Action:       action,
			ResourceType: "approval",
			ResourceID:   id,
			Before:       before,
			After: map[string]any{
				"severity":       newSev,
				"classification": newCls,
				"caseName":       newCaseName,
			},
			IPAddress: ip,
		})
	}
	if s.sseHub != nil {
		s.sseHub.Publish("approval.updated", map[string]any{"approvalId": id, "caseName": newCaseName, "severity": newSev, "classification": newCls})
	}
	return s.Get(ctx, id)
}

// Decide executes an atomic approval decision: Approve (+ idempotent delivery), Reject, or Reject + Revisi AI.
func (s *Service) Decide(ctx context.Context, id string, in DecideInput, actorID, actorName, ip string) (*ApprovalItem, error) {
	dec := strings.ToLower(strings.TrimSpace(in.Decision))
	reviseWithAI := in.ReviseWithAI || dec == "revise"

	switch dec {
	case "approve", "approved":
		dec = "approved"
	case "reject", "rejected", "denied", "revise":
		if reviseWithAI {
			return s.runAIRevision(ctx, id, in.Reason, actorID, actorName, ip)
		}
		dec = "rejected"
	default:
		return nil, &auth.APIError{Status: 400, Message: "Decision harus approve, reject, atau revise"}
	}

	if dec == "rejected" && strings.TrimSpace(in.Reason) == "" {
		return nil, &auth.APIError{Status: 400, Message: "Alasan penolakan wajib diisi"}
	}

	cur, err := s.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	if cur == nil {
		return nil, &auth.APIError{Status: 404, Message: "Approval tidak ditemukan"}
	}

	// Atomic compare-and-swap on pending/expired status prevents concurrent double-approval races.
	tag, err := s.pool.Exec(ctx, `
		UPDATE approvals
		SET status = $1, decision = $1, reason = NULLIF($2,''),
		    decided_by_user_id = $3, decided_by = $4, decided_at = NOW(), updated_at = NOW()
		WHERE id = $5 AND status IN ('pending', 'expired', 'expired_preserved')`,
		dec, strings.TrimSpace(in.Reason), nullIfEmptyStr(actorID), nonEmptyStr(actorName, "Reviewer"), id)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, &auth.APIError{Status: 409, Message: "Approval sudah diproses"}
	}

	durMS := time.Since(cur.CreatedAt).Milliseconds()
	if durMS < 0 {
		durMS = 0
	}

	if dec == "approved" {
		if actorID != "" {
			todayWIB := stats.TodayWIBKey(time.Now())
			_, _ = s.pool.Exec(ctx, `
				INSERT INTO user_activity_days (user_id, activity_date, workspace, reviews_completed, review_duration_ms_total, updated_at)
				VALUES ($1, $2, $3, 1, $4, NOW())
				ON CONFLICT (user_id, activity_date, workspace) DO UPDATE SET
					reviews_completed = user_activity_days.reviews_completed + 1,
					review_duration_ms_total = user_activity_days.review_duration_ms_total + EXCLUDED.review_duration_ms_total,
					updated_at = NOW()`,
				actorID, todayWIB, cur.Workspace, durMS)
		}
		if cur.JobID != "" {
			_, _ = s.pool.Exec(ctx, `UPDATE pipeline_runs SET status = 'delivering', current_step = 'delivering', updated_at = NOW() WHERE id = $1`, cur.JobID)
			_, _ = s.pool.Exec(ctx, `
				UPDATE history_entries
				SET approval_status = 'approved', status = 'delivering',
				    reviewed_by_user_id = $1, reviewed_by_name = $2, reviewed_at = NOW(), updated_at = NOW()
				WHERE id = $3`, nullIfEmptyStr(actorID), nonEmptyStr(actorName, "Reviewer"), cur.JobID)
		}
		if s.audit != nil {
			_ = s.audit.Record(ctx, audit.Entry{
				ActorID:      actorID,
				ActorName:    actorName,
				Action:       "approval.approved",
				ResourceType: "approval",
				ResourceID:   id,
				After:        map[string]any{"jobId": cur.JobID, "irisCaseId": cur.IRISCaseID, "reviewDurationMs": durMS},
				Reason:       in.Reason,
				IPAddress:    ip,
			})
		}
		if _, rejErr := s.pool.Exec(ctx, `
			UPDATE rejections
			SET status = 'completed',
			    completed_by_user_id = $1,
			    completed_by = $2,
			    updated_at = NOW()
			WHERE (approval_id = $3 OR ($4 <> '' AND job_id = $4))
			  AND status = 'open'`, nullIfEmptyStr(actorID), nonEmptyStr(actorName, "Reviewer"), id, cur.JobID); rejErr != nil && s.console != nil {
			s.console.Log("warn", "approval", fmt.Sprintf("Gagal menutup rejection terkait approval %s: %v", id, rejErr), map[string]any{"approvalId": id})
		}
		if s.sseHub != nil {
			s.sseHub.Publish("approval.decided", map[string]any{
				"approvalId": id,
				"decision":   "approved",
				"status":     "approved",
				"runId":      cur.JobID,
				"irisCaseId": cur.IRISCaseID,
				"caseName":   cur.CaseName,
				"tenant":     cur.Tenant,
				"workspace":  cur.Workspace,
				"decidedBy":  nonEmptyStr(actorName, "Reviewer"),
			})
			s.sseHub.Publish("rejection.updated", map[string]any{"approvalId": id, "status": "completed"})
		}

		if cur.JobID != "" && s.delivery != nil {
			if in.Sync {
				_, _ = s.delivery.DeliverRunChannels(ctx, cur.JobID)
			} else {
				s.bgWg.Add(1)
				runID := cur.JobID
				go func() {
					defer s.bgWg.Done()
					dCtx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
					defer cancel()
					_, _ = s.delivery.DeliverRunChannels(dCtx, runID)
				}()
			}
		}
		return s.Get(ctx, id)
	}

	// Standard Reject path -> Global Rejection Banner
	if cur.JobID != "" {
		_, _ = s.pool.Exec(ctx, `UPDATE pipeline_runs SET status = 'rejected', current_step = 'rejected', updated_at = NOW() WHERE id = $1`, cur.JobID)
		_, _ = s.pool.Exec(ctx, `
			UPDATE history_entries
			SET approval_status = 'rejected', status = 'rejected',
			    reviewed_by_user_id = $1, reviewed_by_name = $2, reviewed_at = NOW(), updated_at = NOW()
			WHERE id = $3`, nullIfEmptyStr(actorID), nonEmptyStr(actorName, "Reviewer"), cur.JobID)
	}
	rej, _ := db.CreateRejection(ctx, s.pool, db.RejectionItem{
		Workspace:  cur.Workspace,
		ApprovalID: id,
		JobID:      cur.JobID,
		IRISCaseID: cur.IRISCaseID,
		CaseName:   cur.CaseName,
		Tenant:     cur.Tenant,
		DecidedBy:  nonEmptyStr(actorName, "Reviewer"),
		Data: map[string]any{
			"reason":   strings.TrimSpace(in.Reason),
			"severity": cur.Severity,
		},
	})
	if s.audit != nil {
		_ = s.audit.Record(ctx, audit.Entry{
			ActorID:      actorID,
			ActorName:    actorName,
			Action:       "approval.rejected",
			ResourceType: "approval",
			ResourceID:   id,
			After:        map[string]any{"jobId": cur.JobID, "rejectionId": safeRejID(rej)},
			Reason:       in.Reason,
			IPAddress:    ip,
		})
	}
	if s.sseHub != nil {
		s.sseHub.Publish("approval.decided", map[string]any{
			"approvalId": id,
			"decision":   "rejected",
			"status":     "rejected",
			"runId":      cur.JobID,
			"irisCaseId": cur.IRISCaseID,
			"caseName":   cur.CaseName,
			"tenant":     cur.Tenant,
			"workspace":  cur.Workspace,
			"decidedBy":  nonEmptyStr(actorName, "Reviewer"),
			"reason":     strings.TrimSpace(in.Reason),
		})
		s.sseHub.Publish("rejection.created", map[string]any{"approvalId": id, "rejectionId": safeRejID(rej), "reason": in.Reason})
	}
	return s.Get(ctx, id)
}

func (s *Service) runAIRevision(ctx context.Context, id, reason, actorID, actorName, ip string) (*ApprovalItem, error) {
	cleanReason := strings.TrimSpace(reason)
	if cleanReason == "" {
		return nil, &auth.APIError{Status: 400, Message: "Catatan revisi AI wajib diisi"}
	}

	cur, err := s.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	if cur == nil {
		return nil, &auth.APIError{Status: 404, Message: "Approval tidak ditemukan"}
	}

	prevStatus := cur.Status
	tag, err := s.pool.Exec(ctx, `UPDATE approvals SET status = 'revising', updated_at = NOW() WHERE id = $1 AND status IN ('pending', 'expired', 'expired_preserved')`, id)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, &auth.APIError{Status: 409, Message: "Approval tidak dalam status pending atau kedaluwarsa"}
	}

	// Ensure failure during revision restores previous actionable state rather than stranding record in revising.
	restoredPending := false
	defer func() {
		if !restoredPending {
			_, _ = s.pool.Exec(context.Background(), `UPDATE approvals SET status = $1, updated_at = NOW() WHERE id = $2 AND status = 'revising'`, prevStatus, id)
		}
	}()

	prevMD, _ := cur.Data["reportMarkdown"].(string)
	lockedCls, _ := cur.Data["classification"].(string)
	if lockedCls == "" {
		lockedCls = "True Positive"
	}

	gpu := ai.GPUHost{ID: "a30", Name: "GPU A30", BaseURL: s.cfg.A30OllamaURL, ConcurrencyLimit: 1}
	gpuID, _ := cur.Data["gpuHostId"].(string)
	isDryRun := s.isRunDry(ctx, cur)
	var snapRaw []byte
	if cur.JobID != "" {
		var dbGPU string
		var runDry bool
		if qErr := s.pool.QueryRow(ctx, `SELECT COALESCE(gpu_host_id,'a30'), is_dry_run, stage_models_snapshot FROM pipeline_runs WHERE id = $1`, cur.JobID).Scan(&dbGPU, &runDry, &snapRaw); qErr == nil {
			if strings.TrimSpace(dbGPU) != "" {
				gpuID = dbGPU
			}
			if runDry {
				isDryRun = true
			}
		}
	}
	if strings.TrimSpace(gpuID) == "" {
		gpuID = "a30"
	}
	_ = s.pool.QueryRow(ctx, `SELECT id, name, base_url, concurrency_limit FROM gpu_hosts WHERE id = $1`, strings.TrimSpace(gpuID)).Scan(&gpu.ID, &gpu.Name, &gpu.BaseURL, &gpu.ConcurrencyLimit)

	st3 := s.resolveRevisionStage3Config(ctx, gpu.ID, snapRaw)
	// Prompt approval_ai_revision meminta Markdown utuh 8 bagian, bukan JSON terstruktur.
	st3.JSONMode = false
	revTpl := s.loadPromptTemplate(ctx, "approval_ai_revision",
		"Anda adalah Editor Senior SOC. Revisi laporan SOC LAB berikut sesuai instruksi reviewer: \"{{reviewer_instruction}}\".\nPertahankan semua IP mentah (RAW IP) dan klasifikasi **{{locked_classification}}**.\n\nDraft Laporan:\n{{draft_markdown}}")

	if s.console != nil {
		s.console.Log("info", "approval", fmt.Sprintf("Menjalankan Revisi AI untuk approval %s", id), map[string]any{
			"approvalId": id, "runId": cur.JobID, "model": st3.Model, "gpu": gpu.ID, "actor": actorName,
		})
	}

	revisedSeed := prevMD + fmt.Sprintf("\n\n<!-- Catatan Revisi Reviewer (%s): %s -->", nonEmptyStr(actorName, "Reviewer"), cleanReason)
	aiRes, aiErr := ai.Run3Stage(ctx, s.sched, s.ollama, ai.Pipeline3StageInput{
		PrimaryGPU:  gpu,
		AlertType:   "attack",
		SandboxMode: isDryRun,
		Stage1:      ai.StageConfig{Enabled: false, Model: st3.Model},
		Stage2:      ai.StageConfig{Enabled: false, Model: st3.Model},
		Stage3:      st3,
		Stage3Builder: func(draft string) string {
			return pipeline.RenderTemplate(revTpl, map[string]string{
				"reviewer_instruction":  cleanReason,
				"locked_classification": lockedCls,
				"draft_markdown":        draft,
			})
		},
		SandboxDraft: revisedSeed,
	})
	if aiErr != nil {
		if s.console != nil {
			s.console.Log("error", "approval", fmt.Sprintf("Revisi AI gagal untuk %s", id), map[string]any{
				"approvalId": id, "runId": cur.JobID, "actor": actorName, "cause": aiErr.Error(),
			})
		}
		return nil, &auth.APIError{Status: 502, Message: "Revisi AI gagal: " + aiErr.Error()}
	}

	cleanedMD, _ := pipeline.CleanAndValidateMarkdown(aiRes.FinalMarkdown, pipeline.CaseContext{
		Classification: lockedCls,
		Severity:       nonEmptyStr(cur.Severity, "Medium"),
	}, "")

	if cur.IRISCaseID != "" && s.iris != nil {
		revIrisCtx := iris.WithWorkspace(iris.WithDryRun(ctx, isDryRun), cur.Workspace)
		if uErr := s.iris.UpdateCaseSummary(revIrisCtx, cur.IRISCaseID, cleanedMD); uErr != nil {
			return nil, &auth.APIError{Status: 502, Message: "Update summary DFIR-IRIS setelah revisi gagal: " + uErr.Error()}
		}
	}

	cur.Data["previousMarkdown"] = prevMD
	cur.Data["reportMarkdown"] = cleanedMD
	cur.Data["markdown"] = cleanedMD
	cur.Data["lastRevisionReason"] = cleanReason
	cur.Data["lastRevisedBy"] = actorName
	dataBytes, _ := json.Marshal(cur.Data)

	_, err = s.pool.Exec(ctx, `
		UPDATE approvals
		SET status = 'pending', revision_count = revision_count + 1, data = $1::jsonb, updated_at = NOW()
		WHERE id = $2`, string(dataBytes), id)
	if err != nil {
		return nil, err
	}
	restoredPending = true

	if cur.JobID != "" {
		_, _ = s.pool.Exec(ctx, `UPDATE pipeline_runs SET report_markdown = $1, updated_at = NOW() WHERE id = $2`, cleanedMD, cur.JobID)
		_, _ = s.pool.Exec(ctx, `
			UPDATE history_entries
			SET data = jsonb_set(jsonb_set(data, '{reportMarkdown}', to_jsonb($1::text)), '{markdown}', to_jsonb($1::text)), updated_at = NOW()
			WHERE id = $2`, cleanedMD, cur.JobID)
	}

	if s.audit != nil {
		_ = s.audit.Record(ctx, audit.Entry{
			ActorID:      actorID,
			ActorName:    actorName,
			Action:       "approval.ai_revised",
			ResourceType: "approval",
			ResourceID:   id,
			After:        map[string]any{"revisionCount": cur.RevisionCount + 1, "jobId": cur.JobID},
			Reason:       cleanReason,
			IPAddress:    ip,
		})
	}
	if s.sseHub != nil {
		s.sseHub.Publish("approval.revised", map[string]any{"approvalId": id, "revisionCount": cur.RevisionCount + 1, "runId": cur.JobID})
	}
	return s.Get(ctx, id)
}

// PurgeResult summarizes 3FA approval purge outcome.
type PurgeResult struct {
	DeletedCount       int `json:"deletedCount"`
	IRISDeletedCount   int `json:"irisDeletedCount"`
	IRISPreservedCount int `json:"irisPreservedCount"`
	CancelledRuns      int `json:"cancelledRuns"`
}

// DeleteCase stops active pipeline execution, deletes open DFIR-IRIS case (Pre-Delete Guard), and removes the approval record after 3FA.
func (s *Service) DeleteCase(ctx context.Context, id, confirmPhrase, actorID, actorName, ip string) (map[string]any, error) {
	if strings.TrimSpace(confirmPhrase) != "HAPUS CASE" {
		return nil, &auth.APIError{Status: 400, Message: `Frasa konfirmasi harus persis "HAPUS CASE"`}
	}
	cur, err := s.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	if cur == nil {
		return nil, &auth.APIError{Status: 404, Message: "Approval tidak ditemukan"}
	}

	cancelled := false
	if cur.JobID != "" {
		if s.worker != nil {
			cancelled = s.worker.CancelActiveRun(cur.JobID)
		}
		_, _ = s.pool.Exec(ctx, `UPDATE pipeline_runs SET status = 'deleted', current_step = 'deleted', finished_at = NOW(), updated_at = NOW() WHERE id = $1`, cur.JobID)
	}

	irisDeleted := false
	irisPreserved := false
	if cur.IRISCaseID != "" && s.iris != nil {
		irisCtx := iris.WithWorkspace(iris.WithDryRun(ctx, s.isRunDry(ctx, cur)), cur.Workspace)
		if det, gErr := s.iris.GetCaseDetails(irisCtx, cur.IRISCaseID); gErr == nil && ShouldPreserveClosedIRISCase(det) {
			irisPreserved = true
		} else {
			if dErr := s.iris.DeleteCase(irisCtx, cur.IRISCaseID); dErr != nil {
				if s.console != nil {
					s.console.Log("error", "approval", fmt.Sprintf("Hapus IRIS #%s gagal saat delete case %s", cur.IRISCaseID, id), map[string]any{
						"approvalId": id, "irisCaseId": cur.IRISCaseID, "actor": actorName, "cause": dErr.Error(),
					})
				}
				return nil, &auth.APIError{Status: 502, Message: "Gagal menghapus case di DFIR-IRIS: " + dErr.Error()}
			}
			irisDeleted = true
		}
	}

	_, _ = s.pool.Exec(ctx, `DELETE FROM rejections WHERE approval_id = $1`, id)
	if _, err := s.pool.Exec(ctx, `DELETE FROM approvals WHERE id = $1`, id); err != nil {
		return nil, err
	}

	if s.audit != nil {
		_ = s.audit.Record(ctx, audit.Entry{
			ActorID: actorID, ActorName: actorName, Action: "approval.deleted",
			ResourceType: "approval", ResourceID: id,
			Before:    map[string]any{"caseName": cur.CaseName, "irisCaseId": cur.IRISCaseID, "jobId": cur.JobID, "tenant": cur.Tenant},
			After:     map[string]any{"cancelledRun": cancelled, "irisDeleted": irisDeleted, "irisPreserved": irisPreserved},
			IPAddress: ip,
		})
	}
	if s.console != nil {
		s.console.Log("warn", "approval", fmt.Sprintf("Case approval %s dihapus (3FA)", id), map[string]any{
			"approvalId": id, "irisCaseId": cur.IRISCaseID, "actor": actorName, "irisDeleted": irisDeleted,
		})
	}
	if s.sseHub != nil {
		s.sseHub.Publish("approval.deleted", map[string]any{"approvalId": id, "runId": cur.JobID, "irisCaseId": cur.IRISCaseID})
		s.sseHub.Publish("queue.updated", map[string]any{"runId": cur.JobID, "status": "deleted"})
	}
	return map[string]any{
		"ok":            true,
		"cancelledRun":  cancelled,
		"irisDeleted":   irisDeleted,
		"irisPreserved": irisPreserved,
	}, nil
}

// CancelCase stops any active run and marks the approval & history as cancelled after 3FA,
// WITHOUT deleting/closing DFIR-IRIS and WITHOUT running post-approval delivery or stats increments.
func (s *Service) CancelCase(ctx context.Context, id, confirmPhrase, actorID, actorName, ip string) (map[string]any, error) {
	if strings.TrimSpace(confirmPhrase) != "CANCEL CASE" {
		return nil, &auth.APIError{Status: 400, Message: `Frasa konfirmasi harus persis "CANCEL CASE"`}
	}
	cur, err := s.Get(ctx, id)
	if err != nil {
		return nil, &auth.APIError{Status: 404, Message: "Approval tidak ditemukan"}
	}
	if strings.EqualFold(cur.Status, "cancelled") {
		return map[string]any{
			"ok":               true,
			"alreadyCancelled": true,
			"irisPreserved":    true,
			"status":           "cancelled",
		}, nil
	}
	if strings.EqualFold(cur.Status, "approved") {
		return nil, &auth.APIError{Status: 409, Message: "Case sudah disetujui dan delivery sudah berjalan; gunakan Hapus Case jika ingin membersihkan"}
	}

	cancelledRun := false
	if cur.JobID != "" {
		if s.worker != nil {
			cancelledRun = s.worker.CancelActiveRun(cur.JobID)
		}
		_, _ = s.pool.Exec(ctx, `UPDATE pipeline_runs SET status = 'cancelled', current_step = 'cancelled', finished_at = NOW(), updated_at = NOW() WHERE id = $1`, cur.JobID)
	}

	reasonText := "Dibatalkan via Cancel Case (3FA) — DFIR-IRIS dipertahankan tanpa delivery lanjutan"
	if _, err := s.pool.Exec(ctx, `
		UPDATE approvals
		SET status = 'cancelled',
			decided_by_user_id = $1,
			decided_by = $2,
			decided_at = NOW(),
			decision = 'cancelled',
			reason = $3,
			updated_at = NOW()
		WHERE id = $4`, nullIfEmptyStr(actorID), nonEmptyStr(actorName, "Analyst"), reasonText, id); err != nil {
		return nil, err
	}

	_, _ = s.pool.Exec(ctx, `
		UPDATE history_entries
		SET status = 'cancelled', completed_at = COALESCE(completed_at, NOW()), updated_at = NOW()
		WHERE id = $1 OR approval_id = $2`, cur.JobID, id)
	if _, rejErr := s.pool.Exec(ctx, `
		UPDATE rejections
		SET status = 'completed',
		    completed_by_user_id = $1,
		    completed_by = $2,
		    updated_at = NOW()
		WHERE (approval_id = $3 OR ($4 <> '' AND job_id = $4))
		  AND status = 'open'`, nullIfEmptyStr(actorID), nonEmptyStr(actorName, "Analyst"), id, cur.JobID); rejErr != nil && s.console != nil {
		s.console.Log("warn", "approval", fmt.Sprintf("Gagal menutup notifikasi rejection saat cancel approval %s: %v", id, rejErr), map[string]any{"approvalId": id})
	}

	if s.audit != nil {
		_ = s.audit.Record(ctx, audit.Entry{
			ActorID: actorID, ActorName: actorName, Action: "approval.cancelled",
			ResourceType: "approval", ResourceID: id,
			Before:    map[string]any{"status": cur.Status, "caseName": cur.CaseName, "irisCaseId": cur.IRISCaseID, "jobId": cur.JobID, "tenant": cur.Tenant},
			After:     map[string]any{"status": "cancelled", "cancelledRun": cancelledRun, "irisPreserved": true, "deliverySkipped": true},
			IPAddress: ip,
		})
	}
	if s.console != nil {
		s.console.Log("warn", "approval", fmt.Sprintf("Case approval %s dibatalkan (Cancel Case 3FA, DFIR-IRIS #%s dipertahankan)", id, nonEmptyStr(cur.IRISCaseID, "-")), map[string]any{
			"approvalId": id, "irisCaseId": cur.IRISCaseID, "actor": actorName, "cancelledRun": cancelledRun,
		})
	}
	if s.sseHub != nil {
		s.sseHub.Publish("approval.decided", map[string]any{
			"approvalId": id,
			"decision":   "cancelled",
			"status":     "cancelled",
			"runId":      cur.JobID,
			"irisCaseId": cur.IRISCaseID,
			"caseName":   cur.CaseName,
			"tenant":     cur.Tenant,
			"workspace":  cur.Workspace,
			"decidedBy":  nonEmptyStr(actorName, "Analyst"),
			"reason":     reasonText,
		})
		s.sseHub.Publish("queue.updated", map[string]any{"runId": cur.JobID, "status": "cancelled"})
		s.sseHub.Publish("rejection.updated", map[string]any{"approvalId": id, "status": "completed"})
	}
	return map[string]any{
		"ok":              true,
		"status":          "cancelled",
		"cancelledRun":    cancelledRun,
		"irisPreserved":   true,
		"deliverySkipped": true,
	}, nil
}

// Purge stops active runs, deletes open DFIR-IRIS cases, and clears matching approvals/rejections after 3FA.
func (s *Service) Purge(ctx context.Context, workspace, status, confirmPhrase, actorID, actorName, ip string) (PurgeResult, error) {
	var res PurgeResult
	if strings.TrimSpace(confirmPhrase) != "PURGE APPROVAL" {
		return res, &auth.APIError{Status: 400, Message: `Frasa konfirmasi harus persis "PURGE APPROVAL"`}
	}

	where := []string{"1=1"}
	args := []any{}
	idx := 1
	if ws := strings.ToLower(strings.TrimSpace(workspace)); ws != "" && ws != "all" {
		where = append(where, fmt.Sprintf("workspace = $%d", idx))
		args = append(args, db.NormalizeWorkspace(ws))
		idx++
	}
	if st := strings.ToLower(strings.TrimSpace(status)); st != "" && st != "all" {
		where = append(where, fmt.Sprintf("status = $%d", idx))
		args = append(args, st)
		idx++
	}

	q := fmt.Sprintf(`SELECT id, workspace, COALESCE(job_id,''), COALESCE(iris_case_id,''), data FROM approvals WHERE %s`, strings.Join(where, " AND "))
	rows, err := s.pool.Query(ctx, q, args...)
	if err != nil {
		return res, err
	}
	type purgeRow struct {
		id, workspace, jobID, irisID string
		dataRaw                      []byte
	}
	var list []purgeRow
	for rows.Next() {
		var r purgeRow
		if rows.Scan(&r.id, &r.workspace, &r.jobID, &r.irisID, &r.dataRaw) == nil {
			list = append(list, r)
		}
	}
	rows.Close()

	for _, item := range list {
		if item.jobID != "" {
			if s.worker != nil && s.worker.CancelActiveRun(item.jobID) {
				res.CancelledRuns++
			}
			_, _ = s.pool.Exec(ctx, `UPDATE pipeline_runs SET status = 'deleted', current_step = 'deleted', finished_at = NOW(), updated_at = NOW() WHERE id = $1`, item.jobID)
		}
		if item.irisID != "" && s.iris != nil {
			var dm map[string]any
			_ = json.Unmarshal(item.dataRaw, &dm)
			cur := &ApprovalItem{JobID: item.jobID, IRISCaseID: item.irisID, Data: dm}
			irisCtx := iris.WithWorkspace(iris.WithDryRun(ctx, s.isRunDry(ctx, cur)), item.workspace)
			if det, gErr := s.iris.GetCaseDetails(irisCtx, item.irisID); gErr == nil && ShouldPreserveClosedIRISCase(det) {
				res.IRISPreservedCount++
			} else if dErr := s.iris.DeleteCase(irisCtx, item.irisID); dErr == nil {
				res.IRISDeletedCount++
			}
		}
		_, _ = s.pool.Exec(ctx, `DELETE FROM rejections WHERE approval_id = $1`, item.id)
		if tag, dErr := s.pool.Exec(ctx, `DELETE FROM approvals WHERE id = $1`, item.id); dErr == nil {
			res.DeletedCount += int(tag.RowsAffected())
		}
	}

	if s.audit != nil {
		_ = s.audit.Record(ctx, audit.Entry{
			ActorID: actorID, ActorName: actorName, Action: "approval.purged",
			ResourceType: "approval", After: map[string]any{"workspace": workspace, "status": status, "result": res},
			IPAddress: ip,
		})
	}
	if s.console != nil {
		s.console.Log("warn", "approval", fmt.Sprintf("Purge approval selesai (%d dihapus, %d IRIS dihapus)", res.DeletedCount, res.IRISDeletedCount), map[string]any{
			"workspace": workspace, "actor": actorName, "deletedCount": res.DeletedCount,
		})
	}
	if s.sseHub != nil {
		s.sseHub.Publish("approval.purged", map[string]any{"workspace": workspace, "deletedCount": res.DeletedCount})
		s.sseHub.Publish("queue.updated", map[string]any{"purged": true})
	}
	return res, nil
}

func (s *Service) resolveRevisionStage3Config(ctx context.Context, gpuID string, snapRaw []byte) ai.StageConfig {
	st := ai.StageConfig{Enabled: true, Model: "qwen3.5:9b", Temperature: 0.1, NumCtx: 16384, StripThinkTags: true}
	var snapMap map[string]any
	if len(snapRaw) > 0 && json.Unmarshal(snapRaw, &snapMap) == nil {
		if applyRevisionStage(&st, snapMap["stage3"]) {
			return st
		}
	}
	var presetRaw []byte
	if err := s.pool.QueryRow(ctx, `
		SELECT stages_json FROM ai_presets
		WHERE LOWER(gpu_host_id) = LOWER($1)
		ORDER BY is_default DESC, updated_at DESC LIMIT 1`, gpuID).Scan(&presetRaw); err == nil && len(presetRaw) > 0 {
		var pMap map[string]any
		if json.Unmarshal(presetRaw, &pMap) == nil {
			applyRevisionStage(&st, pMap["stage3"])
		}
	}
	return st
}

func applyRevisionStage(dst *ai.StageConfig, raw any) bool {
	m, ok := raw.(map[string]any)
	if !ok {
		return false
	}
	applied := false
	if v, ok := m["model"].(string); ok && strings.TrimSpace(v) != "" {
		dst.Model = strings.TrimSpace(v)
		applied = true
	}
	if v, ok := m["temperature"].(float64); ok {
		dst.Temperature = v
	}
	if v, ok := m["numCtx"].(float64); ok && v > 0 {
		dst.NumCtx = int(v)
	}
	if v, ok := m["numPredict"].(float64); ok && v > 0 {
		dst.NumPredict = int(v)
	}
	if v, ok := m["stripThinkTags"].(bool); ok {
		dst.StripThinkTags = v
	}
	if v, ok := m["think"].(bool); ok {
		dst.Think = &v
	}
	return applied
}

func (s *Service) loadPromptTemplate(ctx context.Context, key, fallback string) string {
	var c string
	if err := s.pool.QueryRow(ctx, `SELECT content FROM prompt_templates WHERE key = $1`, key).Scan(&c); err == nil && strings.TrimSpace(c) != "" {
		return c
	}
	return fallback
}

// RecomputeCaseName updates the n8n-parity `[SEVERITY] <base>` prefix cleanly (without [Classification]).
func RecomputeCaseName(currentCaseName, severity, classification string) string {
	_ = classification
	base := casePrefixRe.ReplaceAllString(strings.TrimSpace(currentCaseName), "")
	if base == "" {
		base = "Incident Case"
	}
	return fmt.Sprintf("[%s] %s", strings.ToUpper(normalizeSeverity(severity)), base)
}

func normalizeSeverity(sev string) string {
	switch strings.ToLower(strings.TrimSpace(sev)) {
	case "critical", "6":
		return "Critical"
	case "high", "5":
		return "High"
	case "medium", "1", "3":
		return "Medium"
	case "low", "4", "2":
		return "Low"
	case "informational", "info":
		return "Informational"
	default:
		return "Medium"
	}
}

func severityToID(sev string) int {
	return pipeline.MapSeverityToIRISID(normalizeSeverity(sev))
}

func syncMarkdownClassification(md, cls string) string {
	clsHeader4Col := regexp.MustCompile(`(?im)(\|\s*\*\*Klasifikasi\*\*\s*\|\s*)(?:True Positive|False Positive|Uncertain|\*\*[^*]+\*\*)(\s*\|)`)
	clsHeaderLegacy := regexp.MustCompile(`(?im)(\|\s*Klasifikasi\s*\|\s*)\*\*[^*]+\*\*(\s*\|)`)
	clsSec8 := regexp.MustCompile(`(?im)(\|\s*Klasifikasi Final\s*\|\s*)\*\*[^*]+\*\*(\s*\|)`)
	clsFinal := regexp.MustCompile(`(?im)(Klasifikasi Final:\s*)\*\*[^*]+\*\*`)
	iocNote := regexp.MustCompile(`(?im)(Klasifikasi:\s*)\*\*[^*]+\*\*`)
	out := clsHeader4Col.ReplaceAllString(md, "${1}"+cls+"${2}")
	out = clsHeaderLegacy.ReplaceAllString(out, "${1}**"+cls+"**${2}")
	out = clsSec8.ReplaceAllString(out, "${1}**"+cls+"**${2}")
	out = clsFinal.ReplaceAllString(out, "${1}**"+cls+"**")
	out = iocNote.ReplaceAllString(out, "${1}**"+cls+"**")
	return out
}

type approvalScanner interface {
	Scan(dest ...any) error
}

func scanApprovalRow(r approvalScanner) (ApprovalItem, error) {
	var a ApprovalItem
	var dataRaw []byte
	if err := r.Scan(
		&a.ID, &a.Workspace, &a.Status, &a.JobID, &a.IRISCaseID, &a.CaseName,
		&a.Tenant, &a.Severity, &a.CreatedByUserID, &a.CreatedByName,
		&a.DecidedByUserID, &a.DecidedBy, &a.DecidedAt, &a.Decision,
		&a.Reason, &a.DeadlineAt, &a.ExpiredAt, &a.RevisionCount, &dataRaw,
		&a.CreatedAt, &a.UpdatedAt,
	); err != nil {
		return a, err
	}
	a.Data = map[string]any{}
	if len(dataRaw) > 0 {
		_ = json.Unmarshal(dataRaw, &a.Data)
	}
	a.Data = db.NormalizeHistoryData(a.Data)
	return a, nil
}

func nullIfEmptyStr(s string) any {
	if strings.TrimSpace(s) == "" {
		return nil
	}
	return strings.TrimSpace(s)
}

func safeRejID(r *db.RejectionItem) string {
	if r == nil {
		return ""
	}
	return r.ID
}
