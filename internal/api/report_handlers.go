package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"

	"github.com/HETSHI-PLAY/diptera/internal/auth"
	"github.com/HETSHI-PLAY/diptera/internal/db"
	"github.com/HETSHI-PLAY/diptera/internal/delivery"
	"github.com/go-chi/chi/v5"
)

type reportDocumentPayload struct {
	Markdown     string
	Title        string
	Workspace    string
	TicketNumber string
	Tenant       string
	IRISCaseID   string
}

var unsafeFilenameRe = regexp.MustCompile(`[^A-Za-z0-9._-]+`)

func handleReportPDF(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		source := chi.URLParam(r, "source")
		id := chi.URLParam(r, "id")
		doc, apiErr := loadReportDocument(r.Context(), deps, source, id)
		if apiErr != nil {
			writeError(w, apiErr)
			return
		}

		css := loadReportPromptTemplate(r.Context(), deps, "pdf_css")
		gotenbergURL := resolveRuntimeGotenbergURL(r.Context(), deps)
		bundle := delivery.BuildACADReportBundle(doc.Markdown, doc.Workspace, css, doc.Title)

		client := delivery.NewGotenbergClient(gotenbergURL)
		pdfBytes, _, err := client.ConvertHTMLBundle(r.Context(), bundle, false)
		if err != nil {
			writeError(w, &auth.APIError{
				Status:  http.StatusBadGateway,
				Message: "Gagal merender PDF via Gotenberg: " + err.Error(),
			})
			return
		}

		filename := buildReportFilename(doc, id, "pdf")
		disp := "inline"
		if r.URL.Query().Get("download") == "1" {
			disp = "attachment"
		}
		w.Header().Set("Content-Type", "application/pdf")
		w.Header().Set("Content-Disposition", fmt.Sprintf("%s; filename=%q", disp, filename))
		w.Header().Set("X-Frame-Options", "SAMEORIGIN")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(pdfBytes)
	}
}

func handleReportDOCX(deps Dependencies) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDB(deps, w) {
			return
		}
		source := chi.URLParam(r, "source")
		id := chi.URLParam(r, "id")
		doc, apiErr := loadReportDocument(r.Context(), deps, source, id)
		if apiErr != nil {
			writeError(w, apiErr)
			return
		}

		docxBytes, err := delivery.BuildReportDOCX(doc.Markdown, doc.Title)
		if err != nil {
			writeError(w, &auth.APIError{
				Status:  http.StatusInternalServerError,
				Message: "Gagal membangun dokumen DOCX: " + err.Error(),
			})
			return
		}

		filename := buildReportFilename(doc, id, "docx")
		w.Header().Set("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document")
		w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", filename))
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(docxBytes)
	}
}

