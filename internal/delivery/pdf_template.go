package delivery

import (
	_ "embed"
	"encoding/base64"
	"fmt"
	"html"
	"regexp"
	"strconv"
	"strings"
	"unicode"
)

//go:embed assets/acad_csirt_logo.png
var acadCsirtLogoPNG []byte

var acadCsirtLogoBase64 string

func init() {
	acadCsirtLogoBase64 = base64.StdEncoding.EncodeToString(acadCsirtLogoPNG)
}

// PDFRenderBundle contains the multipart HTML documents matching n8n "Style HTML for PDF":
// index.html (body + maroon/slate CSS), header.html (banner + ACAD CSIRT logo),
// footer.html (confidentiality + page numbers), and gdoc_index.html (inline Times New Roman for GDoc).
type PDFRenderBundle struct {
	IndexHTML  string
	HeaderHTML string
	FooterHTML string
	GDocHTML   string
}

var (
	stripDocHeaderRe1 = regexp.MustCompile(`(?im)^\s*#\s*SECURITY OPERATIONS CENTER\s*[-—]\s*LEVEL 1 INCIDENT REPORT\s*(?:\r?\n)+`)
	stripDocHeaderRe2 = regexp.MustCompile(`(?im)^\s*\*{0,2}\s*INFOGUARD ACAD CSIRT\s*\|\s*RESTRICTED\s*\*{0,2}\s*(?:\r?\n)+`)
	stripDocHeaderRe3 = regexp.MustCompile(`(?im)^\s*\*{0,2}ACAD CSIRT\s*[-—]\s*CONFIDENTIAL\s*/\s*INTERNAL USE ONLY\*{0,2}\s*(?:\r?\n)+`)
	stripLeadingHRRe  = regexp.MustCompile(`^\s*---\s*(?:\r?\n)+`)
	stripEndMarkerRe  = regexp.MustCompile(`(?is)(?:\r?\n)+\s*[-—–]+\s*end of document\s*[-—–]+[\s\S]*$`)

	semanticBoldWrapRe = regexp.MustCompile(`^\*\*(.*?)\*\*$`)
	inlineHeadingRe    = regexp.MustCompile(`^(#{1,3})\s+(\S.*)$`)
	lonelyHashRe       = regexp.MustCompile(`^(#{1,3})\s*$`)
	indicatorSubRe     = regexp.MustCompile(`(?i)^[123]\.\s+(?:INDICATOR OF|INDIKATOR\s+(?:SERANGAN|AKTIVITAS|KOMPROMI))`)
	numberedHeadingRe  = regexp.MustCompile(`^\d+\.\s+([\p{L}0-9][\p{L}0-9\s\-/&,.()]*)$`)
	orderedItemRe      = regexp.MustCompile(`^(\d+)\.\s+(.*)$`)
	tableSepLineRe     = regexp.MustCompile(`^\|[\s\-:\r\n|]+\|$`)
	standaloneNoteRe   = regexp.MustCompile(`^\*([^*].*[^*])\*$`)
	escapedBrTagRe     = regexp.MustCompile(`(?i)&lt;br\s*/?&gt;`)

	gdocTokenRe = regexp.MustCompile(`(?i)(<table[^>]*>|</table>|<tr>|</tr>)`)
)

func acadClassificationHeader(workspace string) string {
	if strings.EqualFold(strings.TrimSpace(workspace), "soc") {
		return "ACAD CSIRT &mdash; CONFIDENTIAL / INTERNAL USE ONLY"
	}
	return "INFOGUARD ACAD CSIRT | RESTRICTED"
}

// cleanReportMarkdownForPDF strips duplicate report header banners and trailing end-of-document markers.
func cleanReportMarkdownForPDF(raw string) string {
	s := strings.ReplaceAll(raw, "\r\n", "\n")
	s = stripDocHeaderRe1.ReplaceAllString(s, "")
	s = stripDocHeaderRe2.ReplaceAllString(s, "")
	s = stripDocHeaderRe3.ReplaceAllString(s, "")
	s = stripLeadingHRRe.ReplaceAllString(s, "")
	s = stripEndMarkerRe.ReplaceAllString(s, "")
	return strings.TrimSpace(s)
}

