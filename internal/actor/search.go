package actor

import (
	"context"
	"fmt"
	"net/netip"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/HETSHI-PLAY/diptera/internal/enrich"
	"github.com/HETSHI-PLAY/diptera/internal/stats"
	"github.com/jackc/pgx/v5/pgxpool"
)

// MaxBatchActors bounds the number of unique IP/CIDR targets processed per batch request.
const MaxBatchActors = 50

// SearchParams controls Actor / IP history search and enrichment.
type SearchParams struct {
	Query     string
	Workspace string
	Tenant    string
	Limit     int
}

// ParsedTarget represents one deduplicated, normalized actor query extracted from free-form input.
type ParsedTarget struct {
	Query      string `json:"query"`
	Normalized string `json:"normalized"`
	QueryType  string `json:"queryType"` // ipv4 | ipv6 | cidr
}

// BatchSearchParams controls batch Actor / IP search across up to 50 targets.
type BatchSearchParams struct {
	Raw       string
	Queries   []string
	Workspace string
	Tenant    string
}

// BatchSearchItem provides a compact reputation + Diptera incident summary for one actor.
type BatchSearchItem struct {
	Query                  string          `json:"query"`
	Normalized             string          `json:"normalized"`
	QueryType              string          `json:"queryType"`
	NeuropetraURL          string          `json:"neuropetraUrl,omitempty"`
	Intel                  *enrich.IPIntel `json:"intel,omitempty"`
	UniqueCases            int             `json:"uniqueCases"`
	TotalMatches           int             `json:"totalMatches"`
	TenantsSeen            []string        `json:"tenantsSeen"`
	DominantSeverity       string          `json:"dominantSeverity,omitempty"`
	DominantClassification string          `json:"dominantClassification,omitempty"`
	LastSeenAt             *time.Time      `json:"lastSeenAt,omitempty"`
}

// BatchSearchTotals summarizes key counts across the entire batch search result.
type BatchSearchTotals struct {
	TotalTargets       int `json:"totalTargets"`
	MaliciousCount     int `json:"maliciousCount"`
	SeenInDipteraCount int `json:"seenInDipteraCount"`
	TotalUniqueCases   int `json:"totalUniqueCases"`
}

