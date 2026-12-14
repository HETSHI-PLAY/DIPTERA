package pipeline

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/HETSHI-PLAY/diptera/internal/actor"
	"github.com/HETSHI-PLAY/diptera/internal/ai"
	"github.com/HETSHI-PLAY/diptera/internal/config"
	"github.com/HETSHI-PLAY/diptera/internal/console"
	"github.com/HETSHI-PLAY/diptera/internal/crypto"
	"github.com/HETSHI-PLAY/diptera/internal/db"
	"github.com/HETSHI-PLAY/diptera/internal/enrich"
	"github.com/HETSHI-PLAY/diptera/internal/iris"
	"github.com/HETSHI-PLAY/diptera/internal/sse"
	"github.com/HETSHI-PLAY/diptera/internal/stats"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// DeliveryTrigger decouples post-approval / SOC delivery orchestration from internal/pipeline.
type DeliveryTrigger interface {
	DeliverRun(ctx context.Context, runID string) error
}

// QueueFailsafeState controls automatic halt-on-failure and manual pause/resume for the worker dispatcher.
type QueueFailsafeState struct {
	HaltOnFailure bool   `json:"haltOnFailure"`
	Halted        bool   `json:"halted"`
	HaltedAt      string `json:"haltedAt,omitempty"`
	HaltedByRunID string `json:"haltedByRunId,omitempty"`
	HaltedTicket  string `json:"haltedTicket,omitempty"`
	HaltedTenant  string `json:"haltedTenant,omitempty"`
	HaltedReason  string `json:"haltedReason,omitempty"`
	PausedBy      string `json:"pausedBy,omitempty"`
}

// Worker executes queued pipeline_runs in the background with per-GPU scheduling and crash recovery.
type Worker struct {
	pool           *pgxpool.Pool
	cfg            config.Config
	sandboxFn      func() bool
	sched          *ai.GPUScheduler
	ollama         *ai.OllamaClient
	enricher       *enrich.Enricher
	iris           *iris.Client
	sseHub         *sse.Hub
	console        *console.RingBuffer
	delivery       DeliveryTrigger
	workerID       string
	kickCh         chan struct{}
	wg             sync.WaitGroup
	activeMu       sync.Mutex
	activeRuns     map[string]context.CancelFunc
	failsafeMu     sync.Mutex
	failsafeLoaded bool
	failsafeState  QueueFailsafeState
}

// SetConsole wires the Console RingBuffer for live error and lifecycle visibility.
func (w *Worker) SetConsole(c *console.RingBuffer) {
	if w != nil {
		w.console = c
	}
}

// SetSandboxResolver wires a dynamic global sandbox state lookup.
func (w *Worker) SetSandboxResolver(fn func() bool) {
	if w != nil {
		w.sandboxFn = fn
	}
}

func (w *Worker) isSandbox() bool {
	if w != nil && w.sandboxFn != nil {
		return w.sandboxFn()
	}
	if w != nil {
		return w.cfg.SandboxMode
	}
	return true
}

// SetDeliveryTrigger attaches the idempotent delivery orchestrator for auto-delivered workspaces.
func (w *Worker) SetDeliveryTrigger(d DeliveryTrigger) {
	if w != nil {
		w.delivery = d
	}
}

type claimedRun struct {
	ID            string
	Workspace     string
	Mode          string
	Tenant        string
	TicketNumber  string
	IRISCaseID    string
	GPUHostID     string
	IsDryRun      bool
	RawAlert      string
	CreatedByID   string
	CreatedByName string
	StageOverride map[string]any
	RepeatRaw     map[string]any
}

// NewWorker constructs the background pipeline execution engine.
func NewWorker(
	pool *pgxpool.Pool,
	cfg config.Config,
	sched *ai.GPUScheduler,
	ollama *ai.OllamaClient,
	enricher *enrich.Enricher,
	irisClient *iris.Client,
	sseHub *sse.Hub,
) *Worker {
	buf := make([]byte, 4)
	_, _ = rand.Read(buf)
	return &Worker{
		pool:          pool,
		cfg:           cfg,
		sched:         sched,
		ollama:        ollama,
		enricher:      enricher,
		iris:          irisClient,
		sseHub:        sseHub,
		workerID:      "worker_" + hex.EncodeToString(buf),
		kickCh:        make(chan struct{}, 16),
		activeRuns:    make(map[string]context.CancelFunc),
		failsafeState: QueueFailsafeState{HaltOnFailure: true},
	}
}

// CancelActiveRun immediately aborts an in-flight pipeline run's context (Ollama/IRIS/Delivery).
func (w *Worker) CancelActiveRun(runID string) bool {
	if w == nil || strings.TrimSpace(runID) == "" {
		return false
	}
	w.activeMu.Lock()
	cancel, ok := w.activeRuns[runID]
	w.activeMu.Unlock()
	if ok && cancel != nil {
		cancel()
		if w.console != nil {
			w.console.Log("warn", "pipeline", "Eksekusi run dihentikan secara paksa", map[string]any{"runId": runID})
		}
		return true
	}
	return false
}

// CancelActiveRuns aborts multiple active run contexts and returns count cancelled.
func (w *Worker) CancelActiveRuns(runIDs []string) int {
	cnt := 0
	for _, id := range runIDs {
		if w.CancelActiveRun(id) {
			cnt++
		}
	}
	return cnt
}

// Kick wakes the dispatcher immediately after a new run is enqueued.
func (w *Worker) Kick() {
	if w == nil {
		return
	}
	select {
	case w.kickCh <- struct{}{}:
	default:
	}
}

// Start runs crash recovery and the background job dispatcher until ctx is canceled.
func (w *Worker) Start(ctx context.Context) {
	if w == nil || w.pool == nil {
		return
	}
	w.recoverExpiredLeases(ctx)

	w.wg.Add(1)
	go func() {
		defer w.wg.Done()
		dispatchTick := time.NewTicker(1 * time.Second)
		recoveryTick := time.NewTicker(60 * time.Second)
		defer dispatchTick.Stop()
		defer recoveryTick.Stop()

		for {
			select {
			case <-ctx.Done():
				return
			case <-w.kickCh:
				w.drainQueue(ctx)
			case <-dispatchTick.C:
				w.drainQueue(ctx)
			case <-recoveryTick.C:
				w.recoverExpiredLeases(ctx)
			}
		}
	}()
}

// Wait blocks until all in-flight worker goroutines finish during shutdown.
func (w *Worker) Wait() {
	if w != nil {
		w.wg.Wait()
	}
}

func (w *Worker) recoverExpiredLeases(ctx context.Context) {
	tag, err := w.pool.Exec(ctx, `
		UPDATE pipeline_runs
		SET status = 'queued', locked_by = NULL, lease_expires_at = NULL, updated_at = NOW()
		WHERE status = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at < NOW()`)
	if err == nil && tag.RowsAffected() > 0 {
		log.Printf("[WARN] recovered %d expired pipeline runs back to queue", tag.RowsAffected())
	}
}

func (w *Worker) drainQueue(ctx context.Context) {
	if w.GetFailsafeState(ctx).Halted {
		return
	}
	for i := 0; i < 8; i++ {
		if ctx.Err() != nil || w.GetFailsafeState(ctx).Halted {
			return
		}
		run, err := w.claimNextRun(ctx)
		if err != nil || run == nil {
			return
		}
		w.wg.Add(1)
		go func(job claimedRun) {
			defer w.wg.Done()
			w.executeRun(ctx, job)
		}(*run)
	}
}

