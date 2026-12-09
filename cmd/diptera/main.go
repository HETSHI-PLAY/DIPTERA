package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/HETSHI-PLAY/diptera/internal/api"
	"github.com/HETSHI-PLAY/diptera/internal/audit"
	"github.com/HETSHI-PLAY/diptera/internal/auth"
	"github.com/HETSHI-PLAY/diptera/internal/config"
	"github.com/HETSHI-PLAY/diptera/internal/crypto"
	"github.com/HETSHI-PLAY/diptera/internal/db"
	"github.com/HETSHI-PLAY/diptera/internal/sse"
)

func main() {
	cfg := config.Load()

	masterKey := cfg.MasterKey
	if masterKey == "" {
		if !cfg.SandboxMode {
			log.Fatal("DIPTERA_MASTER_KEY is required when SANDBOX_MODE=false")
		}
		masterKey = "diptera-v3-staging-dev-master-key-change-me"
		log.Println("[WARN] DIPTERA_MASTER_KEY not set; using staging sandbox fallback key")
	}
	if _, err := crypto.NewCipher(masterKey); err != nil {
		log.Fatalf("initialize secret cipher: %v", err)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	pool, err := db.ConnectWithRetry(ctx, cfg)
	if err != nil {
		log.Fatalf("connect database: %v", err)
	}

	authStore := auth.NewStore(pool, cfg.SessionTTLHours)
	auditRec := audit.NewRecorder(pool)
	sseHub := sse.NewHub()

	if pool != nil {
		defer pool.Close()
		if err := db.RunMigrations(ctx, pool); err != nil {
			log.Fatalf("run migrations: %v", err)
		}
		if err := db.SeedDefaults(ctx, pool, cfg); err != nil {
			log.Fatalf("seed defaults: %v", err)
		}
		if err := authStore.EnsureBootstrapAdmin(ctx, cfg); err != nil {
			log.Fatalf("bootstrap admin: %v", err)
		}
		log.Println("[INFO] PostgreSQL connected, migrations, defaults & bootstrap admin verified")
	}

	router := api.NewRouter(api.Dependencies{
		Config: cfg,
		Pool:   pool,
		Auth:   authStore,
		Audit:  auditRec,
		SSE:    sseHub,
	})

	srv := &http.Server{
		Addr:              cfg.ListenAddr(),
		Handler:           router,
		ReadHeaderTimeout: 10 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		log.Printf("[INFO] Diptera v3 server listening on http://%s (sandbox=%v auth=%v)", cfg.ListenAddr(), cfg.SandboxMode, cfg.AuthEnabled)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
		close(errCh)
	}()

	select {
	case err := <-errCh:
		if err != nil {
			log.Fatalf("http server error: %v", err)
		}
	case <-ctx.Done():
		log.Println("[INFO] shutting down Diptera v3 server...")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil {
			log.Printf("[WARN] graceful shutdown error: %v", err)
		}
	}
}
