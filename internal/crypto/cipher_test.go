package crypto

import (
	"encoding/base64"
	"strings"
	"testing"
)

func TestCipherRoundTripAndFailures(t *testing.T) {
	hexKey := "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	c, err := NewCipher(hexKey)
	if err != nil {
		t.Fatalf("NewCipher hex failed: %v", err)
	}

	secret := "iris-prod-api-key-98765"
	enc, err := c.Encrypt(secret)
	if err != nil {
		t.Fatalf("Encrypt failed: %v", err)
	}
	if !strings.HasPrefix(enc, "enc:v1:") {
		t.Fatalf("expected enc:v1: prefix, got %q", enc)
	}
	if strings.Contains(enc, secret) {
		t.Fatalf("ciphertext leaked plaintext")
	}

	dec, err := c.Decrypt(enc)
	if err != nil {
		t.Fatalf("Decrypt failed: %v", err)
	}
	if dec != secret {
		t.Fatalf("got %q, want %q", dec, secret)
	}

	// Wrong key must fail
	wrong, err := NewCipher("different-passphrase")
	if err != nil {
		t.Fatalf("NewCipher passphrase failed: %v", err)
	}
	if _, err := wrong.Decrypt(enc); err == nil {
		t.Fatalf("expected decrypt failure with wrong key")
	}

	// Tampered ciphertext must fail
	raw, _ := base64.StdEncoding.DecodeString(strings.TrimPrefix(enc, "enc:v1:"))
	raw[len(raw)-1] ^= 0xff
	tampered := "enc:v1:" + base64.StdEncoding.EncodeToString(raw)
	if _, err := c.Decrypt(tampered); err == nil {
		t.Fatalf("expected decrypt failure on tampered ciphertext")
	}
}

func TestNewCipherEmptyKey(t *testing.T) {
	if _, err := NewCipher("   "); err == nil {
		t.Fatalf("expected error on empty master key")
	}
}

func TestRedactStringAndMap(t *testing.T) {
	raw := "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig and api_key=sk_live_12345"
	redacted := RedactString(raw)
	if strings.Contains(redacted, "eyJhbGciOiJIUzI1NiJ9") {
		t.Fatalf("Bearer token was not redacted: %s", redacted)
	}
	if strings.Contains(redacted, "sk_live_12345") {
		t.Fatalf("api_key was not redacted: %s", redacted)
	}
	if !strings.Contains(redacted, "Bearer ***REDACTED***") {
		t.Fatalf("expected Bearer mask, got: %s", redacted)
	}

	nested := map[string]any{
		"tenant": "petra",
		"headers": map[string]any{
			"Authorization": "Bearer supersecrettoken123",
			"X-Trace-Id":    "trace-99",
		},
		"smtp_password": "my-smtp-password",
		"items": []any{
			map[string]any{"refresh_token": "1//0gRefreshToken", "caseId": 1421},
		},
	}

	out := RedactMap(nested)
	if out["smtp_password"] != "***REDACTED***" {
		t.Fatalf("smtp_password not redacted: %v", out["smtp_password"])
	}
	hdrs := out["headers"].(map[string]any)
	if hdrs["Authorization"] != "***REDACTED***" || hdrs["X-Trace-Id"] != "trace-99" {
		t.Fatalf("unexpected headers redaction: %v", hdrs)
	}
	items := out["items"].([]any)
	item0 := items[0].(map[string]any)
	if item0["refresh_token"] != "***REDACTED***" || item0["caseId"] != 1421 {
		t.Fatalf("unexpected nested item redaction: %v", item0)
	}
}