func (w *Worker) claimNextRun(ctx context.Context) (*claimedRun, error) {
	tx, err := w.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var run claimedRun
	var snapRaw, repRaw []byte
	const qSelect = `
		SELECT id, workspace, mode, COALESCE(tenant,''), COALESCE(ticket_number,''), COALESCE(iris_case_id,''),
		       COALESCE(gpu_host_id,'a30'), is_dry_run, COALESCE(raw_alert,''),
		       COALESCE(created_by_user_id,''), COALESCE(created_by_name,''),
		       stage_models_snapshot, repeat_options_json
		FROM pipeline_runs
		WHERE status = 'queued'
		ORDER BY created_at ASC
		FOR UPDATE SKIP LOCKED
		LIMIT 1`
	err = tx.QueryRow(ctx, qSelect).Scan(
		&run.ID, &run.Workspace, &run.Mode, &run.Tenant, &run.TicketNumber, &run.IRISCaseID,
		&run.GPUHostID, &run.IsDryRun, &run.RawAlert,
		&run.CreatedByID, &run.CreatedByName, &snapRaw, &repRaw,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	if len(snapRaw) > 0 {
		_ = json.Unmarshal(snapRaw, &run.StageOverride)
	}
	if len(repRaw) > 0 {
		_ = json.Unmarshal(repRaw, &run.RepeatRaw)
	}

	if _, err := tx.Exec(ctx, `
		UPDATE pipeline_runs
		SET status = 'running', current_step = 'parse_alert', locked_by = $1,
		    lease_expires_at = NOW() + INTERVAL '5 minutes',
		    started_at = COALESCE(started_at, NOW()), updated_at = NOW()
		WHERE id = $2`, w.workerID, run.ID); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &run, nil
}

func (w *Worker) executeRun(parentCtx context.Context, run claimedRun) {
	ctx, cancelRun := context.WithCancel(parentCtx)
	w.activeMu.Lock()
	w.activeRuns[run.ID] = cancelRun
	w.activeMu.Unlock()
	defer func() {
		cancelRun()
		w.activeMu.Lock()
		delete(w.activeRuns, run.ID)
		w.activeMu.Unlock()
	}()

	isAborted := func() bool { return ctx.Err() != nil }

	var resumeFromStep, overridePrompt string
	if retryRaw, ok := run.StageOverride["_retry"].(map[string]any); ok {
		if s, ok := retryRaw["resumeFromStep"].(string); ok {
			resumeFromStep = strings.TrimSpace(s)
		}
		if p, ok := retryRaw["overridePrompt"].(string); ok {
			overridePrompt = strings.TrimSpace(p)
		}
		delete(run.StageOverride, "_retry")
		_, _ = w.pool.Exec(ctx, `UPDATE pipeline_runs SET stage_models_snapshot = COALESCE(stage_models_snapshot, '{}'::jsonb) - '_retry' WHERE id = $1`, run.ID)
	}

	repeatOpts := ResolveRepeatOptions(run.Workspace, run.Mode, run.RepeatRaw)
	runDry := run.IsDryRun || w.isSandbox()
	stageEnabled := w.loadStageEnabledMap(ctx)
	enrichCtx := enrich.WithDryRun(ctx, runDry)
	irisCtx := iris.WithWorkspace(iris.WithDryRun(ctx, runDry), run.Workspace)

	// Step 1: Parse Raw Alerts
	startParse := time.Now()
	w.updateCurrentStep(ctx, run.ID, "parse_alert")
	batch, err := ParseRawAlerts(run.RawAlert)
	if err != nil {
		w.recordStep(ctx, run.ID, "parse_alert", "failed", time.Since(startParse).Milliseconds(), "", "", 0, map[string]any{"rawBytes": len(run.RawAlert)}, "", "", err.Error())
		w.failRun(ctx, run, "Parse alert gagal: "+err.Error())
		return
	}
	w.recordStep(ctx, run.ID, "parse_alert", "ok", time.Since(startParse).Milliseconds(), "", "", 0,
		map[string]any{"totalInput": batch.TotalInput, "uniqueCount": batch.UniqueCount, "sourceIps": batch.SourceIPs}, "", "parsed", "")
	if isAborted() {
		w.handleAbortedRun(run)
		return
	}

	// Step 2: Enrich IP-Intel, File Hashes & CVEs
	startEnrich := time.Now()
	w.updateCurrentStep(ctx, run.ID, "enrich_intel")
	ipIntelMap := map[string]enrich.IPIntel{}
	hashIntelMap := map[string]enrich.HashIntel{}
	var maxAbuseScore int
	var cveMap map[string]enrich.CVEIntel
	if isStageEnabled(stageEnabled, "enrich") {
		ipIntelMap, maxAbuseScore = w.enricher.EnrichIPs(enrichCtx, batch.SourceIPs)
		if len(batch.FileHashes) > 0 {
			hashIntelMap = w.enricher.EnrichHashes(enrichCtx, batch.FileHashes)
		}
		cveMap = w.enricher.EnrichCVEs(enrichCtx, batch.CVEs)
		w.recordStep(ctx, run.ID, "enrich_intel", "ok", time.Since(startEnrich).Milliseconds(), "", "", 0,
			map[string]any{"ipsCount": len(ipIntelMap), "hashesCount": len(hashIntelMap), "maxAbuseScore": maxAbuseScore, "cvesCount": len(cveMap)}, "", "enriched", "")
	} else {
		cveMap = map[string]enrich.CVEIntel{}
		w.recordStep(ctx, run.ID, "enrich_intel", "skipped", 0, "", "", 0, nil, "", "Dinonaktifkan di Pipeline Studio", "")
	}
	if isAborted() {
		w.handleAbortedRun(run)
		return
	}

	// Rank source IPs by threat danger (AbuseIPDB/VirusTotal) & hit count so the primary
	// attacker IP is consistently listed #1 across reports, case_indicators, and UI chips.
	rankedIPs, rankedIndicators := RankAttackerIPs(batch, ipIntelMap)
	if len(rankedIPs) > 0 {
		batch.SourceIPs = rankedIPs
	}

	// Step 3: Classify & Build CaseContext
	startCls := time.Now()
	w.updateCurrentStep(ctx, run.ID, "classify_context")
	caseCtx := ClassifyBatch(run.Tenant, batch, maxAbuseScore)
	caseCtx.CustomerID = w.resolveTenantCustomerID(ctx, run.Workspace, run.Tenant, caseCtx.CustomerID)
	ctxBytes, _ := json.Marshal(caseCtx)
	w.recordStep(ctx, run.ID, "classify_context", "ok", time.Since(startCls).Milliseconds(), "", "", 0,
		map[string]any{"category": caseCtx.AlertCategory, "classification": caseCtx.Classification, "severity": caseCtx.Severity}, "", caseCtx.CaseName, "")

	// Best-effort 2-way sync of new public IP telemetry into Neuropetra (:8899/ip-intel)
	if !runDry && w.enricher != nil && len(batch.SourceIPs) > 0 {
		for _, sip := range batch.SourceIPs {
			var hosts, eps []string
			if caseCtx.Host != "" && caseCtx.Host != "-" {
				hosts = []string{caseCtx.Host}
			}
			if caseCtx.Endpoint != "" && caseCtx.Endpoint != "-" {
				eps = []string{caseCtx.Endpoint}
			}
			var atkTypes []string
			if batch.Primary.RuleDescription != "" {
				atkTypes = []string{batch.Primary.RuleDescription}
			}
			_ = w.enricher.SyncIPTelemetry(enrichCtx, enrich.IPTelemetryPayload{
				IP:                sip,
				AttackTypes:       atkTypes,
				TargetHosts:       hosts,
				EndpointsTargeted: eps,
				TotalAlertCount:   batch.TotalInput,
			})
		}
	}

	// Step 4: Create DFIR-IRIS Case (if enabled)
	irisCaseID := strings.TrimSpace(run.IRISCaseID)
	if repeatOpts.CreateIrisCase && irisCaseID == "" && isStageEnabled(stageEnabled, "iris") {
		startIRIS := time.Now()
		w.updateCurrentStep(ctx, run.ID, "iris_create")
		createdID, err := w.iris.CreateCase(irisCtx, iris.CreateCaseInput{
			CaseSocID:   nonEmptyStr(run.TicketNumber, run.ID),
			CustomerID:  caseCtx.CustomerID,
			CaseName:    caseCtx.CaseName,
			Description: "Diproses otomatis oleh Diptera v3 Engine.",
			SeverityID:  caseCtx.SeverityID,
		})
		if err != nil {
			if isAborted() {
				w.handleAbortedRun(run)
				return
			}
			w.recordStep(ctx, run.ID, "iris_create", "failed", time.Since(startIRIS).Milliseconds(), "", "", 0, nil, "", "", err.Error())
			w.failRun(ctx, run, "Create DFIR-IRIS case gagal: "+err.Error())
			return
		}
		irisCaseID = createdID
		_, _ = w.pool.Exec(ctx, `UPDATE pipeline_runs SET iris_case_id = $1, updated_at = NOW() WHERE id = $2`, irisCaseID, run.ID)
		if !runDry {
			var ticketsMap map[string]string
			if strings.TrimSpace(run.Tenant) != "" && strings.TrimSpace(run.TicketNumber) != "" {
				ticketsMap = map[string]string{strings.TrimSpace(run.Tenant): strings.TrimSpace(run.TicketNumber)}
			}
			_, _ = db.SyncCounter(ctx, w.pool, run.Workspace, irisCaseID, ticketsMap, nil, run.CreatedByName)
		}
		w.recordStep(ctx, run.ID, "iris_create", "ok", time.Since(startIRIS).Milliseconds(), "", "", 0,
			map[string]any{"customerId": caseCtx.CustomerID, "workspace": run.Workspace}, "", "iris_case_id="+irisCaseID, "")
	}

	// Step 5: Index Source IPs into case_indicators (for Actor Search)
	if _, idxErr := actor.IndexCaseIndicators(ctx, w.pool, actor.IndexParams{
		RunID:           run.ID,
		HistoryEntryID:  run.ID,
		IRISCaseID:      irisCaseID,
		Workspace:       run.Workspace,
		Tenant:          run.Tenant,
		Classification:  caseCtx.Classification,
		Severity:        caseCtx.Severity,
		RuleDescription: batch.Primary.RuleDescription,
		IPs:             batch.SourceIPs,
	}); idxErr != nil {
		log.Printf("[WARN] index case_indicators for %s: %v", run.ID, idxErr)
	}
	if isAborted() {
		w.handleAbortedRun(run)
		return
	}

	// Step 6: Load prompts, per-GPU default preset & GPU host config, execute 3-Stage AI
	w.updateCurrentStep(ctx, run.ID, "ai_3stage")
	primaryGPU, fallbackGPU := w.loadGPUHosts(ctx, run.GPUHostID)
	prompts := w.loadPromptTemplates(ctx)
	orgName, headerKey := w.resolveWorkspaceMeta(ctx, run.Workspace, run.Tenant)
	originInfo := ClassifySourceAddresses(batch.SourceIPs, batch.TargetIPs)

	lockedSevUpper := strings.ToUpper(nonEmptyStr(caseCtx.Severity, "MEDIUM"))
	reportRules := RenderTemplate(prompts["report_structure_rules"], map[string]string{
		"locked_severity":       lockedSevUpper,
		"locked_classification": caseCtx.Classification,
	})
	moduleHint := BuildModuleHint(caseCtx, batch)

	prompt1 := RenderTemplate(prompts["stage1_red_sage"], map[string]string{
		"agent_name":       caseCtx.Host,
		"rule_description": nonEmptyStr(batch.Primary.RuleDescription, caseCtx.DominantVector),
		"haproxy_endpoint": nonEmptyStr(caseCtx.Endpoint, "-"),
		"raw_samples":      truncateStr(nonEmptyStr(batch.Primary.FullLog, run.RawAlert), 2200),
	})

	// Build fallback deterministic JSON matching ReportJSONSchema for dry-run / AI-unavailable fallback
	fbNarrative := BuildFallbackNarrative(caseCtx, batch, originInfo, orgName)
	fbJSONBytes, _ := json.Marshal(fbNarrative)
	sandboxJSON := string(fbJSONBytes)

	var dossierStr string
	reportSchema := ReportJSONSchema()

	gpuDefaultStages := w.loadDefaultStagesForGPU(ctx, primaryGPU.ID)
	mergedOverride := mergeStageMaps(gpuDefaultStages, run.StageOverride)
	st1Cfg, st2Cfg, st3Cfg := resolveStageConfigs(mergedOverride)
	if !isStageEnabled(stageEnabled, "ai1") {
		st1Cfg.Enabled = false
	}
	if !isStageEnabled(stageEnabled, "ai3") {
		st3Cfg.Enabled = false
	}
	if snapB, sErr := json.Marshal(mergedOverride); sErr == nil && len(snapB) > 2 {
		_, _ = w.pool.Exec(ctx, `UPDATE pipeline_runs SET stage_models_snapshot = $1::jsonb WHERE id = $2`, string(snapB), run.ID)
	}

	stage2System := "Kamu adalah Analis SOC Senior ACAD CSIRT. Analisis Evidence Dossier secara mendalam dan bebas menggunakan penalaranmu sendiri untuk menentukan verdict (True Positive / False Positive), severity WAJIB mengikuti locked_wazuh_severity dari alert Wazuh (dilarang diubah), penilaian CIA Triad (level, alasan, skenario dampak, prioritas remediasi), judul case, ringkasan 5W+1H, analisis teknis mendalam, rekomendasi operasional, serta kesimpulan dalam Bahasa Indonesia formal CSIRT. Output wajib JSON valid sesuai schema."
	stage3System := "Kamu adalah Auditor & Editor Senior CSIRT independen untuk ACAD CSIRT. Audit draft laporan Fase 2 terhadap Evidence Dossier objektif, pastikan RAW IP tetap utuh tanpa defang, severity tetap terkunci sesuai alert Wazuh, rekomendasi khusus untuk sisi tenant, dan keluarkan JSON valid sesuai schema."

	var cachedStage1, cachedStage2 string
	switch resumeFromStep {
	case "ai_stage_2":
		cachedStage1 = w.loadLatestStepOutput(ctx, run.ID, "ai_stage_1")
	case "ai_stage_3":
		cachedStage1 = w.loadLatestStepOutput(ctx, run.ID, "ai_stage_1")
		cachedStage2 = w.loadLatestStepOutput(ctx, run.ID, "ai_stage_2")
	}
	var ovPrompt1, ovPrompt2, ovPrompt3 string
	if overridePrompt != "" {
		switch resumeFromStep {
		case "ai_stage_1":
			ovPrompt1 = overridePrompt
		case "ai_stage_2":
			ovPrompt2 = overridePrompt
		case "ai_stage_3":
			ovPrompt3 = overridePrompt
		}
	}

	forceLiveAI, _ := run.StageOverride["forceLiveAi"].(bool)
	aiRes, aiErr := ai.Run3Stage(ctx, w.sched, w.ollama, ai.Pipeline3StageInput{
		PrimaryGPU:           primaryGPU,
		FallbackGPU:          fallbackGPU,
		AlertType:            caseCtx.AlertType,
		SandboxMode:          runDry,
		ForceLiveAI:          forceLiveAI,
		Stage1:               st1Cfg,
		Stage2:               st2Cfg,
		Stage3:               st3Cfg,
		Stage1Prompt:         prompt1,
		Stage2System:         stage2System,
		Stage2Format:         reportSchema,
		CachedStage1Output:   cachedStage1,
		CachedStage2Output:   cachedStage2,
		OverrideStage1Prompt: ovPrompt1,
		OverrideStage2Prompt: ovPrompt2,
		OverrideStage3Prompt: ovPrompt3,
		Stage2Builder: func(threatIntent string) string {
			stage2Tpl := prompts["stage2_report_synthesis"]
			dossierIntent := threatIntent
			if strings.Contains(stage2Tpl, "{{red_sage_intent}}") {
				dossierIntent = ""
			}
			_, dossierStr = BuildCompactEvidenceDossier(orgName, caseCtx, batch, originInfo, ipIntelMap, hashIntelMap, cveMap, dossierIntent)
			return RenderTemplate(stage2Tpl, map[string]string{
				"report_structure_rules": reportRules,
				"module_hint":            moduleHint,
				"red_sage_intent":        truncateStr(nonEmptyStr(threatIntent, "Tidak ada profil intent tambahan."), 2200),
				"evidence_dossier":       dossierStr,
				"locked_severity":        lockedSevUpper,
				"locked_classification":  caseCtx.Classification,
			})
		},
		Stage3System: stage3System,
		Stage3Format: reportSchema,
		Stage3Builder: func(draftMD string) string {
			if dossierStr == "" {
				_, dossierStr = BuildCompactEvidenceDossier(orgName, caseCtx, batch, originInfo, ipIntelMap, hashIntelMap, cveMap, "")
			}
			return RenderTemplate(prompts["stage3_qwen_revision"], map[string]string{
				"evidence_dossier":      dossierStr,
				"draft_markdown":        draftMD,
				"locked_severity":       lockedSevUpper,
				"locked_classification": caseCtx.Classification,
			})
		},
		SandboxDraft:        sandboxJSON,
		SandboxStage2Output: sandboxJSON,
		SandboxStage3Output: sandboxJSON,
		OnStage: func(st ai.StageOutcome) {
			w.updateCurrentStep(ctx, run.ID, st.StepKey)
			w.recordStep(ctx, run.ID, st.StepKey, st.Status, st.DurationMS, st.GPUUsed, st.ModelUsed, st.TokensPerSec,
				map[string]any{"alertType": caseCtx.AlertType}, st.PromptSent, st.Output, st.Error)
		},
	})
	if isAborted() {
		w.handleAbortedRun(run)
		return
	}
	if aiErr != nil {
		w.failRun(ctx, run, "AI pipeline gagal: "+aiErr.Error())
		return
	}

	// Step 7: Compose 1:1 n8n 8-Section ACAD CSIRT Report & Guardrail Validation
	startGuard := time.Now()
	w.updateCurrentStep(ctx, run.ID, "guardrail_markdown")
	composed := ComposeACADReport(ComposeVars{
		Workspace:        run.Workspace,
		TicketNumber:     run.TicketNumber,
		IRISCaseID:       irisCaseID,
		OrganizationName: orgName,
		LockedSeverity:   caseCtx.Severity,
		CaseContext:      caseCtx,
		Batch:            batch,
		Origin:           originInfo,
		IPIntel:          ipIntelMap,
		HashIntel:        hashIntelMap,
		HeaderTemplate:   prompts[headerKey],
		BodyTemplate:     prompts["report_template_body"],
	}, aiRes.Stage3Output, nonEmptyStr(aiRes.Stage2Output, aiRes.FinalMarkdown))

	cleanedMD := composed.Markdown
	warnings := composed.Warnings
	if isStageEnabled(stageEnabled, "guardrail") {
		caseCtx.CaseName = composed.CaseName
		caseCtx.Classification = composed.Classification
		caseCtx.Severity = composed.Severity
		caseCtx.SeverityID = composed.SeverityID
		ctxBytes, _ = json.Marshal(caseCtx)
		w.recordStep(ctx, run.ID, "guardrail_markdown", "ok", time.Since(startGuard).Milliseconds(), "", "", 0,
			map[string]any{"warnings": warnings, "aiSource": composed.AISource, "classification": composed.Classification}, "", truncateStr(cleanedMD, 1200), "")
	} else {
		w.recordStep(ctx, run.ID, "guardrail_markdown", "skipped", 0, "", "", 0, nil, "", "Dinonaktifkan di Pipeline Studio", "")
	}

	// Step 8: Update IRIS Summary & Metadata (Case Title + Classification status_id)
	if isStageEnabled(stageEnabled, "iris") && repeatOpts.UpdateIrisSummary && irisCaseID != "" {
		startUpd := time.Now()
		w.updateCurrentStep(ctx, run.ID, "iris_update_summary")
		if err := w.iris.UpdateCaseSummary(irisCtx, irisCaseID, cleanedMD); err != nil {
			if isAborted() {
				w.handleAbortedRun(run)
				return
			}
			w.recordStep(ctx, run.ID, "iris_update_summary", "failed", time.Since(startUpd).Milliseconds(), "", "", 0, nil, "", "", err.Error())
			w.failRun(ctx, run, "Update DFIR-IRIS summary gagal: "+err.Error())
			return
		}
		statusID := 3
		if strings.EqualFold(caseCtx.Classification, "False Positive") {
			statusID = 1
		}
		_ = w.iris.UpdateCaseMetadata(irisCtx, irisCaseID, caseCtx.CaseName, caseCtx.SeverityID, statusID)
		w.recordStep(ctx, run.ID, "iris_update_summary", "ok", time.Since(startUpd).Milliseconds(), "", "", 0, nil, "", "updated", "")
	}

	// Step 9: Save history_entries + optional Approval record
	wantApproval := repeatOpts.RequireApproval && isStageEnabled(stageEnabled, "approval")
	approvalStatus := "not_required"
	finalRunStatus := "completed"
	finalStep := "completed"
	if wantApproval {
		approvalStatus = "pending"
		finalRunStatus = "waiting_approval"
		finalStep = "waiting_approval"
	}

	_, _ = db.UpsertHistory(ctx, w.pool, db.HistoryEntry{
		ID:              run.ID,
		Workspace:       run.Workspace,
		Mode:            run.Mode,
		Tenant:          run.Tenant,
		TicketNumber:    run.TicketNumber,
		IRISCaseID:      irisCaseID,
		CaseName:        caseCtx.CaseName,
		Severity:        caseCtx.Severity,
		Status:          finalRunStatus,
		CreatedByUserID: run.CreatedByID,
		CreatedByName:   run.CreatedByName,
		ApprovalStatus:  approvalStatus,
		Data: map[string]any{
			"reportMarkdown":       cleanedMD,
			"markdown":             cleanedMD,
			"reportClassification": caseCtx.Classification,
			"classification":       caseCtx.Classification,
			"lockedClassification": caseCtx.Classification,
			"caseContext":          caseCtx,
			"warnings":             warnings,
			"sourceIps":            batch.SourceIPs,
			"ipIndicators":         rankedIndicators,
			"gpuHostId":            primaryGPU.ID,
		},
	})

	if wantApproval {
		approvalID := "apr_" + strings.TrimPrefix(run.ID, "run_")
		deadlineAt := w.computeApprovalDeadline(ctx)
		apData, _ := json.Marshal(map[string]any{
			"reportMarkdown":       cleanedMD,
			"markdown":             cleanedMD,
			"classification":       caseCtx.Classification,
			"lockedClassification": caseCtx.Classification,
			"ticketNumber":         run.TicketNumber,
			"sourceIps":            batch.SourceIPs,
			"ipIndicators":         rankedIndicators,
			"isDryRun":             runDry,
			"gpuHostId":            primaryGPU.ID,
			"deadlineAt":           deadlineAt.Format(time.RFC3339),
		})
		_, _ = w.pool.Exec(ctx, `
			INSERT INTO approvals (id, workspace, status, job_id, iris_case_id, case_name, tenant, severity, created_by_user_id, created_by_name, deadline_at, data)
			VALUES ($1, $2, 'pending', $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
			ON CONFLICT (id) DO NOTHING`,
			approvalID, run.Workspace, run.ID, irisCaseID, caseCtx.CaseName,
			run.Tenant, caseCtx.Severity, nonEmptyStr(run.CreatedByID, "usr_admin"),
			nonEmptyStr(run.CreatedByName, "Analis"), deadlineAt, string(apData),
		)
		if w.sseHub != nil {
			w.sseHub.Publish("approval.created", map[string]any{
				"approvalId": approvalID,
				"runId":      run.ID,
				"irisCaseId": irisCaseID,
				"caseName":   caseCtx.CaseName,
				"tenant":     run.Tenant,
				"severity":   caseCtx.Severity,
				"workspace":  run.Workspace,
				"deadlineAt": deadlineAt.Format(time.RFC3339),
			})
		}
	}

	_, _ = w.pool.Exec(ctx, `
		UPDATE pipeline_runs
		SET status = $1, current_step = $2, iris_case_id = COALESCE(NULLIF($3,''), iris_case_id),
		    report_markdown = $4, classification = $5, severity = $6, case_name = $7,
		    parsed_context_json = $8::jsonb, locked_by = NULL, lease_expires_at = NULL,
		    finished_at = NOW(), updated_at = NOW()
		WHERE id = $9 AND status NOT IN ('cancelled', 'deleted')`,
		finalRunStatus, finalStep, irisCaseID, cleanedMD, caseCtx.Classification,
		caseCtx.Severity, caseCtx.CaseName, string(ctxBytes), run.ID,
	)

	if w.console != nil {
		w.console.Log("info", "pipeline", fmt.Sprintf("Pipeline %s selesai (%s)", run.ID, finalRunStatus), map[string]any{
			"runId":  run.ID,
			"ticket": run.TicketNumber,
			"tenant": run.Tenant,
			"actor":  run.CreatedByName,
			"gpu":    primaryGPU.ID,
		})
	}

	if !wantApproval && w.delivery != nil {
		if dErr := w.delivery.DeliverRun(ctx, run.ID); dErr != nil {
			log.Printf("[WARN] auto-delivery for run %s (%s): %v", run.ID, run.Workspace, dErr)
		}
	}

	if w.sseHub != nil {
		w.sseHub.Publish("queue.updated", map[string]any{"runId": run.ID, "status": finalRunStatus, "irisCaseId": irisCaseID})
	}
}

func (w *Worker) handleAbortedRun(run claimedRun) {
	bg := context.Background()
	_, _ = w.pool.Exec(bg, `
		UPDATE pipeline_runs
		SET status = CASE WHEN status IN ('deleted','cancelled') THEN status ELSE 'cancelled' END,
		    current_step = 'cancelled', locked_by = NULL, lease_expires_at = NULL, finished_at = NOW(), updated_at = NOW()
		WHERE id = $1`, run.ID)
	if w.sseHub != nil {
		w.sseHub.Publish("queue.updated", map[string]any{"runId": run.ID, "status": "cancelled"})
	}
}

func (w *Worker) updateCurrentStep(ctx context.Context, runID, step string) {
	_, _ = w.pool.Exec(ctx, `UPDATE pipeline_runs SET current_step = $1, lease_expires_at = NOW() + INTERVAL '5 minutes', updated_at = NOW() WHERE id = $2`, step, runID)
	if w.sseHub != nil {
		w.sseHub.Publish("run.step", map[string]any{"runId": runID, "step": step})
	}
}

func (w *Worker) failRun(ctx context.Context, run claimedRun, msg string) {
	if ctx.Err() != nil {
		w.handleAbortedRun(run)
		return
	}
	bg := context.Background()
	_, _ = w.pool.Exec(bg, `
		UPDATE pipeline_runs
		SET status = 'failed', error_summary = $1, locked_by = NULL, lease_expires_at = NULL, finished_at = NOW(), updated_at = NOW()
		WHERE id = $2 AND status NOT IN ('cancelled', 'deleted')`, msg, run.ID)
	if w.console != nil {
		w.console.Log("error", "pipeline", fmt.Sprintf("Pipeline %s gagal", run.ID), map[string]any{
			"runId":  run.ID,
			"ticket": run.TicketNumber,
			"tenant": run.Tenant,
			"actor":  run.CreatedByName,
			"cause":  msg,
		})
	}
	w.haltOnRunFailure(bg, run, msg)
	if w.sseHub != nil {
		w.sseHub.Publish("queue.updated", map[string]any{"runId": run.ID, "status": "failed", "error": msg})
	}
}

func (w *Worker) loadFailsafeLocked(ctx context.Context) {
	if w.failsafeLoaded {
		return
	}
	w.failsafeState = QueueFailsafeState{HaltOnFailure: true}
	if w.pool != nil {
		var raw []byte
		if err := w.pool.QueryRow(ctx, `SELECT value_json FROM pipeline_configs WHERE key = 'queue_failsafe'`).Scan(&raw); err == nil && len(raw) > 0 {
			var saved QueueFailsafeState
			if json.Unmarshal(raw, &saved) == nil {
				w.failsafeState = saved
			}
		}
	}
	w.failsafeLoaded = true
}

func (w *Worker) persistFailsafeLocked(ctx context.Context, actor string) error {
	if w.pool == nil {
		return nil
	}
	b, err := json.Marshal(w.failsafeState)
	if err != nil {
		return err
	}
	_, err = w.pool.Exec(ctx, `
		INSERT INTO pipeline_configs (key, value_json, updated_by, updated_at)
		VALUES ('queue_failsafe', $1::jsonb, NULLIF($2,''), NOW())
		ON CONFLICT (key) DO UPDATE SET
			value_json = EXCLUDED.value_json,
			updated_by = EXCLUDED.updated_by,
			updated_at = NOW()`, string(b), strings.TrimSpace(actor))
	return err
}

// GetFailsafeState returns the current queue failsafe configuration and halt state.
func (w *Worker) GetFailsafeState(ctx context.Context) QueueFailsafeState {
	if w == nil {
		return QueueFailsafeState{HaltOnFailure: true}
	}
	w.failsafeMu.Lock()
	defer w.failsafeMu.Unlock()
	w.loadFailsafeLocked(ctx)
	return w.failsafeState
}

func (w *Worker) haltOnRunFailure(ctx context.Context, run claimedRun, msg string) {
	if w == nil {
		return
	}
	w.failsafeMu.Lock()
	w.loadFailsafeLocked(ctx)
	if !w.failsafeState.HaltOnFailure {
		w.failsafeMu.Unlock()
		return
	}
	w.failsafeState.Halted = true
	w.failsafeState.HaltedAt = time.Now().UTC().Format(time.RFC3339)
	w.failsafeState.HaltedByRunID = run.ID
	w.failsafeState.HaltedTicket = run.TicketNumber
	w.failsafeState.HaltedTenant = run.Tenant
	w.failsafeState.HaltedReason = msg
	w.failsafeState.PausedBy = "failsafe"
	state := w.failsafeState
	_ = w.persistFailsafeLocked(ctx, "failsafe")
	w.failsafeMu.Unlock()

	if w.console != nil {
		w.console.Log("warn", "queue", "Failsafe menghentikan antrean otomatis karena job gagal", map[string]any{
			"runId":  run.ID,
			"ticket": run.TicketNumber,
			"tenant": run.Tenant,
			"reason": msg,
		})
	}
	if w.sseHub != nil {
		w.sseHub.Publish("queue.halted", state)
	}
}

// ResumeQueue clears any failsafe or manual pause state and kicks the worker dispatcher.
func (w *Worker) ResumeQueue(ctx context.Context, actor string) (QueueFailsafeState, error) {
	if w == nil {
		return QueueFailsafeState{HaltOnFailure: true}, nil
	}
	w.failsafeMu.Lock()
	w.loadFailsafeLocked(ctx)
	w.failsafeState.Halted = false
	w.failsafeState.HaltedAt = ""
	w.failsafeState.HaltedByRunID = ""
	w.failsafeState.HaltedTicket = ""
	w.failsafeState.HaltedTenant = ""
	w.failsafeState.HaltedReason = ""
	w.failsafeState.PausedBy = ""
	err := w.persistFailsafeLocked(ctx, actor)
	state := w.failsafeState
	w.failsafeMu.Unlock()
	if err == nil {
		w.Kick()
		if w.console != nil {
			w.console.Log("info", "queue", "Antrean dilanjutkan oleh operator", map[string]any{"actor": actor})
		}
		if w.sseHub != nil {
			w.sseHub.Publish("queue.updated", map[string]any{"resumed": true, "actor": actor})
		}
	}
	return state, err
}

// PauseQueue manually pauses claiming of subsequent queued jobs until resumed.
func (w *Worker) PauseQueue(ctx context.Context, actor, reason string) (QueueFailsafeState, error) {
	if w == nil {
		return QueueFailsafeState{HaltOnFailure: true}, nil
	}
	r := strings.TrimSpace(reason)
	if r == "" {
		r = "Antrean dijeda manual oleh operator"
	}
	w.failsafeMu.Lock()
	w.loadFailsafeLocked(ctx)
	w.failsafeState.Halted = true
	w.failsafeState.HaltedAt = time.Now().UTC().Format(time.RFC3339)
	w.failsafeState.HaltedByRunID = ""
	w.failsafeState.HaltedTicket = ""
	w.failsafeState.HaltedTenant = ""
	w.failsafeState.HaltedReason = r
	w.failsafeState.PausedBy = actor
	err := w.persistFailsafeLocked(ctx, actor)
	state := w.failsafeState
	w.failsafeMu.Unlock()
	if err == nil && w.sseHub != nil {
		w.sseHub.Publish("queue.halted", state)
	}
	return state, err
}

// SetHaltOnFailure toggles automatic queue halting when a job fails.
func (w *Worker) SetHaltOnFailure(ctx context.Context, enabled bool, actor string) (QueueFailsafeState, error) {
	if w == nil {
		return QueueFailsafeState{HaltOnFailure: enabled}, nil
	}
	w.failsafeMu.Lock()
	w.loadFailsafeLocked(ctx)
	w.failsafeState.HaltOnFailure = enabled
	err := w.persistFailsafeLocked(ctx, actor)
	state := w.failsafeState
	w.failsafeMu.Unlock()
	if err == nil && w.sseHub != nil {
		w.sseHub.Publish("queue.updated", map[string]any{"haltOnFailure": enabled})
	}
	return state, err
}

func (w *Worker) recordStep(ctx context.Context, runID, stepKey, status string, durMS int64, gpuUsed, modelUsed string, tokPerSec float64, inputMap map[string]any, promptSent, rawOut, errMsg string) {
	var inputJSON any
	if inputMap != nil {
		b, _ := json.Marshal(crypto.RedactMap(inputMap))
		inputJSON = string(b)
	}
	_, _ = w.pool.Exec(ctx, `
		INSERT INTO pipeline_step_logs (
			run_id, step_key, attempt, status, duration_ms, gpu_used, model_used,
			tokens_per_sec, input_redacted_json, prompt_sent, raw_output, error_message
		)
		VALUES (
			$1, $2,
			COALESCE((SELECT MAX(attempt) FROM pipeline_step_logs WHERE run_id = $1 AND step_key = $2), 0) + 1,
			$3, $4, NULLIF($5,''), NULLIF($6,''), $7, $8::jsonb, NULLIF($9,''), NULLIF($10,''), NULLIF($11,'')
		)`,
		runID, stepKey, status, durMS, gpuUsed, modelUsed, tokPerSec,
		inputJSON, crypto.RedactString(promptSent), crypto.RedactString(rawOut), crypto.RedactString(errMsg),
	)
}

func (w *Worker) loadLatestStepOutput(ctx context.Context, runID, stepKey string) string {
	if w == nil || w.pool == nil {
		return ""
	}
	var out string
	_ = w.pool.QueryRow(ctx, `
		SELECT COALESCE(raw_output,'')
		FROM pipeline_step_logs
		WHERE run_id = $1 AND step_key = $2 AND status IN ('ok', 'sandbox_simulated')
		ORDER BY id DESC
		LIMIT 1`, runID, stepKey).Scan(&out)
	return strings.TrimSpace(out)
}

func (w *Worker) loadGPUHosts(ctx context.Context, gpuID string) (ai.GPUHost, *ai.GPUHost) {
	primary := ai.GPUHost{ID: "a30", Name: "GPU A30", BaseURL: w.cfg.A30OllamaURL, ConcurrencyLimit: 1}
	if strings.EqualFold(gpuID, "gtx") {
		primary = ai.GPUHost{ID: "gtx", Name: "GPU GTX", BaseURL: w.cfg.GTXOllamaURL, ConcurrencyLimit: 1}
	}
	rows, err := w.pool.Query(ctx, `SELECT id, name, base_url, concurrency_limit, auto_failover, COALESCE(fallback_gpu_id,'') FROM gpu_hosts WHERE is_active = TRUE`)
	if err != nil {
		return primary, nil
	}
	defer rows.Close()
	byID := map[string]ai.GPUHost{}
	for rows.Next() {
		var g ai.GPUHost
		if rows.Scan(&g.ID, &g.Name, &g.BaseURL, &g.ConcurrencyLimit, &g.AutoFailover, &g.FallbackGPUID) == nil {
			byID[g.ID] = g
		}
	}
	if found, ok := byID[strings.ToLower(strings.TrimSpace(gpuID))]; ok {
		primary = found
	}
	if primary.FallbackGPUID != "" {
		if fb, ok := byID[primary.FallbackGPUID]; ok {
			return primary, &fb
		}
	}
	return primary, nil
}

func (w *Worker) loadPromptTemplates(ctx context.Context) map[string]string {
	out := db.DefaultPromptTemplateMap()
	if w == nil || w.pool == nil {
		return out
	}
	rows, err := w.pool.Query(ctx, `SELECT key, content FROM prompt_templates`)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var k, c string
		if rows.Scan(&k, &c) == nil && strings.TrimSpace(c) != "" {
			out[k] = c
		}
	}
	return out
}

