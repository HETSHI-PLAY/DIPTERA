package console

import (
	"fmt"
	"strings"
	"sync"
	"testing"
)

func TestRingBufferRedactionWrapAndConcurrency(t *testing.T) {
	rb := NewRingBuffer(3, nil)

	rb.Log("info", "auth", "Authorization: Bearer secret-token-123456", map[string]any{
		"api_key":  "super-secret-api-key",
		"tenant":   "petra",
		"password": "my-secret-password",
	})
	rb.Log("warn", "gpu", "msg 2", nil)
	rb.Log("error", "smtp", "msg 3", nil)
	rb.Log("info", "pipeline", "msg 4", nil)

	recent := rb.Recent(10, "", "")
	if len(recent) != 3 {
		t.Fatalf("expected 3 wrapped entries, got %d", len(recent))
	}
	if recent[0].Message != "msg 4" || recent[2].Message != "msg 2" {
		t.Fatalf("unexpected ring order: %+v", recent)
	}

	// Verify redaction explicitly
	entry := rb.Log("info", "auth", "Bearer verysecret999 password=passvalue", map[string]any{
		"token": "tok-abc-xyz",
		"safe":  "ok",
	})
	if strings.Contains(entry.Message, "verysecret999") || strings.Contains(entry.Message, "passvalue") {
		t.Fatalf("secret leaked in message: %q", entry.Message)
	}
	if entry.Fields["token"] == "tok-abc-xyz" || entry.Fields["safe"] != "ok" {
		t.Fatalf("unexpected field redaction: %+v", entry.Fields)
	}

	// Race-detector stress test
	var wg sync.WaitGroup
	for i := 0; i < 16; i++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for j := 0; j < 20; j++ {
				rb.Log("info", "worker", fmt.Sprintf("w-%d-%d", id, j), nil)
				_ = rb.Recent(5, "", "")
			}
		}(i)
	}
	wg.Wait()
}
