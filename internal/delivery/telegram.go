package delivery

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// TelegramClient dispatches operational notifications via Telegram Bot API.
type TelegramClient struct {
	baseURL    string
	httpClient *http.Client
}

// NewTelegramClient creates a Telegram Bot API client.
func NewTelegramClient(baseURL string) *TelegramClient {
	if strings.TrimSpace(baseURL) == "" {
		baseURL = "https://api.telegram.org"
	}
	return &TelegramClient{
		baseURL:    strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		httpClient: &http.Client{Timeout: 10 * time.Second},
	}
}

// SendMessage delivers a Telegram message or returns a simulated stub in sandboxMode.
func (t *TelegramClient) SendMessage(ctx context.Context, botToken, chatID, text string, sandboxMode bool) (string, bool, error) {
	if sandboxMode {
		preview := strings.ReplaceAll(strings.TrimSpace(text), "\n", " ")
		if len(preview) > 80 {
			preview = preview[:80] + "..."
		}
		return "sandbox:telegram:" + preview, true, nil
	}
	if strings.TrimSpace(botToken) == "" || strings.TrimSpace(chatID) == "" {
		return "", false, fmt.Errorf("botToken atau chatId Telegram belum dikonfigurasi")
	}

	u := fmt.Sprintf("%s/bot%s/sendMessage", t.baseURL, strings.TrimSpace(botToken))
	payload, _ := json.Marshal(map[string]any{
		"chat_id":                  chatID,
		"text":                     text,
		"disable_web_page_preview": true,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u, bytes.NewReader(payload))
	if err != nil {
		return "", false, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := t.httpClient.Do(req)
	if err != nil {
		return "", false, err
	}
	defer resp.Body.Close()

	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 128*1024))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", false, fmt.Errorf("telegram HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	return fmt.Sprintf("telegram:%s", chatID), false, nil
}
