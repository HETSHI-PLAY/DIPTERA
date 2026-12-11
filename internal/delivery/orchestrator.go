package delivery

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"sort"
	"strings"
	"time"

	"github.com/HETSHI-PLAY/diptera/internal/config"
	"github.com/HETSHI-PLAY/diptera/internal/console"
	"github.com/HETSHI-PLAY/diptera/internal/crypto"
	"github.com/HETSHI-PLAY/diptera/internal/iris"
	"github.com/HETSHI-PLAY/diptera/internal/secrets"
	"github.com/HETSHI-PLAY/diptera/internal/sse"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// ErrAlreadySent prevents duplicate client notifications via idempotent channel guards.
var ErrAlreadySent = errors.New("channel sudah terkirim (proteksi anti-double-send aktif)")

// ChannelState mirrors a persistent row in delivery_channel_states.
type ChannelState struct {
	ID             int64     `json:"id"`
	RunID          string    `json:"runId"`
	Channel        string    `json:"channel"`
	Status         string    `json:"status"`
	IdempotencyKey string    `json:"idempotencyKey"`
	AttemptCount   int       `json:"attemptCount"`
	ExternalRef    string    `json:"externalRef,omitempty"`
	LastError      string    `json:"lastError,omitempty"`
	UpdatedAt      time.Time `json:"updatedAt"`
}

// ChannelResult describes the outcome of a single delivery channel execution.
type ChannelResult struct {
	Channel        string `json:"channel"`
	Status         string `json:"status"` // sent | sandbox_simulated | skipped | failed
	IdempotencyKey string `json:"idempotencyKey"`
	ExternalRef    string `json:"externalRef,omitempty"`
	Error          string `json:"error,omitempty"`
	DurationMS     int64  `json:"durationMs"`
}

type runSnapshot struct {
	ID             string
	Workspace      string
	Mode           string
	Tenant         string
	TicketNumber   string
	IRISCaseID     string
	CaseName       string
	Classification string
	Severity       string
	ReportMarkdown string
	RawAlert       string
	IsDryRun       bool
	CreatedAt      time.Time
	RepeatOptions  map[string]any
	ParsedCtx      map[string]any
}

type tenantMeta struct {
	Key            string   `json:"key"`
	Label          string   `json:"label"`
	IrisCustomerID int      `json:"irisCustomerId"`
	GdocFolderID   string   `json:"gdocFolderId"`
	RawFolderID    string   `json:"rawFolderId"`
	Emails         []string `json:"emails,omitempty"`
}

type channelOrderCfg struct {
	Key     string `json:"key"`
	Enabled bool   `json:"enabled"`
	Order   int    `json:"order"`
}

type wsProfile struct {
	DeliveryDefaults map[string]bool
	Tenants          []tenantMeta
	SpreadsheetID    string
	SheetName        string
}

// Orchestrator executes independent, idempotent post-approval and SOC delivery channels.
type Orchestrator struct {
	pool      *pgxpool.Pool
	cfg       config.Config
	sandboxFn func() bool
	iris      *iris.Client
	gotenberg *GotenbergClient
	oauth     *GoogleOAuthManager
	drive     *GoogleDriveClient
	sheets    *GoogleSheetsClient
	telegram  *TelegramClient
	secrets   *secrets.Store
	sseHub    *sse.Hub
	console   *console.RingBuffer
}

// SetConsole wires the operational ring-buffer logger for Console troubleshooting visibility.
func (o *Orchestrator) SetConsole(c *console.RingBuffer) {
	if o != nil {
		o.console = c
	}
}

// SetSandboxResolver wires a dynamic global sandbox lookup.
func (o *Orchestrator) SetSandboxResolver(fn func() bool) {
	if o != nil {
		o.sandboxFn = fn
	}
}

func (o *Orchestrator) isSandbox() bool {
	if o != nil && o.sandboxFn != nil {
		return o.sandboxFn()
	}
	if o != nil {
		return o.cfg.SandboxMode
	}
	return true
}

// NewOrchestrator constructs a delivery Orchestrator wired to all connectors.
func NewOrchestrator(
	pool *pgxpool.Pool,
	cfg config.Config,
	irisClient *iris.Client,
	gotenberg *GotenbergClient,
	oauth *GoogleOAuthManager,
	drive *GoogleDriveClient,
	sheets *GoogleSheetsClient,
	telegram *TelegramClient,
	secretStore *secrets.Store,
	sseHub *sse.Hub,
) *Orchestrator {
	return &Orchestrator{
		pool:      pool,
		cfg:       cfg,
		iris:      irisClient,
		gotenberg: gotenberg,
		oauth:     oauth,
		drive:     drive,
		sheets:    sheets,
		telegram:  telegram,
		secrets:   secretStore,
		sseHub:    sseHub,
	}
}

