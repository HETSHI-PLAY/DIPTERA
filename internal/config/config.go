package config

import (
	"fmt"
	"net/url"
	"os"
	"strconv"
	"strings"
)

// Config holds runtime configuration for the Diptera v3 server and worker.
type Config struct {
	Host            string
	Port            int
	StaticDir       string
	DatabaseURL     string
	PGHost          string
	PGPort          int
	PGDatabase      string
	PGUser          string
	PGPassword      string
	PGSSL           bool
	MasterKey       string
	SandboxMode     bool
	SandboxEnvSet   bool
	A30OllamaURL    string
	GTXOllamaURL    string
	IPIntelURL      string
	NeuropetraURL   string
	GotenbergURL    string
	IRISBaseURL     string
	SOCIRISBaseURL  string
	AuthEnabled     bool
	SessionTTLHours   int
	CookieSecure      bool
	AdminUsername     string
	AdminPassword     string
	AdminPasswordHash string
	AdminDisplayName  string
	WazuhIndexerURL   string
	WazuhUsername     string
	WazuhPassword     string
	WazuhIndexPattern string
	WazuhVerifyTLS    bool
}

// Load reads environment variables and returns validated runtime configuration.
func Load() Config {
	port := envInt("APP_PORT", envInt("PORT", 8788))
	cfg := Config{
		Host:              envStr("HOST", "0.0.0.0"),
		Port:              port,
		StaticDir:         envStr("STATIC_DIR", "./web/dist"),
		DatabaseURL:       strings.TrimSpace(os.Getenv("DATABASE_URL")),
		PGHost:            strings.TrimSpace(os.Getenv("PGHOST")),
		PGPort:            envInt("PGPORT", 5432),
		PGDatabase:        envStr("PGDATABASE", envStr("POSTGRES_DB", "diptera_v3")),
		PGUser:            envStr("PGUSER", envStr("POSTGRES_USER", "diptera")),
		PGPassword:        os.Getenv("PGPASSWORD"),
		PGSSL:             envBool("PGSSL", false),
		MasterKey:         strings.TrimSpace(os.Getenv("DIPTERA_MASTER_KEY")),
		SandboxMode:       envBool("SANDBOX_MODE", true),
		SandboxEnvSet:     hasEnv("SANDBOX_MODE"),
		A30OllamaURL:      strings.TrimRight(envStr("A30_OLLAMA_URL", "http://10.20.100.10:11434"), "/"),
		GTXOllamaURL:      strings.TrimRight(envStr("GTX_OLLAMA_URL", "http://192.168.30.178:11434"), "/"),
		IPIntelURL:        strings.TrimRight(envStr("IP_INTEL_URL", "http://10.20.100.117:8899"), "/"),
		NeuropetraURL:     strings.TrimRight(envStr("NEUROPETRA_BASE_URL", "http://10.20.100.117:3000"), "/"),
		GotenbergURL:      strings.TrimRight(envStr("GOTENBERG_URL", "http://gotenberg-staging:3000"), "/"),
		IRISBaseURL:       strings.TrimRight(envStr("ASOC_IRIS_BASE_URL", "https://10.20.100.66"), "/"),
		SOCIRISBaseURL:    strings.TrimRight(envStr("SOC_IRIS_BASE_URL", "https://10.20.100.133"), "/"),
		AuthEnabled:       envBool("AUTH_ENABLED", true),
		SessionTTLHours:   envInt("SESSION_TTL_HOURS", 168),
		CookieSecure:      envBool("COOKIE_SECURE", false),
		AdminUsername:     envStr("ADMIN_USERNAME", "admin"),
		AdminPassword:     envStr("ADMIN_PASSWORD", "admin123"),
		AdminPasswordHash: strings.TrimSpace(os.Getenv("ADMIN_PASSWORD_HASH")),
		AdminDisplayName:  envStr("ADMIN_DISPLAY_NAME", "Administrator"),
		WazuhIndexerURL:   strings.TrimRight(strings.TrimSpace(os.Getenv("WAZUH_INDEXER_URL")), "/"),
		WazuhUsername:     strings.TrimSpace(os.Getenv("WAZUH_USERNAME")),
		WazuhPassword:     os.Getenv("WAZUH_PASSWORD"),
		WazuhIndexPattern: envStr("WAZUH_INDEX_PATTERN", "wazuh-alerts-*"),
		WazuhVerifyTLS:    envBool("WAZUH_VERIFY_TLS", false),
	}
	if cfg.PGPassword == "" {
		cfg.PGPassword = os.Getenv("POSTGRES_PASSWORD")
	}
	return cfg
}

// HasDatabase reports whether a PostgreSQL connection target is configured.
func (c Config) HasDatabase() bool {
	return c.DatabaseURL != "" || c.PGHost != ""
}

// PostgresDSN returns the normalized PostgreSQL connection string.
func (c Config) PostgresDSN() string {
	if c.DatabaseURL != "" {
		return c.DatabaseURL
	}
	host := c.PGHost
	if host == "" {
		host = "127.0.0.1"
	}
	sslMode := "disable"
	if c.PGSSL {
		sslMode = "require"
	}
	u := &url.URL{
		Scheme: "postgres",
		User:   url.UserPassword(c.PGUser, c.PGPassword),
		Host:   fmt.Sprintf("%s:%d", host, c.PGPort),
		Path:   "/" + c.PGDatabase,
	}
	q := u.Query()
	q.Set("sslmode", sslMode)
	u.RawQuery = q.Encode()
	return u.String()
}

// ListenAddr returns host:port for the HTTP server.
func (c Config) ListenAddr() string {
	return fmt.Sprintf("%s:%d", c.Host, c.Port)
}

func envStr(key, fallback string) string {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	return v
}

func envInt(key string, fallback int) int {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	n, err := strconv.Atoi(v)
	if err != nil || n <= 0 {
		return fallback
	}
	return n
}

func envBool(key string, fallback bool) bool {
	v := strings.TrimSpace(strings.ToLower(os.Getenv(key)))
	switch v {
	case "true", "1", "yes", "on":
		return true
	case "false", "0", "no", "off":
		return false
	default:
		return fallback
	}
}

func hasEnv(key string) bool {
	v, ok := os.LookupEnv(key)
	return ok && strings.TrimSpace(v) != ""
}
