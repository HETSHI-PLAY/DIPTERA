package actor

import (
	"context"
	"encoding/json"
	"net/netip"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	defangDotSimple   = regexp.MustCompile(`(\d{1,3})\s*\[\.\]\s*(\d{1,3})`)
	defangColonSimple = regexp.MustCompile(`([0-9a-fA-F]{1,4})\s*\[:\]\s*([0-9a-fA-F:]{0,4})`)
	ipv4ExtractRe     = regexp.MustCompile(`\b(?:\d{1,3}\.){3}\d{1,3}\b`)
	ipv6ExtractRe     = regexp.MustCompile(`\b(?:[0-9a-fA-F]{1,4}:){2,7}[0-9a-fA-F]{0,4}\b`)
)

// BackfillResult reports statistics from an idempotent history_entries -> case_indicators sync.
type BackfillResult struct {
	ScannedHistory     int `json:"scannedHistory"`
	InsertedIndicators int `json:"insertedIndicators"`
	SkippedExisting    int `json:"skippedExisting"`
}

// ExtractIPsFromHistory pulls valid public/external IPv4 & IPv6 addresses from Diptera v2/v3 history data JSON.
func ExtractIPsFromHistory(data map[string]any) []string {
	if data == nil {
		return nil
	}
	seen := map[string]struct{}{}
	var out []string
	addIP := func(raw string, allowPrivate bool) {
		addr, err := netip.ParseAddr(strings.TrimSpace(raw))
		if err != nil {
			return
		}
		if !allowPrivate && (addr.IsPrivate() || addr.IsLoopback() || addr.IsLinkLocalUnicast() || addr.IsMulticast()) {
			return
		}
		norm := addr.String()
		if _, ok := seen[norm]; !ok {
			seen[norm] = struct{}{}
			out = append(out, norm)
		}
	}

	if rawList, ok := data["sourceIps"].([]any); ok {
		for _, item := range rawList {
			if s, ok := item.(string); ok {
				addIP(s, true)
			}
		}
	}
	for _, field := range []string{"reportMarkdown", "markdown", "summary"} {
		if md, ok := data[field].(string); ok && strings.TrimSpace(md) != "" {
			cleanMD := md
			for i := 0; i < 4; i++ {
				next := defangDotSimple.ReplaceAllString(cleanMD, "$1.$2")
				next = defangColonSimple.ReplaceAllString(next, "$1:$2")
				if next == cleanMD {
					break
				}
				cleanMD = next
			}
			for _, m := range ipv4ExtractRe.FindAllString(cleanMD, -1) {
				addIP(m, false)
			}
			for _, m := range ipv6ExtractRe.FindAllString(cleanMD, -1) {
				addIP(m, false)
			}
		}
	}
	return out
}

// BackfillFromHistory scans history_entries and inserts missing indicators into case_indicators idempotently.
func BackfillFromHistory(ctx context.Context, pool *pgxpool.Pool) (BackfillResult, error) {
	var res BackfillResult
	if pool == nil {
		return res, nil
	}

	rows, err := pool.Query(ctx, `
		SELECT id, workspace, COALESCE(tenant,''), COALESCE(iris_case_id,''), COALESCE(case_name,''),
		       COALESCE(severity,''), data, created_at
		FROM history_entries
		ORDER BY created_at ASC`)
	if err != nil {
		return res, err
	}

	type hRow struct {
		id, ws, tenant, irisID, caseName, severity string
		dataRaw                                    []byte
		createdAt                                  time.Time
	}
	var entries []hRow
	for rows.Next() {
		var h hRow
		if rows.Scan(&h.id, &h.ws, &h.tenant, &h.irisID, &h.caseName, &h.severity, &h.dataRaw, &h.createdAt) == nil {
			entries = append(entries, h)
		}
	}
	rows.Close()

	res.ScannedHistory = len(entries)
	const insertQ = `
		INSERT INTO case_indicators (
			ip_address, subnet_24, indicator_type, history_entry_id, run_id,
			iris_case_id, workspace, tenant, classification, severity, rule_description, seen_at
		)
		SELECT $1::inet, $2::cidr, 'source_ip', $3, $3, $4, $5, $6, $7, $8, $9, $10
		WHERE NOT EXISTS (
			SELECT 1 FROM case_indicators WHERE history_entry_id = $3 AND ip_address = $1::inet
		)`

	for _, e := range entries {
		var dataMap map[string]any
		if len(e.dataRaw) > 0 {
			_ = json.Unmarshal(e.dataRaw, &dataMap)
		}
		ips := ExtractIPsFromHistory(dataMap)
		cls, _ := dataMap["reportClassification"].(string)
		if strings.TrimSpace(cls) == "" {
			cls, _ = dataMap["classification"].(string)
		}
		for _, ipStr := range ips {
			addr, pErr := netip.ParseAddr(ipStr)
			if pErr != nil {
				continue
			}
			var subnet24 any
			if addr.Is4() {
				subnet24 = netip.PrefixFrom(addr, 24).Masked().String()
			}
			tag, execErr := pool.Exec(ctx, insertQ,
				addr.String(), subnet24, e.id, nullEmpty(e.irisID), e.ws,
				nullEmpty(e.tenant), nullEmpty(cls), nullEmpty(e.severity), nullEmpty(e.caseName), e.createdAt,
			)
			if execErr != nil {
				return res, execErr
			}
			if tag.RowsAffected() > 0 {
				res.InsertedIndicators++
			} else {
				res.SkippedExisting++
			}
		}
	}
	return res, nil
}
