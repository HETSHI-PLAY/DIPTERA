package db

import "testing"

func TestCountRawAlerts(t *testing.T) {
	tests := []struct {
		name string
		raw  string
		want int
	}{
		{
			name: "empty",
			raw:  "   ",
			want: 0,
		},
		{
			name: "single json object",
			raw:  `{"rule":{"id":"1001"},"agent":{"name":"srv-1"}}`,
			want: 1,
		},
		{
			name: "json array of alerts",
			raw:  `[{"id":"1"},{"id":"2"},{"id":"3"}]`,
			want: 3,
		},
		{
			name: "opensearch hits wrapper",
			raw:  `{"took":5,"hits":{"total":{"value":4},"hits":[{"_id":"a","_source":{"x":1}},{"_id":"b","_source":{"x":2}},{"_id":"c","_source":{"x":3}},{"_id":"d","_source":{"x":4}}]}}`,
			want: 4,
		},
		{
			name: "opensearch empty hits",
			raw:  `{"hits":{"hits":[]}}`,
			want: 0,
		},
		{
			name: "ndjson lines",
			raw:  "{\"_id\":\"1\"}\n{\"_id\":\"2\"}\n{\"_id\":\"3\"}\n{\"_id\":\"4\"}\n{\"_id\":\"5\"}",
			want: 5,
		},
		{
			name: "ndjson with corrupt middle line",
			raw:  "{\"_id\":\"1\"}\nnot-json\n{\"_id\":\"2\"}",
			want: 2,
		},
		{
			name: "plain text fallback",
			raw:  "Apr 12 10:00:00 fw01 kernel: DROP IN=eth0",
			want: 1,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := CountRawAlerts(tc.raw)
			if got != tc.want {
				t.Fatalf("CountRawAlerts(%s) = %d, want %d", tc.name, got, tc.want)
			}
		})
	}
}
