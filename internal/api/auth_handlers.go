package api

import (
	"encoding/base64"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/HETSHI-PLAY/diptera/internal/audit"
	"github.com/HETSHI-PLAY/diptera/internal/auth"
	"github.com/go-chi/chi/v5"
)

func handleLogin(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		var body struct {
			Username string `json:"username"`
			Password string `json:"password"`
		}
		if err := decodeJSON(w, r, &body, defaultMaxBodyBytes); err != nil {
			writeError(w, err)
			return
		}
		ip := clientIP(r)
		user, token, expiresAt, err := deps.Auth.Login(r.Context(), body.Username, body.Password, ip, r.UserAgent())
		if err != nil {
			if deps.Audit != nil {
				_ = deps.Audit.Record(r.Context(), audit.Entry{
					ActorName:    strings.TrimSpace(body.Username),
					ActorType:    "user",
					Action:       "auth.login_failed",
					ResourceType: "session",
					Reason:       err.Error(),
					IPAddress:    ip,
				})
			}
			writeError(w, err)
			return
		}

		maxAge := deps.Config.SessionTTLHours * 3600
		if maxAge <= 0 {
			maxAge = 7 * 24 * 3600
		}
		auth.SetSessionCookie(w, token, maxAge, deps.Config.CookieSecure)
		if deps.Audit != nil {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID:      user.ID,
				ActorName:    user.DisplayName,
				ActorType:    "user",
				Action:       "auth.login",
				ResourceType: "session",
				ResourceID:   user.ID,
				IPAddress:    ip,
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":        true,
			"user":      user,
			"expiresAt": expiresAt,
		})
	}
}

func handleLogout(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		tok := auth.ExtractSessionToken(r)
		if tok != "" && deps.Auth != nil && deps.Pool != nil {
			_ = deps.Auth.Logout(r.Context(), tok)
		}
		auth.ClearSessionCookie(w, deps.Config.CookieSecure)
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	}
}

func handleAuthMe(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		user := auth.UserFromContext(r.Context())
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":          true,
			"authEnabled": deps.Config.AuthEnabled,
			"user":        user,
		})
	}
}

func handleChangePassword(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		user := auth.UserFromContext(r.Context())
		var body struct {
			CurrentPassword string `json:"currentPassword"`
			NewPassword     string `json:"newPassword"`
		}
		if err := decodeJSON(w, r, &body, defaultMaxBodyBytes); err != nil {
			writeError(w, err)
			return
		}
		if err := deps.Auth.ChangeOwnPassword(r.Context(), user.ID, body.CurrentPassword, body.NewPassword); err != nil {
			writeError(w, err)
			return
		}
		if deps.Audit != nil {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID:      user.ID,
				ActorName:    user.DisplayName,
				Action:       "user.password_changed",
				ResourceType: "user",
				ResourceID:   user.ID,
				IPAddress:    clientIP(r),
			})
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	}
}

func handleGetAvatar(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		targetID := strings.TrimSpace(r.URL.Query().Get("userId"))
		if targetID == "" {
			targetID = auth.UserFromContext(r.Context()).ID
		}
		data, mimeType, err := deps.Auth.GetAvatar(r.Context(), targetID)
		if err != nil {
			writeError(w, err)
			return
		}
		w.Header().Set("Content-Type", mimeType)
		w.Header().Set("Cache-Control", "private, max-age=300")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(data)
	}
}

