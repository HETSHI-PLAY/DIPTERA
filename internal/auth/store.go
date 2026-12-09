package auth

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/HETSHI-PLAY/diptera/internal/config"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	MaxAvatarBytes      = 256 * 1024
	rateLimitWindow     = 5 * time.Minute
	rateLimitMaxRetries = 10
)

var (
	usernameRe = regexp.MustCompile(`^[a-zA-Z0-9._-]+$`)
	allowedAvatarMimes = map[string]struct{}{
		"image/png":  {},
		"image/jpeg": {},
		"image/webp": {},
	}
)

// APIError carries an HTTP status code for clean API error mapping.
type APIError struct {
	Status  int
	Message string
}

func (e *APIError) Error() string { return e.Message }

func errStatus(status int, msg string) error {
	return &APIError{Status: status, Message: msg}
}

// User represents a sanitized Diptera account.
type User struct {
	ID              string     `json:"id"`
	Username        string     `json:"username"`
	DisplayName     string     `json:"displayName"`
	Role            string     `json:"role"`
	IsActive        bool       `json:"isActive"`
	HasAvatar       bool       `json:"hasAvatar"`
	AvatarUpdatedAt *time.Time `json:"avatarUpdatedAt,omitempty"`
	CreatedAt       time.Time  `json:"createdAt"`
	UpdatedAt       time.Time  `json:"updatedAt"`
}

// CreateUserInput defines payload for creating a new user.
type CreateUserInput struct {
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
	Password    string `json:"password"`
	Role        string `json:"role"`
}

// UpdateUserInput defines payload for editing an existing user.
type UpdateUserInput struct {
	DisplayName *string `json:"displayName"`
	Role        *string `json:"role"`
	IsActive    *bool   `json:"isActive"`
	Password    *string `json:"password"`
}

// Store manages users, sessions, avatars, and login rate-limiting.
type Store struct {
	pool       *pgxpool.Pool
	sessionTTL time.Duration

	rlMu     sync.Mutex
	attempts map[string][]time.Time
}

// NewStore creates an auth Store backed by PostgreSQL.
func NewStore(pool *pgxpool.Pool, sessionTTLHours int) *Store {
	if sessionTTLHours <= 0 {
		sessionTTLHours = 168
	}
	return &Store{
		pool:       pool,
		sessionTTL: time.Duration(sessionTTLHours) * time.Hour,
		attempts:   make(map[string][]time.Time),
	}
}

// EnsureBootstrapAdmin creates the initial admin user if the users table is empty.
func (s *Store) EnsureBootstrapAdmin(ctx context.Context, cfg config.Config) error {
	if s.pool == nil {
		return nil
	}
	var count int
	if err := s.pool.QueryRow(ctx, `SELECT COUNT(*) FROM users`).Scan(&count); err != nil {
		return fmt.Errorf("count users: %w", err)
	}
	if count > 0 {
		return nil
	}

	username, err := ValidateUsername(cfg.AdminUsername)
	if err != nil {
		username = "admin"
	}
	displayName := strings.TrimSpace(cfg.AdminDisplayName)
	if displayName == "" {
		displayName = "Administrator"
	}
	pwHash := strings.TrimSpace(cfg.AdminPasswordHash)
	if !IsValidPasswordHash(pwHash) {
		pw := cfg.AdminPassword
		if len(pw) < 6 {
			pw = "admin123"
		}
		pwHash, err = HashPassword(pw)
		if err != nil {
			return fmt.Errorf("hash bootstrap admin password: %w", err)
		}
	}

	const q = `
		INSERT INTO users (id, username, display_name, role, password_hash, is_active)
		VALUES ('usr_admin', $1, $2, 'admin', $3, TRUE)
		ON CONFLICT (id) DO NOTHING`
	if _, err := s.pool.Exec(ctx, q, username, displayName, pwHash); err != nil {
		return fmt.Errorf("insert bootstrap admin: %w", err)
	}
	return nil
}

