package numbering

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

var digitsRe = regexp.MustCompile(`\d+`)

// NextValue increments the final contiguous digit group in value by 1 while preserving zero-padding.
// Examples: "007" -> "008", "#1001" -> "#1002", "ASOC-2026-30073" -> "ASOC-2026-30074".
func NextValue(value string) (string, bool) {
	s := strings.TrimSpace(value)
	locs := digitsRe.FindAllStringIndex(s, -1)
	if len(locs) == 0 {
		return "", false
	}
	last := locs[len(locs)-1]
	numStr := s[last[0]:last[1]]
	n, err := strconv.ParseInt(numStr, 10, 64)
	if err != nil || n < 0 {
		return "", false
	}
	width := len(numStr)
	nextStr := fmt.Sprintf("%0*d", width, n+1)
	return s[:last[0]] + nextStr + s[last[1]:], true
}
