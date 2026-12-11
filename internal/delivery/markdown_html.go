package delivery

import (
	"html"
	"regexp"
	"strings"
)

var (
	inlineBoldRe   = regexp.MustCompile(`\*\*(.+?)\*\*`)
	inlineItalicRe = regexp.MustCompile(`\*([^*]+?)\*`)
	inlineCodeRe   = regexp.MustCompile("`([^`]+?)`")
	sec1SummaryRe  = regexp.MustCompile(`(?is)(?:^|\n)(?:##\s*1\.\s+RINGKASAN\s+(?:EKSEKUTIF|INSIDEN)|\*\*1\.\s+RINGKASAN\s+INSIDEN\*\*)[^\n]*\n+([\s\S]*?)(?:\n---\s*(?:\n|$)|\n##\s*2\.|\n\*\*2\.|\z)`)
	mdTableHostRe  = regexp.MustCompile(`(?im)\|\s*\*\*Nama Agent\*\*\s*\|\s*([^|\n]+)\|`)
	mdDateRangeRe  = regexp.MustCompile(`(?im)\|\s*\*\*(?:Tanggal\s*&\s*Waktu|Waktu Kejadian)\*\*\s*\|\s*([^|\n]+)\|`)
)

// MarkdownToHTML deterministically converts Diptera incident Markdown into safe semantic HTML
// while preserving RAW IPv4/IPv6 indicators without defanging.
func MarkdownToHTML(md string) string {
	lines := strings.Split(strings.ReplaceAll(md, "\r\n", "\n"), "\n")
	var sb strings.Builder
	inCode := false
	inUL := false
	inOL := false

	closeLists := func() {
		if inUL {
			sb.WriteString("</ul>\n")
			inUL = false
		}
		if inOL {
			sb.WriteString("</ol>\n")
			inOL = false
		}
	}

	for i := 0; i < len(lines); i++ {
		line := lines[i]
		trimmed := strings.TrimSpace(line)

		if strings.HasPrefix(trimmed, "```") {
			closeLists()
			if !inCode {
				inCode = true
				sb.WriteString("<pre><code>")
			} else {
				inCode = false
				sb.WriteString("</code></pre>\n")
			}
			continue
		}
		if inCode {
			sb.WriteString(html.EscapeString(line))
			sb.WriteByte('\n')
			continue
		}

		if trimmed == "" {
			closeLists()
			continue
		}
		if trimmed == "---" || trimmed == "***" {
			closeLists()
			sb.WriteString("<hr/>\n")
			continue
		}

		// Headings
		if strings.HasPrefix(trimmed, "### ") {
			closeLists()
			sb.WriteString("<h3>" + renderInline(strings.TrimPrefix(trimmed, "### ")) + "</h3>\n")
			continue
		}
		if strings.HasPrefix(trimmed, "## ") {
			closeLists()
			sb.WriteString("<h2>" + renderInline(strings.TrimPrefix(trimmed, "## ")) + "</h2>\n")
			continue
		}
		if strings.HasPrefix(trimmed, "# ") {
			closeLists()
			sb.WriteString("<h1>" + renderInline(strings.TrimPrefix(trimmed, "# ")) + "</h1>\n")
			continue
		}

		// GFM pipe tables
		if strings.HasPrefix(trimmed, "|") && strings.HasSuffix(trimmed, "|") {
			closeLists()
			var tableLines []string
			for i < len(lines) {
				t := strings.TrimSpace(lines[i])
				if !strings.HasPrefix(t, "|") || !strings.HasSuffix(t, "|") {
					i--
					break
				}
				tableLines = append(tableLines, t)
				i++
			}
			sb.WriteString(renderTable(tableLines))
			continue
		}

		// Unordered list
		if strings.HasPrefix(trimmed, "- ") || strings.HasPrefix(trimmed, "* ") {
			if inOL {
				sb.WriteString("</ol>\n")
				inOL = false
			}
			if !inUL {
				sb.WriteString("<ul>\n")
				inUL = true
			}
			sb.WriteString("<li>" + renderInline(strings.TrimSpace(trimmed[2:])) + "</li>\n")
			continue
		}

		// Ordered list
		if dot := strings.Index(trimmed, ". "); dot > 0 && dot <= 3 && isDigits(trimmed[:dot]) {
			if inUL {
				sb.WriteString("</ul>\n")
				inUL = false
			}
			if !inOL {
				sb.WriteString("<ol>\n")
				inOL = true
			}
			sb.WriteString("<li>" + renderInline(strings.TrimSpace(trimmed[dot+2:])) + "</li>\n")
			continue
		}

		closeLists()
		sb.WriteString("<p>" + renderInline(trimmed) + "</p>\n")
	}

	if inCode {
		sb.WriteString("</code></pre>\n")
	}
	closeLists()
	return sb.String()
}

