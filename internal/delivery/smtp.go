package delivery

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/base64"
	"fmt"
	"net"
	"net/smtp"
	"strings"
	"time"
)

// SMTPConfig holds encrypted-secret-backed outbound mail settings and tenant recipient mappings.
type SMTPConfig struct {
	Host               string              `json:"host"`
	Port               int                 `json:"port"`
	Username           string              `json:"username"`
	Password           string              `json:"password"`
	FromAddress        string              `json:"fromAddress"`
	FromName           string              `json:"fromName"`
	UseTLS             bool                `json:"useTls"`
	RecipientsByTenant map[string][]string `json:"recipientsByTenant"`
}

// BuildMIMEMessage constructs an RFC 2046 multipart/mixed message with HTML body + base64 PDF attachment.
func BuildMIMEMessage(from, to []string, subject, htmlBody, pdfFilename string, pdfBytes []byte) []byte {
	boundary := "diptera_v3_boundary_4c89b2f1"
	if pdfFilename == "" {
		pdfFilename = "incident-report.pdf"
	}

	var buf bytes.Buffer
	buf.WriteString(fmt.Sprintf("From: %s\r\n", strings.Join(from, ", ")))
	buf.WriteString(fmt.Sprintf("To: %s\r\n", strings.Join(to, ", ")))
	buf.WriteString(fmt.Sprintf("Subject: %s\r\n", sanitizeHeader(subject)))
	buf.WriteString("MIME-Version: 1.0\r\n")
	buf.WriteString(fmt.Sprintf("Content-Type: multipart/mixed; boundary=%q\r\n\r\n", boundary))

	// HTML Body Part
	buf.WriteString(fmt.Sprintf("--%s\r\n", boundary))
	buf.WriteString("Content-Type: text/html; charset=\"UTF-8\"\r\n")
	buf.WriteString("Content-Transfer-Encoding: 8bit\r\n\r\n")
	buf.WriteString(htmlBody)
	buf.WriteString("\r\n\r\n")

	// PDF Attachment Part
	if len(pdfBytes) > 0 {
		buf.WriteString(fmt.Sprintf("--%s\r\n", boundary))
		buf.WriteString(fmt.Sprintf("Content-Type: application/pdf; name=%q\r\n", sanitizeHeader(pdfFilename)))
		buf.WriteString("Content-Transfer-Encoding: base64\r\n")
		buf.WriteString(fmt.Sprintf("Content-Disposition: attachment; filename=%q\r\n\r\n", sanitizeHeader(pdfFilename)))

		encoded := base64.StdEncoding.EncodeToString(pdfBytes)
		for i := 0; i < len(encoded); i += 76 {
			end := i + 76
			if end > len(encoded) {
				end = len(encoded)
			}
			buf.WriteString(encoded[i:end] + "\r\n")
		}
	}

	buf.WriteString(fmt.Sprintf("--%s--\r\n", boundary))
	return buf.Bytes()
}

// SendReportEmail dispatches the report email with PDF attachment.
// In sandboxMode it strictly validates recipients & builds MIME payload without opening any socket.
func SendReportEmail(
	ctx context.Context,
	cfg SMTPConfig,
	to []string,
	subject string,
	htmlBody string,
	pdfFilename string,
	pdfBytes []byte,
	sandboxMode bool,
) (string, bool, error) {
	if len(to) == 0 {
		return "", sandboxMode, fmt.Errorf("daftar penerima email tenant kosong")
	}
	fromAddr := strings.TrimSpace(cfg.FromAddress)
	if fromAddr == "" {
		fromAddr = strings.TrimSpace(cfg.Username)
	}
	if fromAddr == "" {
		fromAddr = "soc-noreply@diptera.local"
	}
	fromHeader := fromAddr
	if strings.TrimSpace(cfg.FromName) != "" {
		fromHeader = fmt.Sprintf("%s <%s>", sanitizeHeader(cfg.FromName), fromAddr)
	}

	msg := BuildMIMEMessage([]string{fromHeader}, to, subject, htmlBody, pdfFilename, pdfBytes)

	if sandboxMode {
		ref := fmt.Sprintf("sandbox:email:%s:%s", strings.Join(to, ","), pdfFilename)
		return ref, true, nil
	}
	if strings.TrimSpace(cfg.Host) == "" {
		return "", false, fmt.Errorf("SMTP host belum dikonfigurasi")
	}
	port := cfg.Port
	if port <= 0 {
		port = 587
	}
	addr := net.JoinHostPort(cfg.Host, fmt.Sprintf("%d", port))

	dialer := &net.Dialer{Timeout: 15 * time.Second}
	var conn net.Conn
	var err error
	if port == 465 || (cfg.UseTLS && port != 587) {
		conn, err = tls.DialWithDialer(dialer, "tcp", addr, &tls.Config{ServerName: cfg.Host})
	} else {
		conn, err = dialer.DialContext(ctx, "tcp", addr)
	}
	if err != nil {
		return "", false, fmt.Errorf("smtp dial %s: %w", addr, err)
	}

	c, err := smtp.NewClient(conn, cfg.Host)
	if err != nil {
		_ = conn.Close()
		return "", false, fmt.Errorf("smtp client: %w", err)
	}
	defer c.Close()

	if port != 465 {
		if ok, _ := c.Extension("STARTTLS"); ok {
			if err := c.StartTLS(&tls.Config{ServerName: cfg.Host}); err != nil {
				return "", false, fmt.Errorf("smtp starttls: %w", err)
			}
		}
	}
	if cfg.Username != "" {
		auth := smtp.PlainAuth("", cfg.Username, cfg.Password, cfg.Host)
		if err := c.Auth(auth); err != nil {
			return "", false, fmt.Errorf("smtp auth: %w", err)
		}
	}
	if err := c.Mail(fromAddr); err != nil {
		return "", false, fmt.Errorf("smtp MAIL FROM: %w", err)
	}
	for _, rcpt := range to {
		if err := c.Rcpt(strings.TrimSpace(rcpt)); err != nil {
			return "", false, fmt.Errorf("smtp RCPT TO %s: %w", rcpt, err)
		}
	}
	w, err := c.Data()
	if err != nil {
		return "", false, fmt.Errorf("smtp DATA: %w", err)
	}
	if _, err := w.Write(msg); err != nil {
		_ = w.Close()
		return "", false, err
	}
	if err := w.Close(); err != nil {
		return "", false, err
	}
	_ = c.Quit()
	return fmt.Sprintf("smtp:%s:%s", cfg.Host, strings.Join(to, ",")), false, nil
}

func sanitizeHeader(s string) string {
	return strings.NewReplacer("\r", "", "\n", "").Replace(strings.TrimSpace(s))
}
