package delivery

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/HETSHI-PLAY/diptera/internal/secrets"
)

const (
	secretKeyGoogleClient = "google_oauth_client"
	secretKeyGoogleTokens = "google_oauth_tokens"
)

// GoogleOAuthClientConfig stores GCP OAuth2 client settings in encrypted_secrets.
type GoogleOAuthClientConfig struct {
	ClientID     string   `json:"clientId"`
	ClientSecret string   `json:"clientSecret"`
	RedirectURI  string   `json:"redirectUri"`
	Scopes       []string `json:"scopes,omitempty"`
}

// GoogleOAuthTokens stores access/refresh tokens encrypted at rest.
type GoogleOAuthTokens struct {
	AccessToken  string    `json:"accessToken"`
	RefreshToken string    `json:"refreshToken"`
	TokenType    string    `json:"tokenType"`
	Expiry       time.Time `json:"expiry"`
	AccountEmail string    `json:"accountEmail,omitempty"`
	Scope        string    `json:"scope,omitempty"`
	UpdatedAt    time.Time `json:"updatedAt"`
}

// GoogleOAuthStatus summarizes OAuth connection health without exposing token secrets.
type GoogleOAuthStatus struct {
	Configured   bool       `json:"configured"`
	Connected    bool       `json:"connected"`
	HasRefresh   bool       `json:"hasRefresh"`
	AccountEmail string     `json:"accountEmail,omitempty"`
	RedirectURI  string     `json:"redirectUri,omitempty"`
	ExpiresAt    *time.Time `json:"expiresAt,omitempty"`
}

// GoogleOAuthManager handles OAuth2 consent flow and single-flight token refresh.
type GoogleOAuthManager struct {
	secrets       *secrets.Store
	httpClient    *http.Client
	authEndpoint  string
	tokenEndpoint string
	userInfoURL   string

	mu        sync.Mutex
	states    map[string]time.Time
	memClient *GoogleOAuthClientConfig
	memTokens *GoogleOAuthTokens
}

// NewGoogleOAuthManager initializes the OAuth2 manager backed by encrypted_secrets.
func NewGoogleOAuthManager(store *secrets.Store) *GoogleOAuthManager {
	return &GoogleOAuthManager{
		secrets:       store,
		httpClient:    &http.Client{Timeout: 15 * time.Second},
		authEndpoint:  "https://accounts.google.com/o/oauth2/v2/auth",
		tokenEndpoint: "https://oauth2.googleapis.com/token",
		userInfoURL:   "https://www.googleapis.com/oauth2/v2/userinfo",
		states:        make(map[string]time.Time),
	}
}

// SetEndpoints overrides Google OAuth endpoints (used in httptest unit tests).
func (m *GoogleOAuthManager) SetEndpoints(authURL, tokenURL, userInfoURL string) {
	if authURL != "" {
		m.authEndpoint = authURL
	}
	if tokenURL != "" {
		m.tokenEndpoint = tokenURL
	}
	if userInfoURL != "" {
		m.userInfoURL = userInfoURL
	}
}

// SaveClientConfig stores GCP OAuth client credentials encrypted in PostgreSQL (or memory in pure tests).
func (m *GoogleOAuthManager) SaveClientConfig(ctx context.Context, cfg GoogleOAuthClientConfig, actor string) error {
	if strings.TrimSpace(cfg.ClientID) == "" || strings.TrimSpace(cfg.ClientSecret) == "" || strings.TrimSpace(cfg.RedirectURI) == "" {
		return fmt.Errorf("clientId, clientSecret, dan redirectUri wajib diisi")
	}
	if len(cfg.Scopes) == 0 {
		cfg.Scopes = []string{
			"https://www.googleapis.com/auth/drive.file",
			"https://www.googleapis.com/auth/spreadsheets",
			"https://www.googleapis.com/auth/userinfo.email",
		}
	}
	m.mu.Lock()
	m.memClient = &cfg
	m.mu.Unlock()
	if m.secrets != nil {
		return m.secrets.SetJSON(ctx, secretKeyGoogleClient, cfg, "Google Workspace OAuth2 Client", actor)
	}
	return nil
}

// SaveTokens stores encrypted tokens (primarily useful in unit tests or seed setup).
func (m *GoogleOAuthManager) SaveTokens(ctx context.Context, tok GoogleOAuthTokens, actor string) error {
	tok.UpdatedAt = time.Now().UTC()
	m.mu.Lock()
	m.memTokens = &tok
	m.mu.Unlock()
	if m.secrets != nil {
		return m.secrets.SetJSON(ctx, secretKeyGoogleTokens, tok, "Google Workspace OAuth2 Tokens", actor)
	}
	return nil
}