// IdempotencyKey computes a deterministic 32-char SHA-256 key per run, channel, and IRIS case.
func IdempotencyKey(runID, channel, irisCaseID string) string {
	raw := strings.TrimSpace(runID) + "|" + strings.TrimSpace(channel) + "|" + strings.TrimSpace(irisCaseID)
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])[:32]
}

// DeliverRun implements pipeline.DeliveryTrigger and returns nil if delivery finished without error.
func (o *Orchestrator) DeliverRun(ctx context.Context, runID string) error {
	results, err := o.DeliverRunChannels(ctx, runID)
	if err != nil {
		return err
	}
	for _, r := range results {
		if r.Status == "failed" {
			return fmt.Errorf("delivery partial failed on %s: %s", r.Channel, r.Error)
		}
	}
	return nil
}

// DeliverRunChannels runs all configured, enabled delivery channels idempotently.
func (o *Orchestrator) DeliverRunChannels(ctx context.Context, runID string) ([]ChannelResult, error) {
	if o == nil || o.pool == nil {
		return nil, fmt.Errorf("delivery orchestrator not initialized")
	}

	snap, err := o.loadRunSnapshot(ctx, runID)
	if err != nil {
		return nil, err
	}
	wsp := o.loadWorkspaceProfile(ctx, snap.Workspace)
	channels := o.orderedChannels(ctx)
	existing := o.loadExistingStates(ctx, runID)

	sandbox := o.isSandbox() || snap.IsDryRun
	var cachedPDF []byte
	results := make([]ChannelResult, 0, len(channels))
	anyFailed := false

	for _, ch := range channels {
		if !ch.Enabled {
			res := o.saveChannelSkip(ctx, snap, ch.Key, "Dinonaktifkan di Pipeline Studio")
			results = append(results, res)
			continue
		}
		if prev, ok := existing[ch.Key]; ok && (prev.Status == "sent" || prev.Status == "sandbox_simulated" || prev.Status == "skipped") {
			results = append(results, ChannelResult{
				Channel:        ch.Key,
				Status:         prev.Status,
				IdempotencyKey: prev.IdempotencyKey,
				ExternalRef:    prev.ExternalRef,
			})
			continue
		}

		res := o.executeChannel(ctx, snap, wsp, ch.Key, sandbox, &cachedPDF)
		if res.Status == "failed" {
			anyFailed = true
			if o.console != nil {
				o.console.Log("error", "delivery", fmt.Sprintf("Delivery channel %s gagal untuk %s", ch.Key, snap.ID), map[string]any{
					"runId":   snap.ID,
					"channel": ch.Key,
					"ticket":  snap.TicketNumber,
					"tenant":  snap.Tenant,
					"cause":   res.Error,
				})
			}
		}
		results = append(results, res)
	}

	finalStatus := "completed"
	if anyFailed {
		finalStatus = "delivery_partial_failed"
	} else if o.console != nil {
		o.console.Log("info", "delivery", fmt.Sprintf("Delivery selesai untuk %s", snap.ID), map[string]any{
			"runId":  snap.ID,
			"ticket": snap.TicketNumber,
			"tenant": snap.Tenant,
		})
	}
	_, _ = o.pool.Exec(ctx, `UPDATE pipeline_runs SET status = $1, current_step = $2, updated_at = NOW() WHERE id = $3`, finalStatus, finalStatus, runID)
	_, _ = o.pool.Exec(ctx, `UPDATE history_entries SET status = $1, updated_at = NOW() WHERE id = $2`, finalStatus, runID)
	if o.sseHub != nil {
		o.sseHub.Publish("queue.updated", map[string]any{"runId": runID, "status": finalStatus})
	}
	return results, nil
}