func handlePutAvatar(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		user := auth.UserFromContext(r.Context())
		var declaredMime string
		var rawBytes []byte

		ct := strings.ToLower(r.Header.Get("Content-Type"))
		if strings.Contains(ct, "application/json") {
			var body struct {
				MimeType string `json:"mimeType"`
				Data     string `json:"data"`
				DataURL  string `json:"dataUrl"`
			}
			if err := decodeJSON(w, r, &body, 1024*1024); err != nil {
				writeError(w, err)
				return
			}
			declaredMime = body.MimeType
			b64 := strings.TrimSpace(body.Data)
			if b64 == "" {
				b64 = strings.TrimSpace(body.DataURL)
			}
			if strings.HasPrefix(b64, "data:") {
				if meta, rest, ok := strings.Cut(b64, ","); ok {
					b64 = rest
					if declaredMime == "" {
						declaredMime = strings.TrimSuffix(strings.TrimPrefix(meta, "data:"), ";base64")
					}
				}
			}
			decoded, err := base64.StdEncoding.DecodeString(b64)
			if err != nil {
				writeError(w, &auth.APIError{Status: http.StatusBadRequest, Message: "Data base64 avatar tidak valid"})
				return
			}
			rawBytes = decoded
		} else {
			declaredMime = ct
			limited := io.LimitReader(r.Body, auth.MaxAvatarBytes+1)
			buf, err := io.ReadAll(limited)
			if err != nil {
				writeError(w, err)
				return
			}
			rawBytes = buf
		}

		if err := deps.Auth.SetAvatar(r.Context(), user.ID, declaredMime, rawBytes); err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	}
}

func handleDeleteAvatar(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		user := auth.UserFromContext(r.Context())
		if err := deps.Auth.DeleteAvatar(r.Context(), user.ID); err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	}
}

func handleListUsers(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		users, err := deps.Auth.ListUsers(r.Context())
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"items": users})
	}
}

func handleUserDirectory(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		users, err := deps.Auth.ListUsers(r.Context())
		if err != nil {
			writeError(w, err)
			return
		}
		type dirEntry struct {
			ID              string     `json:"id"`
			Username        string     `json:"username"`
			DisplayName     string     `json:"displayName"`
			Role            string     `json:"role"`
			HasAvatar       bool       `json:"hasAvatar"`
			AvatarUpdatedAt *time.Time `json:"avatarUpdatedAt,omitempty"`
		}
		out := make([]dirEntry, 0, len(users))
		for _, u := range users {
			if !u.IsActive {
				continue
			}
			out = append(out, dirEntry{
				ID:              u.ID,
				Username:        u.Username,
				DisplayName:     u.DisplayName,
				Role:            u.Role,
				HasAvatar:       u.HasAvatar,
				AvatarUpdatedAt: u.AvatarUpdatedAt,
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "users": out})
	}
}

func handleCreateUser(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		actor := auth.UserFromContext(r.Context())
		var in auth.CreateUserInput
		if err := decodeJSON(w, r, &in, defaultMaxBodyBytes); err != nil {
			writeError(w, err)
			return
		}
		u, err := deps.Auth.CreateUser(r.Context(), in)
		if err != nil {
			writeError(w, err)
			return
		}
		if deps.Audit != nil {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID:      actor.ID,
				ActorName:    actor.DisplayName,
				Action:       "user.created",
				ResourceType: "user",
				ResourceID:   u.ID,
				After:        map[string]any{"username": u.Username, "role": u.Role},
				IPAddress:    clientIP(r),
			})
		}
		writeJSON(w, http.StatusCreated, map[string]any{"ok": true, "user": u})
	}
}

func handleUpdateUser(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		actor := auth.UserFromContext(r.Context())
		id := chi.URLParam(r, "id")
		var in auth.UpdateUserInput
		if err := decodeJSON(w, r, &in, defaultMaxBodyBytes); err != nil {
			writeError(w, err)
			return
		}
		u, err := deps.Auth.UpdateUser(r.Context(), id, in)
		if err != nil {
			writeError(w, err)
			return
		}
		if deps.Audit != nil {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID:      actor.ID,
				ActorName:    actor.DisplayName,
				Action:       "user.updated",
				ResourceType: "user",
				ResourceID:   u.ID,
				After:        map[string]any{"role": u.Role, "isActive": u.IsActive},
				IPAddress:    clientIP(r),
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "user": u})
	}
}

func handleDeleteUser(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		actor := auth.UserFromContext(r.Context())
		id := chi.URLParam(r, "id")
		if err := deps.Auth.DeleteUser(r.Context(), id, actor.ID); err != nil {
			writeError(w, err)
			return
		}
		if deps.Audit != nil {
			_ = deps.Audit.Record(r.Context(), audit.Entry{
				ActorID:      actor.ID,
				ActorName:    actor.DisplayName,
				Action:       "user.deleted",
				ResourceType: "user",
				ResourceID:   id,
				IPAddress:    clientIP(r),
			})
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	}
}