// Login validates credentials, enforces sliding-window rate limiting, and issues a session.
func (s *Store) Login(ctx context.Context, username, password, ip, userAgent string) (*User, string, time.Time, error) {
	cleanUser := strings.TrimSpace(username)
	if cleanUser == "" || password == "" {
		return nil, "", time.Time{}, errStatus(http.StatusBadRequest, "Username dan password wajib diisi")
	}

	rlKey := strings.ToLower(cleanUser) + "|" + strings.TrimSpace(ip)
	if s.isRateLimited(rlKey) {
		return nil, "", time.Time{}, errStatus(http.StatusTooManyRequests, "Terlalu banyak percobaan login gagal. Coba lagi dalam 5 menit.")
	}

	var u User
	var pwHash string
	var hasAvatar bool
	const qUser = `
		SELECT id, username, display_name, role, password_hash, is_active,
		       (avatar_data IS NOT NULL) AS has_avatar, avatar_updated_at, created_at, updated_at
		FROM users
		WHERE LOWER(username) = LOWER($1)`
	err := s.pool.QueryRow(ctx, qUser, cleanUser).Scan(
		&u.ID, &u.Username, &u.DisplayName, &u.Role, &pwHash, &u.IsActive,
		&hasAvatar, &u.AvatarUpdatedAt, &u.CreatedAt, &u.UpdatedAt,
	)
	if err != nil {
		s.recordFailure(rlKey)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, "", time.Time{}, errStatus(http.StatusUnauthorized, "Username atau password salah")
		}
		return nil, "", time.Time{}, fmt.Errorf("lookup user: %w", err)
	}
	u.HasAvatar = hasAvatar

	if !u.IsActive {
		s.recordFailure(rlKey)
		return nil, "", time.Time{}, errStatus(http.StatusForbidden, "Akun ini dinonaktifkan")
	}
	if !VerifyPassword(password, pwHash) {
		s.recordFailure(rlKey)
		return nil, "", time.Time{}, errStatus(http.StatusUnauthorized, "Username atau password salah")
	}

	s.clearFailures(rlKey)

	rawToken, err := GenerateSessionToken()
	if err != nil {
		return nil, "", time.Time{}, err
	}
	tokenHash := HashSessionToken(rawToken)
	expiresAt := time.Now().UTC().Add(s.sessionTTL)

	const qSess = `
		INSERT INTO sessions (token_hash, user_id, expires_at, user_agent)
		VALUES ($1, $2, $3, $4)`
	if _, err := s.pool.Exec(ctx, qSess, tokenHash, u.ID, expiresAt, trimStr(userAgent, 240)); err != nil {
		return nil, "", time.Time{}, fmt.Errorf("create session: %w", err)
	}
	return &u, rawToken, expiresAt, nil
}

// Authenticate resolves a raw session token into an active User.
func (s *Store) Authenticate(ctx context.Context, rawToken string) (*User, error) {
	if s.pool == nil || strings.TrimSpace(rawToken) == "" {
		return nil, errStatus(http.StatusUnauthorized, "Sesi tidak valid")
	}
	tokenHash := HashSessionToken(rawToken)
	var u User
	const q = `
		SELECT u.id, u.username, u.display_name, u.role, u.is_active,
		       (u.avatar_data IS NOT NULL) AS has_avatar, u.avatar_updated_at, u.created_at, u.updated_at
		FROM sessions s
		JOIN users u ON u.id = s.user_id
		WHERE s.token_hash = $1 AND s.expires_at > NOW() AND u.is_active = TRUE`
	err := s.pool.QueryRow(ctx, q, tokenHash).Scan(
		&u.ID, &u.Username, &u.DisplayName, &u.Role, &u.IsActive,
		&u.HasAvatar, &u.AvatarUpdatedAt, &u.CreatedAt, &u.UpdatedAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, errStatus(http.StatusUnauthorized, "Sesi tidak ditemukan atau sudah kedaluwarsa")
		}
		return nil, fmt.Errorf("authenticate session: %w", err)
	}
	_, _ = s.pool.Exec(ctx, `UPDATE sessions SET last_seen_at = NOW() WHERE token_hash = $1`, tokenHash)
	return &u, nil
}

// Logout deletes a session token.
func (s *Store) Logout(ctx context.Context, rawToken string) error {
	if s.pool == nil || strings.TrimSpace(rawToken) == "" {
		return nil
	}
	_, err := s.pool.Exec(ctx, `DELETE FROM sessions WHERE token_hash = $1`, HashSessionToken(rawToken))
	return err
}