// RetryChannel safely retries a failed or pending delivery channel without re-sending an already sent email.
func (o *Orchestrator) RetryChannel(ctx context.Context, runID, channel string) (ChannelResult, error) {
	if o == nil || o.pool == nil {
		return ChannelResult{}, fmt.Errorf("delivery orchestrator not initialized")
	}
	existing := o.loadExistingStates(ctx, runID)
	if prev, ok := existing[channel]; ok {
		if channel == "email_smtp" && (prev.Status == "sent" || prev.Status == "sandbox_simulated") {
			return ChannelResult{}, ErrAlreadySent
		}
	}

	snap, err := o.loadRunSnapshot(ctx, runID)
	if err != nil {
		return ChannelResult{}, err
	}
	wsp := o.loadWorkspaceProfile(ctx, snap.Workspace)
	sandbox := o.isSandbox() || snap.IsDryRun
	var cachedPDF []byte
	res := o.executeChannel(ctx, snap, wsp, channel, sandbox, &cachedPDF)

	// Re-evaluate aggregate run delivery status
	states, _ := o.ListChannelStates(ctx, runID)
	anyFailed := false
	for _, st := range states {
		if st.Status == "failed" {
			anyFailed = true
			break
		}
	}
	finalStatus := "completed"
	if anyFailed {
		finalStatus = "delivery_partial_failed"
	}
	_, _ = o.pool.Exec(ctx, `UPDATE pipeline_runs SET status = $1, current_step = $2, updated_at = NOW() WHERE id = $3`, finalStatus, finalStatus, runID)
	_, _ = o.pool.Exec(ctx, `UPDATE history_entries SET status = $1, updated_at = NOW() WHERE id = $2`, finalStatus, runID)
	return res, nil
}

