package actor

import (
	"context"
	"fmt"
	"net/netip"
	"net/url"
	"strings"
	"time"

	"github.com/HETSHI-PLAY/diptera/internal/enrich"
	"github.com/jackc/pgx/v5/pgxpool"
)

// SearchParams controls Actor / IP history search and enrichment.
type SearchParams struct {
	Query     string
	Workspace string
	Tenant    string
	Limit     int
}

// IndicatorMatch represents one matching incident record for an IP or CIDR search.
type IndicatorMatch struct {
	IndicatorID     int64     `json:"indicatorId"`
	IPAddress       string    `json:"ipAddress"`
	Subnet24        string    `json:"subnet24,omitempty"`
	HistoryEntryID  string    `json:"historyEntryId,omitempty"`
	RunID           string    `json:"runId,omitempty"`
	IRISCaseID      string    `json:"irisCaseId,omitempty"`
	CaseName        string    `json:"caseName,omitempty"`
	TicketNumber    string    `json:"ticketNumber,omitempty"`
	Workspace       string    `json:"workspace"`
	Tenant          string    `json:"tenant,omitempty"`
	Classification  string    `json:"classification,omitempty"`
	Severity        string    `json:"severity,omitempty"`
	RuleDescription string    `json:"ruleDescription,omitempty"`
	SeenAt          time.Time `json:"seenAt"`
}

// SearchSummary aggregates cross-tenant activity counts for an actor query.
type SearchSummary struct {
	TotalMatches    int            `json:"totalMatches"`
	UniqueCases     int            `json:"uniqueCases"`
	TenantsSeen     []string       `json:"tenantsSeen"`
	FirstSeenAt     *time.Time     `json:"firstSeenAt,omitempty"`
	LastSeenAt      *time.Time     `json:"lastSeenAt,omitempty"`
	Classifications map[string]int `json:"classifications"`
	Severities      map[string]int `json:"severities"`
}

// SearchResponse is returned by GET /api/actors/search.
type SearchResponse struct {
	Query         string           `json:"query"`
	Normalized    string           `json:"normalized"`
	QueryType     string           `json:"queryType"` // ipv4 | ipv6 | cidr
	NeuropetraURL string           `json:"neuropetraUrl,omitempty"`
	Intel         *enrich.IPIntel  `json:"intel,omitempty"`
	Summary       SearchSummary    `json:"summary"`
	Matches       []IndicatorMatch `json:"matches"`
}

// ParseActorQuery validates and normalizes an IPv4, IPv6, or CIDR query string.
func ParseActorQuery(raw string) (normalized, queryType string, err error) {
	q := strings.TrimSpace(raw)
	if q == "" {
		return "", "", fmt.Errorf("parameter query IP atau CIDR tidak boleh kosong")
	}
	if strings.Contains(q, "/") {
		pfx, pErr := netip.ParsePrefix(q)
		if pErr != nil {
			return "", "", fmt.Errorf("format CIDR tidak valid: %v", pErr)
		}
		return pfx.Masked().String(), "cidr", nil
	}
	addr, aErr := netip.ParseAddr(q)
	if aErr != nil {
		return "", "", fmt.Errorf("format alamat IP tidak valid: %v", aErr)
	}
	if addr.Is6() {
		return addr.String(), "ipv6", nil
	}
	return addr.String(), "ipv4", nil
}

// BuildNeuropetraURL builds a clean deep-link to the shared Neuropetra IP profile page.
func BuildNeuropetraURL(baseURL, ip string) string {
	trimmed := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if trimmed == "" || strings.TrimSpace(ip) == "" {
		return ""
	}
	return trimmed + "/ip/" + url.PathEscape(strings.TrimSpace(ip))
}