// ChangeOwnPassword verifies the current password and updates the user's scrypt hash.
func (s *Store) ChangeOwnPassword(ctx context.Context, userID, currentPassword, newPassword string) error {
	if _, err := ValidatePassword(newPassword); err != nil {
		return err
	}
	var currentHash string
	if err := s.pool.QueryRow(ctx, `SELECT password_hash FROM users WHERE id = $1`, userID).Scan(&currentHash); err != nil {
		return errStatus(http.StatusNotFound, "User tidak ditemukan")
	}
	if !VerifyPassword(currentPassword, currentHash) {
		return errStatus(http.StatusUnauthorized, "Password saat ini salah")
	}
	nextHash, err := HashPassword(newPassword)
	if err != nil {
		return err
	}
	_, err = s.pool.Exec(ctx, `UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2`, nextHash, userID)
	return err
}

// ListUsers returns all users ordered by admin role first, then creation time.
func (s *Store) ListUsers(ctx context.Context) ([]User, error) {
	const q = `
		SELECT id, username, display_name, role, is_active,
		       (avatar_data IS NOT NULL) AS has_avatar, avatar_updated_at, created_at, updated_at
		FROM users
		ORDER BY CASE WHEN role = 'admin' THEN 0 ELSE 1 END, created_at ASC`
	rows, err := s.pool.Query(ctx, q)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []User{}
	for rows.Next() {
		var u User
		if err := rows.Scan(
			&u.ID, &u.Username, &u.DisplayName, &u.Role, &u.IsActive,
			&u.HasAvatar, &u.AvatarUpdatedAt, &u.CreatedAt, &u.UpdatedAt,
		); err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

// CreateUser registers a new Diptera account.
func (s *Store) CreateUser(ctx context.Context, in CreateUserInput) (*User, error) {
	username, err := ValidateUsername(in.Username)
	if err != nil {
		return nil, err
	}
	if _, err := ValidatePassword(in.Password); err != nil {
		return nil, err
	}
	role, err := ValidateRole(in.Role)
	if err != nil {
		return nil, err
	}
	displayName := trimStr(in.DisplayName, 80)
	if displayName == "" {
		displayName = username
	}

	var exists bool
	if err := s.pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM users WHERE LOWER(username) = LOWER($1))`, username).Scan(&exists); err != nil {
		return nil, err
	}
	if exists {
		return nil, errStatus(http.StatusConflict, "Username sudah digunakan")
	}

	pwHash, err := HashPassword(in.Password)
	if err != nil {
		return nil, err
	}
	id := newUserID()
	var u User
	const q = `
		INSERT INTO users (id, username, display_name, role, password_hash, is_active)
		VALUES ($1, $2, $3, $4, $5, TRUE)
		RETURNING id, username, display_name, role, is_active, FALSE, avatar_updated_at, created_at, updated_at`
	if err := s.pool.QueryRow(ctx, q, id, username, displayName, role, pwHash).Scan(
		&u.ID, &u.Username, &u.DisplayName, &u.Role, &u.IsActive,
		&u.HasAvatar, &u.AvatarUpdatedAt, &u.CreatedAt, &u.UpdatedAt,
	); err != nil {
		return nil, fmt.Errorf("create user: %w", err)
	}
	return &u, nil
}

// UpdateUser updates an account while protecting the last active admin invariant.
func (s *Store) UpdateUser(ctx context.Context, id string, in UpdateUserInput) (*User, error) {
	var curRole string
	var curActive bool
	var curDisplay, curHash string
	err := s.pool.QueryRow(ctx, `SELECT display_name, role, is_active, password_hash FROM users WHERE id = $1`, id).
		Scan(&curDisplay, &curRole, &curActive, &curHash)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, errStatus(http.StatusNotFound, "User tidak ditemukan")
		}
		return nil, err
	}

	nextDisplay := curDisplay
	if in.DisplayName != nil {
		trimmed := trimStr(*in.DisplayName, 80)
		if trimmed == "" {
			return nil, errStatus(http.StatusBadRequest, "Nama tampilan wajib diisi")
		}
		nextDisplay = trimmed
	}

	nextRole := curRole
	if in.Role != nil {
		r, err := ValidateRole(*in.Role)
		if err != nil {
			return nil, err
		}
		nextRole = r
	}

	nextActive := curActive
	if in.IsActive != nil {
		nextActive = *in.IsActive
	}

	if curRole == "admin" && curActive && (nextRole != "admin" || !nextActive) {
		otherAdmins, err := s.countOtherActiveAdmins(ctx, id)
		if err != nil {
			return nil, err
		}
		if otherAdmins == 0 {
			return nil, errStatus(http.StatusBadRequest, "Harus ada minimal satu akun admin yang aktif")
		}
	}

	nextHash := curHash
	if in.Password != nil && *in.Password != "" {
		if _, err := ValidatePassword(*in.Password); err != nil {
			return nil, err
		}
		h, err := HashPassword(*in.Password)
		if err != nil {
			return nil, err
		}
		nextHash = h
	}

	var u User
	const q = `
		UPDATE users
		SET display_name = $1, role = $2, is_active = $3, password_hash = $4, updated_at = NOW()
		WHERE id = $5
		RETURNING id, username, display_name, role, is_active,
		          (avatar_data IS NOT NULL) AS has_avatar, avatar_updated_at, created_at, updated_at`
	if err := s.pool.QueryRow(ctx, q, nextDisplay, nextRole, nextActive, nextHash, id).Scan(
		&u.ID, &u.Username, &u.DisplayName, &u.Role, &u.IsActive,
		&u.HasAvatar, &u.AvatarUpdatedAt, &u.CreatedAt, &u.UpdatedAt,
	); err != nil {
		return nil, err
	}
	if !nextActive {
		_, _ = s.pool.Exec(ctx, `DELETE FROM sessions WHERE user_id = $1`, id)
	}
	return &u, nil
}

// DeleteUser removes a user unless it is the caller or the last active admin.
func (s *Store) DeleteUser(ctx context.Context, targetID, actorID string) error {
	if targetID == actorID {
		return errStatus(http.StatusBadRequest, "Tidak bisa menghapus akun sendiri")
	}
	var role string
	var active bool
	err := s.pool.QueryRow(ctx, `SELECT role, is_active FROM users WHERE id = $1`, targetID).Scan(&role, &active)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return errStatus(http.StatusNotFound, "User tidak ditemukan")
		}
		return err
	}
	if role == "admin" && active {
		others, err := s.countOtherActiveAdmins(ctx, targetID)
		if err != nil {
			return err
		}
		if others == 0 {
			return errStatus(http.StatusBadRequest, "Tidak bisa menghapus satu-satunya admin yang aktif")
		}
	}
	_, err = s.pool.Exec(ctx, `DELETE FROM users WHERE id = $1`, targetID)
	return err
}

func (s *Store) countOtherActiveAdmins(ctx context.Context, excludeID string) (int, error) {
	var cnt int
	err := s.pool.QueryRow(ctx, `SELECT COUNT(*) FROM users WHERE role = 'admin' AND is_active = TRUE AND id <> $1`, excludeID).Scan(&cnt)
	return cnt, err
}

// SetAvatar validates magic bytes and size (<= 256 KB) and stores the user's avatar.
func (s *Store) SetAvatar(ctx context.Context, userID, declaredMime string, data []byte) error {
	mimeType, err := ValidateAvatarPayload(declaredMime, data)
	if err != nil {
		return err
	}
	_, err = s.pool.Exec(ctx, `UPDATE users SET avatar_data = $1, avatar_mime = $2, avatar_updated_at = NOW() WHERE id = $3`, data, mimeType, userID)
	return err
}

// GetAvatar fetches avatar bytes and MIME type for a user.
func (s *Store) GetAvatar(ctx context.Context, userID string) ([]byte, string, error) {
	var data []byte
	var mimeType *string
	err := s.pool.QueryRow(ctx, `SELECT avatar_data, avatar_mime FROM users WHERE id = $1`, userID).Scan(&data, &mimeType)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, "", errStatus(http.StatusNotFound, "Avatar tidak ditemukan")
		}
		return nil, "", err
	}
	if len(data) == 0 || mimeType == nil {
		return nil, "", errStatus(http.StatusNotFound, "Avatar belum diatur")
	}
	return data, *mimeType, nil
}

// DeleteAvatar clears the user's avatar.
func (s *Store) DeleteAvatar(ctx context.Context, userID string) error {
	_, err := s.pool.Exec(ctx, `UPDATE users SET avatar_data = NULL, avatar_mime = NULL, avatar_updated_at = NULL WHERE id = $1`, userID)
	return err
}

// ValidateAvatarPayload verifies MIME allowlist, size <= 256 KB, and image magic bytes.
func ValidateAvatarPayload(declaredMime string, data []byte) (string, error) {
	norm := strings.ToLower(strings.TrimSpace(strings.Split(declaredMime, ";")[0]))
	if norm == "image/jpg" {
		norm = "image/jpeg"
	}
	if len(data) == 0 || len(data) > MaxAvatarBytes {
		return "", errStatus(http.StatusBadRequest, fmt.Sprintf("Ukuran foto profil maksimal %d KB", MaxAvatarBytes/1024))
	}
	sniffed := sniffImageMime(data)
	if sniffed == "" {
		return "", errStatus(http.StatusBadRequest, "Format gambar tidak valid (hanya PNG, JPEG, atau WebP)")
	}
	if norm != "" {
		if _, ok := allowedAvatarMimes[norm]; !ok {
			return "", errStatus(http.StatusBadRequest, "Tipe MIME foto profil harus PNG, JPEG, atau WebP")
		}
		if norm != sniffed {
			return "", errStatus(http.StatusBadRequest, "Isi file tidak cocok dengan tipe MIME gambar")
		}
	}
	return sniffed, nil
}

func sniffImageMime(b []byte) string {
	if len(b) >= 8 && bytes.Equal(b[:8], []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}) {
		return "image/png"
	}
	if len(b) >= 3 && b[0] == 0xff && b[1] == 0xd8 && b[2] == 0xff {
		return "image/jpeg"
	}
	if len(b) >= 12 && bytes.Equal(b[:4], []byte("RIFF")) && bytes.Equal(b[8:12], []byte("WEBP")) {
		return "image/webp"
	}
	return ""
}

// ValidateUsername validates username length and allowed characters.
func ValidateUsername(raw string) (string, error) {
	u := strings.TrimSpace(raw)
	if len(u) < 3 || len(u) > 40 {
		return "", errStatus(http.StatusBadRequest, "Username harus 3 sampai 40 karakter")
	}
	if !usernameRe.MatchString(u) {
		return "", errStatus(http.StatusBadRequest, "Username hanya boleh huruf, angka, titik (.), garis bawah (_), atau tanda hubung (-)")
	}
	return u, nil
}

// ValidatePassword validates password length boundaries.
func ValidatePassword(raw string) (string, error) {
	if len(raw) < 6 || len(raw) > 128 {
		return "", errStatus(http.StatusBadRequest, "Password harus 6 sampai 128 karakter")
	}
	return raw, nil
}

// ValidateRole validates RBAC role.
func ValidateRole(raw string) (string, error) {
	r := strings.ToLower(strings.TrimSpace(raw))
	if r == "" {
		r = "analyst"
	}
	if r != "admin" && r != "analyst" {
		return "", errStatus(http.StatusBadRequest, "Role harus \"admin\" atau \"analyst\"")
	}
	return r, nil
}

func (s *Store) isRateLimited(key string) bool {
	s.rlMu.Lock()
	defer s.rlMu.Unlock()
	now := time.Now()
	valid := pruneWindow(s.attempts[key], now)
	if len(valid) == 0 {
		delete(s.attempts, key)
		return false
	}
	s.attempts[key] = valid
	return len(valid) >= rateLimitMaxRetries
}

func (s *Store) recordFailure(key string) {
	s.rlMu.Lock()
	defer s.rlMu.Unlock()
	now := time.Now()
	valid := pruneWindow(s.attempts[key], now)
	s.attempts[key] = append(valid, now)
}

func (s *Store) clearFailures(key string) {
	s.rlMu.Lock()
	defer s.rlMu.Unlock()
	delete(s.attempts, key)
}

func pruneWindow(ts []time.Time, now time.Time) []time.Time {
	cutoff := now.Add(-rateLimitWindow)
	out := ts[:0]
	for _, t := range ts {
		if t.After(cutoff) {
			out = append(out, t)
		}
	}
	return out
}

func newUserID() string {
	buf := make([]byte, 6)
	_, _ = rand.Read(buf)
	return "usr_" + hex.EncodeToString(buf)
}

func trimStr(s string, max int) string {
	t := strings.TrimSpace(s)
	if len(t) > max {
		return t[:max]
	}
	return t
}