// ListChannelStates returns persisted delivery states for a given run.
func (o *Orchestrator) ListChannelStates(ctx context.Context, runID string) ([]ChannelState, error) {
	if o == nil || o.pool == nil {
		return []ChannelState{}, nil
	}
	rows, err := o.pool.Query(ctx, `
		SELECT id, run_id, channel, status, idempotency_key, attempt_count, COALESCE(external_ref,''), COALESCE(last_error,''), updated_at
		FROM delivery_channel_states
		WHERE run_id = $1
		ORDER BY id ASC`, runID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []ChannelState{}
	for rows.Next() {
		var s ChannelState
		if err := rows.Scan(&s.ID, &s.RunID, &s.Channel, &s.Status, &s.IdempotencyKey, &s.AttemptCount, &s.ExternalRef, &s.LastError, &s.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

// NotifyTelegramEvent sends operational alerts (e.g., deadline expiration warnings).
func (o *Orchestrator) NotifyTelegramEvent(ctx context.Context, text string, sandboxMode bool) {
	if o == nil || o.telegram == nil {
		return
	}
	botTok, chatID := o.loadTelegramConfig(ctx)
	_, _, _ = o.telegram.SendMessage(ctx, botTok, chatID, text, sandboxMode || o.isSandbox())
}

func (o *Orchestrator) executeChannel(
	ctx context.Context,
	snap runSnapshot,
	wsp wsProfile,
	channel string,
	sandbox bool,
	cachedPDF *[]byte,
) ChannelResult {
	start := time.Now()
	idem := IdempotencyKey(snap.ID, channel, snap.IRISCaseID)
	isASOC := strings.EqualFold(snap.Workspace, "asoc")

	var status, ref, errMsg string
	skipReason := ""

	irisCtx := iris.WithWorkspace(iris.WithDryRun(ctx, sandbox), snap.Workspace)

	switch channel {
	case "iris_closed":
		if snap.IRISCaseID == "" {
			skipReason = "IRIS Case ID kosong"
		} else {
			statusID := 3
			if strings.EqualFold(strings.TrimSpace(snap.Classification), "False Positive") {
				statusID = 1
			}
			if err := o.iris.CloseCase(irisCtx, snap.IRISCaseID, statusID); err != nil {
				status, errMsg = "failed", err.Error()
			} else {
				_ = o.iris.LogTimeline(irisCtx, snap.IRISCaseID, "Diptera Approved & Closed", snap.CaseName)
				if sandbox {
					status, ref = "sandbox_simulated", "sandbox:iris_closed:"+snap.IRISCaseID
				} else {
					status, ref = "sent", "iris:closed:"+snap.IRISCaseID
				}
			}
		}

	case "pdf_gotenberg":
		sendPDF := repeatFlag(snap.RepeatOptions, "sendEmailPdf", wsp.DeliveryDefaults["sendEmailPdf"])
		if !sendPDF {
			skipReason = "PDF tidak diaktifkan pada mode ini"
		} else {
			pdfBytes, sim, err := o.ensurePDF(ctx, snap, sandbox, cachedPDF)
			if err != nil {
				status, errMsg = "failed", err.Error()
			} else if sim {
				status, ref = "sandbox_simulated", fmt.Sprintf("sandbox:pdf:%d_bytes", len(pdfBytes))
			} else {
				status, ref = "sent", fmt.Sprintf("gotenberg:pdf:%d_bytes", len(pdfBytes))
			}
		}

	case "email_smtp":
		sendEmail := repeatFlag(snap.RepeatOptions, "sendEmailPdf", wsp.DeliveryDefaults["sendEmailPdf"])
		if !sendEmail {
			skipReason = "Email klien tidak diaktifkan pada mode ini"
		} else if !strings.EqualFold(strings.TrimSpace(snap.Classification), "True Positive") {
			skipReason = "Non-TP alert: email klien dilewati, notifikasi Telegram"
		} else {
			pdfBytes, _, pdfErr := o.ensurePDF(ctx, snap, sandbox, cachedPDF)
			if pdfErr != nil {
				status, errMsg = "failed", "gagal render lampiran PDF: "+pdfErr.Error()
			} else {
				smtpCfg := o.loadSMTPConfig(ctx, snap.Workspace)
				tm := findTenantMeta(wsp.Tenants, snap.Tenant)
				var recipients []string
				for _, em := range tm.Emails {
					if trimmed := strings.TrimSpace(em); trimmed != "" {
						recipients = append(recipients, trimmed)
					}
				}
				if len(recipients) == 0 && smtpCfg.RecipientsByTenant != nil {
					recipients = smtpCfg.RecipientsByTenant[strings.ToLower(strings.TrimSpace(snap.Tenant))]
					if len(recipients) == 0 && tm.Key != "" {
						recipients = smtpCfg.RecipientsByTenant[strings.ToLower(strings.TrimSpace(tm.Key))]
					}
				}
				if len(recipients) == 0 && !sandbox && o.iris != nil {
					custID := tm.IrisCustomerID
					if custID == 0 && snap.IRISCaseID != "" {
						if det, dErr := o.iris.GetCaseDetails(irisCtx, snap.IRISCaseID); dErr == nil {
							custID = det.CustomerID
						}
					}
					if custID > 0 {
						if irisContacts, cErr := o.iris.GetCustomerContacts(irisCtx, custID); cErr == nil && len(irisContacts) > 0 {
							recipients = irisContacts
						}
					}
				}
				if len(recipients) == 0 && sandbox {
					recipients = []string{fmt.Sprintf("soc-%s@sandbox.diptera.local", nonEmptyDelivery(snap.Tenant, "tenant"))}
				}
				tpl := o.loadPromptContent(ctx, "email_html")
				host, dateRange := ExtractHeaderMetaFromMarkdown(snap.ReportMarkdown)
				sec1 := ExtractExecutiveSummary(snap.ReportMarkdown)
				emailHTML := RenderEmailTemplate(tpl, EmailTemplateData{
					CaseName:       snap.CaseName,
					Severity:       snap.Severity,
					Classification: snap.Classification,
					Ticket:         nonEmptyDelivery(snap.TicketNumber, snap.ID),
					Tenant:         nonEmptyDelivery(snap.Tenant, "-"),
					Workspace:      snap.Workspace,
					Host:           nonEmptyDelivery(host, "-"),
					DateRange:      nonEmptyDelivery(dateRange, "-"),
					IRISCaseID:     nonEmptyDelivery(snap.IRISCaseID, "-"),
					Summary:        sec1,
					SummaryHTML:    MarkdownToHTML(sec1),
				})
				pdfName := fmt.Sprintf("%s-%s.pdf", nonEmptyDelivery(snap.TicketNumber, snap.ID), nonEmptyDelivery(snap.Tenant, "case"))
				eRef, sim, err := SendReportEmail(ctx, smtpCfg, recipients, snap.CaseName, emailHTML, pdfName, pdfBytes, sandbox)
				if err != nil {
					status, errMsg = "failed", err.Error()
					if !sandbox && snap.IRISCaseID != "" && o.iris != nil {
						_ = o.iris.LogTimeline(irisCtx, snap.IRISCaseID, "Customer notification email failed to send", err.Error())
					}
				} else if sim {
					status, ref = "sandbox_simulated", eRef
				} else {
					status, ref = "sent", eRef
					if snap.IRISCaseID != "" && o.iris != nil {
						_ = o.iris.LogTimeline(irisCtx, snap.IRISCaseID, "Customer notification email sent", "Sent to "+strings.Join(recipients, ", "))
					}
				}
			}
		}

	case "gdoc_drive":
		if !isASOC || !repeatFlag(snap.RepeatOptions, "uploadGdoc", wsp.DeliveryDefaults["uploadGdoc"]) {
			skipReason = "Upload Google Doc dilewati oleh konfigurasi workspace"
		} else {
			tm := findTenantMeta(wsp.Tenants, snap.Tenant)
			docTitle := nonEmptyDelivery(snap.TicketNumber, snap.ID) + " - " + nonEmptyDelivery(snap.CaseName, "Incident Report")
			htmlDoc := BuildACADReportBundle(snap.ReportMarkdown, snap.Workspace, "", docTitle).GDocHTML
			var token string
			if !sandbox && o.oauth != nil {
				var tokErr error
				token, tokErr = o.oauth.GetAccessToken(ctx)
				if tokErr != nil {
					status, errMsg = "failed", tokErr.Error()
				}
			}
			if status == "" {
				_, webURL, sim, err := o.drive.UpsertGoogleDoc(ctx, token, tm.GdocFolderID, docTitle, htmlDoc, sandbox)
				if err != nil {
					status, errMsg = "failed", err.Error()
				} else if sim {
					status, ref = "sandbox_simulated", webURL
				} else {
					status, ref = "sent", webURL
				}
			}
		}

	case "raw_alert_drive":
		if !isASOC || !repeatFlag(snap.RepeatOptions, "uploadRawAlert", wsp.DeliveryDefaults["uploadRawAlert"]) {
			skipReason = "Upload Raw Alert JSON dilewati oleh konfigurasi"
		} else {
			tm := findTenantMeta(wsp.Tenants, snap.Tenant)
			fileName := nonEmptyDelivery(snap.TicketNumber, snap.ID) + "_raw.json"
			var token string
			if !sandbox && o.oauth != nil {
				var tokErr error
				token, tokErr = o.oauth.GetAccessToken(ctx)
				if tokErr != nil {
					status, errMsg = "failed", tokErr.Error()
				}
			}
			if status == "" {
				rawPayload := nonEmptyDelivery(snap.RawAlert, "{}")
				_, webURL, sim, err := o.drive.UpsertRawAlertJSON(ctx, token, tm.RawFolderID, fileName, rawPayload, sandbox)
				if err != nil {
					status, errMsg = "failed", err.Error()
				} else if sim {
					status, ref = "sandbox_simulated", webURL
				} else {
					status, ref = "sent", webURL
				}
			}
		}

	case "sheets_mttd":
		if !isASOC || !repeatFlag(snap.RepeatOptions, "appendSheet", wsp.DeliveryDefaults["appendSheet"]) {
			skipReason = "Append Google Sheets MTTD dilewati oleh konfigurasi workspace"
		} else {
			var token string
			if !sandbox && o.oauth != nil {
				var tokErr error
				token, tokErr = o.oauth.GetAccessToken(ctx)
				if tokErr != nil {
					status, errMsg = "failed", tokErr.Error()
				}
			}
			if status == "" {
				row := FormatMTTDRow(MTTDRow{
					WazuhID:        extractString(snap.ParsedCtx, "wazuhId", snap.TicketNumber),
					Tenant:         snap.Tenant,
					WazuhTimestamp: snap.CreatedAt,
					DetectedTime:   snap.CreatedAt,
					IRISCaseID:     snap.IRISCaseID,
					IRISClosedTime: time.Now(),
				})
				sRef, sim, err := o.sheets.AppendAndSort(ctx, token, wsp.SpreadsheetID, wsp.SheetName, row, sandbox)
				if err != nil {
					status, errMsg = "failed", err.Error()
				} else if sim {
					status, ref = "sandbox_simulated", sRef
				} else {
					status, ref = "sent", sRef
				}
			}
		}

	case "telegram_notif":
		notifyTG := wsp.DeliveryDefaults["notifyTelegram"] || !strings.EqualFold(strings.TrimSpace(snap.Classification), "True Positive")
		if !notifyTG || (!isASOC && strings.EqualFold(strings.TrimSpace(snap.Classification), "True Positive")) {
			skipReason = "Notifikasi Telegram tidak diperlukan untuk mode ini"
		} else {
			botTok, chatID := o.loadTelegramConfig(ctx)
			tgTpl := o.loadPromptContent(ctx, "telegram_message")
			host, dateRange := ExtractHeaderMetaFromMarkdown(snap.ReportMarkdown)
			msg := RenderTelegramTemplate(tgTpl, EmailTemplateData{
				CaseName:       snap.CaseName,
				Severity:       snap.Severity,
				Classification: snap.Classification,
				Ticket:         nonEmptyDelivery(snap.TicketNumber, snap.ID),
				Tenant:         nonEmptyDelivery(snap.Tenant, "-"),
				Workspace:      snap.Workspace,
				Host:           nonEmptyDelivery(host, "-"),
				DateRange:      nonEmptyDelivery(dateRange, "-"),
				IRISCaseID:     nonEmptyDelivery(snap.IRISCaseID, "-"),
				Summary:        ExtractExecutiveSummary(snap.ReportMarkdown),
			})
			tRef, sim, err := o.telegram.SendMessage(ctx, botTok, chatID, msg, sandbox)
			if err != nil {
				status, errMsg = "failed", err.Error()
			} else if sim {
				status, ref = "sandbox_simulated", tRef
			} else {
				status, ref = "sent", tRef
			}
		}

	default:
		skipReason = "Channel tidak dikenal"
	}

	if skipReason != "" {
		return o.saveChannelSkip(ctx, snap, channel, skipReason)
	}

	durMS := time.Since(start).Milliseconds()
	o.persistChannelState(ctx, snap.ID, channel, status, idem, ref, errMsg)
	o.recordDeliveryStep(ctx, snap.ID, channel, status, durMS, ref, errMsg)
	if o.sseHub != nil {
		o.sseHub.Publish("delivery.updated", map[string]any{
			"runId":   snap.ID,
			"channel": channel,
			"status":  status,
			"ref":     ref,
			"error":   errMsg,
		})
	}
	return ChannelResult{
		Channel:        channel,
		Status:         status,
		IdempotencyKey: idem,
		ExternalRef:    ref,
		Error:          errMsg,
		DurationMS:     durMS,
	}
}

func (o *Orchestrator) ensurePDF(ctx context.Context, snap runSnapshot, sandbox bool, cachedPDF *[]byte) ([]byte, bool, error) {
	if cachedPDF != nil && len(*cachedPDF) > 0 {
		return *cachedPDF, sandbox, nil
	}
	css := o.loadPromptContent(ctx, "pdf_css")
	bundle := BuildACADReportBundle(snap.ReportMarkdown, snap.Workspace, css, snap.CaseName)
	pdfBytes, sim, err := o.gotenberg.ConvertHTMLBundle(ctx, bundle, sandbox)
	if err != nil {
		return nil, sim, err
	}
	if cachedPDF != nil {
		*cachedPDF = pdfBytes
	}
	return pdfBytes, sim, nil
}

func (o *Orchestrator) saveChannelSkip(ctx context.Context, snap runSnapshot, channel, reason string) ChannelResult {
	idem := IdempotencyKey(snap.ID, channel, snap.IRISCaseID)
	o.persistChannelState(ctx, snap.ID, channel, "skipped", idem, reason, "")
	o.recordDeliveryStep(ctx, snap.ID, channel, "skipped", 0, reason, "")
	return ChannelResult{
		Channel:        channel,
		Status:         "skipped",
		IdempotencyKey: idem,
		ExternalRef:    reason,
	}
}

func (o *Orchestrator) persistChannelState(ctx context.Context, runID, channel, status, idemKey, extRef, errMsg string) {
	_, _ = o.pool.Exec(ctx, `
		INSERT INTO delivery_channel_states (run_id, channel, status, idempotency_key, attempt_count, external_ref, last_error, updated_at)
		VALUES ($1, $2, $3, $4, 1, NULLIF($5,''), NULLIF($6,''), NOW())
		ON CONFLICT (run_id, channel) DO UPDATE SET
			status       = EXCLUDED.status,
			attempt_count = delivery_channel_states.attempt_count + 1,
			external_ref = COALESCE(NULLIF(EXCLUDED.external_ref,''), delivery_channel_states.external_ref),
			last_error   = NULLIF($6,''),
			updated_at   = NOW()`,
		runID, channel, status, idemKey, extRef, crypto.RedactString(errMsg),
	)
}

func (o *Orchestrator) recordDeliveryStep(ctx context.Context, runID, channel, status string, durMS int64, outRef, errMsg string) {
	_, _ = o.pool.Exec(ctx, `
		INSERT INTO pipeline_step_logs (run_id, step_key, attempt, status, duration_ms, raw_output, error_message)
		VALUES ($1, $2, 1, $3, $4, NULLIF($5,''), NULLIF($6,''))`,
		runID, "delivery_"+channel, status, durMS, crypto.RedactString(outRef), crypto.RedactString(errMsg),
	)
}

func (o *Orchestrator) loadRunSnapshot(ctx context.Context, runID string) (runSnapshot, error) {
	var s runSnapshot
	var repRaw, ctxRaw []byte
	err := o.pool.QueryRow(ctx, `
		SELECT id, workspace, mode, COALESCE(tenant,''), COALESCE(ticket_number,''), COALESCE(iris_case_id,''),
		       COALESCE(case_name,''), COALESCE(classification,''), COALESCE(severity,''),
		       COALESCE(report_markdown,''), COALESCE(raw_alert,''), is_dry_run, created_at,
		       repeat_options_json, parsed_context_json
		FROM pipeline_runs WHERE id = $1`, runID).Scan(
		&s.ID, &s.Workspace, &s.Mode, &s.Tenant, &s.TicketNumber, &s.IRISCaseID,
		&s.CaseName, &s.Classification, &s.Severity, &s.ReportMarkdown, &s.RawAlert,
		&s.IsDryRun, &s.CreatedAt, &repRaw, &ctxRaw,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return s, fmt.Errorf("pipeline run %s tidak ditemukan", runID)
		}
		return s, err
	}
	if len(repRaw) > 0 {
		_ = json.Unmarshal(repRaw, &s.RepeatOptions)
	}
	if len(ctxRaw) > 0 {
		_ = json.Unmarshal(ctxRaw, &s.ParsedCtx)
	}
	if strings.TrimSpace(s.ReportMarkdown) == "" {
		var hRaw []byte
		if err := o.pool.QueryRow(ctx, `SELECT data FROM history_entries WHERE id = $1`, runID).Scan(&hRaw); err == nil {
			var m map[string]any
			if json.Unmarshal(hRaw, &m) == nil {
				if md, ok := m["reportMarkdown"].(string); ok {
					s.ReportMarkdown = md
				}
			}
		}
	}
	return s, nil
}

func (o *Orchestrator) loadWorkspaceProfile(ctx context.Context, workspace string) wsProfile {
	wp := wsProfile{
		DeliveryDefaults: map[string]bool{},
		SpreadsheetID:    "1hYB0aQMPpHP6mkU6Jr0-uCHe6fhIWJQKS0EuWlwtPf4",
		SheetName:        "MTTD",
	}
	var tenRaw, delRaw, shRaw []byte
	if err := o.pool.QueryRow(ctx, `
		SELECT tenants_json, delivery_defaults_json, sheet_config_json
		FROM workspace_profiles WHERE workspace = $1`, strings.ToLower(strings.TrimSpace(workspace))).Scan(&tenRaw, &delRaw, &shRaw); err == nil {
		_ = json.Unmarshal(tenRaw, &wp.Tenants)
		_ = json.Unmarshal(delRaw, &wp.DeliveryDefaults)
		var sh map[string]any
		if json.Unmarshal(shRaw, &sh) == nil {
			if id, ok := sh["spreadsheetId"].(string); ok && id != "" {
				wp.SpreadsheetID = id
			}
			if sn, ok := sh["sheetName"].(string); ok && sn != "" {
				wp.SheetName = sn
			}
		}
	}
	return wp
}

func (o *Orchestrator) orderedChannels(ctx context.Context) []channelOrderCfg {
	defaults := []channelOrderCfg{
		{Key: "iris_closed", Enabled: true, Order: 1},
		{Key: "pdf_gotenberg", Enabled: true, Order: 2},
		{Key: "email_smtp", Enabled: true, Order: 3},
		{Key: "gdoc_drive", Enabled: true, Order: 4},
		{Key: "raw_alert_drive", Enabled: true, Order: 5},
		{Key: "sheets_mttd", Enabled: true, Order: 6},
		{Key: "telegram_notif", Enabled: true, Order: 7},
	}
	var raw []byte
	if err := o.pool.QueryRow(ctx, `SELECT value_json FROM pipeline_configs WHERE key = 'delivery_channels'`).Scan(&raw); err == nil {
		var parsed []channelOrderCfg
		if json.Unmarshal(raw, &parsed) == nil && len(parsed) > 0 {
			sort.SliceStable(parsed, func(i, j int) bool { return parsed[i].Order < parsed[j].Order })
			hasIris := false
			for _, p := range parsed {
				if p.Key == "iris_closed" {
					hasIris = true
					break
				}
			}
			if !hasIris {
				parsed = append([]channelOrderCfg{{Key: "iris_closed", Enabled: true, Order: 0}}, parsed...)
			}
			return parsed
		}
	}
	return defaults
}

func (o *Orchestrator) loadExistingStates(ctx context.Context, runID string) map[string]ChannelState {
	states, err := o.ListChannelStates(ctx, runID)
	out := map[string]ChannelState{}
	if err != nil {
		return out
	}
	for _, st := range states {
		out[st.Channel] = st
	}
	return out
}

func (o *Orchestrator) loadPromptContent(ctx context.Context, key string) string {
	var content string
	_ = o.pool.QueryRow(ctx, `SELECT content FROM prompt_templates WHERE key = $1`, key).Scan(&content)
	return content
}

func (o *Orchestrator) loadSMTPConfig(ctx context.Context, workspace string) SMTPConfig {
	isSOC := strings.EqualFold(strings.TrimSpace(workspace), "soc")
	secretKey := "smtp_config"
	defaultFromName := "ASOC Diptera"
	if isSOC {
		secretKey = "soc_smtp_config"
		defaultFromName = "SOC Diptera"
	}
	var cfg SMTPConfig
	if o.secrets != nil {
		if ok, err := o.secrets.GetJSON(ctx, secretKey, &cfg); err == nil && ok {
			if cfg.Port <= 0 {
				cfg.Port = 587
			}
			if cfg.RecipientsByTenant == nil {
				cfg.RecipientsByTenant = map[string][]string{}
			}
			return cfg
		}
	}
	if isSOC {
		return SMTPConfig{
			Host:               strings.TrimSpace(os.Getenv("SOC_SMTP_HOST")),
			Port:               587,
			Username:           strings.TrimSpace(os.Getenv("SOC_SMTP_USER")),
			Password:           os.Getenv("SOC_SMTP_PASS"),
			FromAddress:        strings.TrimSpace(os.Getenv("SOC_SMTP_FROM")),
			FromName:           defaultFromName,
			RecipientsByTenant: map[string][]string{},
		}
	}
	return SMTPConfig{
		Host:               strings.TrimSpace(os.Getenv("SMTP_HOST")),
		Port:               587,
		Username:           strings.TrimSpace(os.Getenv("SMTP_USER")),
		Password:           os.Getenv("SMTP_PASS"),
		FromAddress:        strings.TrimSpace(os.Getenv("SMTP_FROM")),
		FromName:           defaultFromName,
		RecipientsByTenant: map[string][]string{},
	}
}

func (o *Orchestrator) loadTelegramConfig(ctx context.Context) (string, string) {
	if o.secrets != nil {
		var tg struct {
			BotToken string `json:"botToken"`
			ChatID   string `json:"chatId"`
		}
		if ok, err := o.secrets.GetJSON(ctx, "telegram_config", &tg); err == nil && ok {
			return tg.BotToken, tg.ChatID
		}
	}
	return strings.TrimSpace(os.Getenv("TELEGRAM_BOT_TOKEN")), strings.TrimSpace(os.Getenv("TELEGRAM_CHAT_ID"))
}

func findTenantMeta(list []tenantMeta, tenant string) tenantMeta {
	for _, t := range list {
		if strings.EqualFold(t.Key, tenant) || strings.EqualFold(t.Label, tenant) {
			return t
		}
	}
	return tenantMeta{}
}

func repeatFlag(m map[string]any, key string, fallback bool) bool {
	if m == nil {
		return fallback
	}
	v, ok := m[key].(bool)
	if !ok {
		return fallback
	}
	return v
}

func extractString(m map[string]any, key, fallback string) string {
	if m == nil {
		return fallback
	}
	if v, ok := m[key].(string); ok && strings.TrimSpace(v) != "" {
		return strings.TrimSpace(v)
	}
	return fallback
}
