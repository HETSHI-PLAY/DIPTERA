package pipeline

import (
	"fmt"
	"net/netip"
	"regexp"
	"strings"

	"github.com/HETSHI-PLAY/diptera/internal/enrich"
)

const EndOfDocumentMarker = "— end of document —"

var (
	defangDotRe   = regexp.MustCompile(`(\d{1,3})\s*\[\.\]\s*(\d{1,3})`)
	defangColonRe = regexp.MustCompile(`([0-9a-fA-F]{1,4})\s*\[:\]\s*([0-9a-fA-F:]{0,4})`)
	defangHttpRe  = regexp.MustCompile(`(?i)\bhxxp(s?)://`)
	bleedLineRe   = regexp.MustCompile(`(?i)(?:\.env\b|\.git\b|T1595\.002|directory\s+probing|directory\s+scanning|blokir\s+ip|block(?:ing)?\s+(?:client|proxy|source)\s+ip)`)
	clsHeaderRe     = regexp.MustCompile(`(?im)(\|\s*Klasifikasi\s*\|\s*)\*\*[^*]+\*\*(\s*\|)`)
	clsMeta4ColRe   = regexp.MustCompile(`(?im)(\|\s*\*\*Nama Agent\*\*\s*\|[^|\n]*\|\s*\*\*Klasifikasi\*\*\s*\|\s*)[^|\n]+(\s*\|)`)
	clsSection8Re   = regexp.MustCompile(`(?im)(Klasifikasi Final:\s*)\*\*[^*]+\*\*`)
	clsSection8Tbl  = regexp.MustCompile(`(?im)(\|\s*Klasifikasi Final\s*\|\s*)[^|\n]+(\s*\|)`)
)

// RenderTemplate substitutes {{key}} placeholders safely.
func RenderTemplate(tpl string, vars map[string]string) string {
	out := tpl
	for k, v := range vars {
		out = strings.ReplaceAll(out, "{{"+k+"}}", v)
	}
	return out
}

// BuildIOCTable formats extracted source IPs into the SOC LAB 5-column table using RAW IPs (zero defang).
func BuildIOCTable(ips []string, intelMap map[string]enrich.IPIntel) string {
	return BuildIOCTableWithHashes(ips, intelMap, nil, nil)
}

// BuildIOCTableWithHashes formats extracted source IPs and optional file hashes into the SOC LAB 5-column IoC table.
func BuildIOCTableWithHashes(ips []string, intelMap map[string]enrich.IPIntel, hashes []string, hashIntel map[string]enrich.HashIntel) string {
	var b strings.Builder
	b.WriteString("| Tipe IoC | Nilai | Negara (ASN) | AbuseIPDB | Keterangan |\n")
	b.WriteString("| :--- | :--- | :--- | :--- | :--- |\n")

	rowCount := 0
	for _, rawIP := range ips {
		addr, err := netip.ParseAddr(strings.TrimSpace(rawIP))
		if err != nil {
			continue
		}
		ipType := "IPv4"
		if addr.Is6() {
			ipType = "IPv6"
		}
		intel, ok := intelMap[addr.String()]
		geo := "Unknown (N/A)"
		scoreStr := "0%"
		note := "Observed Source IP"
		if ok {
			geo = fmt.Sprintf("%s (%s)", nonEmptyStr(intel.Country, "Unknown"), nonEmptyStr(intel.ASN, "N/A"))
			scoreStr = fmt.Sprintf("%d%%", intel.Score)
			switch intel.ReputationSource {
			case "private":
				note = "Internal / RFC-1918"
			case "cdn_edge":
				note = "CDN Edge (Non-Origin)"
			default:
				if intel.Score > 0 {
					note = fmt.Sprintf("Malicious Score (%s)", intel.ReputationSource)
				} else if intel.ReputationSource == "virustotal" {
					note = "Verified via VirusTotal"
				}
			}
		}
		b.WriteString(fmt.Sprintf("| %s | %s | %s | %s | %s |\n", ipType, addr.String(), geo, scoreStr, note))
		rowCount++
	}

	for _, rawHash := range hashes {
		h := strings.ToLower(strings.TrimSpace(rawHash))
		if h == "" {
			continue
		}
		hi, ok := hashIntel[h]
		hType := "File"
		rep := "VirusTotal: 0/0"
		note := "Observed File Hash"
		if ok {
			if hi.HashType != "" {
				hType = hi.HashType
			}
			if hi.TotalEngines > 0 {
				rep = fmt.Sprintf("VT: %d/%d", hi.Malicious, hi.TotalEngines)
			} else {
				rep = "VT: -"
			}
			if hi.MeaningfulName != "" && hi.Malicious > 0 {
				note = fmt.Sprintf("VirusTotal: %d malicious (%s)", hi.Malicious, hi.MeaningfulName)
			} else if hi.Malicious > 0 {
				note = fmt.Sprintf("VirusTotal: %d malicious detections", hi.Malicious)
			} else if hi.MeaningfulName != "" {
				note = fmt.Sprintf("File: %s (%s)", hi.MeaningfulName, hi.Source)
			} else if hi.Source == "virustotal" {
				note = "Clean / Undetected (VirusTotal)"
			}
		}
		b.WriteString(fmt.Sprintf("| Hash (%s) | %s | - | %s | %s |\n", hType, h, rep, note))
		rowCount++
	}

	if rowCount == 0 {
		b.WriteString("| - | Tidak ada IP eksternal | - | - | Event internal/sistem |\n")
	}
	return b.String()
}

