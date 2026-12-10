package db

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/HETSHI-PLAY/diptera/internal/numbering"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// CounterSnapshot represents shared counters for a workspace.
type CounterSnapshot struct {
	Workspace       string            `json:"workspace"`
	LastIrisCaseID  string            `json:"lastIrisCaseId"`
	TicketsByTenant map[string]string `json:"ticketsByTenant"`
	Tenants         []string          `json:"tenants"`
	UpdatedAt       time.Time         `json:"updatedAt"`
	UpdatedBy       string            `json:"updatedBy,omitempty"`
}

// ReserveCounterInput specifies which counter(s) to reserve atomically.
type ReserveCounterInput struct {
	Workspace  string `json:"workspace"`
	Tenant     string `json:"tenant"`
	WantTicket bool   `json:"wantTicket"`
	WantCaseID bool   `json:"wantCaseId"`
}

// ReserveCounterResult returns the newly allocated ticket and/or case ID plus updated snapshot.
type ReserveCounterResult struct {
	ReservedTicket string          `json:"reservedTicket,omitempty"`
	ReservedCaseID string          `json:"reservedCaseId,omitempty"`
	Counters       CounterSnapshot `json:"counters"`
}

// NormalizeWorkspace maps workspace keys safely to "asoc" or "soc".
func NormalizeWorkspace(raw string) string {
	if strings.EqualFold(strings.TrimSpace(raw), "soc") {
		return "soc"
	}
	return "asoc"
}

// GetCounters returns current shared counters for a workspace.
func GetCounters(ctx context.Context, pool *pgxpool.Pool, workspace string) (CounterSnapshot, error) {
	ws := NormalizeWorkspace(workspace)
	if err := ensureCounterRow(ctx, pool, ws); err != nil {
		return CounterSnapshot{}, err
	}
	var snap CounterSnapshot
	var lastCase *string
	var ticketsRaw, tenantsRaw []byte
	var updatedBy *string

	const q = `
		SELECT workspace, last_iris_case_id, tickets_by_tenant, tenants, updated_at, updated_by
		FROM workspace_counters WHERE workspace = $1`
	if err := pool.QueryRow(ctx, q, ws).Scan(&snap.Workspace, &lastCase, &ticketsRaw, &tenantsRaw, &snap.UpdatedAt, &updatedBy); err != nil {
		return CounterSnapshot{}, fmt.Errorf("read counters: %w", err)
	}
	if lastCase != nil {
		snap.LastIrisCaseID = *lastCase
	}
	if strings.TrimSpace(snap.LastIrisCaseID) == "" {
		var histCase string
		if err := pool.QueryRow(ctx, `
			SELECT iris_case_id FROM history_entries
			WHERE workspace = $1 AND COALESCE(iris_case_id,'') <> ''
			ORDER BY created_at DESC LIMIT 1`, ws).Scan(&histCase); err == nil && strings.TrimSpace(histCase) != "" {
			snap.LastIrisCaseID = strings.TrimSpace(histCase)
		}
	}
	if updatedBy != nil {
		snap.UpdatedBy = *updatedBy
	}
	snap.TicketsByTenant = map[string]string{}
	_ = json.Unmarshal(ticketsRaw, &snap.TicketsByTenant)
	_ = json.Unmarshal(tenantsRaw, &snap.Tenants)
	enrichCountersFromHistory(ctx, pool, ws, snap.TicketsByTenant, snap.Tenants)
	return snap, nil
}

var tenantAliasMap = map[string][]string{
	"praditauniversity": {"praditauniversity", "pradita", "pradita university", "pradita-university"},
	"ikmicirebon":       {"ikmicirebon", "ikmi", "ikmi cirebon", "ikmi-cirebon"},
	"instikibali":       {"instikibali", "instiki", "instiki bali", "instiki-bali"},
	"petra":             {"petra"},
	"sgu":               {"sgu"},
	"wicida":            {"wicida"},
}

func canonicalTenantAliasKey(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	sCompact := strings.NewReplacer(" ", "", "-", "", "_", "").Replace(s)
	for canon, aliases := range tenantAliasMap {
		if sCompact == canon {
			return canon
		}
		for _, al := range aliases {
			if s == al || sCompact == strings.NewReplacer(" ", "", "-", "", "_", "").Replace(al) {
				return canon
			}
		}
	}
	return sCompact
}