// Search queries case_indicators (using exact inet match or GiST CIDR <<= match) and enriches exact IPs.
func Search(ctx context.Context, pool *pgxpool.Pool, enricher *enrich.Enricher, neuropetraURL string, p SearchParams) (SearchResponse, error) {
	norm, qType, err := ParseActorQuery(p.Query)
	if err != nil {
		return SearchResponse{}, err
	}
	limit := p.Limit
	if limit <= 0 || limit > 500 {
		limit = 100
	}

	out := SearchResponse{
		Query:      p.Query,
		Normalized: norm,
		QueryType:  qType,
		Matches:    []IndicatorMatch{},
		Summary: SearchSummary{
			TenantsSeen:     []string{},
			Classifications: map[string]int{},
			Severities:      map[string]int{},
		},
	}

	if qType == "ipv4" || qType == "ipv6" {
		out.NeuropetraURL = BuildNeuropetraURL(neuropetraURL, norm)
		if enricher != nil {
			intelMap, _ := enricher.EnrichIPs(ctx, []string{norm})
			if info, ok := intelMap[norm]; ok {
				out.Intel = &info
			}
		}
	}

	if pool == nil {
		return out, nil
	}

	where := []string{}
	args := []any{norm}
	if qType == "cidr" {
		where = append(where, "ci.ip_address <<= $1::cidr")
	} else {
		where = append(where, "ci.ip_address = $1::inet")
	}
	idx := 2

	if ws := strings.ToLower(strings.TrimSpace(p.Workspace)); ws != "" && ws != "all" {
		where = append(where, fmt.Sprintf("ci.workspace = $%d", idx))
		args = append(args, ws)
		idx++
	}
	if t := strings.TrimSpace(p.Tenant); t != "" && !strings.EqualFold(t, "all") {
		where = append(where, fmt.Sprintf("LOWER(COALESCE(ci.tenant,'')) = LOWER($%d)", idx))
		args = append(args, t)
		idx++
	}
	args = append(args, limit)

	sqlQ := fmt.Sprintf(`
		SELECT ci.id, host(ci.ip_address), COALESCE(ci.subnet_24::text,''), COALESCE(ci.history_entry_id,''),
		       COALESCE(ci.run_id,''), COALESCE(ci.iris_case_id,''), COALESCE(h.case_name,''),
		       COALESCE(h.ticket_number,''), ci.workspace, COALESCE(ci.tenant,''),
		       COALESCE(ci.classification,''), COALESCE(ci.severity,''),
		       COALESCE(ci.rule_description,''), ci.seen_at
		FROM case_indicators ci
		LEFT JOIN history_entries h ON h.id = ci.history_entry_id
		WHERE %s
		ORDER BY ci.seen_at DESC
		LIMIT $%d`, strings.Join(where, " AND "), idx)

	rows, err := pool.Query(ctx, sqlQ, args...)
	if err != nil {
		return out, err
	}
	defer rows.Close()

	uniqueCases := map[string]struct{}{}
	tenantSet := map[string]struct{}{}

	for rows.Next() {
		var m IndicatorMatch
		if err := rows.Scan(
			&m.IndicatorID, &m.IPAddress, &m.Subnet24, &m.HistoryEntryID, &m.RunID,
			&m.IRISCaseID, &m.CaseName, &m.TicketNumber, &m.Workspace, &m.Tenant,
			&m.Classification, &m.Severity, &m.RuleDescription, &m.SeenAt,
		); err != nil {
			return out, err
		}
		out.Matches = append(out.Matches, m)

		caseKey := m.HistoryEntryID
		if caseKey == "" {
			caseKey = fmt.Sprintf("ind-%d", m.IndicatorID)
		}
		uniqueCases[caseKey] = struct{}{}

		if m.Tenant != "" {
			tenantSet[m.Tenant] = struct{}{}
		}
		if m.Classification != "" {
			out.Summary.Classifications[m.Classification]++
		}
		if m.Severity != "" {
			out.Summary.Severities[m.Severity]++
		}
		if out.Summary.FirstSeenAt == nil || m.SeenAt.Before(*out.Summary.FirstSeenAt) {
			t := m.SeenAt
			out.Summary.FirstSeenAt = &t
		}
		if out.Summary.LastSeenAt == nil || m.SeenAt.After(*out.Summary.LastSeenAt) {
			t := m.SeenAt
			out.Summary.LastSeenAt = &t
		}
	}
	if err := rows.Err(); err != nil {
		return out, err
	}

	out.Summary.TotalMatches = len(out.Matches)
	out.Summary.UniqueCases = len(uniqueCases)
	for t := range tenantSet {
		out.Summary.TenantsSeen = append(out.Summary.TenantsSeen, t)
	}
	return out, nil
}