// RefangIndicators restores any accidentally defanged IPv4/IPv6/URL strings to raw format.
func RefangIndicators(s string) string {
	out := s
	for i := 0; i < 4; i++ {
		next := defangDotRe.ReplaceAllString(out, "$1.$2")
		next = defangColonRe.ReplaceAllString(next, "$1:$2")
		if next == out {
			break
		}
		out = next
	}
	out = defangHttpRe.ReplaceAllString(out, "http$1://")
	return out
}

// BuildDeterministicReport produces a clean SOC LAB structured Markdown report used for
// sandbox dry-run or as a structured baseline template.
func BuildDeterministicReport(workspaceHeader string, ctx CaseContext, batch BatchParseResult, iocTable string) string {
	var b strings.Builder
	if strings.TrimSpace(workspaceHeader) != "" {
		b.WriteString(strings.TrimSpace(workspaceHeader))
		b.WriteString("\n\n")
	}

	b.WriteString("## 1. Ringkasan Insiden\n")
	if ctx.IsHTTP500 {
		b.WriteString(fmt.Sprintf("Terjadi anomali aplikasi (HTTP 500 Internal Server Error) pada host **%s** endpoint `%s` dengan User-Agent `%s`. Tidak ditemukan indikasi eksploitasi atau pemindaian berbahaya.\n\n",
			ctx.Host, nonEmptyStr(ctx.Endpoint, "/"), nonEmptyStr(ctx.UserAgent, "N/A")))
	} else {
		b.WriteString(fmt.Sprintf("Terdeteksi aktivitas **%s** terhadap host **%s** (%s).\n\n",
			ctx.DominantVector, ctx.Host, ctx.CorrelationSummary))
	}

	b.WriteString("## 2. Indikator of Compromise (IoC)\n")
	b.WriteString(iocTable)
	b.WriteString("\n")

	b.WriteString("## 3. Detail Alert\n")
	b.WriteString(fmt.Sprintf("- **Rule ID:** `%s`\n", nonEmptyStr(batch.Primary.RuleID, "-")))
	b.WriteString(fmt.Sprintf("- **Deskripsi:** %s\n", nonEmptyStr(batch.Primary.RuleDescription, ctx.DominantVector)))
	b.WriteString(fmt.Sprintf("- **Host Terdampak:** `%s`\n", ctx.Host))
	b.WriteString(fmt.Sprintf("- **Endpoint:** `%s`\n", nonEmptyStr(ctx.Endpoint, "-")))
	b.WriteString(fmt.Sprintf("- **User-Agent:** `%s`\n", nonEmptyStr(batch.Primary.UserAgent, "-")))
	b.WriteString(fmt.Sprintf("- **Total Event:** %d (%d unik)\n\n", batch.TotalInput, batch.UniqueCount))

	b.WriteString("## 5. Analisis Teknis\n")
	if ctx.IsHTTP500 {
		b.WriteString("Error HTTP 500 dipicu oleh kegagalan pemrosesan internal pada layanan backend/database aplikasi, bukan serangan pemindaian.\n\n")
	} else {
		b.WriteString(fmt.Sprintf("Berdasarkan korelasi %d event dan pengayaan IP-Intel, insiden dikategorikan sebagai `%s` dengan tingkat keparahan **%s**.\n\n",
			batch.UniqueCount, ctx.AlertCategory, ctx.Severity))
	}

	b.WriteString("## 7. Rekomendasi Penanganan\n")
	if ctx.IsHTTP500 {
		b.WriteString("- Eskalasi ke tim pengembang backend untuk memeriksa stack trace aplikasi dan koneksi database pada endpoint terkait.\n")
		b.WriteString("- Jangan melakukan pemblokiran IP klien/proxy karena tidak ditemukan pola serangan.\n\n")
	} else {
		b.WriteString("- Lakukan mitigasi pada WAF/firewall serta audit log autentikasi dan integritas file aplikasi.\n")
		b.WriteString("- Pantau aktivitas lanjutan dari indikator IP yang tercatat pada tabel IoC.\n\n")
	}

	b.WriteString("## 8. Kesimpulan\n")
	b.WriteString(fmt.Sprintf("Klasifikasi Final: **%s**\n\n%s\n", ctx.Classification, EndOfDocumentMarker))
	return b.String()
}

