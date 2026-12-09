package approval

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/HETSHI-PLAY/diptera/internal/audit"
	"github.com/HETSHI-PLAY/diptera/internal/config"
	"github.com/HETSHI-PLAY/diptera/internal/delivery"
	"github.com/HETSHI-PLAY/diptera/internal/iris"
	"github.com/HETSHI-PLAY/diptera/internal/sse"
	"github.com/HETSHI-PLAY/diptera/internal/stats"
	"github.com/jackc/pgx/v5/pgxpool"
)

// ComputeDeadlineWIB computes the next approval expiration timestamp at HH:MM WIB (UTC+7).
// If createdAt (in WIB) is strictly before HH:MM, it expires today at HH:MM WIB; otherwise tomorrow at HH:MM WIB.
func ComputeDeadlineWIB(createdAt time.Time, hhmm string) time.Time {
	hour, min := 18, 0
	parts := strings.Split(strings.TrimSpace(hhmm), ":")
	if len(parts) == 2 {
		if h, err := strconv.Atoi(parts[0]); err == nil && h >= 0 && h <= 23 {
			hour = h
		}
		if m, err := strconv.Atoi(parts[1]); err == nil && m >= 0 && m <= 59 {
			min = m
		}
	}

	wib := stats.WIBLocation()
	local := createdAt.In(wib)
	target := time.Date(local.Year(), local.Month(), local.Day(), hour, min, 0, 0, wib)
	if !local.Before(target) {
		target = target.AddDate(0, 0, 1)
	}
	return target
}

// ShouldPreserveClosedIRISCase enforces the Pre-Delete Guard so closed IRIS cases are never deleted.
func ShouldPreserveClosedIRISCase(d iris.CaseDetails) bool {
	if d.StateID == 9 || (d.State != nil && d.State.StateID == 9) {
		return true
	}
	if strings.TrimSpace(d.CloseDate) != "" {
		return true
	}
	stateName := d.StateName
	if stateName == "" && d.State != nil {
		stateName = d.State.StateName
	}
	st := strings.ToLower(strings.TrimSpace(stateName))
	return st == "closed" || strings.Contains(st, "close")
}

// DeadlineScheduler periodically sweeps pending approvals past their 18:00 WIB deadline.
type DeadlineScheduler struct {
	pool      *pgxpool.Pool
	cfg       config.Config
	sandboxFn func() bool
	iris      *iris.Client
	delivery  *delivery.Orchestrator
	audit     *audit.Recorder
	sseHub    *sse.Hub

	wg sync.WaitGroup
}

// SetSandboxResolver wires a dynamic global sandbox lookup.
func (d *DeadlineScheduler) SetSandboxResolver(fn func() bool) {
	if d != nil {
		d.sandboxFn = fn
	}
}

func (d *DeadlineScheduler) isSandbox() bool {
	if d != nil && d.sandboxFn != nil {
		return d.sandboxFn()
	}
	if d != nil {
		return d.cfg.SandboxMode
	}
	return true
}

// NewDeadlineScheduler constructs an approval expiration watcher.
func NewDeadlineScheduler(
	pool *pgxpool.Pool,
	cfg config.Config,
	irisClient *iris.Client,
	deliv *delivery.Orchestrator,
	aud *audit.Recorder,
	sseHub *sse.Hub,
) *DeadlineScheduler {
	return &DeadlineScheduler{
		pool:     pool,
		cfg:      cfg,
		iris:     irisClient,
		delivery: deliv,
		audit:    aud,
		sseHub:   sseHub,
	}
}

// Start launches the background ticker sweeping expired pending approvals every 60s.
func (d *DeadlineScheduler) Start(ctx context.Context) {
	if d == nil || d.pool == nil {
		return
	}
	d.wg.Add(1)
	go func() {
		defer d.wg.Done()
		ticker := time.NewTicker(60 * time.Second)
		defer ticker.Stop()

		for {
			select {
			case <-ctx.Done():
				return
			case now := <-ticker.C:
				_, _ = d.ProcessExpiredApprovals(ctx, now)
			}
		}
	}()
}

// Wait blocks until the deadline scheduler goroutine terminates cleanly.
func (d *DeadlineScheduler) Wait() {
	if d != nil {
		d.wg.Wait()
	}
}

// DeadlineSweepResult summarizes expired approvals processed in one pass.
type DeadlineSweepResult struct {
	Checked          int `json:"checked"`
	ExpiredDeleted   int `json:"expiredDeleted"`
	ExpiredPreserved int `json:"expiredPreserved"`
}

