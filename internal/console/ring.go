package console

import (
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/HETSHI-PLAY/diptera/internal/crypto"
	"github.com/HETSHI-PLAY/diptera/internal/sse"
)

// LogEntry represents a redacted operational log line streamed to Troubleshooting Console.
type LogEntry struct {
	ID        int64          `json:"id"`
	Timestamp time.Time      `json:"timestamp"`
	Level     string         `json:"level"` // info | warn | error
	Component string         `json:"component"`
	Message   string         `json:"message"`
	Fields    map[string]any `json:"fields,omitempty"`
}

// RingBuffer stores a fixed-capacity thread-safe window of redacted operational events.
type RingBuffer struct {
	mu      sync.RWMutex
	entries []LogEntry
	cap     int
	seq     atomic.Int64
	sseHub  *sse.Hub
}

// NewRingBuffer constructs a RingBuffer with capacity maxEntries (default 500).
func NewRingBuffer(maxEntries int, sseHub *sse.Hub) *RingBuffer {
	if maxEntries <= 0 {
		maxEntries = 500
	}
	return &RingBuffer{
		cap:     maxEntries,
		entries: make([]LogEntry, 0, maxEntries),
		sseHub:  sseHub,
	}
}

// Log redacts sensitive secrets from message & fields, records the entry, and broadcasts console.log via SSE.
func (r *RingBuffer) Log(level, component, msg string, fields map[string]any) LogEntry {
	lvl := strings.ToLower(strings.TrimSpace(level))
	if lvl == "" {
		lvl = "info"
	}
	comp := strings.TrimSpace(component)
	if comp == "" {
		comp = "system"
	}
	var cleanFields map[string]any
	if fields != nil {
		cleanFields = crypto.RedactMap(fields)
	}
	entry := LogEntry{
		ID:        r.seq.Add(1),
		Timestamp: time.Now().UTC(),
		Level:     lvl,
		Component: comp,
		Message:   crypto.RedactString(msg),
		Fields:    cleanFields,
	}

	r.mu.Lock()
	if len(r.entries) >= r.cap {
		copy(r.entries, r.entries[1:])
		r.entries[len(r.entries)-1] = entry
	} else {
		r.entries = append(r.entries, entry)
	}
	r.mu.Unlock()

	if r.sseHub != nil {
		r.sseHub.Publish("console.log", entry)
	}
	return entry
}

// Recent returns entries newest-first, optionally filtered by level or component.
func (r *RingBuffer) Recent(limit int, level, component string) []LogEntry {
	if limit <= 0 || limit > r.cap {
		limit = 200
	}
	lvl := strings.ToLower(strings.TrimSpace(level))
	comp := strings.ToLower(strings.TrimSpace(component))

	r.mu.RLock()
	defer r.mu.RUnlock()

	out := make([]LogEntry, 0, minInt(limit, len(r.entries)))
	for i := len(r.entries) - 1; i >= 0 && len(out) < limit; i-- {
		e := r.entries[i]
		if lvl != "" && lvl != "all" && e.Level != lvl {
			continue
		}
		if comp != "" && comp != "all" && strings.ToLower(e.Component) != comp {
			continue
		}
		out = append(out, e)
	}
	return out
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}