// CleanAndValidateMarkdown enforces raw IPs (no defang), Rule 31162 anti-template bleed guardrails,
// locked TP/FP classification consistency, and the end-of-document marker.
func CleanAndValidateMarkdown(raw string, ctx CaseContext, workspaceHeader string) (string, []string) {
	var warnings []string

	out := strings.TrimSpace(raw)
	if out == "" {
		warnings = append(warnings, "empty_ai_output_fallback")
		out = workspaceHeader
	}

	// 1. Re-fang any accidental [.] / [:] / hxxp
	refanged := RefangIndicators(out)
	if refanged != out {
		warnings = append(warnings, "refanged_indicators")
		out = refanged
	}

	// 2. Ensure workspace header prefix is present if missing
	if strings.TrimSpace(workspaceHeader) != "" && !strings.Contains(out, "| Klasifikasi |") && !strings.Contains(out, "**Klasifikasi**") {
		out = strings.TrimSpace(workspaceHeader) + "\n\n" + out
	}

	// 3. Rule 31162 / app_error anti-template bleed prevention
	if ctx.IsHTTP500 || ctx.AlertCategory == "app_error" {
		lines := strings.Split(out, "\n")
		kept := make([]string, 0, len(lines))
		strippedCount := 0
		for _, line := range lines {
			if bleedLineRe.MatchString(line) {
				strippedCount++
				continue
			}
			kept = append(kept, line)
		}
		if strippedCount > 0 {
			warnings = append(warnings, fmt.Sprintf("stripped_%d_bleed_lines_for_http500", strippedCount))
			out = strings.Join(kept, "\n")
		}
	}

	// 4. Enforce locked Classification in both header metadata table and Section 8
	lockedBold := fmt.Sprintf("**%s**", ctx.Classification)
	if clsMeta4ColRe.MatchString(out) {
		out = clsMeta4ColRe.ReplaceAllString(out, "${1}"+ctx.Classification+"${2}")
	} else if clsHeaderRe.MatchString(out) {
		out = clsHeaderRe.ReplaceAllString(out, "${1}"+lockedBold+"${2}")
	}
	if clsSection8Tbl.MatchString(out) {
		out = clsSection8Tbl.ReplaceAllString(out, "${1}"+ctx.Classification+"${2}")
	} else if clsSection8Re.MatchString(out) {
		out = clsSection8Re.ReplaceAllString(out, "${1}"+lockedBold)
	} else {
		out = strings.TrimRight(out, "\n") + fmt.Sprintf("\n\n## 8. Kesimpulan\nKlasifikasi Final: **%s**\n", ctx.Classification)
	}

	// 5. Ensure boundary marker
	if !strings.Contains(out, EndOfDocumentMarker) {
		out = strings.TrimRight(out, "\n") + "\n\n" + EndOfDocumentMarker + "\n"
	}

	return strings.TrimSpace(out) + "\n", warnings
}

func nonEmptyStr(s, fallback string) string {
	if strings.TrimSpace(s) == "" {
		return fallback
	}
	return strings.TrimSpace(s)
}
