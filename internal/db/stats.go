package db

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/HETSHI-PLAY/diptera/internal/stats"
	"github.com/jackc/pgx/v5/pgxpool"
)

// UserStatRow summarizes an analyst's operational metrics for the selected period.
type UserStatRow struct {
	UserID            string              `json:"userId"`
	Username          string              `json:"username"`
	DisplayName       string              `json:"displayName"`
	Role              string              `json:"role"`
	HasAvatar         bool                `json:"hasAvatar"`
	AvatarURL         string              `json:"avatarUrl,omitempty"`
	AlertsSubmitted   int                 `json:"alertsSubmitted"`
	CasesCreated      int                 `json:"casesCreated"`
	ReviewsCompleted  int                 `json:"reviewsCompleted"`
	AvgReviewDuration int64               `json:"avgReviewDurationMs"`
	Streak            stats.StreakSummary `json:"streak"`
}

// PeriodCounters holds totals for one period bucket (today/week/month/year).
type PeriodCounters struct {
	AlertsSubmitted   int   `json:"alertsSubmitted"`
	CasesCreated      int   `json:"casesCreated"`
	ReviewsCompleted  int   `json:"reviewsCompleted"`
	AvgReviewDuration int64 `json:"avgReviewDurationMs"`
}

// RecentActivityItem summarizes an operational event for Stats Detail Aktivitas feed.
type RecentActivityItem struct {
	ID        string    `json:"id"`
	Type      string    `json:"type"`
	Workspace string    `json:"workspace"`
	Tenant    string    `json:"tenant,omitempty"`
	ActorName string    `json:"actorName,omitempty"`
	Summary   string    `json:"summary"`
	Ticket    string    `json:"ticketNumber,omitempty"`
	IRISID    string    `json:"irisCaseId,omitempty"`
	CreatedAt time.Time `json:"createdAt"`
}

// PeriodSinceKey maps period string (today/1d, week/7d, month/30d, 90d, year/365d) to WIB YYYY-MM-DD sinceKey and canonical period.
func PeriodSinceKey(period string, nowWIB time.Time) (canonical string, sinceKey string) {
	p := strings.ToLower(strings.TrimSpace(period))
	switch p {
	case "1d", "today":
		return "today", stats.TodayWIBKey(nowWIB)
	case "30d", "month":
		return "month", nowWIB.AddDate(0, 0, -29).Format("2006-01-02")
	case "90d":
		return "90d", nowWIB.AddDate(0, 0, -89).Format("2006-01-02")
	case "365d", "year":
		return "year", nowWIB.AddDate(0, 0, -364).Format("2006-01-02")
	default:
		return "week", nowWIB.AddDate(0, 0, -6).Format("2006-01-02")
	}
}

