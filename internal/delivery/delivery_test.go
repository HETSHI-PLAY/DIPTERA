package delivery

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestMarkdownToHTMLAndHardCutPDFPreservesRawIP(t *testing.T) {
	md := "# Laporan Insiden\n\n<script>alert(1)</script>\n\n| IP | Aksi |\n| --- | --- |\n| 185.220.101.44 | Blokir |\n\n- **Status:** True Positive"
	htmlOut := BuildPDFDocumentHTML(md, "", "Test Case")

	if !strings.Contains(htmlOut, "185.220.101.44") {
		t.Fatalf("expected raw IP preserved, got %s", htmlOut)
	}
	if strings.Contains(htmlOut, "[.]") {
		t.Fatalf("unexpected defanged IP in HTML output")
	}
	if strings.Contains(htmlOut, "<script>alert(1)</script>") {
		t.Fatalf("unescaped script tag in HTML output")
	}
	if !strings.Contains(htmlOut, "@page { size: A4;") || !strings.Contains(htmlOut, "page-break-inside: avoid") {
		t.Fatalf("missing hard-cut PDF CSS rules")
	}
}

func TestGotenbergClientConvertHTML(t *testing.T) {
	var seenFilename string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/forms/chromium/convert/html" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		if err := r.ParseMultipartForm(10 << 20); err != nil {
			t.Fatal(err)
		}
		files := r.MultipartForm.File["files"]
		if len(files) > 0 {
			seenFilename = files[0].Filename
		}
		w.Header().Set("Content-Type", "application/pdf")
		_, _ = w.Write([]byte("%PDF-1.7\n%mock\n"))
	}))
	defer srv.Close()

	c := NewGotenbergClient(srv.URL)
	pdf, sim, err := c.ConvertHTML(context.Background(), "<html><body>ok</body></html>", false)
	if err != nil {
		t.Fatalf("ConvertHTML failed: %v", err)
	}
	if sim || seenFilename != "index.html" || !strings.HasPrefix(string(pdf), "%PDF-") {
		t.Fatalf("unexpected ConvertHTML result: sim=%v file=%q len=%d", sim, seenFilename, len(pdf))
	}
}

func TestBuildACADReportBundleParity(t *testing.T) {
	md := `# SECURITY OPERATIONS CENTER — LEVEL 1 INCIDENT REPORT
**INFOGUARD ACAD CSIRT | RESTRICTED**
---

| Tiket | SGU-0042 | IRIS ID | #412 |
| Tenant | sgu | Klasifikasi | **True Positive** |

**1. RINGKASAN INSIDEN**

Terjadi upaya brute force.

1. INDICATOR OF ATTACK
| Field | Detail |
| --- | --- |
| Source IP | 185.220.101.44 |

| Tipe IoC | Nilai | Negara (ASN) | AbuseIPDB | Keterangan |
| :--- | :--- | :--- | :--- | :--- |
| IPv4 | 185.220.101.44 | DE (AS205100) | 100% | Malicious Score |

| * | Catatan: Validasi reputasi dan geolokasi IP diverifikasi melalui AbuseIPDB dan VirusTotal. |
| :---- | :---- |

**8. KESIMPULAN**
| Parameter | Status |
| --- | --- |
| Klasifikasi Final | True Positive |

— end of document —`

	asoc := BuildACADReportBundle(md, "asoc", "", "Incident Test")
	for _, want := range []string{
		`#7a1f2d`,
		`table class="meta-table"`,
		`table class="detail-table"`,
		`table class="ioc-table"`,
		`table class="conclusion-table"`,
		`<div class="note">Catatan: Validasi reputasi`,
		`<h3>1. INDICATOR OF ATTACK</h3>`,
		`<div class="sub-content">`,
		`<div class="end-of-doc">`,
		`185.220.101.44`,
	} {
		if !strings.Contains(asoc.IndexHTML, want) {
			t.Fatalf("expected %q in IndexHTML", want)
		}
	}
	if strings.Count(asoc.IndexHTML, "end of document") != 1 {
		t.Fatalf("expected duplicate end of document marker stripped cleanly")
	}
	if !strings.Contains(asoc.HeaderHTML, "INFOGUARD ACAD CSIRT | RESTRICTED") || !strings.Contains(asoc.HeaderHTML, "data:image/png;base64,") {
		t.Fatalf("expected ASOC banner & embedded logo PNG in HeaderHTML")
	}
	if !strings.Contains(asoc.FooterHTML, `class="pageNumber"`) || !strings.Contains(asoc.FooterHTML, `class="totalPages"`) {
		t.Fatalf("expected Gotenberg pageNumber/totalPages in FooterHTML")
	}
	if !strings.Contains(asoc.GDocHTML, `Times New Roman`) || !strings.Contains(asoc.GDocHTML, `background-color: #efefef`) {
		t.Fatalf("expected Times New Roman inline styles in GDocHTML")
	}

	soc := BuildACADReportBundle(md, "soc", "", "SOC Case")
	if !strings.Contains(soc.HeaderHTML, "ACAD CSIRT &mdash; CONFIDENTIAL / INTERNAL USE ONLY") {
		t.Fatalf("expected SOC classification banner in HeaderHTML")
	}
}

