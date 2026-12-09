package actor

import (
	"context"
	"net/netip"
	"strings"

	"github.com/jackc/pgx/v5/pgxpool"
)

// IndexParams defines metadata attached to each indexed source IP indicator.
type IndexParams struct {
	RunID           string
	HistoryEntryID  string
	IRISCaseID      string
	Workspace       string
	Tenant          string
	Classification  string
	Severity        string
	RuleDescription string
	IPs             []string
}

// IndexCaseIndicators inserts deduplicated IPv4/IPv6 indicators and /24 subnets into case_indicators.
func IndexCaseIndicators(ctx context.Context, pool *pgxpool.Pool, p IndexParams) (int, error) {
	if pool == nil || len(p.IPs) == 0 {
		return 0, nil
	}

	const q = `
		INSERT INTO case_indicators (
			ip_address, subnet_24, indicator_type, history_entry_id, run_id,
			iris_case_id, workspace, tenant, classification, severity, rule_description
		)
		VALUES ($1::inet, $2::cidr, 'source_ip', $3, $4, $5, $6, $7, $8, $9, $10)`

	inserted := 0
	seen := make(map[string]struct{}, len(p.IPs))
	for _, rawIP := range p.IPs {
		addr, err := netip.ParseAddr(strings.TrimSpace(rawIP))
		if err != nil {
			continue
		}
		norm := addr.String()
		if _, dup := seen[norm]; dup {
			continue
		}
		seen[norm] = struct{}{}

		var subnet24 any
		if addr.Is4() {
			subnet24 = netip.PrefixFrom(addr, 24).Masked().String()
		}

		if _, err := pool.Exec(ctx, q,
			norm, subnet24, nullEmpty(p.HistoryEntryID), nullEmpty(p.RunID),
			nullEmpty(p.IRISCaseID), p.Workspace, nullEmpty(p.Tenant),
			nullEmpty(p.Classification), nullEmpty(p.Severity), nullEmpty(p.RuleDescription),
		); err != nil {
			return inserted, err
		}
		inserted++
	}
	return inserted, nil
}

func nullEmpty(s string) any {
	trimmed := strings.TrimSpace(s)
	if trimmed == "" {
		return nil
	}
	return trimmed
}