func (m *GoogleOAuthManager) loadClientConfig(ctx context.Context) (GoogleOAuthClientConfig, bool, error) {
	if m.secrets != nil {
		var cfg GoogleOAuthClientConfig
		ok, err := m.secrets.GetJSON(ctx, secretKeyGoogleClient, &cfg)
		if err == nil && ok {
			return cfg, true, nil
		}
		if err != nil {
			return cfg, false, err
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.memClient != nil {
		return *m.memClient, true, nil
	}
	return GoogleOAuthClientConfig{}, false, nil
}

func (m *GoogleOAuthManager) loadTokens(ctx context.Context) (GoogleOAuthTokens, bool, error) {
	if m.secrets != nil {
		var tok GoogleOAuthTokens
		ok, err := m.secrets.GetJSON(ctx, secretKeyGoogleTokens, &tok)
		if err == nil && ok {
			return tok, true, nil
		}
		if err != nil {
			return tok, false, err
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.memTokens != nil {
		return *m.memTokens, true, nil
	}
	return GoogleOAuthTokens{}, false, nil
}

// BuildAuthURL creates an offline consent URL with a short-lived CSRF state token.
func (m *GoogleOAuthManager) BuildAuthURL(ctx context.Context) (string, error) {
	cfg, ok, err := m.loadClientConfig(ctx)
	if err != nil {
		return "", err
	}
	if !ok {
		return "", fmt.Errorf("Google OAuth2 client belum dikonfigurasi")
	}

	buf := make([]byte, 16)
	_, _ = rand.Read(buf)
	state := hex.EncodeToString(buf)

	m.mu.Lock()
	now := time.Now()
	for k, exp := range m.states {
		if now.After(exp) {
			delete(m.states, k)
		}
	}
	m.states[state] = now.Add(10 * time.Minute)
	m.mu.Unlock()

	params := url.Values{
		"client_id":              {cfg.ClientID},
		"redirect_uri":           {cfg.RedirectURI},
		"response_type":          {"code"},
		"scope":                  {strings.Join(cfg.Scopes, " ")},
		"access_type":            {"offline"},
		"prompt":                 {"consent"},
		"include_granted_scopes": {"true"},
		"state":                  {state},
	}
	return m.authEndpoint + "?" + params.Encode(), nil
}

// HandleCallback validates state and exchanges the OAuth authorization code for tokens.
func (m *GoogleOAuthManager) HandleCallback(ctx context.Context, state, code string) (GoogleOAuthStatus, error) {
	m.mu.Lock()
	exp, ok := m.states[state]
	delete(m.states, state)
	m.mu.Unlock()
	if !ok || time.Now().After(exp) {
		return GoogleOAuthStatus{}, fmt.Errorf("state OAuth tidak valid atau sudah kedaluwarsa")
	}
	if strings.TrimSpace(code) == "" {
		return GoogleOAuthStatus{}, fmt.Errorf("authorization code kosong")
	}

	cfg, hasCfg, err := m.loadClientConfig(ctx)
	if err != nil || !hasCfg {
		return GoogleOAuthStatus{}, fmt.Errorf("konfigurasi OAuth2 tidak ditemukan")
	}

	form := url.Values{
		"code":          {code},
		"client_id":     {cfg.ClientID},
		"client_secret": {cfg.ClientSecret},
		"redirect_uri":  {cfg.RedirectURI},
		"grant_type":    {"authorization_code"},
	}
	tok, err := m.exchangeToken(ctx, form)
	if err != nil {
		return GoogleOAuthStatus{}, err
	}
	if email := m.fetchEmail(ctx, tok.AccessToken); email != "" {
		tok.AccountEmail = email
	}
	if err := m.SaveTokens(ctx, tok, "oauth_callback"); err != nil {
		return GoogleOAuthStatus{}, err
	}
	return m.Status(ctx), nil
}

// GetAccessToken returns a valid access token, refreshing automatically when near expiry.
func (m *GoogleOAuthManager) GetAccessToken(ctx context.Context) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	var tok GoogleOAuthTokens
	if m.secrets != nil {
		ok, err := m.secrets.GetJSON(ctx, secretKeyGoogleTokens, &tok)
		if err != nil {
			return "", err
		}
		if !ok {
			return "", fmt.Errorf("Google OAuth2 belum terhubung")
		}
	} else if m.memTokens != nil {
		tok = *m.memTokens
	} else {
		return "", fmt.Errorf("Google OAuth2 belum terhubung")
	}

	if tok.AccessToken != "" && time.Now().Add(2*time.Minute).Before(tok.Expiry) {
		return tok.AccessToken, nil
	}
	if tok.RefreshToken == "" {
		return "", fmt.Errorf("refresh_token tidak tersedia; hubungkan ulang Google OAuth2")
	}

	var cfg GoogleOAuthClientConfig
	if m.secrets != nil {
		ok, err := m.secrets.GetJSON(ctx, secretKeyGoogleClient, &cfg)
		if err != nil || !ok {
			return "", fmt.Errorf("konfigurasi OAuth2 client tidak ditemukan")
		}
	} else if m.memClient != nil {
		cfg = *m.memClient
	} else {
		return "", fmt.Errorf("konfigurasi OAuth2 client tidak ditemukan")
	}

	form := url.Values{
		"client_id":     {cfg.ClientID},
		"client_secret": {cfg.ClientSecret},
		"refresh_token": {tok.RefreshToken},
		"grant_type":    {"refresh_token"},
	}
	refreshed, err := m.exchangeToken(ctx, form)
	if err != nil {
		return "", fmt.Errorf("refresh token gagal: %w", err)
	}
	if refreshed.RefreshToken == "" {
		refreshed.RefreshToken = tok.RefreshToken
	}
	if refreshed.AccountEmail == "" {
		refreshed.AccountEmail = tok.AccountEmail
	}
	refreshed.UpdatedAt = time.Now().UTC()
	m.memTokens = &refreshed
	if m.secrets != nil {
		_ = m.secrets.SetJSON(ctx, secretKeyGoogleTokens, refreshed, "Google Workspace OAuth2 Tokens", "auto_refresh")
	}
	return refreshed.AccessToken, nil
}

// Status reports connection metadata safe to expose via API.
func (m *GoogleOAuthManager) Status(ctx context.Context) GoogleOAuthStatus {
	st := GoogleOAuthStatus{}
	if cfg, ok, err := m.loadClientConfig(ctx); err == nil && ok {
		st.Configured = true
		st.RedirectURI = cfg.RedirectURI
	}
	if tok, ok, err := m.loadTokens(ctx); err == nil && ok {
		st.Connected = tok.AccessToken != "" || tok.RefreshToken != ""
		st.HasRefresh = tok.RefreshToken != ""
		st.AccountEmail = tok.AccountEmail
		if !tok.Expiry.IsZero() {
			exp := tok.Expiry
			st.ExpiresAt = &exp
		}
	}
	return st
}

// Disconnect removes saved Google OAuth tokens while keeping client config optional.
func (m *GoogleOAuthManager) Disconnect(ctx context.Context) error {
	m.mu.Lock()
	m.memTokens = nil
	m.mu.Unlock()
	if m.secrets != nil {
		return m.secrets.Delete(ctx, secretKeyGoogleTokens)
	}
	return nil
}

func (m *GoogleOAuthManager) exchangeToken(ctx context.Context, form url.Values) (GoogleOAuthTokens, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, m.tokenEndpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return GoogleOAuthTokens{}, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")

	resp, err := m.httpClient.Do(req)
	if err != nil {
		return GoogleOAuthTokens{}, err
	}
	defer resp.Body.Close()

	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1024*1024))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return GoogleOAuthTokens{}, fmt.Errorf("oauth token HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	var payload struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
		TokenType    string `json:"token_type"`
		ExpiresIn    int    `json:"expires_in"`
		Scope        string `json:"scope"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return GoogleOAuthTokens{}, err
	}
	if payload.AccessToken == "" {
		return GoogleOAuthTokens{}, fmt.Errorf("oauth endpoint tidak mengembalikan access_token")
	}
	ttl := payload.ExpiresIn
	if ttl <= 0 {
		ttl = 3600
	}
	return GoogleOAuthTokens{
		AccessToken:  payload.AccessToken,
		RefreshToken: payload.RefreshToken,
		TokenType:    payload.TokenType,
		Expiry:       time.Now().UTC().Add(time.Duration(ttl) * time.Second),
		Scope:        payload.Scope,
		UpdatedAt:    time.Now().UTC(),
	}, nil
}

func (m *GoogleOAuthManager) fetchEmail(ctx context.Context, accessToken string) string {
	if m.userInfoURL == "" || accessToken == "" {
		return ""
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, m.userInfoURL, nil)
	if err != nil {
		return ""
	}
	req.Header.Set("Authorization", "Bearer "+accessToken)
	resp, err := m.httpClient.Do(req)
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return ""
	}
	var out struct {
		Email string `json:"email"`
	}
	_ = json.NewDecoder(io.LimitReader(resp.Body, 64*1024)).Decode(&out)
	return out.Email
}