func (w *Worker) resolveWorkspaceMeta(ctx context.Context, workspace, tenant string) (string, string) {
	headerKey := "header_asoc"
	if strings.EqualFold(workspace, "soc") {
		headerKey = "header_soc"
	}
	orgName := nonEmptyStr(tenant, strings.ToUpper(nonEmptyStr(workspace, "ASOC")))
	if w == nil || w.pool == nil {
		return orgName, headerKey
	}
	ws := db.NormalizeWorkspace(workspace)
	var dbHeaderKey string
	var tenRaw []byte
	if err := w.pool.QueryRow(ctx, `SELECT COALESCE(header_template_key,''), tenants_json FROM workspace_profiles WHERE workspace = $1`, ws).Scan(&dbHeaderKey, &tenRaw); err == nil {
		if strings.TrimSpace(dbHeaderKey) != "" {
			headerKey = strings.TrimSpace(dbHeaderKey)
		}
		var tenants []struct {
			Key   string `json:"key"`
			Label string `json:"label"`
		}
		if len(tenRaw) > 0 && json.Unmarshal(tenRaw, &tenants) == nil {
			for _, t := range tenants {
				if strings.EqualFold(strings.TrimSpace(t.Key), strings.TrimSpace(tenant)) || strings.EqualFold(strings.TrimSpace(t.Label), strings.TrimSpace(tenant)) {
					if strings.TrimSpace(t.Label) != "" {
						orgName = strings.TrimSpace(t.Label)
					}
					break
				}
			}
		}
	}
	return orgName, headerKey
}

