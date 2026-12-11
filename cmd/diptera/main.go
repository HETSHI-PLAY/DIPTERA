package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/HETSHI-PLAY/diptera/internal/actor"
	"github.com/HETSHI-PLAY/diptera/internal/ai"
	"github.com/HETSHI-PLAY/diptera/internal/api"
	"github.com/HETSHI-PLAY/diptera/internal/approval"
	"github.com/HETSHI-PLAY/diptera/internal/audit"
	"github.com/HETSHI-PLAY/diptera/internal/auth"
	"github.com/HETSHI-PLAY/diptera/internal/config"
	"github.com/HETSHI-PLAY/diptera/internal/console"
	"github.com/HETSHI-PLAY/diptera/internal/crypto"
	"github.com/HETSHI-PLAY/diptera/internal/db"
	"github.com/HETSHI-PLAY/diptera/internal/delivery"
	"github.com/HETSHI-PLAY/diptera/internal/enrich"
	"github.com/HETSHI-PLAY/diptera/internal/health"
	"github.com/HETSHI-PLAY/diptera/internal/iris"
	"github.com/HETSHI-PLAY/diptera/internal/pipeline"
	"github.com/HETSHI-PLAY/diptera/internal/retention"
	"github.com/HETSHI-PLAY/diptera/internal/secrets"
	"github.com/HETSHI-PLAY/diptera/internal/sse"
	"github.com/HETSHI-PLAY/diptera/internal/studio"
)

