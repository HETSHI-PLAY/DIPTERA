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
	AlertsSubmitted   int                 `json:"alertsSubmitted"`
	CasesCreated      int                 `json:"casesCreated"`
	ReviewsCompleted  int                 `json:"reviewsCompleted"`
	AvgReviewDuration int64               `json:"avgReviewDurationMs"`
	Streak            stats.StreakSummary `json:"streak"`
}

// GetStats computes operational metrics and weekday streaks per active user.
func GetStats(ctx context.Context, pool *pgxpool.Pool, workspace, period string) (map[string]any, error) {
	days := 7
	switch strings.ToLower(strings.TrimSpace(period)) {
	case "1d", "today":
		days = 1
	case "30d":
		days = 30
	case "90d":
		days = 90
	}

	nowWIB := time.Now().In(stats.WIBLocation())
	todayKey := stats.TodayWIBKey(nowWIB)
	sinceKey := nowWIB.AddDate(0, 0, -(days - 1)).Format("2006-01-02")

	wsFilter := ""
	args := []any{sinceKey}
	if ws := strings.ToLower(strings.TrimSpace(workspace)); ws != "" && ws != "all" {
		wsFilter = " AND workspace = $2"
		args = append(args, NormalizeWorkspace(ws))
	}

	type agg struct {
		alerts, cases, reviews int
		durTotal               int64
	}
	byUser := map[string]*agg{}
	qAgg := fmt.Sprintf(`
		SELECT user_id, COALESCE(SUM(alerts_submitted),0), COALESCE(SUM(cases_created),0),
		       COALESCE(SUM(reviews_completed),0), COALESCE(SUM(review_duration_ms_total),0)
		FROM user_activity_days
		WHERE activity_date >= $1%s
		GROUP BY user_id`, wsFilter)
	rows, err := pool.Query(ctx, qAgg, args...)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var uid string
		var a agg
		if err := rows.Scan(&uid, &a.alerts, &a.cases, &a.reviews, &a.durTotal); err != nil {
			rows.Close()
			return nil, err
		}
		byUser[uid] = &a
	}
	rows.Close()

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
		SELECT id, username, display_name, role, (avatar_data IS NOT NULL)
		FROM users WHERE is_active = TRUE
		ORDER BY CASE WHEN role = 'admin' THEN 0 ELSE 1 END, created_at ASC`)
	if err != nil {
		return nil, err
	}
	defer uRows.Close()

	leaderboard := []UserStatRow{}
	totalAlerts, totalCases, totalReviews := 0, 0, 0
	for uRows.Next() {
		var row UserStatRow
		if err := uRows.Scan(&row.UserID, &row.Username, &row.DisplayName, &row.Role, &row.HasAvatar); err != nil {
			return nil, err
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
		leaderboard = append(leaderboard, row)
	}

	return map[string]any{
		"period":   period,
		"todayKey": todayKey,
		"sinceKey": sinceKey,
		"totals": map[string]int{
			"alertsSubmitted":  totalAlerts,
			"casesCreated":     totalCases,
			"reviewsCompleted": totalReviews,
		},
		"users": leaderboard,
	}, nil
}
