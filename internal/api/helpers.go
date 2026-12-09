package api

import (
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"

	"github.com/HETSHI-PLAY/diptera/internal/auth"
)

const (
	defaultMaxBodyBytes int64 = 2 * 1024 * 1024
	batchMaxBodyBytes   int64 = 32 * 1024 * 1024
)

func decodeJSON(w http.ResponseWriter, r *http.Request, dst any, maxBytes int64) error {
	if maxBytes <= 0 {
		maxBytes = defaultMaxBodyBytes
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxBytes)
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(dst); err != nil {
		if errors.Is(err, io.EOF) {
			return nil
		}
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			return &auth.APIError{Status: http.StatusRequestEntityTooLarge, Message: "Payload melebihi batas ukuran maksimum"}
		}
		return &auth.APIError{Status: http.StatusBadRequest, Message: "Format JSON tidak valid"}
	}
	return nil
}

func writeError(w http.ResponseWriter, err error) {
	if err == nil {
		return
	}
	var apiErr *auth.APIError
	if errors.As(err, &apiErr) {
		writeJSON(w, apiErr.Status, map[string]string{"error": apiErr.Message})
		return
	}
	writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
}

func clientIP(r *http.Request) string {
	if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
		if first, _, ok := strings.Cut(xff, ","); ok {
			return strings.TrimSpace(first)
		}
		return xff
	}
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err == nil && host != "" {
		return host
	}
	return strings.TrimSpace(r.RemoteAddr)
}

func requireDB(deps Dependencies, w http.ResponseWriter) bool {
	if deps.Pool == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Database PostgreSQL tidak tersedia"})
		return false
	}
	return true
}
