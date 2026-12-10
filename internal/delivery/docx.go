package delivery

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"strings"
)

const (
	contentTypesXML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`

	rootRelsXML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`

	docRelsXML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`

	stylesXML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/>
        <w:sz w:val="21"/>
        <w:color w:val="0F172A"/>
      </w:rPr>
    </w:rPrDefault>
    <w:pPrDefault>
      <w:pPr>
        <w:spacing w:after="100" w:line="276" w:lineRule="auto"/>
      </w:pPr>
    </w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="160" w:after="100"/><w:pBdr><w:bottom w:val="single" w:sz="8" w:space="4" w:color="BAE6FD"/></w:pBdr></w:pPr>
    <w:rPr><w:b/><w:sz w:val="32"/><w:color w:val="0369A1"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="180" w:after="80"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="26"/><w:color w:val="0C4A6E"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="140" w:after="60"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="22"/><w:color w:val="0369A1"/></w:rPr>
  </w:style>
</w:styles>`
)

type textRun struct {
	text   string
	bold   bool
	italic bool
	code   bool
}

// BuildReportDOCX converts Diptera incident Markdown into a standalone OOXML .docx binary
// supporting headings, pipe tables, lists, fenced code blocks, and inline formatting while preserving RAW IPs.
func BuildReportDOCX(md, title string) ([]byte, error) {
	bodyXML := renderMarkdownToWordBody(md, title)
	docXML := `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` + "\n" +
		`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
		`<w:body>` + bodyXML +
		`<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080"/></w:sectPr>` +
		`</w:body></w:document>`

	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	files := []struct {
		name string
		body string
	}{
		{name: "[Content_Types].xml", body: contentTypesXML},
		{name: "_rels/.rels", body: rootRelsXML},
		{name: "word/_rels/document.xml.rels", body: docRelsXML},
		{name: "word/styles.xml", body: stylesXML},
		{name: "word/document.xml", body: docXML},
	}
	for _, f := range files {
		w, err := zw.Create(f.name)
		if err != nil {
			_ = zw.Close()
			return nil, err
		}
		if _, err := w.Write([]byte(f.body)); err != nil {
			_ = zw.Close()
			return nil, err
		}
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func renderMarkdownToWordBody(md, title string) string {
	lines := strings.Split(strings.ReplaceAll(md, "\r\n", "\n"), "\n")
	var sb strings.Builder
	inCode := false
	var codeLines []string
	hasHeading := false

	for i := 0; i < len(lines); i++ {
		trimmed := strings.TrimSpace(lines[i])
		if strings.HasPrefix(trimmed, "# ") {
			hasHeading = true
			break
		}
	}
	if !hasHeading && strings.TrimSpace(title) != "" {
		sb.WriteString(writeStyledParagraph("Heading1", []textRun{{text: strings.TrimSpace(title), bold: true}}))
	}

	flushCode := func() {
		if len(codeLines) == 0 {
			return
		}
		sb.WriteString(`<w:p><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/><w:spacing w:before="80" w:after="100"/></w:pPr>`)
		for idx, ln := range codeLines {
			if idx > 0 {
				sb.WriteString(`<w:r><w:br/></w:r>`)
			}
			sb.WriteString(writeRunXML(textRun{text: ln, code: true}))
		}
		sb.WriteString(`</w:p>`)
		codeLines = nil
	}

	for i := 0; i < len(lines); i++ {
		line := lines[i]
		trimmed := strings.TrimSpace(line)

		if strings.HasPrefix(trimmed, "```") {
			if !inCode {
				inCode = true
				codeLines = nil
			} else {
				inCode = false
				flushCode()
			}
			continue
		}
		if inCode {
			codeLines = append(codeLines, line)
			continue
		}
		if trimmed == "" {
			continue
		}
		if trimmed == "---" || trimmed == "***" {
			sb.WriteString(`<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="CBD5E1"/></w:pBdr><w:spacing w:before="80" w:after="80"/></w:pPr></w:p>`)
			continue
		}
		if strings.HasPrefix(trimmed, "### ") {
			sb.WriteString(writeStyledParagraph("Heading3", parseInlineRuns(strings.TrimPrefix(trimmed, "### "))))
			continue
		}
		if strings.HasPrefix(trimmed, "## ") {
			sb.WriteString(writeStyledParagraph("Heading2", parseInlineRuns(strings.TrimPrefix(trimmed, "## "))))
			continue
		}
		if strings.HasPrefix(trimmed, "# ") {
			sb.WriteString(writeStyledParagraph("Heading1", parseInlineRuns(strings.TrimPrefix(trimmed, "# "))))
			continue
		}

		if strings.HasPrefix(trimmed, "|") && strings.HasSuffix(trimmed, "|") {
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
			sb.WriteString(writeWordTable(tableLines))
			continue
		}

		if strings.HasPrefix(trimmed, "- ") || strings.HasPrefix(trimmed, "* ") {
			runs := append([]textRun{{text: "• "}}, parseInlineRuns(strings.TrimSpace(trimmed[2:]))...)
			sb.WriteString(`<w:p><w:pPr><w:ind w:left="360" w:hanging="180"/><w:spacing w:after="60"/></w:pPr>`)
			for _, r := range runs {
				sb.WriteString(writeRunXML(r))
			}
			sb.WriteString(`</w:p>`)
			continue
		}

		if dot := strings.Index(trimmed, ". "); dot > 0 && dot <= 3 && isDigits(trimmed[:dot]) {
			runs := append([]textRun{{text: trimmed[:dot] + ". ", bold: true}}, parseInlineRuns(strings.TrimSpace(trimmed[dot+2:]))...)
			sb.WriteString(`<w:p><w:pPr><w:ind w:left="360" w:hanging="240"/><w:spacing w:after="60"/></w:pPr>`)
			for _, r := range runs {
				sb.WriteString(writeRunXML(r))
			}
			sb.WriteString(`</w:p>`)
			continue
		}

		sb.WriteString(writeStyledParagraph("", parseInlineRuns(trimmed)))
	}
	if inCode {
		flushCode()
	}
	return sb.String()
}

func writeStyledParagraph(styleID string, runs []textRun) string {
	var sb strings.Builder
	sb.WriteString("<w:p>")
	if styleID != "" {
		sb.WriteString(`<w:pPr><w:pStyle w:val="` + xmlEscape(styleID) + `"/></w:pPr>`)
	}
	for _, r := range runs {
		sb.WriteString(writeRunXML(r))
	}
	sb.WriteString("</w:p>")
	return sb.String()
}

func writeRunXML(r textRun) string {
	var pr strings.Builder
	if r.bold || r.italic || r.code {
		pr.WriteString("<w:rPr>")
		if r.code {
			pr.WriteString(`<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="18"/>`)
		}
		if r.bold {
			pr.WriteString("<w:b/>")
		}
		if r.italic {
			pr.WriteString("<w:i/>")
		}
		pr.WriteString("</w:rPr>")
	}
	return `<w:r>` + pr.String() + `<w:t xml:space="preserve">` + xmlEscape(r.text) + `</w:t></w:r>`
}

func writeWordTable(lines []string) string {
	if len(lines) == 0 {
		return ""
	}
	hasHeader := len(lines) > 1 && isSepRow(lines[1])
	var sb strings.Builder
	sb.WriteString(`<w:tbl><w:tblPr><w:tblW w:w="9746" w:type="dxa"/><w:tblBorders>`)
	for _, b := range []string{"top", "left", "bottom", "right", "insideH", "insideV"} {
		sb.WriteString(`<w:` + b + ` w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>`)
	}
	sb.WriteString(`</w:tblBorders></w:tblPr>`)

	writeRow := func(cells []string, isHdr bool) {
		sb.WriteString("<w:tr>")
		for _, c := range cells {
			sb.WriteString("<w:tc><w:tcPr>")
			if isHdr {
				sb.WriteString(`<w:shd w:val="clear" w:color="auto" w:fill="E0F2FE"/>`)
			}
			sb.WriteString(`<w:tcMar><w:top w:w="80" w:type="dxa"/><w:bottom w:w="80" w:type="dxa"/><w:left w:w="110" w:type="dxa"/><w:right w:w="110" w:type="dxa"/></w:tcMar></w:tcPr><w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr>`)
			for _, r := range parseInlineRuns(c) {
				if isHdr {
					r.bold = true
				}
				sb.WriteString(writeRunXML(r))
			}
			sb.WriteString("</w:p></w:tc>")
		}
		sb.WriteString("</w:tr>")
	}

	if hasHeader {
		writeRow(splitPipeCells(lines[0]), true)
	}
	startIdx := 0
	if hasHeader {
		startIdx = 2
	}
	for i := startIdx; i < len(lines); i++ {
		if isSepRow(lines[i]) {
			continue
		}
		writeRow(splitPipeCells(lines[i]), false)
	}
	sb.WriteString("</w:tbl>")
	return sb.String()
}

func splitPipeCells(line string) []string {
	raw := strings.TrimSuffix(strings.TrimPrefix(strings.TrimSpace(line), "|"), "|")
	parts := strings.Split(raw, "|")
	for i := range parts {
		parts[i] = strings.TrimSpace(parts[i])
	}
	return parts
}

func isSepRow(line string) bool {
	s := strings.TrimSpace(line)
	for _, r := range s {
		if r != '|' && r != '-' && r != ':' && r != ' ' {
			return false
		}
	}
	return strings.Contains(s, "-")
}

func parseInlineRuns(raw string) []textRun {
	if raw == "" {
		return nil
	}
	var runs []textRun
	i := 0
	var plain strings.Builder
	flushPlain := func() {
		if plain.Len() > 0 {
			runs = append(runs, textRun{text: plain.String()})
			plain.Reset()
		}
	}
	for i < len(raw) {
		if strings.HasPrefix(raw[i:], "**") {
			if end := strings.Index(raw[i+2:], "**"); end >= 0 {
				flushPlain()
				runs = append(runs, textRun{text: raw[i+2 : i+2+end], bold: true})
				i = i + 2 + end + 2
				continue
			}
		}
		if raw[i] == '`' {
			if end := strings.IndexByte(raw[i+1:], '`'); end >= 0 {
				flushPlain()
				runs = append(runs, textRun{text: raw[i+1 : i+1+end], code: true})
				i = i + 1 + end + 1
				continue
			}
		}
		if raw[i] == '*' {
			if end := strings.IndexByte(raw[i+1:], '*'); end > 0 {
				flushPlain()
				runs = append(runs, textRun{text: raw[i+1 : i+1+end], italic: true})
				i = i + 1 + end + 1
				continue
			}
		}
		plain.WriteByte(raw[i])
		i++
	}
	flushPlain()
	return runs
}

func xmlEscape(s string) string {
	var b bytes.Buffer
	_ = xml.EscapeText(&b, []byte(s))
	return b.String()
}