func hasUpperLetter(s string) bool {
	hasLetter := false
	for _, r := range s {
		if unicode.IsLetter(r) {
			hasLetter = true
			if unicode.ToUpper(r) != r {
				return false
			}
		}
	}
	return hasLetter
}

func renderReportInline(raw string) string {
	esc := html.EscapeString(raw)
	esc = escapedBrTagRe.ReplaceAllString(esc, "<br/>")
	esc = inlineCodeRe.ReplaceAllString(esc, "<code>$1</code>")
	esc = inlineBoldRe.ReplaceAllString(esc, "<strong>$1</strong>")
	esc = inlineItalicRe.ReplaceAllString(esc, "<em>$1</em>")
	esc = strings.NewReplacer(
		`\#`, "#",
		`\-`, "-",
		`\~`, "~",
		`\.`, ".",
	).Replace(esc)
	return esc
}

func splitPipeTableCells(line string) []string {
	trimmed := strings.TrimPrefix(line, "|")
	trimmed = strings.TrimSuffix(trimmed, "|")
	parts := strings.Split(trimmed, "|")
	for i := range parts {
		parts[i] = strings.TrimSpace(parts[i])
	}
	return parts
}

func classifyReportTable(cells []string) string {
	parts := make([]string, 0, len(cells))
	for _, c := range cells {
		k := strings.ReplaceAll(c, "**", "")
		parts = append(parts, strings.ToLower(strings.TrimSpace(k)))
	}
	headerKey := strings.Join(parts, "|")
	switch {
	case strings.Contains(headerKey, "tipe ioc") && strings.Contains(headerKey, "abuseipdb"):
		return "ioc-table"
	case headerKey == "field|detail":
		return "detail-table"
	case headerKey == "parameter|status":
		return "conclusion-table"
	case strings.Contains(headerKey, "tanggal & waktu") && strings.Contains(headerKey, "sumber") && strings.Contains(headerKey, "target"):
		return "chronology-table"
	case strings.Contains(headerKey, "no.") && strings.Contains(headerKey, "rekomendasi"):
		return "rec-table"
	default:
		return "report-table"
	}
}