func (w *Worker) loadStageEnabledMap(ctx context.Context) map[string]bool {
	out := map[string]bool{}
	var raw []byte
	if err := w.pool.QueryRow(ctx, `SELECT value_json FROM pipeline_configs WHERE key = 'stages'`).Scan(&raw); err != nil {
		return out
	}
	var items []struct {
		Key     string `json:"key"`
		Enabled bool   `json:"enabled"`
	}
	if json.Unmarshal(raw, &items) == nil {
		for _, it := range items {
			if strings.TrimSpace(it.Key) != "" {
				out[it.Key] = it.Enabled
			}
		}
	}
	return out
}

func isStageEnabled(m map[string]bool, key string) bool {
	if len(m) == 0 {
		return true
	}
	v, ok := m[key]
	if !ok {
		return true
	}
	return v
}

func (w *Worker) loadDefaultStagesForGPU(ctx context.Context, gpuID string) map[string]any {
	var raw []byte
	err := w.pool.QueryRow(ctx, `
		SELECT stages_json FROM ai_presets
		WHERE LOWER(gpu_host_id) = LOWER($1)
		ORDER BY is_default DESC, updated_at DESC
		LIMIT 1`, strings.TrimSpace(gpuID)).Scan(&raw)
	if err != nil || len(raw) == 0 {
		return nil
	}
	var out map[string]any
	_ = json.Unmarshal(raw, &out)
	return out
}

