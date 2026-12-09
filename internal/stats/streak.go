package stats

import (
	"regexp"
	"sort"
	"time"
)

var dateKeyRe = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)

var wibLabels = []string{"Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"}

// WeekDayCell represents one day in the Monday–Sunday WIB activity strip.
type WeekDayCell struct {
	DateKey   string `json:"dateKey"`
	Label     string `json:"label"`
	IsWeekend bool   `json:"isWeekend"`
	IsToday   bool   `json:"isToday"`
	IsFuture  bool   `json:"isFuture"`
	Active    bool   `json:"active"`
}

// StreakSummary mirrors Diptera v2's weekday-preserving WIB streak computation.
type StreakSummary struct {
	TodayKey      string        `json:"todayKey"`
	CurrentStreak int           `json:"currentStreak"`
	BestStreak    int           `json:"bestStreak"`
	BestComputed  int           `json:"bestComputed"`
	BestStart     string        `json:"bestStart,omitempty"`
	BestEnd       string        `json:"bestEnd,omitempty"`
	StreakStatus  string        `json:"streakStatus"` // lit | pending_today | broken
	WeekStrip     []WeekDayCell `json:"weekStrip"`
}

// WIBLocation returns UTC+7 Asia/Jakarta fixed timezone.
func WIBLocation() *time.Location {
	return time.FixedZone("WIB", 7*3600)
}

// TodayWIBKey returns YYYY-MM-DD in WIB.
func TodayWIBKey(now time.Time) string {
	return now.In(WIBLocation()).Format("2006-01-02")
}

// ComputeWeekdayStreak computes current and best SOC analyst streaks in WIB,
// preserving streaks across Saturday/Sunday weekends (Friday -> Monday).
func ComputeWeekdayStreak(activeDateKeys []string, todayWIBKey string, persistedBest int) StreakSummary {
	if !dateKeyRe.MatchString(todayWIBKey) {
		todayWIBKey = TodayWIBKey(time.Now())
	}

	activeSet := make(map[string]struct{}, len(activeDateKeys))
	for _, k := range activeDateKeys {
		if dateKeyRe.MatchString(k) && k <= todayWIBKey {
			activeSet[k] = struct{}{}
		}
	}

	sorted := make([]string, 0, len(activeSet))
	for k := range activeSet {
		sorted = append(sorted, k)
	}
	sort.Strings(sorted)

	bestComputed := 0
	bestStart, bestEnd := "", ""
	runLen := 0
	runStart := ""
	prev := ""

	for _, dk := range sorted {
		if prev == "" {
			runLen = 1
			runStart = dk
		} else if onlyWeekendBetween(prev, dk) {
			runLen++
		} else {
			runLen = 1
			runStart = dk
		}
		if runLen >= bestComputed {
			bestComputed = runLen
			bestStart = runStart
			bestEnd = dk
		}
		prev = dk
	}

	currentStreak := 0
	_, activeToday := activeSet[todayWIBKey]
	cursor := todayWIBKey

	if !activeToday {
		cursor = shiftDateKey(todayWIBKey, -1)
		for guard := 0; guard < 7; guard++ {
			if !isWeekend(cursor) {
				break
			}
			if _, ok := activeSet[cursor]; ok {
				break
			}
			cursor = shiftDateKey(cursor, -1)
		}
	}

	for guard := 0; guard < 4000; guard++ {
		if _, ok := activeSet[cursor]; ok {
			currentStreak++
			cursor = shiftDateKey(cursor, -1)
			continue
		}
		if isWeekend(cursor) {
			lookback := shiftDateKey(cursor, -1)
			lookback2 := lookback
			if isWeekend(lookback) {
				lookback2 = shiftDateKey(lookback, -1)
			}
			_, has1 := activeSet[lookback]
			_, has2 := activeSet[lookback2]
			if !has1 && !has2 {
				break
			}
			cursor = shiftDateKey(cursor, -1)
			continue
		}
		break
	}

	status := "broken"
	if activeToday {
		status = "lit"
	} else if currentStreak > 0 {
		if isWeekend(todayWIBKey) {
			status = "lit"
		} else {
			status = "pending_today"
		}
	}

	dowToday := weekdayOf(todayWIBKey)
	diffToMon := 1 - int(dowToday)
	if dowToday == time.Sunday {
		diffToMon = -6
	}
	monKey := shiftDateKey(todayWIBKey, diffToMon)
	strip := make([]WeekDayCell, 0, 7)
	for i := 0; i < 7; i++ {
		dk := shiftDateKey(monKey, i)
		wd := weekdayOf(dk)
		_, isAct := activeSet[dk]
		strip = append(strip, WeekDayCell{
			DateKey:   dk,
			Label:     wibLabels[int(wd)],
			IsWeekend: wd == time.Saturday || wd == time.Sunday,
			IsToday:   dk == todayWIBKey,
			IsFuture:  dk > todayWIBKey,
			Active:    isAct,
		})
	}

	best := bestComputed
	if persistedBest > best {
		best = persistedBest
	}

	return StreakSummary{
		TodayKey:      todayWIBKey,
		CurrentStreak: currentStreak,
		BestStreak:    best,
		BestComputed:  bestComputed,
		BestStart:     bestStart,
		BestEnd:       bestEnd,
		StreakStatus:  status,
		WeekStrip:     strip,
	}
}

func parseDateKey(dk string) time.Time {
	t, _ := time.Parse("2006-01-02", dk)
	return t
}

func shiftDateKey(dk string, days int) string {
	return parseDateKey(dk).AddDate(0, 0, days).Format("2006-01-02")
}

func weekdayOf(dk string) time.Weekday {
	return parseDateKey(dk).Weekday()
}

func isWeekend(dk string) bool {
	wd := weekdayOf(dk)
	return wd == time.Saturday || wd == time.Sunday
}

func onlyWeekendBetween(prev, next string) bool {
	cur := shiftDateKey(prev, 1)
	for guard := 0; guard < 10 && cur < next; guard++ {
		if !isWeekend(cur) {
			return false
		}
		cur = shiftDateKey(cur, 1)
	}
	return cur == next
}
