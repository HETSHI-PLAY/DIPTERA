package audit

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/HETSHI-PLAY/diptera/internal/crypto"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Entry represents an immutable audit log record.
type Entry struct {
	ID           int64          `json:"id,omitempty"`
	ActorID      string         `json:"actorId,omitempty"`
	ActorName    string         `json:"actorName,omitempty"`
	ActorType    string         `json:"actorType"`
	Action       string         `json:"action"`
	ResourceType string         `json:"resourceType"`
	ResourceID   string         `json:"resourceId,omitempty"`
	Before       map[string]any `json:"before,omitempty"`
	After        map[string]any `json:"after,omitempty"`
	Reason       string         `json:"reason,omitempty"`
	IPAddress    string         `json:"ipAddress,omitempty"`
	CreatedAt    time.Time      `json:"createdAt,omitempty"`
}

// ListFilter filters audit log queries.
type ListFilter struct {
	Action       string
	ResourceType string
	Actor        string
	Limit        int
}

// Recorder persists and queries append-only audit logs with automatic secret redaction.
type Recorder struct {
	pool *pgxpool.Pool
}

// NewRecorder creates an Audit Recorder backed by PostgreSQL.
func NewRecorder(pool *pgxpool.Pool) *Recorder {
	return &Recorder{pool: pool}
}

// Record sanitizes before/after maps and appends an audit event.
func (r *Recorder) Record(ctx context.Context, e Entry) error {
	if r == nil || r.pool == nil {
		return nil
	}
	actorType := strings.TrimSpace(e.ActorType)
	if actorType == "" {
		actorType = "user"
	}

	var beforeJSON, afterJSON []byte
	if e.Before != nil {
		beforeJSON, _ = json.Marshal(crypto.RedactMap(e.Before))
	}
	if e.After != nil {
		afterJSON, _ = json.Marshal(crypto.RedactMap(e.After))
	}

	const q = `
		INSERT INTO audit_logs (actor_id, actor_name, actor_type, action, resource_type, resource_id, before_json, after_json, reason, ip_address)
		VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10)`
	_, err := r.pool.Exec(ctx, q,
		nullIfEmpty(e.ActorID),
		nullIfEmpty(e.ActorName),
		actorType,
		strings.TrimSpace(e.Action),
		strings.TrimSpace(e.ResourceType),
		nullIfEmpty(e.ResourceID),
		nullableJSON(beforeJSON),
		nullableJSON(afterJSON),
		nullIfEmpty(crypto.RedactString(e.Reason)),
		nullIfEmpty(e.IPAddress),
	)
	if err != nil {
		return fmt.Errorf("insert audit log: %w", err)
	}
	return nil
}

// List returns recent audit records matching optional filters.
func (r *Recorder) List(ctx context.Context, f ListFilter) ([]Entry, error) {
	if r == nil || r.pool == nil {
		return []Entry{}, nil
	}
	limit := f.Limit
	if limit <= 0 || limit > 500 {
		limit = 100
	}

	where := []string{"1=1"}
	args := []any{}
	idx := 1

	if v := strings.TrimSpace(f.Action); v != "" {
		where = append(where, fmt.Sprintf("action = $%d", idx))
		args = append(args, v)
		idx++
	}
	if v := strings.TrimSpace(f.ResourceType); v != "" {
		where = append(where, fmt.Sprintf("resource_type = $%d", idx))
		args = append(args, v)
		idx++
	}
	if v := strings.TrimSpace(f.Actor); v != "" {
		where = append(where, fmt.Sprintf("(LOWER(COALESCE(actor_name,'')) LIKE LOWER($%d) OR LOWER(COALESCE(actor_id,'')) LIKE LOWER($%d))", idx, idx))
		args = append(args, "%"+v+"%")
		idx++
	}
	args = append(args, limit)

	q := fmt.Sprintf(`
		SELECT id, COALESCE(actor_id,''), COALESCE(actor_name,''), actor_type, action, resource_type,
		       COALESCE(resource_id,''), before_json, after_json, COALESCE(reason,''), COALESCE(ip_address,''), created_at
		FROM audit_logs
		WHERE %s
		ORDER BY created_at DESC, id DESC
		LIMIT $%d`, strings.Join(where, " AND "), idx)

	rows, err := r.pool.Query(ctx, q, args...)
	if err != nil {
		return nil, fmt.Errorf("query audit logs: %w", err)
	}
	defer rows.Close()

	items := make([]Entry, 0)
	for rows.Next() {
		var item Entry
		var beforeRaw, afterRaw []byte
		if err := rows.Scan(
			&item.ID, &item.ActorID, &item.ActorName, &item.ActorType,
			&item.Action, &item.ResourceType, &item.ResourceID,
			&beforeRaw, &afterRaw, &item.Reason, &item.IPAddress, &item.CreatedAt,
		); err != nil {
			return nil, fmt.Errorf("scan audit log: %w", err)
		}
		if len(beforeRaw) > 0 {
			_ = json.Unmarshal(beforeRaw, &item.Before)
		}
		if len(afterRaw) > 0 {
			_ = json.Unmarshal(afterRaw, &item.After)
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func nullIfEmpty(s string) any {
	trimmed := strings.TrimSpace(s)
	if trimmed == "" {
		return nil
	}
	return trimmed
}

func nullableJSON(b []byte) any {
	if len(b) == 0 {
		return nil
	}
	return string(b)
}