// BatchSearchResponse is returned by POST /api/actors/search-batch.
type BatchSearchResponse struct {
	TotalInput     int               `json:"totalInput"`
	TruncatedCount int               `json:"truncatedCount"`
	Totals         BatchSearchTotals `json:"totals"`
	Items          []BatchSearchItem `json:"items"`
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

// TenantStat captures attack frequency and share per target tenant.
type TenantStat struct {
	Tenant string `json:"tenant"`
	Count  int    `json:"count"`
	Pct    int    `json:"pct"`
}

// CountItem represents a ranked tactic, rule, or attack type count.
type CountItem struct {
	Name  string `json:"name"`
	Count int    `json:"count"`
}

// TimelinePoint captures daily event volume for an actor.
type TimelinePoint struct {
	Date  string `json:"date"`
	Count int    `json:"count"`
}

// ActorAnalytics provides visual breakdown metrics (targets, MITRE tactics, rules, timeline, intent summary).
type ActorAnalytics struct {
	TargetTenants     []TenantStat    `json:"targetTenants"`
	TargetHosts       []string        `json:"targetHosts"`
	EndpointsTargeted []string        `json:"endpointsTargeted"`
	AttackTactics     []CountItem     `json:"attackTactics"`
	TopRules          []CountItem     `json:"topRules"`
	Timeline          []TimelinePoint `json:"timeline"`
	IntentSummary     string          `json:"intentSummary"`
}

// SearchResponse is returned by GET /api/actors/search.
type SearchResponse struct {
	Query         string           `json:"query"`
	Normalized    string           `json:"normalized"`
	QueryType     string           `json:"queryType"` // ipv4 | ipv6 | cidr
	NeuropetraURL string           `json:"neuropetraUrl,omitempty"`
	Intel         *enrich.IPIntel  `json:"intel,omitempty"`
	Summary       SearchSummary    `json:"summary"`
	Analytics     ActorAnalytics   `json:"analytics"`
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

// ParseMultiActorQueries extracts unique IPv4, IPv6, and CIDR targets from free-form text
// (newlines, commas, whitespace, defanged indicators, or pasted logs), capped at maxItems.
func ParseMultiActorQueries(raw string, explicit []string, maxItems int) ([]ParsedTarget, int) {
	if maxItems <= 0 {
		maxItems = MaxBatchActors
	}

	var sources []string
	for _, s := range explicit {
		if strings.TrimSpace(s) != "" {
			sources = append(sources, s)
		}
	}
	if strings.TrimSpace(raw) != "" {
		sources = append(sources, raw)
	}
	if len(sources) == 0 {
		return nil, 0
	}

	seen := map[string]struct{}{}
	var out []ParsedTarget
	truncated := 0

	addCandidate := func(tok string) {
		normTok := cleanActorCandidateToken(tok)
		if normTok == "" {
			return
		}
		norm, qType, err := ParseActorQuery(normTok)
		if err != nil {
			return
		}
		if _, exists := seen[norm]; exists {
			return
		}
		seen[norm] = struct{}{}
		if len(out) >= maxItems {
			truncated++
			return
		}
		out = append(out, ParsedTarget{
			Query:      normTok,
			Normalized: norm,
			QueryType:  qType,
		})
	}

	for _, src := range sources {
		clean := unDefangText(src)
		tokens := strings.FieldsFunc(clean, func(r rune) bool {
			return unicode.IsSpace(r) || strings.ContainsRune(",;\"'()<>|={}`", r)
		})
		for _, tok := range tokens {
			addCandidate(tok)
		}
	}
	return out, truncated
}

func unDefangText(s string) string {
	out := s
	for i := 0; i < 4; i++ {
		next := defangDotSimple.ReplaceAllString(out, "$1.$2")
		next = defangColonSimple.ReplaceAllString(next, "$1:$2")
		if next == out {
			break
		}
		out = next
	}
	return out
}

func cleanActorCandidateToken(raw string) string {
	trimmedOrig := strings.TrimSpace(raw)
	if trimmedOrig == "" {
		return ""
	}
	if strings.HasPrefix(trimmedOrig, "[") {
		if end := strings.Index(trimmedOrig, "]"); end > 1 {
			inner := trimmedOrig[1:end]
			rest := strings.TrimPrefix(trimmedOrig[end+1:], ":")
			if rest == "" || isValidPortStr(rest) {
				if _, err := netip.ParseAddr(inner); err == nil {
					return inner
				}
			}
		}
	}
	tok := strings.Trim(trimmedOrig, "[].,;\"'()`<>|")
	if !strings.HasSuffix(tok, "::") {
		tok = strings.TrimRight(tok, ":")
	}
	if !strings.HasPrefix(tok, "::") {
		tok = strings.TrimLeft(tok, ":")
	}
	if tok == "" {
		return ""
	}
	// Strip ipv4:port (single colon + numeric port 1..65535)
	if strings.Count(tok, ":") == 1 && strings.Contains(tok, ".") {
		hostPart, portPart, ok := strings.Cut(tok, ":")
		if ok && isValidPortStr(portPart) {
			tok = hostPart
		}
	}
	return tok
}

func isValidPortStr(s string) bool {
	if s == "" || len(s) > 5 {
		return false
	}
	n, err := strconv.Atoi(s)
	return err == nil && n >= 1 && n <= 65535
}

// SearchBatch enriches and summarizes up to 50 IP/CIDR actors in a single batch call.
func SearchBatch(ctx context.Context, pool *pgxpool.Pool, enricher *enrich.Enricher, neuropetraURL string, p BatchSearchParams) (BatchSearchResponse, error) {
	targets, truncated := ParseMultiActorQueries(p.Raw, p.Queries, MaxBatchActors)
	if len(targets) == 0 {
		return BatchSearchResponse{}, fmt.Errorf("tidak ditemukan alamat IPv4, IPv6, atau CIDR yang valid")
	}

	var exactIPs []string
	var cidrTargets []ParsedTarget
	for _, tgt := range targets {
		if tgt.QueryType == "ipv4" || tgt.QueryType == "ipv6" {
			exactIPs = append(exactIPs, tgt.Normalized)
		} else if tgt.QueryType == "cidr" {
			cidrTargets = append(cidrTargets, tgt)
		}
	}

	intelMap := map[string]enrich.IPIntel{}
	if enricher != nil && len(exactIPs) > 0 {
		intelMap, _ = enricher.EnrichIPs(ctx, exactIPs)
	}

	type aggBucket struct {
		totalMatches int
		cases        map[string]struct{}
		tenants      map[string]struct{}
		sevCounts    map[string]int
		clsCounts    map[string]int
		lastSeen     *time.Time
	}
	getBucket := func(m map[string]*aggBucket, key string) *aggBucket {
		b, ok := m[key]
		if !ok {
			b = &aggBucket{
				cases:     map[string]struct{}{},
				tenants:   map[string]struct{}{},
				sevCounts: map[string]int{},
				clsCounts: map[string]int{},
			}
			m[key] = b
		}
		return b
	}
	recordRow := func(b *aggBucket, id int64, histID, tenant, cls, sev string, seenAt time.Time) {
		b.totalMatches++
		caseKey := histID
		if strings.TrimSpace(caseKey) == "" {
			caseKey = fmt.Sprintf("ind-%d", id)
		}
		b.cases[caseKey] = struct{}{}
		if t := strings.TrimSpace(tenant); t != "" {
			b.tenants[t] = struct{}{}
		}
		if s := strings.TrimSpace(sev); s != "" {
			b.sevCounts[s]++
		}
		if c := strings.TrimSpace(cls); c != "" {
			b.clsCounts[c]++
		}
		if b.lastSeen == nil || seenAt.After(*b.lastSeen) {
			ts := seenAt
			b.lastSeen = &ts
		}
	}

	buckets := map[string]*aggBucket{}
	globalCases := map[string]struct{}{}
	ws := strings.ToLower(strings.TrimSpace(p.Workspace))
	tenantFilter := strings.TrimSpace(p.Tenant)

	if pool != nil {
		if len(exactIPs) > 0 {
			where := []string{"ci.ip_address = ANY($1::inet[])"}
			args := []any{exactIPs}
			idx := 2
			if ws != "" && ws != "all" {
				where = append(where, fmt.Sprintf("ci.workspace = $%d", idx))
				args = append(args, ws)
				idx++
			}
			if tenantFilter != "" && !strings.EqualFold(tenantFilter, "all") {
				where = append(where, fmt.Sprintf("LOWER(COALESCE(ci.tenant,'')) = LOWER($%d)", idx))
				args = append(args, tenantFilter)
			}
			sqlQ := fmt.Sprintf(`
				SELECT host(ci.ip_address), ci.id, COALESCE(ci.history_entry_id,''),
				       COALESCE(ci.tenant,''), COALESCE(ci.classification,''),
				       COALESCE(ci.severity,''), ci.seen_at
				FROM case_indicators ci
				WHERE %s`, strings.Join(where, " AND "))

			rows, err := pool.Query(ctx, sqlQ, args...)
			if err != nil {
				return BatchSearchResponse{}, err
			}
			for rows.Next() {
				var ipHost, histID, ten, cls, sev string
				var indID int64
				var seenAt time.Time
				if err := rows.Scan(&ipHost, &indID, &histID, &ten, &cls, &sev, &seenAt); err != nil {
					rows.Close()
					return BatchSearchResponse{}, err
				}
				normHost := ipHost
				if addr, aErr := netip.ParseAddr(ipHost); aErr == nil {
					normHost = addr.String()
				}
				recordRow(getBucket(buckets, normHost), indID, histID, ten, cls, sev, seenAt)
				caseKey := histID
				if strings.TrimSpace(caseKey) == "" {
					caseKey = fmt.Sprintf("ind-%d", indID)
				}
				globalCases[caseKey] = struct{}{}
			}
			if err := rows.Err(); err != nil {
				rows.Close()
				return BatchSearchResponse{}, err
			}
			rows.Close()
		}

		for _, cTgt := range cidrTargets {
			where := []string{"ci.ip_address <<= $1::cidr"}
			args := []any{cTgt.Normalized}
			idx := 2
			if ws != "" && ws != "all" {
				where = append(where, fmt.Sprintf("ci.workspace = $%d", idx))
				args = append(args, ws)
				idx++
			}
			if tenantFilter != "" && !strings.EqualFold(tenantFilter, "all") {
				where = append(where, fmt.Sprintf("LOWER(COALESCE(ci.tenant,'')) = LOWER($%d)", idx))
				args = append(args, tenantFilter)
			}
			sqlQ := fmt.Sprintf(`
				SELECT ci.id, COALESCE(ci.history_entry_id,''),
				       COALESCE(ci.tenant,''), COALESCE(ci.classification,''),
				       COALESCE(ci.severity,''), ci.seen_at
				FROM case_indicators ci
				WHERE %s`, strings.Join(where, " AND "))
			rows, err := pool.Query(ctx, sqlQ, args...)
			if err != nil {
				return BatchSearchResponse{}, err
			}
			b := getBucket(buckets, cTgt.Normalized)
			for rows.Next() {
				var histID, ten, cls, sev string
				var indID int64
				var seenAt time.Time
				if err := rows.Scan(&indID, &histID, &ten, &cls, &sev, &seenAt); err != nil {
					rows.Close()
					return BatchSearchResponse{}, err
				}
				recordRow(b, indID, histID, ten, cls, sev, seenAt)
				caseKey := histID
				if strings.TrimSpace(caseKey) == "" {
					caseKey = fmt.Sprintf("ind-%d", indID)
				}
				globalCases[caseKey] = struct{}{}
			}
			if err := rows.Err(); err != nil {
				rows.Close()
				return BatchSearchResponse{}, err
			}
			rows.Close()
		}
	}

	items := make([]BatchSearchItem, 0, len(targets))
	var totals BatchSearchTotals
	totals.TotalTargets = len(targets)

	for _, tgt := range targets {
		item := BatchSearchItem{
			Query:       tgt.Query,
			Normalized:  tgt.Normalized,
			QueryType:   tgt.QueryType,
			TenantsSeen: []string{},
		}
		if tgt.QueryType == "ipv4" || tgt.QueryType == "ipv6" {
			item.NeuropetraURL = BuildNeuropetraURL(neuropetraURL, tgt.Normalized)
			if info, ok := intelMap[tgt.Normalized]; ok {
				cp := info
				item.Intel = &cp
				if cp.Score > 0 && cp.ReputationSource != "cdn_edge" {
					totals.MaliciousCount++
				}
			}
		}
		if b, ok := buckets[tgt.Normalized]; ok {
			item.TotalMatches = b.totalMatches
			item.UniqueCases = len(b.cases)
			item.LastSeenAt = b.lastSeen
			for ten := range b.tenants {
				item.TenantsSeen = append(item.TenantsSeen, ten)
			}
			sort.Strings(item.TenantsSeen)
			item.DominantSeverity = pickHighestSeverity(b.sevCounts)
			item.DominantClassification = pickDominantClassification(b.clsCounts)
			if item.TotalMatches > 0 {
				totals.SeenInDipteraCount++
			}
		}
		items = append(items, item)
	}
	totals.TotalUniqueCases = len(globalCases)

	sort.SliceStable(items, func(i, j int) bool {
		si, sj := 0, 0
		if items[i].Intel != nil {
			si = items[i].Intel.Score
		}
		if items[j].Intel != nil {
			sj = items[j].Intel.Score
		}
		if si != sj {
			return si > sj
		}
		if items[i].UniqueCases != items[j].UniqueCases {
			return items[i].UniqueCases > items[j].UniqueCases
		}
		return items[i].TotalMatches > items[j].TotalMatches
	})

	return BatchSearchResponse{
		TotalInput:     len(targets) + truncated,
		TruncatedCount: truncated,
		Totals:         totals,
		Items:          items,
	}, nil
}

func pickHighestSeverity(counts map[string]int) string {
	if len(counts) == 0 {
		return ""
	}
	for _, rank := range []string{"Critical", "High", "Medium", "Low", "Informational"} {
		for k := range counts {
			if strings.EqualFold(k, rank) {
				return rank
			}
		}
	}
	for k := range counts {
		return k
	}
	return ""
}

func pickDominantClassification(counts map[string]int) string {
	if len(counts) == 0 {
		return ""
	}
	tpCount, fpCount := 0, 0
	for k, v := range counts {
		low := strings.ToLower(k)
		if strings.Contains(low, "true") || low == "tp" {
			tpCount += v
		} else if strings.Contains(low, "false") || low == "fp" {
			fpCount += v
		}
	}
	if tpCount > 0 {
		return "True Positive"
	}
	if fpCount > 0 {
		return "False Positive"
	}
	for k := range counts {
		return k
	}
	return ""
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
	sort.Strings(out.Summary.TenantsSeen)
	out.Analytics = BuildActorAnalytics(out.Matches, out.Intel, out.Summary)
	return out, nil
}

// BuildActorAnalytics derives target tenants, tactics, top rules, timeline, and intent summary.
func BuildActorAnalytics(matches []IndicatorMatch, intel *enrich.IPIntel, summary SearchSummary) ActorAnalytics {
	an := ActorAnalytics{
		TargetTenants:     []TenantStat{},
		TargetHosts:       []string{},
		EndpointsTargeted: []string{},
		AttackTactics:     []CountItem{},
		TopRules:          []CountItem{},
		Timeline:          []TimelinePoint{},
	}

	tenantCounts := map[string]int{}
	ruleCounts := map[string]int{}
	tacticCounts := map[string]int{}
	dateCounts := map[string]int{}
	wib := stats.WIBLocation()

	for _, m := range matches {
		if strings.TrimSpace(m.Tenant) != "" {
			tenantCounts[m.Tenant]++
		}
		if r := strings.TrimSpace(m.RuleDescription); r != "" {
			ruleCounts[r]++
			if tac := inferTacticFromRule(r); tac != "" {
				tacticCounts[tac]++
			}
		}
		if strings.TrimSpace(m.Classification) != "" {
			tacticCounts[m.Classification]++
		}
		dk := m.SeenAt.In(wib).Format("2006-01-02")
		dateCounts[dk]++
	}

	if intel != nil {
		an.TargetHosts = append(an.TargetHosts, intel.TargetHosts...)
		an.EndpointsTargeted = append(an.EndpointsTargeted, intel.EndpointsTargeted...)
		for _, t := range intel.MitreTactics {
			if strings.TrimSpace(t) != "" {
				tacticCounts[t] += maxInt(1, intel.TotalAlertCount)
			}
		}
		for _, a := range intel.AttackTypes {
			if strings.TrimSpace(a) != "" {
				tacticCounts[a]++
			}
		}
	}

	totalTenants := len(matches)
	for ten, cnt := range tenantCounts {
		pct := 0
		if totalTenants > 0 {
			pct = (cnt * 100) / totalTenants
		}
		an.TargetTenants = append(an.TargetTenants, TenantStat{Tenant: ten, Count: cnt, Pct: pct})
	}
	sort.Slice(an.TargetTenants, func(i, j int) bool {
		if an.TargetTenants[i].Count != an.TargetTenants[j].Count {
			return an.TargetTenants[i].Count > an.TargetTenants[j].Count
		}
		return an.TargetTenants[i].Tenant < an.TargetTenants[j].Tenant
	})

	for k, v := range tacticCounts {
		an.AttackTactics = append(an.AttackTactics, CountItem{Name: k, Count: v})
	}
	sort.Slice(an.AttackTactics, func(i, j int) bool {
		if an.AttackTactics[i].Count != an.AttackTactics[j].Count {
			return an.AttackTactics[i].Count > an.AttackTactics[j].Count
		}
		return an.AttackTactics[i].Name < an.AttackTactics[j].Name
	})
	if len(an.AttackTactics) > 8 {
		an.AttackTactics = an.AttackTactics[:8]
	}

	for k, v := range ruleCounts {
		an.TopRules = append(an.TopRules, CountItem{Name: k, Count: v})
	}
	sort.Slice(an.TopRules, func(i, j int) bool {
		if an.TopRules[i].Count != an.TopRules[j].Count {
			return an.TopRules[i].Count > an.TopRules[j].Count
		}
		return an.TopRules[i].Name < an.TopRules[j].Name
	})
	if len(an.TopRules) > 8 {
		an.TopRules = an.TopRules[:8]
	}

	dates := make([]string, 0, len(dateCounts))
	for d := range dateCounts {
		dates = append(dates, d)
	}
	sort.Strings(dates)
	for _, d := range dates {
		an.Timeline = append(an.Timeline, TimelinePoint{Date: d, Count: dateCounts[d]})
	}

	// Build concise Bahasa Indonesia intent summary from verified facts only
	parts := []string{}
	if len(matches) > 0 {
		topTen := ""
		if len(an.TargetTenants) > 0 {
			topTen = fmt.Sprintf(" paling sering menargetkan tenant %s (%d/%d kasus)", an.TargetTenants[0].Tenant, an.TargetTenants[0].Count, len(matches))
		}
		parts = append(parts, fmt.Sprintf("Tercatat pada %d kasus unik (%d kemunculan)%s.", summary.UniqueCases, summary.TotalMatches, topTen))
	} else if intel != nil && intel.TotalAlertCount > 0 {
		parts = append(parts, fmt.Sprintf("Belum ada riwayat kasus Diptera, namun tercatat %d alert pada Neuropetra IP-Intel.", intel.TotalAlertCount))
	} else {
		parts = append(parts, "Belum ada riwayat aktivitas pada kasus Diptera maupun Neuropetra IP-Intel.")
	}
	if len(an.TopRules) > 0 {
		parts = append(parts, fmt.Sprintf("Indikasi dominan: %s.", an.TopRules[0].Name))
	}
	if len(an.EndpointsTargeted) > 0 {
		parts = append(parts, fmt.Sprintf("Endpoint target teramati: %s.", strings.Join(limitSlice(an.EndpointsTargeted, 3), ", ")))
	}
	an.IntentSummary = strings.Join(parts, " ")
	return an
}

func inferTacticFromRule(rule string) string {
	low := strings.ToLower(rule)
	switch {
	case strings.Contains(low, "brute") || strings.Contains(low, "auth") || strings.Contains(low, "ssh") || strings.Contains(low, "login"):
		return "Credential Access / Brute Force"
	case strings.Contains(low, "sqli") || strings.Contains(low, "sql") || strings.Contains(low, "xss") || strings.Contains(low, "rce") || strings.Contains(low, "exploit") || strings.Contains(low, "injection"):
		return "Exploitation / Web Attack"
	case strings.Contains(low, "scan") || strings.Contains(low, "recon") || strings.Contains(low, "probe") || strings.Contains(low, "404"):
		return "Reconnaissance / Scanning"
	case strings.Contains(low, "ddos") || strings.Contains(low, "flood") || strings.Contains(low, "dos"):
		return "Impact / DoS"
	case strings.Contains(low, "malware") || strings.Contains(low, "trojan") || strings.Contains(low, "webshell"):
		return "Execution / Malware"
	default:
		return ""
	}
}

func limitSlice(s []string, n int) []string {
	if len(s) <= n {
		return s
	}
	return s[:n]
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}
