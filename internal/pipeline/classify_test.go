package pipeline

import (
	"fmt"
	"strings"
	"testing"
)

func TestClassifyRule31162AppErrorFP(t *testing.T) {
	batch := BatchParseResult{
		TotalInput:  1,
		UniqueCount: 1,
		SourceIPs:   []string{"103.145.22.18"},
		Alerts: []ParsedAlert{{
			RuleID:          "31162",
			RuleLevel:       7,
			RuleDescription: "Web server 500 error code (Internal Error)",
			AgentName:       "api-gateway-01",
			HTTPStatus:      500,
			Endpoint:        "/korti/validasi",
			UserAgent:       "Dart/3.11 (dart:io)",
			FullLog:         `103.145.22.18 - - "GET /korti/validasi HTTP/1.1" 500 200 "-" "Dart/3.11 (dart:io)"`,
		}},
	}
	batch.Primary = batch.Alerts[0]

	ctx := ClassifyBatch("wicida", batch, 0)
	if ctx.AlertCategory != "app_error" {
		t.Fatalf("expected app_error, got %s", ctx.AlertCategory)
	}
	if ctx.Classification != "False Positive" {
		t.Fatalf("expected False Positive for Rule 31162, got %s", ctx.Classification)
	}
	if !ctx.IsHTTP500 || ctx.Severity != "Medium" || ctx.SeverityID != 1 {
		t.Fatalf("expected IsHTTP500=true and Medium (id=1) severity, got %+v", ctx)
	}
	if !strings.HasPrefix(ctx.CaseName, "[MEDIUM] ") || strings.Contains(ctx.CaseName, "[False Positive]") {
		t.Fatalf("unexpected case name format (must match n8n [SEVERITY] ... on <Host>): %s", ctx.CaseName)
	}
	if MapSeverityToIRISID("Critical") != 6 || MapSeverityToIRISID("High") != 5 || MapSeverityToIRISID("Medium") != 1 || MapSeverityToIRISID("Low") != 4 {
		t.Fatalf("IRIS severity IDs do not match n8n mapping")
	}
}

func TestClassifyStrictJudolAndAntiPoisoning(t *testing.T) {
	// 1. /Admin/Slots must NOT match Judol regex
	nonJudol := BatchParseResult{
		TotalInput:  1,
		UniqueCount: 1,
		Alerts: []ParsedAlert{{
			RuleID:          "31100",
			RuleLevel:       5,
			RuleDescription: "Access log event",
			Endpoint:        "/Admin/Slots",
			AgentName:       "web-01",
			FullLog:         "GET /Admin/Slots HTTP/1.1 200",
		}},
	}
	nonJudol.Primary = nonJudol.Alerts[0]
	ctx0 := ClassifyBatch("petra", nonJudol, 0)
	if ctx0.IsJudolCase {
		t.Fatalf("/Admin/Slots should NOT trigger strictJudolRe")
	}

	// 2. Anti-poisoning: 1 judol alert out of 10 alerts (10% < 20% and < 5) must NOT classify as Judol
	var poisonedAlerts []ParsedAlert
	for i := 0; i < 9; i++ {
		poisonedAlerts = append(poisonedAlerts, ParsedAlert{
			RuleID:          "31162",
			RuleLevel:       7,
			RuleDescription: "Web server 500 error code",
			HTTPStatus:      500,
			AgentName:       "app-01",
			FullLog:         fmt.Sprintf("GET /api/item/%d HTTP/1.1 500", i),
		})
	}
	poisonedAlerts = append(poisonedAlerts, ParsedAlert{
		RuleID:          "31101",
		RuleLevel:       5,
		RuleDescription: "Web server 400 error",
		Endpoint:        "/slotgacor",
		FullLog:         "GET /slotgacor HTTP/1.1 404",
	})
	ctxPoison := ClassifyBatch("sgu", BatchParseResult{
		TotalInput:  10,
		UniqueCount: 10,
		Alerts:      poisonedAlerts,
		Primary:     poisonedAlerts[0],
	}, 0)
	if ctxPoison.IsJudolCase {
		t.Fatalf("anti-poisoning failed: 1/10 (10%%) should not make IsJudolCase=true")
	}

	// 3. Real Judol attack: 3/10 (30% >= 20%) -> True Positive
	poisonedAlerts[1].FullLog = "GET /maxwin-vip HTTP/1.1 200"
	poisonedAlerts[2].FullLog = "GET /togel-resmi HTTP/1.1 200"
	ctxJudol := ClassifyBatch("sgu", BatchParseResult{
		TotalInput:  10,
		UniqueCount: 10,
		Alerts:      poisonedAlerts,
		Primary:     poisonedAlerts[0],
	}, 0)
	if !ctxJudol.IsJudolCase || ctxJudol.Classification != "True Positive" {
		t.Fatalf("expected Judol True Positive for 3/10 (30%%), got %+v", ctxJudol)
	}
}

func TestResolveRepeatPresets(t *testing.T) {
	mdOnly := ResolveRepeatOptions("asoc", "repeating", map[string]any{"preset": "markdown_only"})
	if mdOnly.CreateIrisCase || mdOnly.SendEmailPdf || mdOnly.UploadGdoc || mdOnly.AppendSheet {
		t.Fatalf("markdown_only should disable all side effects: %+v", mdOnly)
	}
	reup := ResolveRepeatOptions("asoc", "repeating", map[string]any{"preset": "reupload_gdoc_sheets"})
	if !reup.UploadGdoc || !reup.AppendSheet || reup.RequireApproval {
		t.Fatalf("reupload_gdoc_sheets flags mismatch: %+v", reup)
	}
	socOpts := ResolveRepeatOptions("soc", "reporting", nil)
	if !socOpts.CreateIrisCase || !socOpts.UpdateIrisSummary || !socOpts.RequireApproval || !socOpts.SendEmailPdf || socOpts.UploadGdoc || socOpts.AppendSheet {
		t.Fatalf("soc workspace options mismatch: %+v", socOpts)
	}
}