// BuildPDFDocumentHTML wraps incident Markdown in print-ready ACAD CSIRT A4 HTML.
func BuildPDFDocumentHTML(md, customCSS, title string) string {
	return BuildACADReportBundle(md, "asoc", customCSS, title).IndexHTML
}

// EmailTemplateData carries all placeholders for email_html and telegram_message templates.
type EmailTemplateData struct {
	CaseName       string
	Severity       string
	Classification string
	Ticket         string
	Tenant         string
	Workspace      string
	Host           string
	DateRange      string
	IRISCaseID     string
	Summary        string
	SummaryHTML    string
}

// ExtractExecutiveSummary extracts Section 1 (RINGKASAN EKSEKUTIF) text cleanly from incident Markdown.
func ExtractExecutiveSummary(md string) string {
	norm := strings.ReplaceAll(md, "\r\n", "\n")
	if m := sec1SummaryRe.FindStringSubmatch(norm); len(m) > 1 {
		txt := strings.TrimSpace(m[1])
		if txt != "" {
			return txt
		}
	}
	return norm
}

// ExtractHeaderMetaFromMarkdown pulls Agent/Host and Waktu Kejadian from the 4-col header table when present.
func ExtractHeaderMetaFromMarkdown(md string) (host, dateRange string) {
	norm := strings.ReplaceAll(md, "\r\n", "\n")
	if m := mdTableHostRe.FindStringSubmatch(norm); len(m) > 1 {
		host = strings.TrimSpace(strings.Trim(m[1], "*` "))
	}
	if m := mdDateRangeRe.FindStringSubmatch(norm); len(m) > 1 {
		dateRange = strings.TrimSpace(strings.Trim(m[1], "*` "))
	}
	return host, dateRange
}

// RenderEmailHTML injects escaped case fields and rendered HTML summary into the notification template.
func RenderEmailHTML(templateHTML, caseName, severity, summaryHTML string) string {
	return RenderEmailTemplate(templateHTML, EmailTemplateData{
		CaseName:    caseName,
		Severity:    severity,
		SummaryHTML: summaryHTML,
	})
}

func severityBadgeColors(sev string) (bg, text string) {
	switch strings.ToUpper(strings.TrimSpace(sev)) {
	case "CRITICAL":
		return "#fef2f2", "#b91c1c"
	case "HIGH":
		return "#fff7ed", "#c2410c"
	case "MEDIUM":
		return "#fefce8", "#a16207"
	case "LOW":
		return "#eff6ff", "#1d4ed8"
	default:
		return "#f1f5f9", "#334155"
	}
}

