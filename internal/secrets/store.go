package secrets

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/HETSHI-PLAY/diptera/internal/crypto"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// SecretMetadata exposes non-sensitive secret metadata for admin UI listing.
type SecretMetadata struct {
	Key         string    `json:"key"`
	Description string    `json:"description,omitempty"`
	UpdatedBy   string    `json:"updatedBy,omitempty"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

// Store persists and retrieves AES-256-GCM encrypted credentials in encrypted_secrets.
type Store struct {
	pool   *pgxpool.Pool
	cipher *crypto.Cipher
}

// NewStore creates a Store backed by PostgreSQL and the configured AES-256-GCM cipher.
func NewStore(pool *pgxpool.Pool, cipher *crypto.Cipher) *Store {
	return &Store{pool: pool, cipher: cipher}
}

// Set encrypts plaintext and upserts it under the given key.
func (s *Store) Set(ctx context.Context, key, plaintext, desc, actor string) error {
	if s == nil || s.pool == nil || s.cipher == nil {
		return errors.New("secrets store not initialized")
	}
	k := strings.TrimSpace(key)
	if k == "" {
		return errors.New("secret key cannot be empty")
	}
	ciphertext, err := s.cipher.Encrypt(plaintext)
	if err != nil {
		return fmt.Errorf("encrypt secret %s: %w", k, err)
	}
	_, err = s.pool.Exec(ctx, `
		INSERT INTO encrypted_secrets (key, ciphertext, description, updated_by, updated_at)
		VALUES ($1, $2, NULLIF($3,''), NULLIF($4,''), NOW())
		ON CONFLICT (key) DO UPDATE SET
			ciphertext  = EXCLUDED.ciphertext,
			description = COALESCE(EXCLUDED.description, encrypted_secrets.description),
			updated_by  = COALESCE(EXCLUDED.updated_by, encrypted_secrets.updated_by),
			updated_at  = NOW()`,
		k, ciphertext, strings.TrimSpace(desc), strings.TrimSpace(actor),
	)
	return err
}

// Get fetches and decrypts plaintext for key. Returns ("", false, nil) if absent.
func (s *Store) Get(ctx context.Context, key string) (string, bool, error) {
	if s == nil || s.pool == nil || s.cipher == nil {
		return "", false, errors.New("secrets store not initialized")
	}
	k := strings.TrimSpace(key)
	if k == "" {
		return "", false, nil
	}
	var ciphertext string
	err := s.pool.QueryRow(ctx, `SELECT ciphertext FROM encrypted_secrets WHERE key = $1`, k).Scan(&ciphertext)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", false, nil
		}
		return "", false, err
	}
	plain, err := s.cipher.Decrypt(ciphertext)
	if err != nil {
		return "", false, fmt.Errorf("decrypt secret %s: %w", k, err)
	}
	return plain, true, nil
}

// SetJSON marshals v as JSON, encrypts it, and stores it under key.
func (s *Store) SetJSON(ctx context.Context, key string, v any, desc, actor string) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return fmt.Errorf("marshal secret %s: %w", key, err)
	}
	return s.Set(ctx, key, string(raw), desc, actor)
}

// GetJSON decrypts key and unmarshals JSON into dst.
func (s *Store) GetJSON(ctx context.Context, key string, dst any) (bool, error) {
	plain, ok, err := s.Get(ctx, key)
	if err != nil || !ok {
		return ok, err
	}
	if err := json.Unmarshal([]byte(plain), dst); err != nil {
		return true, fmt.Errorf("unmarshal secret %s: %w", key, err)
	}
	return true, nil
}

// Delete removes a secret entry by key.
func (s *Store) Delete(ctx context.Context, key string) error {
	if s == nil || s.pool == nil {
		return nil
	}
	_, err := s.pool.Exec(ctx, `DELETE FROM encrypted_secrets WHERE key = $1`, strings.TrimSpace(key))
	return err
}

// ListMetadata returns only non-sensitive metadata for configured secrets.
func (s *Store) ListMetadata(ctx context.Context) ([]SecretMetadata, error) {
	if s == nil || s.pool == nil {
		return []SecretMetadata{}, nil
	}
	rows, err := s.pool.Query(ctx, `
		SELECT key, COALESCE(description,''), COALESCE(updated_by,''), updated_at
		FROM encrypted_secrets
		ORDER BY key ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []SecretMetadata{}
	for rows.Next() {
		var m SecretMetadata
		if err := rows.Scan(&m.Key, &m.Description, &m.UpdatedBy, &m.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// SealJSON encrypts a JSON-serializable struct using c without touching the database.
func SealJSON(c *crypto.Cipher, v any) (string, error) {
	if c == nil {
		return "", errors.New("cipher not initialized")
	}
	b, err := json.Marshal(v)
	if err != nil {
		return "", err
	}
	return c.Encrypt(string(b))
}

// OpenJSON decrypts and unmarshals a sealed JSON secret payload.
func OpenJSON(c *crypto.Cipher, ciphertext string, dst any) error {
	if c == nil {
		return errors.New("cipher not initialized")
	}
	plain, err := c.Decrypt(ciphertext)
	if err != nil {
		return err
	}
	return json.Unmarshal([]byte(plain), dst)
}
