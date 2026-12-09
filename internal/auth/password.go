package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"golang.org/x/crypto/scrypt"
)

const (
	scryptN      = 16384
	scryptR      = 8
	scryptP      = 1
	scryptKeyLen = 64
)

var validHashPattern = regexp.MustCompile(`^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$`)

// HashPassword produces a Diptera v2-compatible scrypt hash:
// scrypt$<32-char hex salt>$<128-char hex key>
// Note: Node.js crypto.scryptSync receives the 32-char hex string as UTF-8 salt bytes.
func HashPassword(password string) (string, error) {
	if password == "" {
		return "", errors.New("password wajib diisi")
	}
	rawSalt := make([]byte, 16)
	if _, err := rand.Read(rawSalt); err != nil {
		return "", fmt.Errorf("generate salt: %w", err)
	}
	saltHex := hex.EncodeToString(rawSalt)
	derived, err := scrypt.Key([]byte(password), []byte(saltHex), scryptN, scryptR, scryptP, scryptKeyLen)
	if err != nil {
		return "", fmt.Errorf("derive scrypt key: %w", err)
	}
	return fmt.Sprintf("scrypt$%s$%s", saltHex, hex.EncodeToString(derived)), nil
}

// VerifyPassword compares a plaintext password against a stored Diptera v2/v3 scrypt hash.
func VerifyPassword(password, storedHash string) bool {
	if password == "" || storedHash == "" {
		return false
	}
	parts := strings.Split(storedHash, "$")
	if len(parts) != 3 || parts[0] != "scrypt" {
		return false
	}
	saltHex, expectedHex := parts[1], parts[2]
	if saltHex == "" || expectedHex == "" {
		return false
	}
	expectedBytes, err := hex.DecodeString(expectedHex)
	if err != nil || len(expectedBytes) != scryptKeyLen {
		return false
	}
	derived, err := scrypt.Key([]byte(password), []byte(saltHex), scryptN, scryptR, scryptP, scryptKeyLen)
	if err != nil {
		return false
	}
	return subtle.ConstantTimeCompare(derived, expectedBytes) == 1
}

// IsValidPasswordHash checks whether val matches the scrypt$<salt>$<hash> format.
func IsValidPasswordHash(val string) bool {
	return validHashPattern.MatchString(strings.ToLower(strings.TrimSpace(val)))
}

// HashSessionToken returns the SHA-256 hex digest of a raw session token.
func HashSessionToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// GenerateSessionToken returns a cryptographically random 32-byte hex session token.
func GenerateSessionToken() (string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("generate session token: %w", err)
	}
	return hex.EncodeToString(buf), nil
}