// GetStats computes operational metrics, personal 4-period summary, avatar-linked leaderboard, weekday streaks, and recent activities.
func GetStats(ctx context.Context, pool *pgxpool.Pool, workspace, period string, currentUserIDs ...string) (map[string]any, error) {
	nowWIB := time.Now().In(stats.WIBLocation())
	todayKey := stats.TodayWIBKey(nowWIB)
	canonicalPeriod, sinceKey := PeriodSinceKey(period, nowWIB)

	currentUserID := ""
	if len(currentUserIDs) > 0 {
		currentUserID = strings.TrimSpace(currentUserIDs[0])
	}

	wsFilter := ""
	wsArgs := []any{}
	if ws := strings.ToLower(strings.TrimSpace(workspace)); ws != "" && ws != "all" {
		wsFilter = " AND workspace = $2"
		wsArgs = append(wsArgs, NormalizeWorkspace(ws))
	}

	type agg struct {
		alerts, cases, reviews int
		durTotal               int64
	}
	loadAgg := func(since string) (map[string]*agg, error) {
		args := append([]any{since}, wsArgs...)
		q := fmt.Sprintf(`
			SELECT user_id, COALESCE(SUM(alerts_submitted),0), COALESCE(SUM(cases_created),0),
			       COALESCE(SUM(reviews_completed),0), COALESCE(SUM(review_duration_ms_total),0)
			FROM user_activity_days
			WHERE activity_date >= $1%s
			GROUP BY user_id`, wsFilter)
		rows, err := pool.Query(ctx, q, args...)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		out := map[string]*agg{}
		for rows.Next() {
			var uid string
			var a agg
			if err := rows.Scan(&uid, &a.alerts, &a.cases, &a.reviews, &a.durTotal); err != nil {
				return nil, err
			}
			out[uid] = &a
		}
		return out, rows.Err()
	}

	byUser, err := loadAgg(sinceKey)
	if err != nil {
		return nil, err
	}

	// Load all-year buckets for personal 4-period breakdown when currentUserID is present
	personalPeriods := map[string]PeriodCounters{
		"today": {}, "week": {}, "month": {}, "year": {},
	}
	if currentUserID != "" {
		for _, k := range []string{"today", "week", "month", "year"} {
			_, sk := PeriodSinceKey(k, nowWIB)
			m, mErr := loadAgg(sk)
			if mErr == nil {
				if a, ok := m[currentUserID]; ok {
					var avg int64
					if a.reviews > 0 {
						avg = a.durTotal / int64(a.reviews)
					}
					personalPeriods[k] = PeriodCounters{
						AlertsSubmitted:   a.alerts,
						CasesCreated:      a.cases,
						ReviewsCompleted:  a.reviews,
						AvgReviewDuration: avg,
					}
				}
			}
		}
	}

	activeDates := map[string][]string{}
	dRows, err := pool.Query(ctx, `SELECT DISTINCT user_id, activity_date FROM user_activity_days ORDER BY activity_date ASC`)
	if err != nil {
		return nil, err
	}
	for dRows.Next() {
		var uid, dk string
		if err := dRows.Scan(&uid, &dk); err == nil {
			activeDates[uid] = append(activeDates[uid], dk)
		}
	}
	dRows.Close()

	bestMap := map[string]int{}
	bRows, err := pool.Query(ctx, `SELECT user_id, best_streak FROM user_streak_stats`)
	if err == nil {
		for bRows.Next() {
			var uid string
			var b int
			if err := bRows.Scan(&uid, &b); err == nil {
				bestMap[uid] = b
			}
		}
		bRows.Close()
	}

	uRows, err := pool.Query(ctx, `
		SELECT id, username, display_name, role, (avatar_data IS NOT NULL),
		       COALESCE(EXTRACT(EPOCH FROM avatar_updated_at)::bigint, 0)
		FROM users WHERE is_active = TRUE
		ORDER BY CASE WHEN role = 'admin' THEN 0 ELSE 1 END, created_at ASC`)
	if err != nil {
		return nil, err
	}
	defer uRows.Close()

	leaderboard := []UserStatRow{}
	totalAlerts, totalCases, totalReviews := 0, 0, 0
	var personalUser *UserStatRow
	for uRows.Next() {
		var row UserStatRow
		var avEpoch int64
		if err := uRows.Scan(&row.UserID, &row.Username, &row.DisplayName, &row.Role, &row.HasAvatar, &avEpoch); err != nil {
			return nil, err
		}
		if row.HasAvatar {
			row.AvatarURL = fmt.Sprintf("/api/auth/avatar?userId=%s&v=%d", row.UserID, avEpoch)
		}
		if a, ok := byUser[row.UserID]; ok {
			row.AlertsSubmitted = a.alerts
			row.CasesCreated = a.cases
			row.ReviewsCompleted = a.reviews
			if a.reviews > 0 {
				row.AvgReviewDuration = a.durTotal / int64(a.reviews)
			}
		}
		row.Streak = stats.ComputeWeekdayStreak(activeDates[row.UserID], todayKey, bestMap[row.UserID])
		totalAlerts += row.AlertsSubmitted
		totalCases += row.CasesCreated
		totalReviews += row.ReviewsCompleted
		if currentUserID != "" && row.UserID == currentUserID {
			copyRow := row
			personalUser = &copyRow
		}
		leaderboard = append(leaderboard, row)
	}

	// Recent operational activities from history_entries
	recent := []RecentActivityItem{}
	actSQL := `
		SELECT id, COALESCE(status,'completed'), workspace, COALESCE(tenant,''), COALESCE(created_by_name,'Analis'),
		       COALESCE(case_name, ticket_number, id), COALESCE(ticket_number,''), COALESCE(iris_case_id,''), created_at
		FROM history_entries`
	actArgs := []any{}
	if ws := strings.ToLower(strings.TrimSpace(workspace)); ws != "" && ws != "all" {
		actSQL += " WHERE workspace = $1"
		actArgs = append(actArgs, NormalizeWorkspace(ws))
	}
	actSQL += " ORDER BY created_at DESC LIMIT 15"
	if rRows, rErr := pool.Query(ctx, actSQL, actArgs...); rErr == nil {
		for rRows.Next() {
			var it RecentActivityItem
			if rRows.Scan(&it.ID, &it.Type, &it.Workspace, &it.Tenant, &it.ActorName, &it.Summary, &it.Ticket, &it.IRISID, &it.CreatedAt) == nil {
				recent = append(recent, it)
			}
		}
		rRows.Close()
	}

	var personalPayload map[string]any
	if personalUser != nil {
		personalPayload = map[string]any{
			"user":    personalUser,
			"periods": personalPeriods,
			"streak":  personalUser.Streak,
		}
	}

	return map[string]any{
		"period":   canonicalPeriod,
		"todayKey": todayKey,
		"sinceKey": sinceKey,
		"totals": map[string]int{
			"alertsSubmitted":  totalAlerts,
			"casesCreated":     totalCases,
			"reviewsCompleted": totalReviews,
		},
		"personal":         personalPayload,
		"users":            leaderboard,
		"recentActivities": recent,
	}, nil
}