// convertReportMarkdownToHTML converts Diptera incident Markdown into semantic HTML matching n8n "Style HTML for PDF".
func convertReportMarkdownToHTML(md string) string {
	if strings.TrimSpace(md) == "" {
		return ""
	}
	rawLines := strings.Split(strings.ReplaceAll(md, "\r\n", "\n"), "\n")
	var out []string

	inCode := false
	var codeBuf []string
	inTable := false
	var tableBuf []string
	firstTableRendered := false
	inOL := false
	olStartNum := 1
	var olBuf []string
	inUL := false
	var ulBuf []string
	inSubsection := false

	flushCode := func() {
		if inCode {
			out = append(out, "<pre><code>"+strings.Join(codeBuf, "\n")+"</code></pre>")
			codeBuf = nil
			inCode = false
		}
	}
	flushOL := func() {
		if inOL {
			if olStartNum > 1 {
				out = append(out, fmt.Sprintf(`<ol start="%d">%s</ol>`, olStartNum, strings.Join(olBuf, "")))
			} else {
				out = append(out, "<ol>"+strings.Join(olBuf, "")+"</ol>")
			}
			olBuf = nil
			inOL = false
			olStartNum = 1
		}
	}
	flushUL := func() {
		if inUL {
			out = append(out, "<ul>"+strings.Join(ulBuf, "")+"</ul>")
			ulBuf = nil
			inUL = false
		}
	}
	flushLists := func() {
		flushOL()
		flushUL()
	}
	flushTable := func() {
		if inTable {
			tableBuf = append(tableBuf, "</tbody></table>")
			out = append(out, strings.Join(tableBuf, ""))
			tableBuf = nil
			inTable = false
			firstTableRendered = true
		}
	}
	closeSubsection := func() {
		if inSubsection {
			out = append(out, "</div>")
			inSubsection = false
		}
	}

	i := 0
	for i < len(rawLines) {
		rawLine := rawLines[i]
		line := strings.TrimSpace(rawLine)

		if strings.HasPrefix(line, "```") {
			flushLists()
			flushTable()
			if !inCode {
				inCode = true
				codeBuf = nil
			} else {
				flushCode()
			}
			i++
			continue
		}
		if inCode {
			codeBuf = append(codeBuf, html.EscapeString(rawLine))
			i++
			continue
		}

		semanticLine := line
		if m := semanticBoldWrapRe.FindStringSubmatch(line); len(m) == 2 {
			semanticLine = strings.TrimSpace(m[1])
		}

		// Sub-bagian indicator (e.g. "1. INDICATOR OF ATTACK", "2. INDICATOR OF COMPROMISE")
		if indicatorSubRe.MatchString(semanticLine) {
			flushLists()
			flushTable()
			closeSubsection()
			out = append(out, "<h3>"+renderReportInline(semanticLine)+"</h3>")
			out = append(out, `<div class="sub-content">`)
			inSubsection = true
			i++
			continue
		}

		// Numbered ALL-CAPS section heading (e.g. "**1. RINGKASAN INSIDEN**")
		if m := numberedHeadingRe.FindStringSubmatch(semanticLine); len(m) == 2 && hasUpperLetter(m[1]) {
			flushLists()
			flushTable()
			closeSubsection()
			out = append(out, "<h2>"+renderReportInline(semanticLine)+"</h2>")
			i++
			continue
		}

		// Inline Markdown heading (#, ##, ###)
		if m := inlineHeadingRe.FindStringSubmatch(line); len(m) == 3 {
			flushLists()
			flushTable()
			closeSubsection()
			lvl := len(m[1])
			out = append(out, fmt.Sprintf("<h%d>%s</h%d>", lvl, renderReportInline(m[2]), lvl))
			if lvl == 3 {
				out = append(out, `<div class="sub-content">`)
				inSubsection = true
			}
			i++
			continue
		}

		// Lonely heading hashes (e.g. "##" followed by title on the next non-empty line)
		if m := lonelyHashRe.FindStringSubmatch(line); len(m) == 2 {
			flushLists()
			flushTable()
			closeSubsection()
			lvl := len(m[1])
			j := i + 1
			for j < len(rawLines) {
				next := strings.TrimSpace(rawLines[j])
				if next == "" || lonelyHashRe.MatchString(next) {
					j++
					continue
				}
				break
			}
			if j < len(rawLines) {
				out = append(out, fmt.Sprintf("<h%d>%s</h%d>", lvl, renderReportInline(strings.TrimSpace(rawLines[j])), lvl))
				if lvl == 3 {
					out = append(out, `<div class="sub-content">`)
					inSubsection = true
				}
				i = j + 1
			} else {
				i++
			}
			continue
		}

		// GFM pipe tables
		if strings.HasPrefix(line, "|") && strings.HasSuffix(line, "|") {
			flushLists()
			if tableSepLineRe.MatchString(line) {
				i++
				continue
			}
			cells := splitPipeTableCells(line)
			if len(cells) == 2 && cells[0] == "*" {
				flushTable()
				out = append(out, `<div class="note">`+renderReportInline(cells[1])+`</div>`)
				i++
				if i < len(rawLines) && tableSepLineRe.MatchString(strings.TrimSpace(rawLines[i])) {
					i++
				}
				continue
			}
			if !inTable {
				inTable = true
				if !firstTableRendered {
					var rowSB strings.Builder
					rowSB.WriteString("<tr>")
					for _, c := range cells {
						rowSB.WriteString("<td>" + renderReportInline(c) + "</td>")
					}
					rowSB.WriteString("</tr>")
					tableBuf = append(tableBuf, `<table class="meta-table"><tbody>`, rowSB.String())
				} else {
					tblClass := classifyReportTable(cells)
					var headSB strings.Builder
					headSB.WriteString(fmt.Sprintf(`<table class="%s"><thead><tr>`, tblClass))
					for _, c := range cells {
						headSB.WriteString("<th>" + renderReportInline(c) + "</th>")
					}
					headSB.WriteString("</tr></thead><tbody>")
					tableBuf = append(tableBuf, headSB.String())
				}
			} else {
				var rowSB strings.Builder
				rowSB.WriteString("<tr>")
				for _, c := range cells {
					rowSB.WriteString("<td>" + renderReportInline(c) + "</td>")
				}
				rowSB.WriteString("</tr>")
				tableBuf = append(tableBuf, rowSB.String())
			}
			i++
			continue
		}

		flushTable()

		// Ordered list items (preserve explicit start numbering across interleaved tables)
		if m := orderedItemRe.FindStringSubmatch(line); len(m) == 3 {
			flushUL()
			if !inOL {
				inOL = true
				olStartNum = 1
				if parsed, nErr := strconv.Atoi(m[1]); nErr == nil && parsed > 1 {
					olStartNum = parsed
				}
			}
			olBuf = append(olBuf, "<li>"+renderReportInline(m[2])+"</li>")
			i++
			continue
		} else if inOL && line == "" {
			i++
			continue
		} else {
			flushOL()
		}

		// Unordered list items
		if strings.HasPrefix(line, "- ") || strings.HasPrefix(line, "* ") {
			inUL = true
			ulBuf = append(ulBuf, "<li>"+renderReportInline(strings.TrimSpace(line[2:]))+"</li>")
			i++
			continue
		} else if inUL && line == "" {
			i++
			continue
		} else {
			flushUL()
		}

		// Horizontal rule
		if line == "---" || line == "***" {
			out = append(out, "<hr/>")
			i++
			continue
		}

		// Standalone italic note
		if m := standaloneNoteRe.FindStringSubmatch(line); len(m) == 2 {
			out = append(out, `<div class="note">`+renderReportInline(m[1])+`</div>`)
			i++
			continue
		}

		if line != "" {
			out = append(out, "<p>"+renderReportInline(line)+"</p>")
		}
		i++
	}

	flushCode()
	flushLists()
	flushTable()
	closeSubsection()
	return strings.Join(out, "\n")
}