// ProcessExpiredApprovals checks pending approvals past deadline_at and runs Pre-Delete Guard before deleting IRIS cases.
func (d *DeadlineScheduler) ProcessExpiredApprovals(ctx context.Context, now time.Time) (DeadlineSweepResult, error) {
	var res DeadlineSweepResult
	if d == nil || d.pool == nil {
		return res, nil
	}

	rows, err := d.pool.Query(ctx, `
		SELECT id, COALESCE(job_id,''), COALESCE(iris_case_id,''), COALESCE(case_name,''), COALESCE(tenant,''), workspace, data
		FROM approvals
		WHERE status = 'pending' AND deadline_at IS NOT NULL AND deadline_at <= $1
		ORDER BY deadline_at ASC
		LIMIT 50`, now)
	if err != nil {
		return res, err
	}

	type pendingRow struct {
		id, jobID, irisCaseID, caseName, tenant, workspace string
		isDry                                              bool
	}
	var list []pendingRow
	for rows.Next() {
		var r pendingRow
		var dataRaw []byte
		if rows.Scan(&r.id, &r.jobID, &r.irisCaseID, &r.caseName, &r.tenant, &r.workspace, &dataRaw) == nil {
			var dm map[string]any
			if len(dataRaw) > 0 && json.Unmarshal(dataRaw, &dm) == nil {
				if v, ok := dm["isDryRun"].(bool); ok {
					r.isDry = v
				}
			}
			list = append(list, r)
		}
	}
	rows.Close()

	res.Checked = len(list)
	for _, item := range list {
		itemDry := d.isSandbox() || item.isDry
		if !itemDry && item.jobID != "" {
			var runDry bool
			if qErr := d.pool.QueryRow(ctx, `SELECT is_dry_run FROM pipeline_runs WHERE id = $1`, item.jobID).Scan(&runDry); qErr == nil && runDry {
				itemDry = true
			}
		}
		irisCtx := iris.WithDryRun(ctx, itemDry)

		preserved := false
		var irisDetails iris.CaseDetails
		if item.irisCaseID != "" && d.iris != nil {
			if det, gErr := d.iris.GetCaseDetails(irisCtx, item.irisCaseID); gErr == nil {
				irisDetails = det
				preserved = ShouldPreserveClosedIRISCase(det)
			}
		}

		newStatus := "expired"
		auditAction := "approval.expired_deleted"
		note := "Approval melewati batas waktu; IRIS case dihapus otomatis"

		if preserved {
			newStatus = "expired_preserved"
			auditAction = "approval.expired_preserved"
			note = fmt.Sprintf("Approval expired namun IRIS #%s sudah Closed (%s), case dipertahankan", item.irisCaseID, irisDetails.StateName)
		} else if item.irisCaseID != "" && d.iris != nil {
			if delErr := d.iris.DeleteCase(irisCtx, item.irisCaseID); delErr != nil {
				log.Printf("[WARN] delete expired IRIS case #%s failed: %v", item.irisCaseID, delErr)
				note = "Approval expired; gagal menghapus IRIS case: " + delErr.Error()
			}
		}

		tag, uErr := d.pool.Exec(ctx, `
			UPDATE approvals
			SET status = $1, decision = $1, reason = $2, expired_at = NOW(), decided_at = NOW(), updated_at = NOW()
			WHERE id = $3 AND status = 'pending'`, newStatus, note, item.id)
		if uErr != nil || tag.RowsAffected() == 0 {
			continue
		}

		if preserved {
			res.ExpiredPreserved++
		} else {
			res.ExpiredDeleted++
		}

		if item.jobID != "" {
			_, _ = d.pool.Exec(ctx, `UPDATE pipeline_runs SET status = $1, current_step = $1, updated_at = NOW() WHERE id = $2`, newStatus, item.jobID)
			_, _ = d.pool.Exec(ctx, `UPDATE history_entries SET approval_status = $1, status = $1, updated_at = NOW() WHERE id = $2`, newStatus, item.jobID)
		}

		if d.audit != nil {
			_ = d.audit.Record(ctx, audit.Entry{
				ActorID:      "system_scheduler",
				ActorName:    "Deadline Scheduler (18:00 WIB)",
				ActorType:    "system",
				Action:       auditAction,
				ResourceType: "approval",
				ResourceID:   item.id,
				After: map[string]any{
					"status":     newStatus,
					"irisCaseId": item.irisCaseID,
					"preserved":  preserved,
				},
				Reason: note,
			})
		}
		if d.delivery != nil {
			d.delivery.NotifyTelegramEvent(ctx, fmt.Sprintf("[Diptera Deadline] %s (%s) -> %s", item.caseName, nonEmptyStr(item.irisCaseID, "-"), note), itemDry)
		}
		if d.sseHub != nil {
			d.sseHub.Publish("approval.expired", map[string]any{
				"approvalId": item.id,
				"runId":      item.jobID,
				"irisCaseId": item.irisCaseID,
				"status":     newStatus,
				"preserved":  preserved,
			})
		}
	}
	return res, nil
}

func nonEmptyStr(s, fallback string) string {
	if strings.TrimSpace(s) == "" {
		return fallback
	}
	return strings.TrimSpace(s)
}