func TestGotenbergClientConvertHTMLBundle(t *testing.T) {
	seenFiles := map[string]bool{}
	var seenMarginTop, seenMarginLeft, seenMedia string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseMultipartForm(10 << 20); err != nil {
			t.Fatal(err)
		}
		for _, fh := range r.MultipartForm.File["files"] {
			seenFiles[fh.Filename] = true
		}
		seenMarginTop = r.FormValue("marginTop")
		seenMarginLeft = r.FormValue("marginLeft")
		seenMedia = r.FormValue("emulatedMediaType")
		w.Header().Set("Content-Type", "application/pdf")
		_, _ = w.Write([]byte("%PDF-1.7\n%bundle\n"))
	}))
	defer srv.Close()

	c := NewGotenbergClient(srv.URL)
	bundle := BuildACADReportBundle("**1. RINGKASAN INSIDEN**\n\nTest", "asoc", "", "Bundle Test")
	pdf, sim, err := c.ConvertHTMLBundle(context.Background(), bundle, false)
	if err != nil || sim || !strings.HasPrefix(string(pdf), "%PDF-") {
		t.Fatalf("ConvertHTMLBundle failed: err=%v sim=%v len=%d", err, sim, len(pdf))
	}
	for _, f := range []string{"index.html", "header.html", "footer.html"} {
		if !seenFiles[f] {
			t.Fatalf("missing multipart file %q in Gotenberg request", f)
		}
	}
	if seenMarginTop != "33mm" || seenMarginLeft != "20mm" || seenMedia != "print" {
		t.Fatalf("unexpected Gotenberg margins/media: top=%q left=%q media=%q", seenMarginTop, seenMarginLeft, seenMedia)
	}
}

func TestSendReportEmailSandboxBuildsMIMENoDial(t *testing.T) {
	mime := BuildMIMEMessage(
		[]string{"soc@example.com"},
		[]string{"client@example.com"},
		"[HIGH] Alert Test",
		"<p>Laporan siap</p>",
		"case-1.pdf",
		[]byte("%PDF-1.4\nmock"),
	)
	raw := string(mime)
	if !strings.Contains(raw, "multipart/mixed") || !strings.Contains(raw, "application/pdf; name=\"case-1.pdf\"") {
		t.Fatalf("invalid MIME payload:\n%s", raw)
	}

	ref, sim, err := SendReportEmail(context.Background(), SMTPConfig{}, []string{"c@tenant.id"}, "Test", "<p>Hi</p>", "r.pdf", []byte("%PDF-1.4"), true)
	if err != nil || !sim || !strings.Contains(ref, "sandbox:email:") {
		t.Fatalf("unexpected sandbox email result: ref=%q sim=%v err=%v", ref, sim, err)
	}
}

