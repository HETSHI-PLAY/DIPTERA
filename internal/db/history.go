package db

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// HistoryEntry represents a saved case record in history_entries.
type HistoryEntry struct {
	ID              string         `json:"id"`
	Workspace       string         `json:"workspace"`
	Mode            string         `json:"mode"`
	Tenant          string         `json:"tenant,omitempty"`
	TicketNumber    string         `json:"ticketNumber,omitempty"`
	IRISCaseID      string         `json:"irisCaseId,omitempty"`
	CaseName        string         `json:"caseName,omitempty"`
	Severity        string         `json:"severity,omitempty"`
	Status          string         `json:"status,omitempty"`
	CreatedByUserID string         `json:"createdByUserId,omitempty"`
	CreatedByName   string         `json:"createdByName,omitempty"`
	ReviewedByName  string         `json:"reviewedByName,omitempty"`
	ApprovalStatus  string         `json:"approvalStatus,omitempty"`
	Data            map[string]any `json:"data"`
	CreatedAt       time.Time      `json:"createdAt"`
	UpdatedAt       time.Time      `json:"updatedAt"`
}

// RejectionItem represents an open or completed rejection notice for Global Rejection Banner.
type RejectionItem struct {
	ID              string         `json:"id"`
	Workspace       string         `json:"workspace"`
	Status          string         `json:"status"`
	ApprovalID      string         `json:"approvalId,omitempty"`
	JobID           string         `json:"jobId,omitempty"`
	IRISCaseID      string         `json:"irisCaseId,omitempty"`
	CaseName        string         `json:"caseName,omitempty"`
	Tenant          string         `json:"tenant,omitempty"`
	DecidedBy       string         `json:"decidedBy,omitempty"`
	CompletedByName string         `json:"completedByName,omitempty"`
	Data            map[string]any `json:"data"`
	CreatedAt       time.Time      `json:"createdAt"`
	UpdatedAt       time.Time      `json:"updatedAt"`
}