func main() {
	backfillActors := flag.Bool("backfill-actors", false, "Run idempotent history_entries -> case_indicators actor backfill and exit")
	flag.Parse()

	cfg := config.Load()

	masterKey := cfg.MasterKey
	if masterKey == "" {
		if !cfg.SandboxMode {
			log.Fatal("DIPTERA_MASTER_KEY is required when SANDBOX_MODE=false")
		}
		masterKey = "diptera-v3-staging-dev-master-key-change-me"
		log.Println("[WARN] DIPTERA_MASTER_KEY not set; using staging sandbox fallback key")
	}
	cipher, err := crypto.NewCipher(masterKey)
	if err != nil {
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
	consoleRing := console.NewRingBuffer(500, sseHub)
	secretStore := secrets.NewStore(pool, cipher)
	studioSvc := studio.NewService(pool)
	runtimeState := config.NewRuntimeState(cfg.SandboxMode)

	gpuSched := ai.NewGPUScheduler()
	ollamaClient := ai.NewOllamaClient(300 * time.Second)
	enricher := enrich.NewEnricher(cfg.IPIntelURL, cfg.SandboxMode)
	enricher.SetSandboxResolver(runtimeState.IsSandbox)
	enricher.SetAbuseKeyResolver(func(c context.Context) string {
		if k, ok, err := secretStore.Get(c, "abuseipdb_api_key"); err == nil && ok {
			return k
		}
		return os.Getenv("ABUSEIPDB_API_KEY")
	})
	enricher.SetVirusTotalKeyResolver(func(c context.Context) string {
		if k, ok, err := secretStore.Get(c, "virustotal_api_key"); err == nil && ok && strings.TrimSpace(k) != "" {
			return k
		}
		return os.Getenv("VIRUSTOTAL_API_KEY")
	})

	irisClient := iris.NewClient(cfg.IRISBaseURL, os.Getenv("IRIS_API_KEY"), cfg.SandboxMode)
	irisClient.SetSandboxResolver(runtimeState.IsSandbox)
	irisClient.SetBaseURLResolver(func(c context.Context, ws string) string {
		target := cfg.IRISBaseURL
		if ws == "soc" {
			target = cfg.SOCIRISBaseURL
		}
		if pool != nil {
			qCtx, cancel := context.WithTimeout(c, 1500*time.Millisecond)
			defer cancel()
			var raw []byte
			if err := pool.QueryRow(qCtx, `SELECT value_json FROM pipeline_configs WHERE key = 'runtime'`).Scan(&raw); err == nil && len(raw) > 0 {
				var rt struct {
					IRISBaseURL    string `json:"irisBaseUrl"`
					SOCIRISBaseURL string `json:"socIrisBaseUrl"`
				}
				if json.Unmarshal(raw, &rt) == nil {
					if ws == "soc" {
						if u := strings.TrimRight(strings.TrimSpace(rt.SOCIRISBaseURL), "/"); u != "" {
							return u
						}
					} else {
						if u := strings.TrimRight(strings.TrimSpace(rt.IRISBaseURL), "/"); u != "" {
							return u
						}
					}
				}
			}
		}
		return target
	})
	irisClient.SetAPIKeyResolver(func(c context.Context) string {
		if iris.WorkspaceFromContext(c) == "soc" {
			if k, ok, err := secretStore.Get(c, "soc_iris_api_key"); err == nil && ok {
				return k
			}
			return os.Getenv("SOC_IRIS_API_KEY")
		}
		if k, ok, err := secretStore.Get(c, "iris_api_key"); err == nil && ok {
			return k
		}
		return os.Getenv("IRIS_API_KEY")
	})

	googleOAuth := delivery.NewGoogleOAuthManager(secretStore)
	healthChecker := health.NewChecker(pool, cfg, ollamaClient, googleOAuth)
	healthChecker.SetSandboxResolver(runtimeState.IsSandbox)
	healthChecker.SetIRISClient(irisClient)
	pruner := retention.NewPruner(pool, auditRec, consoleRing)

	delivOrch := delivery.NewOrchestrator(
		pool,
		cfg,
		irisClient,
		delivery.NewGotenbergClient(cfg.GotenbergURL),
		googleOAuth,
		delivery.NewGoogleDriveClient(""),
		delivery.NewGoogleSheetsClient(""),
		delivery.NewTelegramClient(""),
		secretStore,
		sseHub,
	)
	delivOrch.SetSandboxResolver(runtimeState.IsSandbox)
	delivOrch.SetConsole(consoleRing)

	worker := pipeline.NewWorker(pool, cfg, gpuSched, ollamaClient, enricher, irisClient, sseHub)
	worker.SetSandboxResolver(runtimeState.IsSandbox)
	worker.SetDeliveryTrigger(delivOrch)
	worker.SetConsole(consoleRing)

	approvalSvc := approval.NewService(pool, cfg, irisClient, delivOrch, gpuSched, ollamaClient, auditRec, sseHub)
	approvalSvc.SetSandboxResolver(runtimeState.IsSandbox)
	approvalSvc.SetWorker(worker)
	approvalSvc.SetConsole(consoleRing)
	deadlineSched := approval.NewDeadlineScheduler(pool, cfg, irisClient, delivOrch, auditRec, sseHub)
	deadlineSched.SetSandboxResolver(runtimeState.IsSandbox)

	if pool != nil {
		defer pool.Close()
		if err := db.RunMigrations(ctx, pool); err != nil {
			log.Fatalf("run migrations: %v", err)
		}
		if *backfillActors {
			res, bfErr := actor.BackfillFromHistory(ctx, pool)
			if bfErr != nil {
				log.Fatalf("backfill actors: %v", bfErr)
			}
			log.Printf("[INFO] actor backfill completed: scannedHistory=%d insertedIndicators=%d skippedExisting=%d",
				res.ScannedHistory, res.InsertedIndicators, res.SkippedExisting)
			return
		}
		if err := db.SeedDefaults(ctx, pool, cfg); err != nil {
			log.Fatalf("seed defaults: %v", err)
		}
		if recUpdated, recErr := db.ReconcileV3AlertCounts(ctx, pool); recErr != nil {
			log.Printf("[WARN] reconcile v3 alert counts: %v", recErr)
		} else if recUpdated > 0 {
			log.Printf("[INFO] reconciled v3 daily alert counts (buckets=%d)", recUpdated)
		}
		runtimeState.SyncFromDB(ctx, pool, cfg.SandboxEnvSet)
		if err := authStore.EnsureBootstrapAdmin(ctx, cfg); err != nil {
			log.Fatalf("bootstrap admin: %v", err)
		}
		worker.Start(ctx)
		deadlineSched.Start(ctx)
		pruner.Start(ctx)
		consoleRing.Log("info", "bootstrap", "Diptera v3 Standalone Engine started", map[string]any{"sandbox": runtimeState.IsSandbox()})
		log.Println("[INFO] PostgreSQL connected, migrations, bootstrap admin, pipeline worker, deadline scheduler & retention pruner started")
	}

	router := api.NewRouter(api.Dependencies{
		Config:        cfg,
		Runtime:       runtimeState,
		Pool:          pool,
		Auth:          authStore,
		Audit:         auditRec,
		SSE:           sseHub,
		GPUSched:      gpuSched,
		Ollama:        ollamaClient,
		Enricher:      enricher,
		IRIS:          irisClient,
		Worker:        worker,
		Approvals:     approvalSvc,
		DeadlineSched: deadlineSched,
		Delivery:      delivOrch,
		GoogleOAuth:   googleOAuth,
		Secrets:       secretStore,
		Studio:        studioSvc,
		Console:       consoleRing,
		HealthChecker: healthChecker,
		Pruner:        pruner,
	})

	srv := &http.Server{
		Addr:              cfg.ListenAddr(),
		Handler:           router,
		ReadHeaderTimeout: 10 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		log.Printf("[INFO] Diptera v3 server listening on http://%s (sandbox=%v auth=%v)", cfg.ListenAddr(), runtimeState.IsSandbox(), cfg.AuthEnabled)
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
		log.Println("[INFO] shutting down Diptera v3 server & pipeline worker...")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil {
			log.Printf("[WARN] graceful shutdown error: %v", err)
		}
		worker.Wait()
		approvalSvc.Wait()
		deadlineSched.Wait()
		pruner.Wait()
	}
}