func convertHTMLToGdocHTML(formattedHTML, workspace string) string {
	classificationText := acadClassificationHeader(workspace)
	r := strings.NewReplacer(
		`<div class="sub-content">`, `<div style="margin-left: 20px; margin-bottom: 6px;">`,
		`<div class="note">`, `<div style="background-color: #f8fafc; border-left: 3px solid #9c3a48; padding: 10px 14px; margin: 14px 0; font-size: 9pt; color: #475569; font-style: italic;">`,
		`<p>`, `<p style="margin: 10px 0; text-align: justify; font-family: 'Times New Roman', serif; font-size: 10pt; line-height: 1.5;">`,
		`<h1>`, `<h1 style="font-weight: bold; font-family: 'Times New Roman', serif; font-size: 12pt; text-transform: uppercase; margin-top: 20px; margin-bottom: 8px;">`,
		`<h2>`, `<h2 style="font-weight: bold; font-family: 'Times New Roman', serif; font-size: 11pt; text-transform: uppercase; margin-top: 18px; margin-bottom: 8px;">`,
		`<h3>`, `<h3 style="font-weight: bold; font-family: 'Times New Roman', serif; font-size: 10pt; text-transform: uppercase; text-decoration: underline; margin-top: 14px; margin-bottom: 6px;">`,
		`<code>`, `<code style="font-family: 'Consolas', 'Courier New', monospace; font-size: 8.5pt; background-color: #f1f5f9; padding: 1px 4px; color: #7a1f2d; word-break: break-word;">`,
		`<li>`, `<li style="margin-bottom: 8px; font-family: 'Times New Roman', serif; font-size: 10pt;">`,
		`<th>`, `<th style="background-color: #efefef; font-weight: bold; padding: 8px; text-align: left; border: 1px solid black; word-break: break-word;">`,
	).Replace(formattedHTML)

	indices := gdocTokenRe.FindAllStringIndex(r, -1)
	var processed strings.Builder
	last := 0
	inTable := false
	isMeta := false
	rowIdx := 0

	processSegment := func(seg string) {
		if inTable && strings.TrimSpace(seg) != "" {
			if isMeta {
				tdCount := 0
				seg = strings.ReplaceAll(seg, "<td>", "@@GDOC_TD@@")
				for strings.Contains(seg, "@@GDOC_TD@@") {
					tdCount++
					repl := `<td style="background-color: #ffffff; padding: 8px; text-align: left; border: 1px solid black; vertical-align: top; width: 30%; word-break: break-word;">`
					if tdCount == 1 || tdCount == 3 {
						repl = `<td style="background-color: #efefef; font-weight: bold; padding: 8px; text-align: left; border: 1px solid black; vertical-align: top; width: 20%; word-break: break-word;">`
					}
					seg = strings.Replace(seg, "@@GDOC_TD@@", repl, 1)
				}
			} else {
				seg = strings.ReplaceAll(seg, "<td>", `<td style="padding: 8px; text-align: left; border: 1px solid black; vertical-align: top; word-break: break-word;">`)
			}
		}
		processed.WriteString(seg)
	}

	for _, loc := range indices {
		if loc[0] > last {
			processSegment(r[last:loc[0]])
		}
		tok := r[loc[0]:loc[1]]
		lowTok := strings.ToLower(tok)
		switch {
		case strings.Contains(lowTok, `<table class="meta-table">`):
			inTable = true
			isMeta = true
			rowIdx = 0
			processed.WriteString(`<table border="1" cellpadding="8" cellspacing="0" style="border-collapse: collapse; width: 100%; border: 1px solid black; font-family: 'Times New Roman', serif; font-size: 9pt;">`)
		case strings.HasPrefix(lowTok, "<table"):
			inTable = true
			isMeta = false
			rowIdx = 0
			processed.WriteString(`<table border="1" cellpadding="8" cellspacing="0" style="border-collapse: collapse; width: 100%; border: 1px solid black; font-family: 'Times New Roman', serif; font-size: 9pt;">`)
		case lowTok == "</table>":
			inTable = false
			processed.WriteString(tok)
		case lowTok == "<tr>" && inTable:
			rowIdx++
			bgColor := "#ffffff"
			if !isMeta && rowIdx > 1 && rowIdx%2 == 0 {
				bgColor = "#f2f2f2"
			}
			processed.WriteString(fmt.Sprintf(`<tr style="background-color: %s;">`, bgColor))
		default:
			processed.WriteString(tok)
		}
		last = loc[1]
	}
	if last < len(r) {
		processSegment(r[last:])
	}

	headerHTML := fmt.Sprintf(`
      <div style="font-family: 'Times New Roman', serif; text-align: left; margin-bottom: 20px;">
        <p style="font-weight: bold; font-size: 11pt; margin: 0; text-transform: uppercase;">SECURITY OPERATIONS CENTER &mdash; LEVEL 1 INCIDENT REPORT</p>
        <p style="font-size: 9pt; margin: 4px 0 0 0; color: #666666;">%s</p>
        <hr style="border: 0; border-bottom: 2px solid black; margin-top: 10px;" />
      </div>`, classificationText)

	footerHTML := `
      <div style="text-align: center; margin-top: 40px; color: #999999; font-size: 9pt; font-family: 'Times New Roman', serif;">
        &mdash; end of document &mdash;
      </div>`

	return fmt.Sprintf(`<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="font-family: 'Times New Roman', serif; font-size: 10pt; color: #000000; line-height: 1.5;">
    %s
    %s
    %s
</body>
</html>`, headerHTML, processed.String(), footerHTML)
}

