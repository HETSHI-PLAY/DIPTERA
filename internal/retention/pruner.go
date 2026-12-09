package retention

import (
	"context"
	"encoding/json"
	"sync"
	"time"

	"github.com/HETSHI-PLAY/diptera/internal/audit"
	"github.com/HETSHI-PLAY/diptera/internal/console"
	"github.com/jackc/pgx/v5/pgxpool"
)

// PruneResult summarizes rows pruned/cleaned during a retention sweep.
type PruneResult struct {
	RetentionDays       int       `json:"retentionDays"`
	StepPayloadsPruned  int64     `json:"stepPayloadsPruned"`
	ExpiredRawLogsClean int64     `json:"expiredRawLogsCleaned"`
	ExpiredSessions     int64     `json:"expiredSessionsCleaned"`
	ExecutedAt          time.Time `json:"executedAt"`
}

// NormalizeRetentionDays bounds configured retention days between 1 and 3650 (default 30).
func NormalizeRetentionDays(days int) int {
	if days <= 0 {
		return 30
	}
	if days > 3650 {
		return 3650
	}
	return days
}

// Pruner periodically prunes heavy step log payloads while keeping audit_logs intact.
type Pruner struct {
	pool    *pgxpool.Pool
	audit   *audit.Recorder
	console *console.RingBuffer
	wg      sync.WaitGroup
}

// NewPruner initializes the background retention pruner.
func NewPruner(pool *pgxpool.Pool, aud *audit.Recorder, cons *console.RingBuffer) *Pruner {
	return &Pruner{pool: pool, audit: aud, console: cons}
}

// Start launches the 6-hour background retention sweep loop.
func (p *Pruner) Start(ctx context.Context) {
	if p == nil || p.pool == nil {
		return
	}
	p.wg.Add(1)
	go func() {
		defer p.wg.Done()
		ticker := time.NewTicker(6 * time.Hour)
		defer ticker.Stop()

		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				_, _ = p.RunOnce(ctx, 0)
			}
		}
	}()
}

// Wait blocks until the pruner goroutine finishes.
func (p *Pruner) Wait() {
	if p != nil {
		p.wg.Wait()
	}
}

// RunOnce prunes large payloads in pipeline_step_logs older than retentionDays (0 reads pipeline_configs)
// and deletes expired raw logs and sessions without touching audit_logs.
func (p *Pruner) RunOnce(ctx context.Context, overrideDays int) (PruneResult, error) {
	days := p.resolveDays(ctx, overrideDays)
	res := PruneResult{
		RetentionDays: days,
		ExecutedAt:    time.Now().UTC(),
	}
	if p == nil || p.pool == nil {
		return res, nil
	}

	cutoff := time.Now().UTC().AddDate(0, 0, -days)
	tag1, err := p.pool.Exec(ctx, `
		UPDATE pipeline_step_logs
		SET input_redacted_json = NULL, prompt_sent = NULL, raw_output = NULL, payload_pruned_at = NOW()
		WHERE created_at < $1
		  AND payload_pruned_at IS NULL
		  AND (input_redacted_json IS NOT NULL OR prompt_sent IS NOT NULL OR raw_output IS NOT NULL)`, cutoff)
	if err != nil {
		return res, err
	}
	res.StepPayloadsPruned = tag1.RowsAffected()

	tag2, err := p.pool.Exec(ctx, `DELETE FROM history_raw_logs WHERE expires_at < NOW()`)
	if err != nil {
		return res, err
	}
	res.ExpiredRawLogsClean = tag2.RowsAffected()

	tag3, err := p.pool.Exec(ctx, `DELETE FROM sessions WHERE expires_at < NOW()`)
	if err != nil {
		return res, err
	}
	res.ExpiredSessions = tag3.RowsAffected()

	if p.audit != nil {
		_ = p.audit.Record(ctx, audit.Entry{
			ActorID:      "system_pruner",
			ActorName:    "Auto-Retention Pruner",
			ActorType:    "system",
			Action:       "retention.pruned",
			ResourceType: "system",
			After: map[string]any{
				"retentionDays":      days,
				"stepPayloadsPruned": res.StepPayloadsPruned,
				"rawLogsCleaned":     res.ExpiredRawLogsClean,
				"sessionsCleaned":    res.ExpiredSessions,
			},
		})
	}
	if p.console != nil {
		p.console.Log("info", "retention", "Auto-retention pruning executed", map[string]any{
			"days":       days,
			"stepPruned": res.StepPayloadsPruned,
			"rawCleaned": res.ExpiredRawLogsClean,
			"sessions":   res.ExpiredSessions,
		})
	}
	return res, nil
}

func (p *Pruner) resolveDays(ctx context.Context, overrideDays int) int {
	if overrideDays > 0 {
		return NormalizeRetentionDays(overrideDays)
	}
	if p != nil && p.pool != nil {
		var raw []byte
		if err := p.pool.QueryRow(ctx, `SELECT value_json FROM pipeline_configs WHERE key = 'runtime'`).Scan(&raw); err == nil {
			var rt map[string]any
			if json.Unmarshal(raw, &rt) == nil {
				if v, ok := rt["stepPayloadRetentionDays"].(float64); ok && v > 0 {
					return NormalizeRetentionDays(int(v))
				}
			}
		}
	}
	return 30
}
