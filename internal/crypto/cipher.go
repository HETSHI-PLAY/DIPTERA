package crypto

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strings"
)

const (
	encPrefix    = "enc:v1:"
	redactedMask = "***REDACTED***"
)

// ErrInvalidCiphertext indicates malformed or tampered ciphertext.
var ErrInvalidCiphertext = errors.New("invalid or corrupted ciphertext")

// Cipher provides AES-256-GCM encryption and decryption for stored secrets.
type Cipher struct {
	aead cipher.AEAD
}

// NewCipher creates an AES-256-GCM Cipher from a 64-char hex key or passphrase.
func NewCipher(masterKey string) (*Cipher, error) {
	trimmed := strings.TrimSpace(masterKey)
	if trimmed == "" {
		return nil, errors.New("master key is empty")
	}

	var key []byte
	if len(trimmed) == 64 {
		if decoded, err := hex.DecodeString(trimmed); err == nil && len(decoded) == 32 {
			key = decoded
		}
	}
	if key == nil {
		sum := sha256.Sum256([]byte(trimmed))
		key = sum[:]
	}

	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, fmt.Errorf("create aes cipher: %w", err)
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("create gcm: %w", err)
	}
	return &Cipher{aead: aead}, nil
}

// Encrypt seals plaintext using AES-256-GCM with a random nonce.
func (c *Cipher) Encrypt(plaintext string) (string, error) {
	if c == nil || c.aead == nil {
		return "", errors.New("cipher not initialized")
	}
	nonce := make([]byte, c.aead.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return "", fmt.Errorf("generate nonce: %w", err)
	}
	sealed := c.aead.Seal(nonce, nonce, []byte(plaintext), nil)
	return encPrefix + base64.StdEncoding.EncodeToString(sealed), nil
}

// Decrypt opens and verifies an AES-256-GCM encrypted payload.
func (c *Cipher) Decrypt(encoded string) (string, error) {
	if c == nil || c.aead == nil {
		return "", errors.New("cipher not initialized")
	}
	if !strings.HasPrefix(encoded, encPrefix) {
		return "", ErrInvalidCiphertext
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(encoded, encPrefix))
	if err != nil {
		return "", fmt.Errorf("%w: base64", ErrInvalidCiphertext)
	}
	nonceSize := c.aead.NonceSize()
	if len(raw) < nonceSize {
		return "", ErrInvalidCiphertext
	}
	nonce, ciphertext := raw[:nonceSize], raw[nonceSize:]
	plain, err := c.aead.Open(nil, nonce, ciphertext, nil)
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrInvalidCiphertext, err)
	}
	return string(plain), nil
}

var (
	authHeaderRegex = regexp.MustCompile(`(?i)\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}`)
	kvSecretRegex   = regexp.MustCompile(`(?i)\b(api[_-]?key|token|secret|password|passwd|refresh_token|client_secret)\s*([:=])\s*["']?([^\s"',;}{]+)["']?`)
	sensitiveKeys   = map[string]struct{}{
		"password":      {},
		"passwd":        {},
		"token":         {},
		"access_token":  {},
		"refresh_token": {},
		"secret":        {},
		"client_secret": {},
		"api_key":       {},
		"apikey":        {},
		"authorization": {},
		"auth":          {},
		"x-api-key":     {},
		"master_key":    {},
		"smtp_password": {},
		"bot_token":     {},
	}
)

// RedactString masks Bearer/Basic tokens and inline credential key-value pairs.
func RedactString(s string) string {
	if s == "" {
		return s
	}
	out := authHeaderRegex.ReplaceAllString(s, "$1 "+redactedMask)
	out = kvSecretRegex.ReplaceAllString(out, "$1$2"+redactedMask)
	return out
}

// RedactMap returns a deep copy of m with sensitive keys and tokens masked.
func RedactMap(m map[string]any) map[string]any {
	if m == nil {
		return nil
	}
	out := make(map[string]any, len(m))
	for k, v := range m {
		if isSensitiveKey(k) {
			out[k] = redactedMask
			continue
		}
		out[k] = redactValue(v)
	}
	return out
}

func isSensitiveKey(k string) bool {
	lk := strings.ToLower(strings.TrimSpace(k))
	if _, ok := sensitiveKeys[lk]; ok {
		return true
	}
	return strings.Contains(lk, "password") ||
		strings.Contains(lk, "secret") ||
		strings.Contains(lk, "api_key") ||
		strings.Contains(lk, "apikey") ||
		strings.Contains(lk, "token")
}

func redactValue(v any) any {
	switch tv := v.(type) {
	case string:
		return RedactString(tv)
	case map[string]any:
		return RedactMap(tv)
	case []any:
		cp := make([]any, len(tv))
		for i, item := range tv {
			cp[i] = redactValue(item)
		}
		return cp
	default:
		return v
	}
}
