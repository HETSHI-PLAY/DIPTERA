package auth

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
)

// SessionCookieName matches Diptera v2 cookie name.
const SessionCookieName = "diptera_session"

type contextKey string

const userContextKey contextKey = "diptera_auth_user"

// UserFromContext retrieves the authenticated user attached by RequireAuth.
func UserFromContext(ctx context.Context) *User {
	if ctx == nil {
		return nil
	}
	u, _ := ctx.Value(userContextKey).(*User)
	return u
}

// ExtractSessionToken reads the session token from Cookie or Authorization Bearer header.
func ExtractSessionToken(r *http.Request) string {
	if r == nil {
		return ""
	}
	if c, err := r.Cookie(SessionCookieName); err == nil && strings.TrimSpace(c.Value) != "" {
		return strings.TrimSpace(c.Value)
	}
	authHdr := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(authHdr) > 7 && strings.EqualFold(authHdr[:7], "Bearer ") {
		return strings.TrimSpace(authHdr[7:])
	}
	return ""
}

// SetSessionCookie writes an HttpOnly SameSite=Lax cookie for the issued session token.
func SetSessionCookie(w http.ResponseWriter, token string, maxAgeSec int, secure bool) {
	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookieName,
		Value:    token,
		Path:     "/",
		MaxAge:   maxAgeSec,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   secure,
	})
}

// ClearSessionCookie expires the session cookie immediately.
func ClearSessionCookie(w http.ResponseWriter, secure bool) {
	http.SetCookie(w, &http.Cookie{
		Name:     SessionCookieName,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   secure,
	})
}

// RequireAuth enforces session authentication (or injects local admin if authEnabled=false).
func RequireAuth(store *Store, authEnabled bool) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if !authEnabled {
				localAdmin := &User{
					ID:          "usr_local",
					Username:    "local-admin",
					DisplayName: "Local Admin",
					Role:        "admin",
					IsActive:    true,
				}
				next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), userContextKey, localAdmin)))
				return
			}

			tok := ExtractSessionToken(r)
			if tok == "" {
				writeAuthError(w, http.StatusUnauthorized, "Autentikasi diperlukan")
				return
			}
			u, err := store.Authenticate(r.Context(), tok)
			if err != nil {
				writeAuthError(w, http.StatusUnauthorized, "Sesi tidak valid atau kedaluwarsa")
				return
			}
			next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), userContextKey, u)))
		})
	}
}

// RequireAdmin restricts access to users with the admin role.
func RequireAdmin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		u := UserFromContext(r.Context())
		if u == nil {
			writeAuthError(w, http.StatusUnauthorized, "Autentikasi diperlukan")
			return
		}
		if u.Role != "admin" {
			writeAuthError(w, http.StatusForbidden, "Hak akses Admin diperlukan")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func writeAuthError(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": msg})
}