func mergeStageMaps(base, override map[string]any) map[string]any {
	out := map[string]any{}
	for _, k := range []string{"stage1", "stage2", "stage3"} {
		st := map[string]any{}
		if base != nil {
			if bm, ok := base[k].(map[string]any); ok {
				for fk, fv := range bm {
					st[fk] = fv
				}
			}
		}
		if override != nil {
			if om, ok := override[k].(map[string]any); ok {
				for fk, fv := range om {
					st[fk] = fv
				}
			}
		}
		if len(st) > 0 {
			out[k] = st
		}
	}
	if override != nil {
		if fl, ok := override["forceLiveAi"]; ok {
			out["forceLiveAi"] = fl
		}
	}
	return out
}

func resolveStageConfigs(override map[string]any) (ai.StageConfig, ai.StageConfig, ai.StageConfig) {
	st1 := ai.StageConfig{Enabled: true, Model: "hf.co/mradermacher/RedSage-Qwen3-8B-DPO-GGUF:Q4_K_M", Temperature: 0.15, NumCtx: 8192, NumPredict: 2048, JSONMode: true, StripThinkTags: true}
	st2 := ai.StageConfig{Enabled: true, Model: "hf.co/fdtn-ai/Foundation-Sec-8B-Reasoning-Q4_K_M-GGUF:latest", Temperature: 0.3, NumCtx: 16384, NumPredict: 8192, JSONMode: true, StripThinkTags: true}
	st3 := ai.StageConfig{Enabled: true, Model: "qwen3.5:9b", Temperature: 0.2, NumCtx: 16384, NumPredict: 8192, JSONMode: true, StripThinkTags: true}
	if override == nil {
		return st1, st2, st3
	}
	applyStageOverride(&st1, override["stage1"])
	applyStageOverride(&st2, override["stage2"])
	applyStageOverride(&st3, override["stage3"])
	return st1, st2, st3
}

