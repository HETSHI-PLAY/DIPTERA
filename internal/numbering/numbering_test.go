package numbering

import "testing"

func TestNextValue(t *testing.T) {
	cases := []struct {
		in   string
		want string
		ok   bool
	}{
		{"007", "008", true},
		{"#1001", "#1002", true},
		{"ASOC-2026-30073", "ASOC-2026-30074", true},
		{"PETRA-0999", "PETRA-1000", true},
		{"10010", "10011", true},
		{"  001  ", "002", true},
		{"no-digits", "", false},
		{"", "", false},
	}

	for _, tc := range cases {
		got, ok := NextValue(tc.in)
		if ok != tc.ok || got != tc.want {
			t.Errorf("NextValue(%q) = (%q, %v), want (%q, %v)", tc.in, got, ok, tc.want, tc.ok)
		}
	}
}
