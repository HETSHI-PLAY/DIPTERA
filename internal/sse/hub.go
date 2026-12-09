package sse

import (
	"encoding/json"
	"fmt"
	"net/http"
	"sync"
	"sync/atomic"
	"time"
)

// Event represents a server-sent event message broadcast to subscribers.
type Event struct {
	ID      uint64 `json:"id"`
	Type    string `json:"type"`
	Payload any    `json:"payload"`
	SentAt  string `json:"sentAt"`
}

// Hub manages active SSE subscribers and broadcasts events non-blockingly.
type Hub struct {
	mu      sync.RWMutex
	clients map[string]chan Event
	seq     atomic.Uint64
}

// NewHub initializes a new SSE broadcast hub.
func NewHub() *Hub {
	return &Hub{
		clients: make(map[string]chan Event),
	}
}

// Subscribe registers a new client channel and returns an unsubscribe cleanup function.
func (h *Hub) Subscribe(clientID string) (<-chan Event, func()) {
	ch := make(chan Event, 64)
	h.mu.Lock()
	if prev, ok := h.clients[clientID]; ok {
		close(prev)
	}
	h.clients[clientID] = ch
	h.mu.Unlock()

	var once sync.Once
	unsubscribe := func() {
		once.Do(func() {
			h.mu.Lock()
			if cur, ok := h.clients[clientID]; ok && cur == ch {
				delete(h.clients, clientID)
				close(ch)
			}
			h.mu.Unlock()
		})
	}
	return ch, unsubscribe
}

// ClientCount returns the number of active connected SSE subscribers.
func (h *Hub) ClientCount() int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.clients)
}

// Publish broadcasts an event to all subscribers without blocking on slow readers.
func (h *Hub) Publish(eventType string, payload any) {
	ev := Event{
		ID:      h.seq.Add(1),
		Type:    eventType,
		Payload: payload,
		SentAt:  time.Now().UTC().Format(time.RFC3339),
	}
	h.mu.RLock()
	for _, ch := range h.clients {
		select {
		case ch <- ev:
		default:
			// Drop event for lagging subscriber to protect system throughput.
		}
	}
	h.mu.RUnlock()
}

// ServeHTTP streams live events to an authenticated client over text/event-stream.
func (h *Hub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	clientID := fmt.Sprintf("sse-%d-%d", time.Now().UnixNano(), h.seq.Add(1))
	ch, unsubscribe := h.Subscribe(clientID)
	defer unsubscribe()

	writeEvent(w, Event{
		ID:      h.seq.Add(1),
		Type:    "connected",
		Payload: map[string]any{"clientId": clientID, "ok": true},
		SentAt:  time.Now().UTC().Format(time.RFC3339),
	})
	flusher.Flush()

	ticker := time.NewTicker(20 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case ev, open := <-ch:
			if !open {
				return
			}
			writeEvent(w, ev)
			flusher.Flush()
		case <-ticker.C:
			_, _ = fmt.Fprint(w, ": ping\n\n")
			flusher.Flush()
		}
	}
}

func writeEvent(w http.ResponseWriter, ev Event) {
	data, err := json.Marshal(ev)
	if err != nil {
		return
	}
	_, _ = fmt.Fprintf(w, "id: %d\nevent: %s\ndata: %s\n\n", ev.ID, ev.Type, data)
}