func TestGoogleOAuthRefreshDriveAndSheets(t *testing.T) {
	var refreshCalls, driveSearchCalls, drivePatchCalls, sheetsAppendCalls, sheetsSortCalls atomic.Int32

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/token":
			refreshCalls.Add(1)
			_, _ = w.Write([]byte(`{"access_token":"fresh-tok-123","expires_in":3600,"token_type":"Bearer"}`))
		case "/drive/v3/files":
			driveSearchCalls.Add(1)
			_, _ = w.Write([]byte(`{"files":[{"id":"file-99","name":"PETRA-0001 - Case"}]}`))
		case "/upload/drive/v3/files/file-99":
			drivePatchCalls.Add(1)
			_, _ = w.Write([]byte(`{"id":"file-99","webViewLink":"https://drive.google.com/file/d/file-99/view"}`))
		case "/v4/spreadsheets/sheet123/values/MTTD!A:I:append":
			sheetsAppendCalls.Add(1)
			body, _ := io.ReadAll(r.Body)
			var p struct {
				Values [][]string `json:"values"`
			}
			_ = json.Unmarshal(body, &p)
			if len(p.Values) != 1 || len(p.Values[0]) != 9 {
				t.Fatalf("expected 9-col row, got %+v", p.Values)
			}
			_, _ = w.Write([]byte(`{"updates":{"updatedRows":1}}`))
		case "/v4/spreadsheets/sheet123":
			_, _ = w.Write([]byte(`{"sheets":[{"properties":{"sheetId":42,"title":"MTTD"}}]}`))
		case "/v4/spreadsheets/sheet123:batchUpdate":
			sheetsSortCalls.Add(1)
			_, _ = w.Write([]byte(`{}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	mgr := NewGoogleOAuthManager(nil)
	mgr.SetEndpoints(srv.URL+"/auth", srv.URL+"/token", srv.URL+"/userinfo")
	_ = mgr.SaveClientConfig(context.Background(), GoogleOAuthClientConfig{
		ClientID: "cid", ClientSecret: "csec", RedirectURI: "http://localhost/cb",
	}, "admin")
	_ = mgr.SaveTokens(context.Background(), GoogleOAuthTokens{
		AccessToken:  "expired-tok",
		RefreshToken: "refresh-abc",
		Expiry:       time.Now().Add(-5 * time.Minute),
	}, "admin")

	tok, err := mgr.GetAccessToken(context.Background())
	if err != nil || tok != "fresh-tok-123" || refreshCalls.Load() != 1 {
		t.Fatalf("OAuth auto-refresh failed: tok=%q err=%v calls=%d", tok, err, refreshCalls.Load())
	}

	drv := NewGoogleDriveClient(srv.URL)
	fid, url, sim, err := drv.UpsertGoogleDoc(context.Background(), tok, "folder-1", "PETRA-0001 - Case", "<h1>Hi</h1>", false)
	if err != nil || sim || fid != "file-99" || !strings.Contains(url, "file-99") || drivePatchCalls.Load() != 1 {
		t.Fatalf("Drive upsert failed: fid=%q url=%q err=%v search=%d patch=%d", fid, url, err, driveSearchCalls.Load(), drivePatchCalls.Load())
	}

	sh := NewGoogleSheetsClient(srv.URL)
	row := FormatMTTDRow(MTTDRow{
		WazuhID:        "wz-1",
		Tenant:         "petra",
		WazuhTimestamp: time.Now().Add(-2 * time.Minute),
		DetectedTime:   time.Now().Add(-1 * time.Minute),
		IRISCaseID:     "901",
		IRISClosedTime: time.Now(),
	})
	ref, sim, err := sh.AppendAndSort(context.Background(), tok, "sheet123", "MTTD", row, false)
	if err != nil || sim || !strings.Contains(ref, "sheet123") || sheetsAppendCalls.Load() != 1 || sheetsSortCalls.Load() != 1 {
		t.Fatalf("Sheets append+sort failed: ref=%q err=%v app=%d sort=%d", ref, err, sheetsAppendCalls.Load(), sheetsSortCalls.Load())
	}
}

func TestTelegramAndIdempotencyKey(t *testing.T) {
	k1 := IdempotencyKey("run_1", "email_smtp", "1001")
	k2 := IdempotencyKey("run_1", "email_smtp", "1001")
	k3 := IdempotencyKey("run_1", "gdoc_drive", "1001")
	if k1 != k2 || k1 == k3 || len(k1) != 32 {
		t.Fatalf("unexpected IdempotencyKey behavior: k1=%s k2=%s k3=%s", k1, k2, k3)
	}

	tg := NewTelegramClient("")
	ref, sim, err := tg.SendMessage(context.Background(), "", "", "Alert Non-TP test", true)
	if err != nil || !sim || !strings.Contains(ref, "sandbox:telegram:") {
		t.Fatalf("unexpected sandbox Telegram result: ref=%q sim=%v err=%v", ref, sim, err)
	}
}

func TestBuildReportDOCXPreservesRawIPAndTables(t *testing.T) {
	md := "# Laporan Insiden ASOC\n\n| IP Sumber | Klasifikasi |\n| --- | --- |\n| 185.220.101.44 | **True Positive** |\n\n- Tindak lanjut `iptables` selesai."
	docxBytes, err := BuildReportDOCX(md, "Fallback Title")
	if err != nil {
		t.Fatalf("BuildReportDOCX failed: %v", err)
	}
	if len(docxBytes) < 100 || string(docxBytes[:2]) != "PK" {
		t.Fatalf("expected valid zip/docx header")
	}

	zr, err := zip.NewReader(bytes.NewReader(docxBytes), int64(len(docxBytes)))
	if err != nil {
		t.Fatalf("open docx zip failed: %v", err)
	}
	var docXML string
	for _, f := range zr.File {
		if f.Name == "word/document.xml" {
			rc, err := f.Open()
			if err != nil {
				t.Fatal(err)
			}
			b, _ := io.ReadAll(rc)
			_ = rc.Close()
			docXML = string(b)
		}
	}
	if docXML == "" {
		t.Fatalf("missing word/document.xml inside docx")
	}
	if !strings.Contains(docXML, "185.220.101.44") || !strings.Contains(docXML, "<w:tbl>") || !strings.Contains(docXML, "Laporan Insiden ASOC") {
		t.Fatalf("expected table, heading, and raw IP in word/document.xml, got: %s", docXML)
	}
}

func TestRenderEmailAndTelegramTemplatesN8nParity(t *testing.T) {
	md := "#SECURITY OPERATIONS CENTER - LEVEL 1 INCIDENT REPORT  \n**ACAD CSIRT - CONFIDENTIAL / INTERNAL USE ONLY**\n---\n\n| Nomor Tiket | ASOC-01 | Severity | High |\n| :---- | :---- | :---- | :---- |\n| **Tanggal & Waktu** | 11 Des 2026 09:00 WIB | **Status** | Closed |\n| **Organisasi Target** | SGU | **Sumber Deteksi** | Wazuh SIEM |\n| **Nama Agent** | web-01 (10.1.1.5) | **Klasifikasi** | True Positive |\n\n**1. RINGKASAN INSIDEN**\n\nSerangan SQLi terdeteksi dari 185.220.101.45.\n\n**2. DETAIL ALERT**\n\n| Field | Detail |\n| --- | --- |\n| Rule ID | 31104 |\n\n**4. INDIKATOR SERANGAN DAN KOMPROMI**\n**1. INDIKATOR SERANGAN (IOA)**\n\n| Tipe IoA | Nilai | Keterangan |\n| --- | --- | --- |\n| Path | `/login` | Target |\n\n**2. INDIKATOR KOMPROMI (IOC)**\n\n| Tipe IoC | Nilai | Negara (ASN) | AbuseIPDB | Keterangan |\n| --- | --- | --- | --- | --- |\n| IPv4 | 185.220.101.45 | DE (AS205) | **98%** | Malicious |\n\n— end of document —"

	host, dateRange := ExtractHeaderMetaFromMarkdown(md)
	if host != "web-01 (10.1.1.5)" || dateRange != "11 Des 2026 09:00 WIB" {
		t.Fatalf("unexpected extracted header meta: host=%q date=%q", host, dateRange)
	}
	sec1 := ExtractExecutiveSummary(md)
	if !strings.Contains(sec1, "185.220.101.45") || strings.Contains(sec1, "DETAIL ALERT") {
		t.Fatalf("unexpected section 1 summary: %q", sec1)
	}

	emailTpl := `<p>Dear {{client_name}}</p><p>{{email_summary}}</p><span style="background-color: {{severity_bg}}; color: {{severity_text}}">{{severity}}</span><div>{{date_identified}} {{ticket_number}} {{case_id}}</div>`
	outEmail := RenderEmailTemplate(emailTpl, EmailTemplateData{
		CaseName:       "[HIGH] SQLi on web-01",
		Severity:       "High",
		Classification: "True Positive",
		Ticket:         "ASOC-01",
		Tenant:         "SGU",
		Workspace:      "asoc",
		Host:           host,
		DateRange:      dateRange,
		IRISCaseID:     "3789",
		Summary:        sec1,
	})
	for _, want := range []string{"Dear SGU", "185.220.101.45", "#fff7ed", "#c2410c", "ASOC-01", "3789", "11 Des 2026 09:00 WIB"} {
		if !strings.Contains(outEmail, want) {
			t.Fatalf("missing %q in rendered email: %s", want, outEmail)
		}
	}

	tgOut := RenderTelegramTemplate(`[Diptera {{workspace}}] {{case_name}} | {{ticket_number}} | #{{iris_case_id}}`, EmailTemplateData{
		Workspace:  "asoc",
		CaseName:   "[HIGH] SQLi on web-01",
		Ticket:     "ASOC-01",
		IRISCaseID: "3789",
	})
	if tgOut != "[Diptera ASOC] [HIGH] SQLi on web-01 | ASOC-01 | #3789" {
		t.Fatalf("unexpected telegram rendering: %q", tgOut)
	}

	bundle := BuildACADReportBundle(md, "asoc", "", "Preview")
	for _, wantHTML := range []string{
		"<h2>4. INDIKATOR SERANGAN DAN KOMPROMI</h2>",
		"<h3>1. INDIKATOR SERANGAN (IOA)</h3>",
		"<h3>2. INDIKATOR KOMPROMI (IOC)</h3>",
	} {
		if !strings.Contains(bundle.IndexHTML, wantHTML) {
			t.Fatalf("expected %s in ACAD HTML: %s", wantHTML, bundle.IndexHTML)
		}
	}
}