func lookupTenantTicketKey(tickets map[string]string, tenantKey string) (string, string) {
	want := strings.TrimSpace(tenantKey)
	if want == "" || len(tickets) == 0 {
		return "", ""
	}
	if v := strings.TrimSpace(tickets[want]); v != "" {
		return want, v
	}
	wantCanon := canonicalTenantAliasKey(want)
	for k, v := range tickets {
		val := strings.TrimSpace(v)
		if val == "" {
			continue
		}
		if strings.EqualFold(strings.TrimSpace(k), want) || canonicalTenantAliasKey(k) == wantCanon {
			return k, val
		}
	}
	return "", ""
}

func enrichCountersFromHistory(ctx context.Context, pool *pgxpool.Pool, ws string, tickets map[string]string, tenants []string) {
	if pool == nil || tickets == nil {
		return
	}
	rows, err := pool.Query(ctx, `
		SELECT DISTINCT ON (LOWER(tenant)) LOWER(tenant), ticket_number
		FROM history_entries
		WHERE workspace = $1 AND COALESCE(tenant,'') <> '' AND COALESCE(ticket_number,'') <> ''
		ORDER BY LOWER(tenant), created_at DESC`, ws)
	if err == nil {
		for rows.Next() {
			var ten, tkt string
			if rows.Scan(&ten, &tkt) == nil {
				ten = strings.TrimSpace(ten)
				tkt = strings.TrimSpace(tkt)
				if ten == "" || tkt == "" {
					continue
				}
				if _, existing := lookupTenantTicketKey(tickets, ten); existing == "" {
					tickets[ten] = tkt
				}
				canon := canonicalTenantAliasKey(ten)
				if canon != "" {
					if _, hasCanon := tickets[canon]; !hasCanon {
						tickets[canon] = tkt
					}
				}
			}
		}
		rows.Close()
	}

	// Ensure canonical lowercase tenant keys exist whenever an alias key was present.
	for _, ten := range tenants {
		k := strings.TrimSpace(ten)
		if k == "" {
			continue
		}
		if _, v := lookupTenantTicketKey(tickets, k); v != "" {
			if _, ok := tickets[k]; !ok {
				tickets[k] = v
			}
		}
	}
}

