package config

import (
	"context"
	"encoding/json"
	"sync/atomic"

	"github.com/jackc/pgx/v5/pgxpool"
)

// RuntimeState holds mutable operational flags (such as global sandbox mode) safely across goroutines.
type RuntimeState struct {
	sandbox atomic.Bool
}

// NewRuntimeState initializes RuntimeState with an initial sandbox flag.
func NewRuntimeState(initialSandbox bool) *RuntimeState {
	r := &RuntimeState{}
	r.sandbox.Store(initialSandbox)
	return r
}

// IsSandbox reports whether global sandbox dry-run mode is currently active.
func (r *RuntimeState) IsSandbox() bool {
	if r == nil {
		return true
	}
	return r.sandbox.Load()
}

// SetSandbox updates the live global sandbox mode flag cleanly.
func (r *RuntimeState) SetSandbox(v bool) {
	if r != nil {
		r.sandbox.Store(v)
	}
}

// SyncFromDB synchronizes runtime sandboxMode with pipeline_configs['runtime'].
// If SANDBOX_MODE was explicitly set in env and the DB row still belongs to system_seed,
// the DB row is updated to match env; otherwise DB admin overrides take precedence on startup.
func (r *RuntimeState) SyncFromDB(ctx context.Context, pool *pgxpool.Pool, envExplicit bool) {
	if r == nil || pool == nil {
		return
	}
	var raw []byte
	var updatedBy string
	if err := pool.QueryRow(ctx, `SELECT value_json, COALESCE(updated_by,'') FROM pipeline_configs WHERE key = 'runtime'`).Scan(&raw, &updatedBy); err != nil {
		return
	}
	var cfgMap map[string]any
	if err := json.Unmarshal(raw, &cfgMap); err != nil || cfgMap == nil {
		return
	}
	if envExplicit && (updatedBy == "" || updatedBy == "system_seed") {
		cfgMap["sandboxMode"] = r.IsSandbox()
		if updatedBytes, err := json.Marshal(cfgMap); err == nil {
			_, _ = pool.Exec(ctx, `UPDATE pipeline_configs SET value_json = $1::jsonb WHERE key = 'runtime'`, string(updatedBytes))
		}
		return
	}
	if val, ok := cfgMap["sandboxMode"].(bool); ok {
		r.SetSandbox(val)
	}
}