// ReconcileV3AlertCounts idempotently recomputes per-user daily alert counts from stored
// pipeline_runs payloads so historical multi-alert cases are not undercounted as 1 alert/case.
func ReconcileV3AlertCounts(ctx context.Context, pool *pgxpool.Pool) (int, error) {
	if pool == nil {
		return 0, nil
	}
	type dayKey struct {
		userID    string
		dayWIB    string
		workspace string
	}
	rows, err := pool.Query(ctx, `
		SELECT created_by_user_id,
		       to_char(created_at AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD') AS day_wib,
		       workspace,
		       COALESCE(raw_alert, '')
		FROM pipeline_runs
		WHERE COALESCE(created_by_user_id, '') <> ''`)
	if err != nil {
		return 0, err
	}
	defer rows.Close()

	alertTotals := make(map[dayKey]int)
	caseTotals := make(map[dayKey]int)
	for rows.Next() {
		var uid, dayWIB, ws, rawAlert string
		if err := rows.Scan(&uid, &dayWIB, &ws, &rawAlert); err != nil {
			return 0, err
		}
		k := dayKey{
			userID:    strings.TrimSpace(uid),
			dayWIB:    strings.TrimSpace(dayWIB),
			workspace: NormalizeWorkspace(ws),
		}
		if k.userID == "" || k.dayWIB == "" {
			continue
		}
		cnt := CountRawAlerts(rawAlert)
		if cnt < 1 {
			cnt = 1
		}
		alertTotals[k] += cnt
		caseTotals[k]++
	}
	if err := rows.Err(); err != nil {
		return 0, err
	}

	updated := 0
	for k, alerts := range alertTotals {
		cases := caseTotals[k]
		tag, err := pool.Exec(ctx, `
			INSERT INTO user_activity_days (user_id, activity_date, workspace, alerts_submitted, cases_created)
			VALUES ($1, $2, $3, $4, $5)
			ON CONFLICT (user_id, activity_date, workspace)
			DO UPDATE SET
				alerts_submitted = GREATEST(user_activity_days.alerts_submitted, $4),
				cases_created = GREATEST(user_activity_days.cases_created, $5),
				updated_at = CASE
					WHEN user_activity_days.alerts_submitted < $4 OR user_activity_days.cases_created < $5 THEN NOW()
					ELSE user_activity_days.updated_at
				END`,
			k.userID, k.dayWIB, k.workspace, alerts, cases,
		)
		if err != nil {
			return updated, err
		}
		if tag.RowsAffected() > 0 {
			updated++
		}
	}
	return updated, nil
}
