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
	"github.com/HETSHI-PLAY/diptera/internal/db"
	"github.com/HETSHI-PLAY/diptera/internal/delivery"
	"github.com/HETSHI-PLAY/diptera/internal/iris"
	"github.com/HETSHI-PLAY/diptera/internal/pipeline"
	"github.com/HETSHI-PLAY/diptera/internal/sse"
	"github.com/HETSHI-PLAY/diptera/internal/stats"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var casePrefixRe = regexp.MustCompile(`^\[[^\]]+\]\s*\[[^\]]+\]\s*`)

// ApprovalCounts summarizes approval queue counts across states.
type ApprovalCounts struct {
	Pending  int `json:"pending"`
	Approved int `json:"approved"`
	Rejected int `json:"rejected"`
	Expired  int `json:"expired"`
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

// Service implements Diptera v3 native approvals, inline IRIS sync, AI revision, and delivery orchestration.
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

	bgWg sync.WaitGroup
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

// List queries approvals filtered by workspace, status, and search query, plus global status counts.
func (s *Service) List(ctx context.Context, workspace, status, qStr string, limit int) (ApprovalListResult, error) {
	if limit <= 0 || limit > 300 {
		limit = 100
	}
	res := ApprovalListResult{Items: []ApprovalItem{}}

	where := []string{"1=1"}
	args := []any{}
	idx := 1

	ws := strings.ToLower(strings.TrimSpace(workspace))
	if ws != "" && ws != "all" {
		where = append(where, fmt.Sprintf("workspace = $%d", idx))
		args = append(args, db.NormalizeWorkspace(ws))
		idx++
	}
	st := strings.ToLower(strings.TrimSpace(status))
	if st != "" && st != "all" {
		where = append(where, fmt.Sprintf("status = $%d", idx))
		args = append(args, st)
		idx++
	}
	if q := strings.TrimSpace(qStr); q != "" {
		where = append(where, fmt.Sprintf("(LOWER(COALESCE(case_name,'')) LIKE LOWER($%d) OR LOWER(COALESCE(iris_case_id,'')) LIKE LOWER($%d) OR LOWER(COALESCE(tenant,'')) LIKE LOWER($%d))", idx, idx, idx))
		args = append(args, "%"+q+"%")
		idx++
	}

	args = append(args, limit)
	sqlQ := fmt.Sprintf(`
		SELECT id, workspace, status, COALESCE(job_id,''), COALESCE(iris_case_id,''), COALESCE(case_name,''),
		       COALESCE(tenant,''), COALESCE(severity,''), COALESCE(created_by_user_id,''), COALESCE(created_by_name,''),
		       COALESCE(decided_by_user_id,''), COALESCE(decided_by,''), decided_at, COALESCE(decision,''),
		       COALESCE(reason,''), deadline_at, expired_at, revision_count, data, created_at, updated_at
		FROM approvals
		WHERE %s
		ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END, created_at DESC
		LIMIT $%d`, strings.Join(where, " AND "), idx)

	rows, err := s.pool.Query(ctx, sqlQ, args...)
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
	res.Total = len(res.Items)

	cRows, err := s.pool.Query(ctx, `SELECT status, COUNT(*) FROM approvals GROUP BY status`)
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
	if cur.Status != "pending" && cur.Status != "revising" {
		return nil, &auth.APIError{Status: 409, Message: "Hanya approval berstatus pending yang dapat diedit"}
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
	cur.Data["classification"] = newCls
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
			    data = jsonb_set(jsonb_set(data, '{reportMarkdown}', to_jsonb($3::text)), '{reportClassification}', to_jsonb($4::text)),
			    updated_at = NOW()
			WHERE id = $5`, newCaseName, newSev, newMD, newCls, cur.JobID)
		_, _ = s.pool.Exec(ctx, `UPDATE case_indicators SET classification = $1, severity = $2 WHERE run_id = $3`, newCls, newSev, cur.JobID)
	}

	if cur.IRISCaseID != "" && s.iris != nil {
		irisCtx := iris.WithDryRun(ctx, s.isRunDry(ctx, cur))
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

	// Atomic compare-and-swap on pending status prevents concurrent double-approval races.
	tag, err := s.pool.Exec(ctx, `
		UPDATE approvals
		SET status = $1, decision = $1, reason = NULLIF($2,''),
		    decided_by_user_id = $3, decided_by = $4, decided_at = NOW(), updated_at = NOW()
		WHERE id = $5 AND status = 'pending'`,
		dec, strings.TrimSpace(in.Reason), nullIfEmptyStr(actorID), nonEmptyStr(actorName, "Reviewer"), id)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, &auth.APIError{Status: 409, Message: "Approval sudah diproses atau melewati batas waktu"}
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
		if s.sseHub != nil {
			s.sseHub.Publish("approval.decided", map[string]any{"approvalId": id, "decision": "approved", "runId": cur.JobID})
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
		s.sseHub.Publish("approval.decided", map[string]any{"approvalId": id, "decision": "rejected", "runId": cur.JobID})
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

	tag, err := s.pool.Exec(ctx, `UPDATE approvals SET status = 'revising', updated_at = NOW() WHERE id = $1 AND status = 'pending'`, id)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, &auth.APIError{Status: 409, Message: "Approval tidak dalam status pending"}
	}

	// Ensure failure during revision restores pending state rather than stranding record in revising.
	restoredPending := false
	defer func() {
		if !restoredPending {
			_, _ = s.pool.Exec(context.Background(), `UPDATE approvals SET status = 'pending', updated_at = NOW() WHERE id = $1 AND status = 'revising'`, id)
		}
	}()

	prevMD, _ := cur.Data["reportMarkdown"].(string)
	lockedCls, _ := cur.Data["classification"].(string)
	if lockedCls == "" {
		lockedCls = "True Positive"
	}

	gpu := ai.GPUHost{ID: "a30", Name: "GPU A30", BaseURL: s.cfg.A30OllamaURL, ConcurrencyLimit: 1}
	if gID, _ := cur.Data["gpuHostId"].(string); strings.TrimSpace(gID) != "" {
		_ = s.pool.QueryRow(ctx, `SELECT id, name, base_url, concurrency_limit FROM gpu_hosts WHERE id = $1`, strings.TrimSpace(gID)).Scan(&gpu.ID, &gpu.Name, &gpu.BaseURL, &gpu.ConcurrencyLimit)
	}
	isDryRun := s.isRunDry(ctx, cur)
	if cur.JobID != "" {
		var gpuID string
		var runDry bool
		if qErr := s.pool.QueryRow(ctx, `SELECT COALESCE(gpu_host_id,'a30'), is_dry_run FROM pipeline_runs WHERE id = $1`, cur.JobID).Scan(&gpuID, &runDry); qErr == nil {
			if runDry {
				isDryRun = true
			}
			_ = s.pool.QueryRow(ctx, `SELECT id, name, base_url, concurrency_limit FROM gpu_hosts WHERE id = $1`, gpuID).Scan(&gpu.ID, &gpu.Name, &gpu.BaseURL, &gpu.ConcurrencyLimit)
		}
	}

	revisedSeed := prevMD + fmt.Sprintf("\n\n<!-- Catatan Revisi Reviewer (%s): %s -->", nonEmptyStr(actorName, "Reviewer"), cleanReason)
	aiRes, aiErr := ai.Run3Stage(ctx, s.sched, s.ollama, ai.Pipeline3StageInput{
		PrimaryGPU:  gpu,
		AlertType:   "attack",
		SandboxMode: isDryRun,
		Stage1:      ai.StageConfig{Enabled: false, Model: "hf.co/mradermacher/RedSage-Qwen3-8B-DPO-GGUF:Q4_K_M"},
		Stage2:      ai.StageConfig{Enabled: false, Model: "hf.co/fdtn-ai/Foundation-Sec-8B-Reasoning-Q4_K_M-GGUF:latest"},
		Stage3:      ai.StageConfig{Enabled: true, Model: "qwen3.5:9b", Temperature: 0.1, NumCtx: 16384, StripThinkTags: true},
		Stage3Builder: func(draft string) string {
			return fmt.Sprintf("Revisi laporan SOC LAB sesuai instruksi reviewer: %q.\nJaga semua IP mentah dan klasifikasi (%s).\n\nDraft saat ini:\n%s", cleanReason, lockedCls, draft)
		},
		SandboxDraft: revisedSeed,
	})
	if aiErr != nil {
		return nil, &auth.APIError{Status: 502, Message: "Revisi AI gagal: " + aiErr.Error()}
	}

	cleanedMD, _ := pipeline.CleanAndValidateMarkdown(aiRes.FinalMarkdown, pipeline.CaseContext{
		Classification: lockedCls,
		Severity:       nonEmptyStr(cur.Severity, "Medium"),
	}, "")

	if cur.IRISCaseID != "" && s.iris != nil {
		if uErr := s.iris.UpdateCaseSummary(iris.WithDryRun(ctx, isDryRun), cur.IRISCaseID, cleanedMD); uErr != nil {
			return nil, &auth.APIError{Status: 502, Message: "Update summary DFIR-IRIS setelah revisi gagal: " + uErr.Error()}
		}
	}

	cur.Data["previousMarkdown"] = prevMD
	cur.Data["reportMarkdown"] = cleanedMD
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
			SET data = jsonb_set(data, '{reportMarkdown}', to_jsonb($1::text)), updated_at = NOW()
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

// RecomputeCaseName updates the standardized `[SEVERITY] [Classification] ...` prefix cleanly.
func RecomputeCaseName(currentCaseName, severity, classification string) string {
	base := casePrefixRe.ReplaceAllString(strings.TrimSpace(currentCaseName), "")
	if base == "" {
		base = "Incident Case"
	}
	return fmt.Sprintf("[%s] [%s] %s", strings.ToUpper(normalizeSeverity(severity)), strings.TrimSpace(classification), base)
}

func normalizeSeverity(sev string) string {
	switch strings.ToLower(strings.TrimSpace(sev)) {
	case "critical", "5":
		return "Critical"
	case "high", "4":
		return "High"
	case "medium", "3":
		return "Medium"
	case "low", "2":
		return "Low"
	default:
		return "Medium"
	}
}

func severityToID(sev string) int {
	switch normalizeSeverity(sev) {
	case "Critical":
		return 5
	case "High":
		return 4
	case "Medium":
		return 3
	default:
		return 2
	}
}

func syncMarkdownClassification(md, cls string) string {
	clsHeader := regexp.MustCompile(`(?im)(\|\s*Klasifikasi\s*\|\s*)\*\*[^*]+\*\*(\s*\|)`)
	clsFinal := regexp.MustCompile(`(?im)(Klasifikasi Final:\s*)\*\*[^*]+\*\*`)
	out := clsHeader.ReplaceAllString(md, "${1}**"+cls+"**${2}")
	out = clsFinal.ReplaceAllString(out, "${1}**"+cls+"**")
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
