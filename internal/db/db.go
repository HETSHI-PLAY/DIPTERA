package db

import (
	"context"
	"fmt"
	"time"

	"github.com/HETSHI-PLAY/diptera/internal/config"
	"github.com/jackc/pgx/v5/pgxpool"
)

// ConnectWithRetry opens a PostgreSQL connection pool with exponential backoff.
func ConnectWithRetry(ctx context.Context, cfg config.Config) (*pgxpool.Pool, error) {
	if !cfg.HasDatabase() {
		return nil, nil
	}
	poolCfg, err := pgxpool.ParseConfig(cfg.PostgresDSN())
	if err != nil {
		return nil, fmt.Errorf("parse postgres dsn: %w", err)
	}
	poolCfg.MaxConns = 12
	poolCfg.MaxConnIdleTime = 30 * time.Second

	var lastErr error
	delay := 500 * time.Millisecond
	for attempt := 1; attempt <= 10; attempt++ {
		attemptCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		pool, err := pgxpool.NewWithConfig(attemptCtx, poolCfg)
		if err == nil {
			err = pool.Ping(attemptCtx)
			if err == nil {
				cancel()
				return pool, nil
			}
			pool.Close()
		}
		cancel()
		lastErr = err
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(delay):
		}
		if delay < 4*time.Second {
			delay *= 2
		}
	}
	return nil, fmt.Errorf("connect postgres after retries: %w", lastErr)
}