func loadReportDocument(ctx context.Context, deps Dependencies, source, id string) (reportDocumentPayload, error) {
	var out reportDocumentPayload
	src := strings.ToLower(strings.TrimSpace(source))
	targetID := strings.TrimSpace(id)
	if targetID == "" {
		return out, &auth.APIError{Status: http.StatusBadRequest, Message: "ID laporan kosong"}
	}

	switch src {
	case "approval":
		if deps.Approvals == nil {
			return out, &auth.APIError{Status: http.StatusServiceUnavailable, Message: "Approval service belum aktif"}
		}
		item, err := deps.Approvals.Get(ctx, targetID)
		if err != nil {
			return out, err
		}
		if item == nil {
			return out, &auth.APIError{Status: http.StatusNotFound, Message: "Approval tidak ditemukan"}
		}
		md, _ := item.Data["reportMarkdown"].(string)
		if strings.TrimSpace(md) == "" {
			md, _ = item.Data["markdown"].(string)
		}
		tkt, _ := item.Data["ticketNumber"].(string)
		out = reportDocumentPayload{
			Markdown:     strings.TrimSpace(md),
			Title:        nonEmptyReportStr(item.CaseName, "Diptera Incident Report"),
			Workspace:    item.Workspace,
			TicketNumber: tkt,
			Tenant:       item.Tenant,
			IRISCaseID:   item.IRISCaseID,
		}

	case "history":
		item, err := db.GetHistory(ctx, deps.Pool, targetID)
		if err != nil {
			return out, err
		}
		if item == nil {
			return out, &auth.APIError{Status: http.StatusNotFound, Message: "Riwayat tidak ditemukan"}
		}
		md, _ := item.Data["reportMarkdown"].(string)
		if strings.TrimSpace(md) == "" {
			md, _ = item.Data["markdown"].(string)
		}
		out = reportDocumentPayload{
			Markdown:     strings.TrimSpace(md),
			Title:        nonEmptyReportStr(item.CaseName, "Diptera Incident Report"),
			Workspace:    item.Workspace,
			TicketNumber: item.TicketNumber,
			Tenant:       item.Tenant,
			IRISCaseID:   item.IRISCaseID,
		}

	case "run":
		var md, caseName, ws, ticket, tenant, irisID string
		err := deps.Pool.QueryRow(ctx, `
			SELECT COALESCE(report_markdown,''), COALESCE(case_name,''), COALESCE(workspace,'asoc'), COALESCE(ticket_number,''), COALESCE(tenant,''), COALESCE(iris_case_id,'')
			FROM pipeline_runs WHERE id = $1`, targetID).Scan(&md, &caseName, &ws, &ticket, &tenant, &irisID)
		if err != nil {
			return out, &auth.APIError{Status: http.StatusNotFound, Message: "Pipeline run tidak ditemukan"}
		}
		out = reportDocumentPayload{
			Markdown:     strings.TrimSpace(md),
			Title:        nonEmptyReportStr(caseName, "Diptera Incident Report"),
			Workspace:    ws,
			TicketNumber: ticket,
			Tenant:       tenant,
			IRISCaseID:   irisID,
		}

	default:
		return out, &auth.APIError{Status: http.StatusBadRequest, Message: "Sumber laporan harus approval, history, atau run"}
	}

	if out.Markdown == "" {
		return out, &auth.APIError{Status: http.StatusNotFound, Message: "Konten laporan Markdown belum tersedia"}
	}
	return out, nil
}

func resolveRuntimeGotenbergURL(ctx context.Context, deps Dependencies) string {
	url := strings.TrimRight(strings.TrimSpace(deps.Config.GotenbergURL), "/")
	if deps.Pool != nil {
		var raw []byte
		if err := deps.Pool.QueryRow(ctx, `SELECT value_json FROM pipeline_configs WHERE key = 'runtime'`).Scan(&raw); err == nil && len(raw) > 0 {
			var rt struct {
				GotenbergURL string `json:"gotenbergUrl"`
			}
			if json.Unmarshal(raw, &rt) == nil && strings.TrimSpace(rt.GotenbergURL) != "" {
				url = strings.TrimRight(strings.TrimSpace(rt.GotenbergURL), "/")
			}
		}
	}
	return url
}

func loadReportPromptTemplate(ctx context.Context, deps Dependencies, key string) string {
	if deps.Pool == nil {
		return ""
	}
	var content string
	if err := deps.Pool.QueryRow(ctx, `SELECT content FROM prompt_templates WHERE key = $1`, key).Scan(&content); err == nil {
		return content
	}
	return ""
}

func buildReportFilename(doc reportDocumentPayload, id, ext string) string {
	parts := []string{}
	if strings.TrimSpace(doc.TicketNumber) != "" {
		parts = append(parts, strings.TrimSpace(doc.TicketNumber))
	} else if strings.TrimSpace(doc.IRISCaseID) != "" {
		parts = append(parts, "IRIS-"+strings.TrimPrefix(strings.TrimSpace(doc.IRISCaseID), "#"))
	} else {
		parts = append(parts, id)
	}
	if strings.TrimSpace(doc.Tenant) != "" {
		parts = append(parts, strings.TrimSpace(doc.Tenant))
	}
	base := unsafeFilenameRe.ReplaceAllString(strings.Join(parts, "-"), "-")
	base = strings.Trim(base, "-.")
	if base == "" {
		base = "diptera-report"
	}
	return base + "." + ext
}

func nonEmptyReportStr(s, fallback string) string {
	if strings.TrimSpace(s) != "" {
		return strings.TrimSpace(s)
	}
	return fallback
}
