package delivery

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"strings"
	"time"
)

// GoogleDriveClient uploads and updates Google Docs & Raw Alert JSON files in tenant folders.
type GoogleDriveClient struct {
	baseURL    string
	httpClient *http.Client
}

// NewGoogleDriveClient creates a Google Drive REST v3 client.
func NewGoogleDriveClient(baseURL string) *GoogleDriveClient {
	if strings.TrimSpace(baseURL) == "" {
		baseURL = "https://www.googleapis.com"
	}
	return &GoogleDriveClient{
		baseURL:    strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		httpClient: &http.Client{Timeout: 30 * time.Second},
	}
}

// UpsertGoogleDoc finds an existing Google Doc in folderID by exact title or creates a new one from HTML.
func (d *GoogleDriveClient) UpsertGoogleDoc(
	ctx context.Context,
	accessToken string,
	folderID string,
	title string,
	htmlContent string,
	sandboxMode bool,
) (fileID string, webURL string, simulated bool, err error) {
	if sandboxMode {
		safe := strings.ReplaceAll(strings.TrimSpace(title), " ", "_")
		return "sandbox-gdoc-" + safe, fmt.Sprintf("sandbox:gdoc:%s/%s", folderID, title), true, nil
	}
	return d.upsertFile(ctx, accessToken, folderID, title, "application/vnd.google-apps.document", "text/html", []byte(htmlContent))
}

// UpsertRawAlertJSON uploads or updates the sanitized raw alert JSON file in the tenant raw folder.
func (d *GoogleDriveClient) UpsertRawAlertJSON(
	ctx context.Context,
	accessToken string,
	folderID string,
	fileName string,
	rawJSON string,
	sandboxMode bool,
) (fileID string, webURL string, simulated bool, err error) {
	if sandboxMode {
		return "sandbox-raw-" + fileName, fmt.Sprintf("sandbox:raw_alert:%s/%s", folderID, fileName), true, nil
	}
	return d.upsertFile(ctx, accessToken, folderID, fileName, "application/json", "application/json", []byte(rawJSON))
}

func (d *GoogleDriveClient) upsertFile(
	ctx context.Context,
	accessToken string,
	folderID string,
	name string,
	targetMime string,
	sourceMime string,
	content []byte,
) (string, string, bool, error) {
	if strings.TrimSpace(accessToken) == "" {
		return "", "", false, fmt.Errorf("access token Google kosong")
	}
	if strings.TrimSpace(folderID) == "" {
		return "", "", false, fmt.Errorf("folder ID Google Drive kosong")
	}

	existingID, _ := d.findExistingFile(ctx, accessToken, folderID, name, targetMime)

	meta := map[string]any{
		"name":     name,
		"mimeType": targetMime,
	}
	method := http.MethodPost
	endpoint := d.baseURL + "/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,webViewLink"
	if existingID != "" {
		method = http.MethodPatch
		endpoint = d.baseURL + "/upload/drive/v3/files/" + existingID + "?uploadType=multipart&supportsAllDrives=true&fields=id,webViewLink"
	} else {
		meta["parents"] = []string{folderID}
	}

	var body bytes.Buffer
	mw := multipart.NewWriter(&body)

	metaHdr := make(textproto.MIMEHeader)
	metaHdr.Set("Content-Type", "application/json; charset=UTF-8")
	metaPart, err := mw.CreatePart(metaHdr)
	if err != nil {
		return "", "", false, err
	}
	metaBytes, _ := json.Marshal(meta)
	_, _ = metaPart.Write(metaBytes)

	dataHdr := make(textproto.MIMEHeader)
	dataHdr.Set("Content-Type", sourceMime)
	dataPart, err := mw.CreatePart(dataHdr)
	if err != nil {
		return "", "", false, err
	}
	_, _ = dataPart.Write(content)
	_ = mw.Close()

	req, err := http.NewRequestWithContext(ctx, method, endpoint, &body)
	if err != nil {
		return "", "", false, err
	}
	req.Header.Set("Authorization", "Bearer "+accessToken)
	req.Header.Set("Content-Type", "multipart/related; boundary="+mw.Boundary())

	resp, err := d.httpClient.Do(req)
	if err != nil {
		return "", "", false, err
	}
	defer resp.Body.Close()

	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1024*1024))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", "", false, fmt.Errorf("drive upload HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	var res struct {
		ID          string `json:"id"`
		WebViewLink string `json:"webViewLink"`
	}
	if err := json.Unmarshal(raw, &res); err != nil {
		return "", "", false, err
	}
	if res.WebViewLink == "" && res.ID != "" {
		res.WebViewLink = "https://drive.google.com/file/d/" + res.ID + "/view"
	}
	return res.ID, res.WebViewLink, false, nil
}

func (d *GoogleDriveClient) findExistingFile(ctx context.Context, accessToken, folderID, name, mime string) (string, error) {
	escapedName := strings.ReplaceAll(name, "'", "\\'")
	q := fmt.Sprintf("name = '%s' and '%s' in parents and mimeType = '%s' and trashed = false", escapedName, folderID, mime)
	u := d.baseURL + "/drive/v3/files?supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,name)&q=" + url.QueryEscape(q)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+accessToken)
	resp, err := d.httpClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("drive search HTTP %d", resp.StatusCode)
	}
	var out struct {
		Files []struct {
			ID string `json:"id"`
		} `json:"files"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 256*1024)).Decode(&out); err != nil {
		return "", err
	}
	if len(out.Files) == 0 {
		return "", nil
	}
	return out.Files[0].ID, nil
}