func applyStageOverride(dst *ai.StageConfig, raw any) {
	m, ok := raw.(map[string]any)
	if !ok {
		return
	}
	if v, ok := m["enabled"].(bool); ok {
		dst.Enabled = v
	}
	if v, ok := m["model"].(string); ok && strings.TrimSpace(v) != "" {
		dst.Model = strings.TrimSpace(v)
	}
	if v, ok := m["temperature"].(float64); ok {
		dst.Temperature = v
	}
	if v, ok := m["numCtx"].(float64); ok && v > 0 {
		dst.NumCtx = int(v)
	}
	if v, ok := m["numPredict"].(float64); ok && v > 0 {
		dst.NumPredict = int(v)
	}
	if v, ok := m["jsonMode"].(bool); ok {
		dst.JSONMode = v
	}
	if v, ok := m["stripThinkTags"].(bool); ok {
		dst.StripThinkTags = v
	}
	if v, ok := m["think"].(bool); ok {
		dst.Think = &v
	}
	if v, ok := m["topP"].(float64); ok && v > 0 {
		dst.TopP = v
	}
	if v, ok := m["topK"].(float64); ok && v > 0 {
		dst.TopK = int(v)
	}
	if v, ok := m["minP"].(float64); ok && v > 0 {
		dst.MinP = v
	}
	if v, ok := m["repeatPenalty"].(float64); ok && v > 0 {
		dst.RepeatPenalty = v
	}
	if v, ok := m["keepAlive"].(string); ok && strings.TrimSpace(v) != "" {
		dst.KeepAlive = strings.TrimSpace(v)
	}
}