// BuildACADReportBundle builds the 1:1 ACAD CSIRT maroon/black/white Gotenberg HTML bundle
// (index.html, header.html with embedded PNG logo, footer.html with page numbers, plus gdoc_index.html).
func BuildACADReportBundle(md, workspace, customCSS, title string) PDFRenderBundle {
	cleaned := cleanReportMarkdownForPDF(md)
	formattedHTML := convertReportMarkdownToHTML(cleaned)
	classificationText := acadClassificationHeader(workspace)
	if strings.TrimSpace(title) == "" {
		title = "Diptera Incident Report"
	}

	const acadCSS = `
    @page { size: A4; margin: 33mm 15mm 25mm 15mm; }
    * {
        -webkit-print-color-adjust: exact !important;
        print-color-adjust: exact !important;
        color-adjust: exact !important;
        box-sizing: border-box;
    }
    body {
        font-family: 'Segoe UI', Calibri, Arial, sans-serif;
        font-size: 10pt;
        color: #1e293b !important;
        line-height: 1.65;
        margin: 0;
    }
    h1, h2 {
        color: #ffffff !important;
        background-color: #7a1f2d !important;
        padding: 9px 14px;
        margin: 26px 0 14px;
        text-transform: uppercase;
        letter-spacing: 0.5px;
        border-radius: 3px;
        font-weight: 600;
        page-break-after: avoid;
        break-after: avoid;
    }
    h1 { font-size: 12.5pt; margin-top: 0; }
    h2 { font-size: 11pt; background-color: #9c3a48 !important; }

    h3 {
        font-size: 10pt;
        color: #0f172a !important;
        background: none;
        padding: 0;
        margin: 20px 0 10px 20px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.3px;
        text-decoration: underline;
        text-decoration-color: #9c3a48;
        text-decoration-thickness: 2px;
        text-underline-offset: 3px;
        page-break-after: avoid;
        break-after: avoid;
    }

    .sub-content {
        margin-left: 20px;
        margin-bottom: 6px;
    }

    p { margin: 10px 0; text-align: justify; }

    strong { color: inherit !important; }

    table {
        border-collapse: collapse;
        width: 100%;
        margin: 14px 0 20px;
        font-size: 9pt;
        box-shadow: 0 1px 3px rgba(15, 23, 42, 0.08);
        page-break-inside: auto;
    }
    thead { display: table-header-group; }
    tr {
        page-break-inside: avoid;
        break-inside: avoid;
    }
    table, p, td, th {
        word-break: break-word;
        overflow-wrap: break-word;
    }
    th, td {
        border: 1px solid #dde3ea;
        padding: 8px 12px;
        text-align: left;
        vertical-align: top;
    }
    th {
        background-color: #0f172a !important;
        color: #ffffff !important;
        font-weight: 600;
        font-size: 8.5pt;
        letter-spacing: 0.2px;
    }
    tr:nth-child(even) { background-color: #f8fafc !important; }

    table.meta-table { box-shadow: none; }
    table.meta-table tr { background-color: #ffffff !important; }
    table.meta-table td:nth-child(odd) {
        background-color: #0f172a !important;
        color: #ffffff !important;
        font-weight: 600;
        width: 20%;
    }
    table.meta-table td:nth-child(even) {
        background-color: #ffffff !important;
        color: #1e293b !important;
        width: 30%;
    }

    table.detail-table,
    table.conclusion-table,
    table.ioc-table,
    table.chronology-table {
        table-layout: fixed;
    }
    table.detail-table th:first-child,
    table.detail-table td:first-child,
    table.conclusion-table th:first-child,
    table.conclusion-table td:first-child {
        width: 28%;
    }
    table.ioc-table { font-size: 8.2pt; }
    table.ioc-table th:nth-child(1), table.ioc-table td:nth-child(1) { width: 10%; }
    table.ioc-table th:nth-child(2), table.ioc-table td:nth-child(2) { width: 18%; }
    table.ioc-table th:nth-child(3), table.ioc-table td:nth-child(3) { width: 21%; }
    table.ioc-table th:nth-child(4), table.ioc-table td:nth-child(4) { width: 17%; }
    table.ioc-table th:nth-child(5), table.ioc-table td:nth-child(5) { width: 34%; }
    table.chronology-table { font-size: 8.2pt; }
    table.rec-table th:first-child,
    table.rec-table td:first-child {
        width: 48px;
        white-space: nowrap;
        text-align: center;
    }

    code {
        background-color: #f1f5f9 !important;
        padding: 2px 6px;
        border-radius: 4px;
        font-family: 'Consolas', 'Courier New', monospace;
        font-size: 9pt;
        color: #7a1f2d !important;
    }
    pre {
        background-color: #f8fafc !important;
        border: 1px solid #cbd5e1;
        border-radius: 4px;
        padding: 8px 10px;
        white-space: pre-wrap;
        word-break: break-word;
        font-family: 'Consolas', 'Courier New', monospace;
        font-size: 8.5pt;
    }
    pre code {
        background: none !important;
        padding: 0;
        color: #0f172a !important;
    }

    ol, ul {
        margin: 10px 0 16px;
        padding-left: 22px;
    }
    ol li, ul li {
        margin-bottom: 8px;
        padding-left: 4px;
    }
    ol li::marker, ul li::marker {
        color: #7a1f2d !important;
        font-weight: 700;
    }

    hr {
        border: none;
        border-top: 1px solid #dde3ea;
        margin: 14px 0;
    }

    .note {
        background-color: #f8fafc !important;
        border-left: 3px solid #9c3a48;
        padding: 10px 14px;
        margin: 14px 0;
        font-size: 9pt;
        color: #475569 !important;
        font-style: italic;
        border-radius: 0 3px 3px 0;
    }

    .end-of-doc {
        text-align: center;
        margin-top: 44px;
        color: #94a3b8 !important;
        font-size: 9pt;
        letter-spacing: 0.5px;
    }
`

	indexHTML := fmt.Sprintf(`<!DOCTYPE html>
<html lang="id">
<head>
    <meta charset="utf-8"/>
    <title>%s</title>
    <style>%s
%s</style>
</head>
<body>
    %s
    <div class="end-of-doc">
        &mdash; end of document &mdash;
    </div>
</body>
</html>`, html.EscapeString(title), acadCSS, customCSS, formattedHTML)

	headerHTML := fmt.Sprintf(`<!DOCTYPE html>
<html>
<head>
<style>
  * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
</style>
</head>
<body style="margin:0; padding:0;">
    <table style="width:100%%; border-collapse:collapse; font-family:'Segoe UI', Arial, sans-serif;">
        <tr>
            <td style="background-color:#7a1f2d; color:#ffffff; padding:14px 20px; text-align:left; vertical-align:middle; width:70%%;">
                <div style="font-weight:700; font-size:11px; letter-spacing:0.6px;">SECURITY OPERATIONS CENTER &mdash; LEVEL 1 INCIDENT REPORT</div>
                <div style="font-size:8px; margin-top:4px; color:#f1c6cc; letter-spacing:0.4px;">%s</div>
            </td>
            <td style="background-color:#7a1f2d; padding:8px 20px; text-align:right; vertical-align:middle; width:30%%;">
                <img src="data:image/png;base64,%s" style="height:28px; display:inline-block; vertical-align:middle;" />
            </td>
        </tr>
    </table>
    <div style="border-bottom:3px solid #0f172a; margin-top:6px;"></div>
</body>
</html>`, classificationText, acadCsirtLogoBase64)

	footerHTML := `<!DOCTYPE html>
<html>
<head></head>
<body style="margin:0; padding:0;">
    <table style="width:100%; border-collapse:collapse; font-family:'Segoe UI', Arial, sans-serif; font-size:8pt; color:#64748b;">
        <tr>
            <td style="width:50%; text-align:left; padding:6px 0 0 15mm; border-top:1px solid #cbd5e1;">ACAD CSIRT &mdash; Dokumen Rahasia Internal</td>
            <td style="width:50%; text-align:right; padding:6px 15mm 0 0; border-top:1px solid #cbd5e1;">Halaman&nbsp;<span class="pageNumber"></span>&nbsp;dari&nbsp;<span class="totalPages"></span></td>
        </tr>
    </table>
</body>
</html>`

	return PDFRenderBundle{
		IndexHTML:  indexHTML,
		HeaderHTML: headerHTML,
		FooterHTML: footerHTML,
		GDocHTML:   convertHTMLToGdocHTML(formattedHTML, workspace),
	}
}
