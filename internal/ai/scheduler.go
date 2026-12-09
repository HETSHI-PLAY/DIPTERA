package ai

import (
	"context"
	"sync"
	"sync/atomic"
)

// GPUQueueStat reports live active and queued jobs for one GPU host.
type GPUQueueStat struct {
	GPUID            string `json:"gpuId"`
	ConcurrencyLimit int    `json:"concurrencyLimit"`
	Active           int64  `json:"active"`
	Queued           int64  `json:"queued"`
}

type gpuSlot struct {
	limit  int
	sem    chan struct{}
	active atomic.Int64
	queued atomic.Int64
}

// GPUScheduler enforces per-GPU LLM concurrency limits (default 1) without blocking other GPUs.
type GPUScheduler struct {
	mu    sync.Mutex
	slots map[string]*gpuSlot
}

// NewGPUScheduler initializes an isolated per-GPU scheduler.
func NewGPUScheduler() *GPUScheduler {
	return &GPUScheduler{
		slots: make(map[string]*gpuSlot),
	}
}

func (s *GPUScheduler) getOrCreate(gpuID string, limit int) *gpuSlot {
	if limit <= 0 {
		limit = 1
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	sl, ok := s.slots[gpuID]
	if !ok || sl.limit != limit {
		sl = &gpuSlot{
			limit: limit,
			sem:   make(chan struct{}, limit),
		}
		s.slots[gpuID] = sl
	}
	return sl
}

// Acquire waits for an open execution slot on gpuID and returns an idempotent release function.
func (s *GPUScheduler) Acquire(ctx context.Context, gpuID string, limit int) (func(), error) {
	sl := s.getOrCreate(gpuID, limit)
	sl.queued.Add(1)
	defer sl.queued.Add(-1)

	select {
	case sl.sem <- struct{}{}:
		sl.active.Add(1)
		var once sync.Once
		return func() {
			once.Do(func() {
				sl.active.Add(-1)
				<-sl.sem
			})
		}, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// Snapshot returns live active and queued counts across all known GPU hosts.
func (s *GPUScheduler) Snapshot() map[string]GPUQueueStat {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make(map[string]GPUQueueStat, len(s.slots))
	for id, sl := range s.slots {
		out[id] = GPUQueueStat{
			GPUID:            id,
			ConcurrencyLimit: sl.limit,
			Active:           sl.active.Load(),
			Queued:           sl.queued.Load(),
		}
	}
	return out
}