// ListHistory queries history_entries with workspace, tenant, and search filters.
func ListHistory(ctx context.Context, pool *pgxpool.Pool, workspace, tenant, qStr string, limit, offset int) ([]HistoryEntry, error) {
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	if offset < 0 {
		offset = 0
	}

	where := []string{"1=1"}
	args := []any{}
	idx := 1

	ws := strings.TrimSpace(strings.ToLower(workspace))
	if ws != "" && ws != "all" {
		where = append(where, fmt.Sprintf("workspace = $%d", idx))
		args = append(args, NormalizeWorkspace(ws))
		idx++
	}
	if t := strings.TrimSpace(tenant); t != "" && !strings.EqualFold(t, "all") {
		where = append(where, fmt.Sprintf("LOWER(COALESCE(tenant,'')) = LOWER($%d)", idx))
		args = append(args, t)
		idx++
	}
	if q := strings.TrimSpace(qStr); q != "" {
		where = append(where, fmt.Sprintf("(LOWER(COALESCE(case_name,'')) LIKE LOWER($%d) OR LOWER(COALESCE(ticket_number,'')) LIKE LOWER($%d) OR LOWER(COALESCE(iris_case_id,'')) LIKE LOWER($%d))", idx, idx, idx))
		args = append(args, "%"+q+"%")
		idx++
	}

	args = append(args, limit, offset)
	sqlQ := fmt.Sprintf(`
		SELECT id, workspace, mode, COALESCE(tenant,''), COALESCE(ticket_number,''), COALESCE(iris_case_id,''),
		       COALESCE(case_name,''), COALESCE(severity,''), COALESCE(status,''),
		       COALESCE(created_by_user_id,''), COALESCE(created_by_name,''), COALESCE(reviewed_by_name,''),
		       COALESCE(approval_status,''), data, created_at, updated_at
		FROM history_entries
		WHERE %s
		ORDER BY created_at DESC
		LIMIT $%d OFFSET $%d`, strings.Join(where, " AND "), idx, idx+1)

	rows, err := pool.Query(ctx, sqlQ, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []HistoryEntry{}
	for rows.Next() {
		var h HistoryEntry
		var dataRaw []byte
		if err := rows.Scan(
			&h.ID, &h.Workspace, &h.Mode, &h.Tenant, &h.TicketNumber, &h.IRISCaseID,
			&h.CaseName, &h.Severity, &h.Status, &h.CreatedByUserID, &h.CreatedByName,
			&h.ReviewedByName, &h.ApprovalStatus, &dataRaw, &h.CreatedAt, &h.UpdatedAt,
		); err != nil {
			return nil, err
		}
		h.Data = map[string]any{}
		if len(dataRaw) > 0 {
			_ = json.Unmarshal(dataRaw, &h.Data)
		}
		out = append(out, h)
	}
	return out, rows.Err()
}

// GetHistory fetches a single history entry by ID.
func GetHistory(ctx context.Context, pool *pgxpool.Pool, id string) (*HistoryEntry, error) {
	var h HistoryEntry
	var dataRaw []byte
	const q = `
		SELECT id, workspace, mode, COALESCE(tenant,''), COALESCE(ticket_number,''), COALESCE(iris_case_id,''),
		       COALESCE(case_name,''), COALESCE(severity,''), COALESCE(status,''),
		       COALESCE(created_by_user_id,''), COALESCE(created_by_name,''), COALESCE(reviewed_by_name,''),
		       COALESCE(approval_status,''), data, created_at, updated_at
		FROM history_entries WHERE id = $1`
	err := pool.QueryRow(ctx, q, id).Scan(
		&h.ID, &h.Workspace, &h.Mode, &h.Tenant, &h.TicketNumber, &h.IRISCaseID,
		&h.CaseName, &h.Severity, &h.Status, &h.CreatedByUserID, &h.CreatedByName,
		&h.ReviewedByName, &h.ApprovalStatus, &dataRaw, &h.CreatedAt, &h.UpdatedAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	h.Data = map[string]any{}
	if len(dataRaw) > 0 {
		_ = json.Unmarshal(dataRaw, &h.Data)
	}
	return &h, nil
}

// UpsertHistory saves or updates a history entry.
func UpsertHistory(ctx context.Context, pool *pgxpool.Pool, in HistoryEntry) (*HistoryEntry, error) {
	id := strings.TrimSpace(in.ID)
	if id == "" {
		id = randomPrefixedID("hist_")
	}
	ws := NormalizeWorkspace(in.Workspace)
	mode := "reporting"
	if ws == "asoc" && strings.EqualFold(strings.TrimSpace(in.Mode), "repeating") {
		mode = "repeating"
	}
	dataMap := in.Data
	if dataMap == nil {
		dataMap = map[string]any{}
	}
	dataBytes, _ := json.Marshal(dataMap)

	const q = `
		INSERT INTO history_entries (
			id, workspace, mode, tenant, ticket_number, iris_case_id,
			case_name, severity, status, created_by_user_id, created_by_name,
			approval_status, data
		)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb)
		ON CONFLICT (id) DO UPDATE SET
			tenant = COALESCE(EXCLUDED.tenant, history_entries.tenant),
			ticket_number = COALESCE(EXCLUDED.ticket_number, history_entries.ticket_number),
			iris_case_id = COALESCE(EXCLUDED.iris_case_id, history_entries.iris_case_id),
			case_name = COALESCE(EXCLUDED.case_name, history_entries.case_name),
			severity = COALESCE(EXCLUDED.severity, history_entries.severity),
			status = COALESCE(EXCLUDED.status, history_entries.status),
			approval_status = COALESCE(EXCLUDED.approval_status, history_entries.approval_status),
			data = EXCLUDED.data,
			updated_at = NOW()`
	if _, err := pool.Exec(ctx, q,
		id, ws, mode, nullIfEmptyStr(in.Tenant), nullIfEmptyStr(in.TicketNumber), nullIfEmptyStr(in.IRISCaseID),
		nullIfEmptyStr(in.CaseName), nullIfEmptyStr(in.Severity), nullIfEmptyStr(in.Status),
		nullIfEmptyStr(in.CreatedByUserID), nullIfEmptyStr(in.CreatedByName),
		nullIfEmptyStr(in.ApprovalStatus), string(dataBytes),
	); err != nil {
		return nil, err
	}
	return GetHistory(ctx, pool, id)
}

// DeleteHistory deletes a history entry and returns the previous snapshot for audit logging.
func DeleteHistory(ctx context.Context, pool *pgxpool.Pool, id string) (*HistoryEntry, error) {
	prev, err := GetHistory(ctx, pool, id)
	if err != nil || prev == nil {
		return nil, err
	}
	if _, err := pool.Exec(ctx, `DELETE FROM history_entries WHERE id = $1`, id); err != nil {
		return nil, err
	}
	return prev, nil
}

// ListRejections returns rejection records filtered by workspace and status ("open", "completed", or "all").
func ListRejections(ctx context.Context, pool *pgxpool.Pool, workspace, status string) ([]RejectionItem, error) {
	where := []string{"1=1"}
	args := []any{}
	idx := 1

	ws := strings.TrimSpace(strings.ToLower(workspace))
	if ws != "" && ws != "all" {
		where = append(where, fmt.Sprintf("workspace = $%d", idx))
		args = append(args, NormalizeWorkspace(ws))
		idx++
	}
	st := strings.TrimSpace(strings.ToLower(status))
	if st != "" && st != "all" {
		where = append(where, fmt.Sprintf("status = $%d", idx))
		args = append(args, st)
		idx++
	}

	q := fmt.Sprintf(`
		SELECT id, workspace, status, COALESCE(approval_id,''), COALESCE(job_id,''),
		       COALESCE(iris_case_id,''), COALESCE(case_name,''), COALESCE(tenant,''),
		       COALESCE(decided_by,''), COALESCE(completed_by,''), data, created_at, updated_at
		FROM rejections
		WHERE %s
		ORDER BY created_at DESC
		LIMIT 200`, strings.Join(where, " AND "))

	rows, err := pool.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []RejectionItem{}
	for rows.Next() {
		var item RejectionItem
		var dataRaw []byte
		if err := rows.Scan(
			&item.ID, &item.Workspace, &item.Status, &item.ApprovalID, &item.JobID,
			&item.IRISCaseID, &item.CaseName, &item.Tenant, &item.DecidedBy,
			&item.CompletedByName, &dataRaw, &item.CreatedAt, &item.UpdatedAt,
		); err != nil {
			return nil, err
		}
		item.Data = map[string]any{}
		if len(dataRaw) > 0 {
			_ = json.Unmarshal(dataRaw, &item.Data)
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

// CreateRejection records a new rejection notice for the Global Rejection Banner.
func CreateRejection(ctx context.Context, pool *pgxpool.Pool, in RejectionItem) (*RejectionItem, error) {
	id := strings.TrimSpace(in.ID)
	if id == "" {
		id = randomPrefixedID("rej_")
	}
	ws := NormalizeWorkspace(in.Workspace)
	dataMap := in.Data
	if dataMap == nil {
		dataMap = map[string]any{}
	}
	dataBytes, _ := json.Marshal(dataMap)

	const q = `
		INSERT INTO rejections (id, workspace, status, approval_id, job_id, iris_case_id, case_name, tenant, decided_by, data)
		VALUES ($1, $2, 'open', $3, $4, $5, $6, $7, $8, $9::jsonb)
		RETURNING created_at, updated_at`
	var createdAt, updatedAt time.Time
	if err := pool.QueryRow(ctx, q,
		id, ws, nullIfEmptyStr(in.ApprovalID), nullIfEmptyStr(in.JobID),
		nullIfEmptyStr(in.IRISCaseID), nullIfEmptyStr(in.CaseName),
		nullIfEmptyStr(in.Tenant), nullIfEmptyStr(in.DecidedBy), string(dataBytes),
	).Scan(&createdAt, &updatedAt); err != nil {
		return nil, err
	}
	in.ID = id
	in.Workspace = ws
	in.Status = "open"
	in.CreatedAt = createdAt
	in.UpdatedAt = updatedAt
	return &in, nil
}

// CompleteRejection marks a rejection item as completed by an analyst.
func CompleteRejection(ctx context.Context, pool *pgxpool.Pool, id, actorID, actorName string) (bool, error) {
	tag, err := pool.Exec(ctx, `
		UPDATE rejections
		SET status = 'completed', completed_by_user_id = $1, completed_by = $2, updated_at = NOW()
		WHERE id = $3 AND status = 'open'`, nullIfEmptyStr(actorID), nullIfEmptyStr(actorName), id)
	return tag.RowsAffected() > 0, err
}

func randomPrefixedID(prefix string) string {
	buf := make([]byte, 6)
	_, _ = rand.Read(buf)
	return prefix + hex.EncodeToString(buf)
}