// ReserveCounter atomically increments ticket and/or case ID counters under a PostgreSQL row lock.
func ReserveCounter(ctx context.Context, pool *pgxpool.Pool, in ReserveCounterInput, actorName string) (ReserveCounterResult, error) {
	ws := NormalizeWorkspace(in.Workspace)
	if err := ensureCounterRow(ctx, pool, ws); err != nil {
		return ReserveCounterResult{}, err
	}

	tx, err := pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return ReserveCounterResult{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var lastCase *string
	var ticketsRaw, tenantsRaw []byte
	const qLock = `
		SELECT last_iris_case_id, tickets_by_tenant, tenants
		FROM workspace_counters
		WHERE workspace = $1
		FOR UPDATE`
	if err := tx.QueryRow(ctx, qLock, ws).Scan(&lastCase, &ticketsRaw, &tenantsRaw); err != nil {
		return ReserveCounterResult{}, fmt.Errorf("lock counter row: %w", err)
	}

	tickets := map[string]string{}
	_ = json.Unmarshal(ticketsRaw, &tickets)
	var tenants []string
	_ = json.Unmarshal(tenantsRaw, &tenants)

	curCase := ""
	if lastCase != nil {
		curCase = strings.TrimSpace(*lastCase)
	}

	var res ReserveCounterResult
	tenantKey := strings.TrimSpace(in.Tenant)
	if in.WantTicket && tenantKey != "" {
		_, base := lookupTenantTicketKey(tickets, tenantKey)
		if base == "" {
			base = strings.ToUpper(tenantKey) + "-0000"
		}
		next, ok := numbering.NextValue(base)
		if !ok {
			next = strings.ToUpper(tenantKey) + "-0001"
		}
		tickets[tenantKey] = next
		res.ReservedTicket = next
	}

	if in.WantCaseID {
		base := curCase
		if base == "" {
			base = "#1000"
		}
		next, ok := numbering.NextValue(base)
		if !ok {
			next = "#1001"
		}
		curCase = next
		res.ReservedCaseID = next
	}

	nextTicketsBytes, _ := json.Marshal(tickets)
	var updatedAt time.Time
	const qUpdate = `
		UPDATE workspace_counters
		SET last_iris_case_id = $1, tickets_by_tenant = $2::jsonb, updated_at = NOW(), updated_by = $3
		WHERE workspace = $4
		RETURNING updated_at`
	if err := tx.QueryRow(ctx, qUpdate, nullIfEmptyStr(curCase), string(nextTicketsBytes), nullIfEmptyStr(actorName), ws).Scan(&updatedAt); err != nil {
		return ReserveCounterResult{}, fmt.Errorf("update counter row: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return ReserveCounterResult{}, err
	}

	res.Counters = CounterSnapshot{
		Workspace:       ws,
		LastIrisCaseID:  curCase,
		TicketsByTenant: tickets,
		Tenants:         tenants,
		UpdatedAt:       updatedAt,
		UpdatedBy:       actorName,
	}
	return res, nil
}

// SyncCounter updates baseline counter values (only advancing or replacing explicit fields).
func SyncCounter(ctx context.Context, pool *pgxpool.Pool, workspace, lastCaseID string, ticketsByTenant map[string]string, tenants []string, actorName string) (CounterSnapshot, error) {
	ws := NormalizeWorkspace(workspace)
	if err := ensureCounterRow(ctx, pool, ws); err != nil {
		return CounterSnapshot{}, err
	}

	tx, err := pool.Begin(ctx)
	if err != nil {
		return CounterSnapshot{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var curCasePtr *string
	var curTicketsRaw, curTenantsRaw []byte
	if err := tx.QueryRow(ctx, `SELECT last_iris_case_id, tickets_by_tenant, tenants FROM workspace_counters WHERE workspace = $1 FOR UPDATE`, ws).
		Scan(&curCasePtr, &curTicketsRaw, &curTenantsRaw); err != nil {
		return CounterSnapshot{}, err
	}

	mergedTickets := map[string]string{}
	_ = json.Unmarshal(curTicketsRaw, &mergedTickets)
	for k, v := range ticketsByTenant {
		tk := strings.TrimSpace(k)
		tv := strings.TrimSpace(v)
		if tk != "" && tv != "" {
			mergedTickets[tk] = tv
		}
	}

	var mergedTenants []string
	_ = json.Unmarshal(curTenantsRaw, &mergedTenants)
	if tenants != nil {
		mergedTenants = tenants
	}

	nextCase := ""
	if curCasePtr != nil {
		nextCase = *curCasePtr
	}
	if strings.TrimSpace(lastCaseID) != "" {
		nextCase = strings.TrimSpace(lastCaseID)
	}

	tb, _ := json.Marshal(mergedTickets)
	tnb, _ := json.Marshal(mergedTenants)
	var updatedAt time.Time
	if err := tx.QueryRow(ctx, `
		UPDATE workspace_counters
		SET last_iris_case_id = $1, tickets_by_tenant = $2::jsonb, tenants = $3::jsonb, updated_at = NOW(), updated_by = $4
		WHERE workspace = $5
		RETURNING updated_at`,
		nullIfEmptyStr(nextCase), string(tb), string(tnb), nullIfEmptyStr(actorName), ws,
	).Scan(&updatedAt); err != nil {
		return CounterSnapshot{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return CounterSnapshot{}, err
	}
	return CounterSnapshot{
		Workspace:       ws,
		LastIrisCaseID:  nextCase,
		TicketsByTenant: mergedTickets,
		Tenants:         mergedTenants,
		UpdatedAt:       updatedAt,
		UpdatedBy:       actorName,
	}, nil
}

func ensureCounterRow(ctx context.Context, pool *pgxpool.Pool, ws string) error {
	defaultTenants := `["wicida","instikibali","petra","praditauniversity","sgu","ikmicirebon"]`
	if ws == "soc" {
		defaultTenants = `[]`
	}
	const q = `
		INSERT INTO workspace_counters (workspace, tickets_by_tenant, tenants)
		VALUES ($1, '{}'::jsonb, $2::jsonb)
		ON CONFLICT (workspace) DO NOTHING`
	_, err := pool.Exec(ctx, q, ws, defaultTenants)
	return err
}

func nullIfEmptyStr(s string) any {
	trimmed := strings.TrimSpace(s)
	if trimmed == "" {
		return nil
	}
	return trimmed
}
