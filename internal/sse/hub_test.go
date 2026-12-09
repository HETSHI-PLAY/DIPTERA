package sse

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestHubSubscribePublishUnsubscribe(t *testing.T) {
	h := NewHub()
	ch1, unsub1 := h.Subscribe("c1")
	ch2, unsub2 := h.Subscribe("c2")

	if h.ClientCount() != 2 {
		t.Fatalf("expected 2 clients, got %d", h.ClientCount())
	}

	h.Publish("queue.updated", map[string]any{"count": 3})

	for idx, ch := range []<-chan Event{ch1, ch2} {
		select {
		case ev := <-ch:
			if ev.Type != "queue.updated" {
				t.Fatalf("client %d expected queue.updated, got %s", idx, ev.Type)
			}
		case <-time.After(time.Second):
			t.Fatalf("client %d timed out waiting for event", idx)
		}
	}

	unsub1()
	unsub1() // idempotent
	unsub2()
	if h.ClientCount() != 0 {
		t.Fatalf("expected 0 clients after unsubscribe, got %d", h.ClientCount())
	}
}

func TestHubServeHTTPStreamsConnectedAndEvents(t *testing.T) {
	h := NewHub()
	ctx, cancel := context.WithCancel(context.Background())
	req := httptest.NewRequest(http.MethodGet, "/api/v3/events", nil).WithContext(ctx)
	rec := httptest.NewRecorder()

	done := make(chan struct{})
	go func() {
		h.ServeHTTP(rec, req)
		close(done)
	}()

	time.Sleep(30 * time.Millisecond)
	h.Publish("test.ping", map[string]any{"ok": true})
	time.Sleep(30 * time.Millisecond)
	cancel()
	<-done

	body := rec.Body.String()
	if !strings.Contains(body, "event: connected") {
		t.Fatalf("missing initial connected event: %s", body)
	}
	if !strings.Contains(body, "event: test.ping") {
		t.Fatalf("missing broadcast event: %s", body)
	}
}