func (w *Worker) computeApprovalDeadline(ctx context.Context) time.Time {
	hhmm := "18:00"
	var raw []byte
	if err := w.pool.QueryRow(ctx, `SELECT value_json FROM pipeline_configs WHERE key = 'runtime'`).Scan(&raw); err == nil {
		var rt map[string]any
		if json.Unmarshal(raw, &rt) == nil {
			if s, ok := rt["approvalDeadlineWib"].(string); ok && strings.TrimSpace(s) != "" {
				hhmm = strings.TrimSpace(s)
			}
		}
	}
	hour, min := 18, 0
	parts := strings.Split(hhmm, ":")
	if len(parts) == 2 {
		if h, err := strconv.Atoi(parts[0]); err == nil && h >= 0 && h <= 23 {
			hour = h
		}
		if m, err := strconv.Atoi(parts[1]); err == nil && m >= 0 && m <= 59 {
			min = m
		}
	}
	wib := stats.WIBLocation()
	local := time.Now().In(wib)
	target := time.Date(local.Year(), local.Month(), local.Day(), hour, min, 0, 0, wib)
	if !local.Before(target) {
		target = target.AddDate(0, 0, 1)
	}
	return target
}

// RetryStageConfigOverride overrides one AI stage's runtime parameters (and optional GPU host) on retry.
type RetryStageConfigOverride struct {
	Model       string   `json:"model,omitempty"`
	NumCtx      int      `json:"numCtx,omitempty"`
	NumPredict  int      `json:"numPredict,omitempty"`
	Temperature *float64 `json:"temperature,omitempty"`
	GPUHostID   string   `json:"gpuHostId,omitempty"`
}

// RetryStepOptions configures a targeted step retry, including optional input/prompt/model overrides.
type RetryStepOptions struct {
	StepKey             string                    `json:"stepKey"`
	ActorName           string                    `json:"-"`
	ResumeQueue         *bool                     `json:"resumeQueue,omitempty"`
	OverrideRawAlert    string                    `json:"overrideRawAlert,omitempty"`
	OverridePrompt      string                    `json:"overridePrompt,omitempty"`
	OverrideStageConfig *RetryStageConfigOverride `json:"overrideStageConfig,omitempty"`
}

// RetryStepResult describes how a failed run was resumed.
type RetryStepResult struct {
	RunID           string `json:"runId"`
	RetriedStep     string `json:"retriedStep"`
	Status          string `json:"status"`
	ResumedDirectly bool   `json:"resumedDirectly"`
	QueueResumed    bool   `json:"queueResumed"`
}

func stageSnapshotKeyForStep(stepKey string) string {
	switch strings.TrimSpace(stepKey) {
	case "ai_stage_1":
		return "stage1"
	case "ai_stage_2":
		return "stage2"
	case "ai_stage_3":
		return "stage3"
	default:
		return ""
	}
}