// RenderEmailTemplate injects all n8n-compatible placeholders cleanly into the email_html template.
func RenderEmailTemplate(templateHTML string, d EmailTemplateData) string {
	tpl := strings.TrimSpace(templateHTML)
	if tpl == "" {
		tpl = "<h2>{{case_name}}</h2><p>Severity: <strong>{{severity}}</strong></p><div>{{summary_html}}</div>"
	}
	summaryHTML := d.SummaryHTML
	if strings.TrimSpace(summaryHTML) == "" && strings.TrimSpace(d.Summary) != "" {
		summaryHTML = MarkdownToHTML(d.Summary)
	}
	summaryPlain := strings.TrimSpace(d.Summary)
	if summaryPlain == "" {
		summaryPlain = "-"
	}
	sev := strings.TrimSpace(d.Severity)
	if sev == "" {
		sev = "Medium"
	}
	sevBg, sevText := severityBadgeColors(sev)
	clientName := strings.TrimSpace(d.Tenant)
	if clientName == "" {
		clientName = "Tim IT"
	}
	r := strings.NewReplacer(
		"{{case_name}}", html.EscapeString(d.CaseName),
		"{{severity}}", html.EscapeString(sev),
		"{{severity_bg}}", html.EscapeString(sevBg),
		"{{severity_text}}", html.EscapeString(sevText),
		"{{classification}}", html.EscapeString(d.Classification),
		"{{ticket}}", html.EscapeString(d.Ticket),
		"{{ticket_number}}", html.EscapeString(d.Ticket),
		"{{case_id}}", html.EscapeString(d.IRISCaseID),
		"{{tenant}}", html.EscapeString(d.Tenant),
		"{{client_name}}", html.EscapeString(clientName),
		"{{workspace}}", html.EscapeString(strings.ToUpper(d.Workspace)),
		"{{host}}", html.EscapeString(d.Host),
		"{{date_range}}", html.EscapeString(d.DateRange),
		"{{date_identified}}", html.EscapeString(d.DateRange),
		"{{iris_case_id}}", html.EscapeString(d.IRISCaseID),
		"{{summary}}", html.EscapeString(summaryPlain),
		"{{email_summary}}", html.EscapeString(summaryPlain),
		"{{summary_html}}", summaryHTML,
	)
	return r.Replace(tpl)
}

// RenderTelegramTemplate renders telegram_message from DB prompt_templates with safe fallback.
func RenderTelegramTemplate(templateText string, d EmailTemplateData) string {
	tpl := strings.TrimSpace(templateText)
	if tpl == "" {
		tpl = "[Diptera {{workspace}}] {{case_name}} | Tenant: {{tenant}} | Severity: {{severity}} | Class: {{classification}} | IRIS: {{iris_case_id}}"
	}
	r := strings.NewReplacer(
		"{{case_name}}", d.CaseName,
		"{{severity}}", d.Severity,
		"{{classification}}", d.Classification,
		"{{ticket}}", d.Ticket,
		"{{ticket_number}}", d.Ticket,
		"{{case_id}}", d.IRISCaseID,
		"{{tenant}}", d.Tenant,
		"{{client_name}}", d.Tenant,
		"{{workspace}}", strings.ToUpper(d.Workspace),
		"{{host}}", d.Host,
		"{{date_range}}", d.DateRange,
		"{{date_identified}}", d.DateRange,
		"{{iris_case_id}}", d.IRISCaseID,
		"{{summary}}", strings.TrimSpace(d.Summary),
		"{{email_summary}}", strings.TrimSpace(d.Summary),
	)
	return r.Replace(tpl)
}

func renderInline(raw string) string {
	esc := html.EscapeString(raw)
	esc = inlineCodeRe.ReplaceAllString(esc, "<code>$1</code>")
	esc = inlineBoldRe.ReplaceAllString(esc, "<strong>$1</strong>")
	esc = inlineItalicRe.ReplaceAllString(esc, "<em>$1</em>")
	return esc
}

func renderTable(rows []string) string {
	if len(rows) == 0 {
		return ""
	}
	parseCells := func(line string) []string {
		inner := strings.Trim(line, "|")
		parts := strings.Split(inner, "|")
		for i := range parts {
			parts[i] = strings.TrimSpace(parts[i])
		}
		return parts
	}
	isSep := func(line string) bool {
		cleaned := strings.NewReplacer("|", "", "-", "", ":", "", " ", "").Replace(line)
		return cleaned == ""
	}

	var sb strings.Builder
	sb.WriteString("<table>\n")
	headerDone := false
	for idx, r := range rows {
		if idx == 1 && isSep(r) {
			continue
		}
		cells := parseCells(r)
		if !headerDone && len(rows) > 1 && isSep(rows[1]) {
			sb.WriteString("<thead><tr>")
			for _, c := range cells {
				sb.WriteString("<th>" + renderInline(c) + "</th>")
			}
			sb.WriteString("</tr></thead>\n<tbody>\n")
			headerDone = true
			continue
		}
		if idx == 0 {
			sb.WriteString("<tbody>\n")
		}
		sb.WriteString("<tr>")
		for _, c := range cells {
			sb.WriteString("<td>" + renderInline(c) + "</td>")
		}
		sb.WriteString("</tr>\n")
	}
	sb.WriteString("</tbody>\n</table>\n")
	return sb.String()
}

func isDigits(s string) bool {
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return len(s) > 0
}
