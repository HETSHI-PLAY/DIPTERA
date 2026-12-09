package delivery

import (
	"fmt"
	"html"
	"regexp"
	"strings"
)

var (
	inlineBoldRe   = regexp.MustCompile(`\*\*(.+?)\*\*`)
	inlineItalicRe = regexp.MustCompile(`\*([^*]+?)\*`)
	inlineCodeRe   = regexp.MustCompile("`([^`]+?)`")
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

// BuildPDFDocumentHTML wraps incident Markdown in print-ready A4 HTML with hard-cut page breaks.
func BuildPDFDocumentHTML(md, customCSS, title string) string {
	baseCSS := `
@page { size: A4; margin: 14mm 12mm; }
* { box-sizing: border-box; }
body { font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; font-size: 10.5pt; line-height: 1.5; color: #082f49; margin: 0; }
h1 { font-size: 15pt; color: #0369a1; border-bottom: 2px solid #bae6fd; padding-bottom: 6px; margin-top: 0; page-break-after: avoid; }
h2 { font-size: 12pt; color: #0c4a6e; margin-top: 16px; page-break-after: avoid; }
h3 { font-size: 10.5pt; color: #0369a1; margin-top: 12px; page-break-after: avoid; }
table { width: 100%; border-collapse: collapse; table-layout: fixed; margin: 10px 0; page-break-inside: auto; }
thead { display: table-header-group; }
tr { page-break-inside: avoid; }
th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; vertical-align: top; word-break: break-word; font-size: 9.5pt; }
th { background: #e0f2fe; color: #0c4a6e; font-weight: 600; }
pre { background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 6px; padding: 8px 10px; white-space: pre-wrap; word-break: break-word; font-family: "JetBrains Mono", monospace; font-size: 8.5pt; }
code { font-family: "JetBrains Mono", monospace; font-size: 9pt; background: #f1f5f9; padding: 1px 4px; border-radius: 3px; }
ul, ol { padding-left: 20px; margin: 6px 0; }
hr { border: none; border-top: 1px solid #bae6fd; margin: 14px 0; }
`
	bodyHTML := MarkdownToHTML(md)
	if strings.TrimSpace(title) == "" {
		title = "Diptera Incident Report"
	}
	return fmt.Sprintf(`<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8"/>
  <title>%s</title>
  <style>%s
%s</style>
</head>
<body>
%s
</body>
</html>`, html.EscapeString(title), baseCSS, customCSS, bodyHTML)
}

// RenderEmailHTML injects escaped case fields and rendered HTML summary into the notification template.
func RenderEmailHTML(templateHTML, caseName, severity, summaryHTML string) string {
	tpl := strings.TrimSpace(templateHTML)
	if tpl == "" {
		tpl = "<h2>{{case_name}}</h2><p>Severity: <strong>{{severity}}</strong></p><div>{{summary_html}}</div>"
	}
	out := strings.ReplaceAll(tpl, "{{case_name}}", html.EscapeString(caseName))
	out = strings.ReplaceAll(out, "{{severity}}", html.EscapeString(severity))
	out = strings.ReplaceAll(out, "{{summary_html}}", summaryHTML)
	return out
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