// RetryFromFailedStep resumes a failed pipeline run cleanly without duplicating DFIR-IRIS cases.
func (w *Worker) RetryFromFailedStep(ctx context.Context, runID string, opts RetryStepOptions) (RetryStepResult, error) {
	if w == nil || w.pool == nil {
		return RetryStepResult{}, errors.New("worker not initialized")
	}

	var ws, mode, tenant, ticket, irisID, status, md, cls, sev, caseName, curStep, gpuHostID, createdByID, createdByName string
	var runDry bool
	var repRaw, ctxRaw, snapRaw []byte
	err := w.pool.QueryRow(ctx, `
		SELECT workspace, mode, COALESCE(tenant,''), COALESCE(ticket_number,''), COALESCE(iris_case_id,''),
		       status, COALESCE(report_markdown,''), COALESCE(classification,''), COALESCE(severity,''),
		       COALESCE(case_name,''), COALESCE(current_step,''), COALESCE(gpu_host_id,'a30'), is_dry_run,
		       COALESCE(created_by_user_id,''), COALESCE(created_by_name,''),
		       repeat_options_json, parsed_context_json, stage_models_snapshot
		FROM pipeline_runs WHERE id = $1`, runID).Scan(
		&ws, &mode, &tenant, &ticket, &irisID, &status, &md, &cls, &sev, &caseName, &curStep, &gpuHostID,
		&runDry, &createdByID, &createdByName, &repRaw, &ctxRaw, &snapRaw,
	)
	if err != nil {
		return RetryStepResult{}, err
	}
	effectiveDry := runDry || w.isSandbox()

	targetStep := strings.TrimSpace(opts.StepKey)
	if targetStep == "" {
		var failedStep string
		_ = w.pool.QueryRow(ctx, `
			SELECT step_key FROM pipeline_step_logs
			WHERE run_id = $1 AND status = 'failed'
			ORDER BY id DESC LIMIT 1`, runID).Scan(&failedStep)
		targetStep = nonEmptyStr(failedStep, curStep)
	}
	shouldResume := opts.ResumeQueue == nil || *opts.ResumeQueue

	if targetStep == "iris_update_summary" && strings.TrimSpace(md) != "" && strings.TrimSpace(irisID) != "" && w.iris != nil {
		start := time.Now()
		retryIrisCtx := iris.WithWorkspace(iris.WithDryRun(ctx, effectiveDry), ws)
		if uErr := w.iris.UpdateCaseSummary(retryIrisCtx, irisID, md); uErr != nil {
			w.recordStep(ctx, runID, "iris_update_summary", "failed", time.Since(start).Milliseconds(), "", "", 0, nil, "", "", uErr.Error())
			w.failRun(ctx, claimedRun{ID: runID, TicketNumber: ticket, Tenant: tenant, CreatedByName: createdByName}, "Retry DFIR-IRIS summary gagal: "+uErr.Error())
			return RetryStepResult{}, uErr
		}
		w.recordStep(ctx, runID, "iris_update_summary", "ok", time.Since(start).Milliseconds(), "", "", 0, nil, "", "updated_on_retry", "")

		var repMap map[string]any
		if len(repRaw) > 0 {
			_ = json.Unmarshal(repRaw, &repMap)
		}
		repeatOpts := ResolveRepeatOptions(ws, mode, repMap)
		finalStatus := "completed"
		approvalStatus := "not_required"
		if repeatOpts.RequireApproval {
			finalStatus = "waiting_approval"
			approvalStatus = "pending"
		}

		var ctxMap map[string]any
		if len(ctxRaw) > 0 {
			_ = json.Unmarshal(ctxRaw, &ctxMap)
		}
		_, _ = db.UpsertHistory(ctx, w.pool, db.HistoryEntry{
			ID:              runID,
			Workspace:       ws,
			Mode:            mode,
			Tenant:          tenant,
			TicketNumber:    ticket,
			IRISCaseID:      irisID,
			CaseName:        caseName,
			Severity:        sev,
			Status:          finalStatus,
			CreatedByUserID: createdByID,
			CreatedByName:   createdByName,
			ApprovalStatus:  approvalStatus,
			Data: map[string]any{
				"reportMarkdown":       md,
				"reportClassification": cls,
				"lockedClassification": cls,
				"caseContext":          ctxMap,
			},
		})
		if repeatOpts.RequireApproval {
			approvalID := "apr_" + strings.TrimPrefix(runID, "run_")
			dl := w.computeApprovalDeadline(ctx)
			apData, _ := json.Marshal(map[string]any{
				"reportMarkdown":       md,
				"classification":       cls,
				"lockedClassification": cls,
				"ticketNumber":         ticket,
				"deadlineAt":           dl.Format(time.RFC3339),
			})
			_, _ = w.pool.Exec(ctx, `
				INSERT INTO approvals (id, workspace, status, job_id, iris_case_id, case_name, tenant, severity, created_by_user_id, created_by_name, deadline_at, data)
				VALUES ($1, $2, 'pending', $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
				ON CONFLICT (id) DO NOTHING`,
				approvalID, ws, runID, irisID, caseName, tenant, sev,
				nonEmptyStr(createdByID, "usr_admin"), nonEmptyStr(createdByName, "Analis"), dl, string(apData),
			)
		}

		_, _ = w.pool.Exec(ctx, `
			UPDATE pipeline_runs
			SET status = $1, current_step = $1, error_summary = NULL, locked_by = NULL, lease_expires_at = NULL, finished_at = NOW(), updated_at = NOW()
			WHERE id = $2`, finalStatus, runID)

		if !repeatOpts.RequireApproval && w.delivery != nil {
			_ = w.delivery.DeliverRun(ctx, runID)
		}
		queueResumed := false
		if shouldResume && w.GetFailsafeState(ctx).Halted {
			if _, rErr := w.ResumeQueue(ctx, nonEmptyStr(opts.ActorName, "operator")); rErr == nil {
				queueResumed = true
			}
		}
		if w.sseHub != nil {
			w.sseHub.Publish("queue.updated", map[string]any{"runId": runID, "status": finalStatus, "irisCaseId": irisID})
		}
		return RetryStepResult{RunID: runID, RetriedStep: targetStep, Status: finalStatus, ResumedDirectly: true, QueueResumed: queueResumed}, nil
	}

	snap := map[string]any{}
	if len(snapRaw) > 0 {
		_ = json.Unmarshal(snapRaw, &snap)
	}
	if snap == nil {
		snap = map[string]any{}
	}

	effectiveResumeStep := targetStep
	trimmedRawAlert := strings.TrimSpace(opts.OverrideRawAlert)
	hasRawAlertOverride := trimmedRawAlert != ""
	if hasRawAlertOverride {
		fp := db.ComputeAlertFingerprint(trimmedRawAlert)
		if _, uErr := w.pool.Exec(ctx, `
			UPDATE pipeline_runs
			SET raw_alert = $1, alert_fingerprint = $2, updated_at = NOW()
			WHERE id = $3`, trimmedRawAlert, fp, runID); uErr != nil {
			return RetryStepResult{}, uErr
		}
		effectiveResumeStep = "parse_alert"
	}

	hasStageOverride := false
	nextGPU := gpuHostID
	if opts.OverrideStageConfig != nil {
		if g := strings.ToLower(strings.TrimSpace(opts.OverrideStageConfig.GPUHostID)); g != "" {
			nextGPU = g
			hasStageOverride = true
		}
		if stageKey := stageSnapshotKeyForStep(effectiveResumeStep); stageKey != "" {
			stMap := map[string]any{}
			if existing, ok := snap[stageKey].(map[string]any); ok {
				for k, v := range existing {
					stMap[k] = v
				}
			}
			if m := strings.TrimSpace(opts.OverrideStageConfig.Model); m != "" {
				stMap["model"] = m
				hasStageOverride = true
			}
			if opts.OverrideStageConfig.NumCtx > 0 {
				stMap["numCtx"] = opts.OverrideStageConfig.NumCtx
				hasStageOverride = true
			}
			if opts.OverrideStageConfig.NumPredict > 0 {
				stMap["numPredict"] = opts.OverrideStageConfig.NumPredict
				hasStageOverride = true
			}
			if opts.OverrideStageConfig.Temperature != nil {
				stMap["temperature"] = *opts.OverrideStageConfig.Temperature
				hasStageOverride = true
			}
			snap[stageKey] = stMap
		}
	}

	trimmedPrompt := strings.TrimSpace(opts.OverridePrompt)
	hasPromptOverride := trimmedPrompt != "" && stageSnapshotKeyForStep(effectiveResumeStep) != ""
	retryMeta := map[string]any{"resumeFromStep": effectiveResumeStep}
	if hasPromptOverride {
		retryMeta["overridePrompt"] = trimmedPrompt
	}
	snap["_retry"] = retryMeta

	snapBytes, err := json.Marshal(snap)
	if err != nil {
		return RetryStepResult{}, err
	}

	if _, err := w.pool.Exec(ctx, `
		UPDATE pipeline_runs
		SET gpu_host_id = $1,
		    stage_models_snapshot = $2::jsonb,
		    status = 'queued',
		    current_step = 'retry_queued',
		    error_summary = NULL,
		    locked_by = NULL,
		    lease_expires_at = NULL,
		    finished_at = NULL,
		    queue_dismissed_at = NULL,
		    updated_at = NOW()
		WHERE id = $3`, nonEmptyStr(nextGPU, "a30"), string(snapBytes), runID); err != nil {
		return RetryStepResult{}, err
	}
	w.recordStep(ctx, runID, "retry_scheduled", "ok", 0, nonEmptyStr(nextGPU, "a30"), "", 0, map[string]any{
		"targetStep":          effectiveResumeStep,
		"previousStatus":      status,
		"hasPromptOverride":   hasPromptOverride,
		"hasRawAlertOverride": hasRawAlertOverride,
		"hasStageOverride":    hasStageOverride,
	}, "", "requeued", "")

	queueResumed := false
	if shouldResume && w.GetFailsafeState(ctx).Halted {
		if _, rErr := w.ResumeQueue(ctx, nonEmptyStr(opts.ActorName, "operator")); rErr == nil {
			queueResumed = true
		}
	}
	if !queueResumed {
		w.Kick()
	}
	if w.sseHub != nil {
		w.sseHub.Publish("queue.updated", map[string]any{"runId": runID, "status": "queued"})
	}
	return RetryStepResult{RunID: runID, RetriedStep: effectiveResumeStep, Status: "queued", ResumedDirectly: false, QueueResumed: queueResumed}, nil
}

func (w *Worker) resolveTenantCustomerID(ctx context.Context, workspace, tenant string, fallback int) int {
	if w == nil || w.pool == nil || strings.TrimSpace(tenant) == "" {
		return fallback
	}
	ws := db.NormalizeWorkspace(workspace)
	var raw []byte
	if err := w.pool.QueryRow(ctx, `SELECT tenants_json FROM workspace_profiles WHERE workspace = $1`, ws).Scan(&raw); err != nil || len(raw) == 0 {
		return fallback
	}
	var tenants []struct {
		Key            string `json:"key"`
		Label          string `json:"label"`
		IrisCustomerID int    `json:"irisCustomerId"`
	}
	if json.Unmarshal(raw, &tenants) != nil {
		return fallback
	}
	want := strings.TrimSpace(tenant)
	for _, t := range tenants {
		if (strings.EqualFold(strings.TrimSpace(t.Key), want) || strings.EqualFold(strings.TrimSpace(t.Label), want)) && t.IrisCustomerID > 0 {
			return t.IrisCustomerID
		}
	}
	return fallback
}

func truncateStr(s string, max int) string {
	if len(s) <= max {
		return s
	}
	return s[:max] + "..."
}

func formatCVESummary(m map[string]enrich.CVEIntel) string {
	if len(m) == 0 {
		return "Tidak ada CVE terkait"
	}
	parts := make([]string, 0, len(m))
	for id, info := range m {
		parts = append(parts, id+" ("+nonEmptyStr(info.Severity, "N/A")+"): "+truncateStr(info.Description, 140))
	}
	return strings.Join(parts, "; ")
}
