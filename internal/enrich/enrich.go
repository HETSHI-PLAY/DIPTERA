package enrich

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"sync"
	"time"
)

type dryRunCtxKey struct{}

// WithDryRun marks a context to skip external NVD/AbuseIPDB writes in dry-run mode.
func WithDryRun(ctx context.Context, dry bool) context.Context {
	return context.WithValue(ctx, dryRunCtxKey{}, dry)
}

// IsDryRun reports whether the context explicitly requests dry-run enrichment behavior.
func IsDryRun(ctx context.Context) bool {
	if ctx == nil {
		return false
	}
	v, _ := ctx.Value(dryRunCtxKey{}).(bool)
	return v
}

// IPIntel holds normalized reputation, ASN, geolocation, and behavioral telemetry for a source IP.
type IPIntel struct {
	IP                string   `json:"ip"`
	IsPrivate         bool     `json:"isPrivate"`
	Score             int      `json:"score"`
	Country           string   `json:"country"`
	ASN               string   `json:"asn"`
	ISP               string   `json:"isp"`
	ReputationSource  string   `json:"reputationSource"` // abuseipdb | virustotal | cdn_edge | private | fallback
	CacheHit          bool     `json:"cacheHit"`
	AttackTypes       []string `json:"attackTypes,omitempty"`
	MitreTactics      []string `json:"mitreTactics,omitempty"`
	TargetHosts       []string `json:"targetHosts,omitempty"`
	EndpointsTargeted []string `json:"endpointsTargeted,omitempty"`
	HTTPMethodsUsed   []string `json:"httpMethodsUsed,omitempty"`
	TotalAlertCount   int      `json:"totalAlertCount,omitempty"`
	FirstSeen         string   `json:"firstSeen,omitempty"`
	LastSeen          string   `json:"lastSeen,omitempty"`
}

// IPTelemetryPayload represents a 2-way behavioral sync record posted to Neuropetra IP-Intel (:8899/ip-intel).
type IPTelemetryPayload struct {
	IP                string   `json:"ip"`
	ReputationSource  string   `json:"reputation_source,omitempty"`
	AbuseScore        int      `json:"abuse_score,omitempty"`
	CountryCode       string   `json:"country_code,omitempty"`
	ISP               string   `json:"isp,omitempty"`
	AttackTypes       []string `json:"attack_types,omitempty"`
	MitreTactics      []string `json:"mitre_tactics,omitempty"`
	TargetHosts       []string `json:"target_hosts,omitempty"`
	EndpointsTargeted []string `json:"endpoints_targeted,omitempty"`
	HTTPMethodsUsed   []string `json:"http_methods_used,omitempty"`
	TotalAlertCount   int      `json:"total_alert_count,omitempty"`
}

// CVEIntel holds summary metadata for a CVE ID.
type CVEIntel struct {
	CVE         string  `json:"cve"`
	Severity    string  `json:"severity"`
	Score       float64 `json:"score"`
	Description string  `json:"description"`
}

// Enricher queries the shared IP-Intel sidecar (:8899) and optional NVD APIs concurrently.
type Enricher struct {
	ipIntelURL  string
	sandboxMode bool
	sandboxFn   func() bool
	abuseKeyFn  func(context.Context) string
	client      *http.Client
}

// NewEnricher creates an Enricher targeting ipIntelURL.
func NewEnricher(ipIntelURL string, sandboxMode bool) *Enricher {
	return &Enricher{
		ipIntelURL:  strings.TrimRight(strings.TrimSpace(ipIntelURL), "/"),
		sandboxMode: sandboxMode,
		client: &http.Client{
			Timeout: 6 * time.Second,
			Transport: &http.Transport{
				DialContext: (&net.Dialer{Timeout: 2 * time.Second}).DialContext,
			},
		},
	}
}

// SetSandboxResolver wires a live global sandbox flag resolver.
func (e *Enricher) SetSandboxResolver(fn func() bool) {
	if e != nil {
		e.sandboxFn = fn
	}
}

// SetAbuseKeyResolver wires a dynamic AbuseIPDB API key lookup from encrypted_secrets.
func (e *Enricher) SetAbuseKeyResolver(fn func(context.Context) string) {
	if e != nil {
		e.abuseKeyFn = fn
	}
}

func (e *Enricher) isDry(ctx context.Context) bool {
	if IsDryRun(ctx) {
		return true
	}
	if e.sandboxFn != nil {
		return e.sandboxFn()
	}
	return e.sandboxMode
}

type rawSidecarRecord struct {
	IP                string   `json:"ip"`
	Score             int      `json:"abuse_score"`
	AbuseConfidence   int      `json:"abuseConfidenceScore"`
	Country           string   `json:"country"`
	CountryCode       string   `json:"country_code"`
	CountryCodeCamel  string   `json:"countryCode"`
	ASN               string   `json:"asn"`
	ISP               string   `json:"isp"`
	AS                string   `json:"as"`
	ReputationSource  string   `json:"reputation_source"`
	AttackTypes       []string `json:"attack_types"`
	MitreTactics      []string `json:"mitre_tactics"`
	TargetHosts       []string `json:"target_hosts"`
	EndpointsTargeted []string `json:"endpoints_targeted"`
	HTTPMethodsUsed   []string `json:"http_methods_used"`
	TotalAlertCount   int      `json:"total_alert_count"`
	FirstSeen         string   `json:"first_seen"`
	LastSeen          string   `json:"last_seen"`
	GeoJSON           struct {
		CountryCode string `json:"country_code"`
		ASN         string `json:"asn"`
	} `json:"geo_json"`
	ReputationJSON struct {
		AbuseConfidenceScore int    `json:"abuseConfidenceScore"`
		ISP                  string `json:"isp"`
		CountryCode          string `json:"countryCode"`
	} `json:"reputation_json"`
}

func normalizeSidecarRecord(ip string, parsed rawSidecarRecord) IPIntel {
	score := parsed.Score
	if score == 0 && parsed.AbuseConfidence > 0 {
		score = parsed.AbuseConfidence
	}
	if score == 0 && parsed.ReputationJSON.AbuseConfidenceScore > 0 {
		score = parsed.ReputationJSON.AbuseConfidenceScore
	}

	country := firstStr(parsed.CountryCode, parsed.CountryCodeCamel, parsed.Country, parsed.ReputationJSON.CountryCode, parsed.GeoJSON.CountryCode, "Unknown")
	isp := firstStr(parsed.ISP, parsed.ReputationJSON.ISP, parsed.AS)
	asn := firstStr(parsed.ASN, parsed.GeoJSON.ASN, parsed.AS, isp, "N/A")
	source := firstStr(parsed.ReputationSource, "abuseipdb")

	if isCDNIdentity(isp + " " + asn) {
		source = "cdn_edge"
	}

	return IPIntel{
		IP:                ip,
		Score:             score,
		Country:           country,
		ASN:               asn,
		ISP:               isp,
		ReputationSource:  source,
		CacheHit:          true,
		AttackTypes:       parsed.AttackTypes,
		MitreTactics:      parsed.MitreTactics,
		TargetHosts:       parsed.TargetHosts,
		EndpointsTargeted: parsed.EndpointsTargeted,
		HTTPMethodsUsed:   parsed.HTTPMethodsUsed,
		TotalAlertCount:   parsed.TotalAlertCount,
		FirstSeen:         parsed.FirstSeen,
		LastSeen:          parsed.LastSeen,
	}
}

// EnrichIPs enriches unique IPv4/IPv6 addresses via the IP-Intel sidecar batch cache (?ips=...)
// and optional live AbuseIPDB edge check while classifying private RFC-1918 and CDN addresses.
func (e *Enricher) EnrichIPs(ctx context.Context, ips []string) (map[string]IPIntel, int) {
	out := make(map[string]IPIntel, len(ips))
	var mu sync.Mutex
	var maxScore int

	var publicIPs []string
	seen := map[string]struct{}{}
	for _, raw := range ips {
		ip := strings.TrimSpace(raw)
		if ip == "" {
			continue
		}
		addr, err := netip.ParseAddr(ip)
		if err != nil {
			continue
		}
		norm := addr.String()
		if _, dup := seen[norm]; dup {
			continue
		}
		seen[norm] = struct{}{}
		if addr.IsPrivate() || addr.IsLoopback() || addr.IsLinkLocalUnicast() || addr.IsMulticast() {
			out[norm] = IPIntel{
				IP:               norm,
				IsPrivate:        true,
				Country:          "Internal",
				ASN:              "RFC-1918 / Local",
				ReputationSource: "private",
			}
			continue
		}
		publicIPs = append(publicIPs, norm)
	}

	if len(publicIPs) == 0 {
		return out, 0
	}

	// 1. Batch lookup via neuropetra-ip-intel-sidecar contract: GET /ip-intel?ips=ip1,ip2
	cachedMap := e.lookupBatch(ctx, publicIPs)
	var missing []string
	for _, ip := range publicIPs {
		if intel, ok := cachedMap[ip]; ok {
			out[ip] = intel
			if intel.Score > maxScore && intel.ReputationSource != "cdn_edge" {
				maxScore = intel.Score
			}
		} else {
			missing = append(missing, ip)
		}
	}

	if len(missing) == 0 {
		return out, maxScore
	}

	// 2. Per-IP fallback (flat sidecar mock OR live /ip-intel/abuse-check if abuseipdb_api_key configured)
	var abuseKey string
	if !e.isDry(ctx) && e.abuseKeyFn != nil {
		abuseKey = strings.TrimSpace(e.abuseKeyFn(ctx))
	}

	sem := make(chan struct{}, 5)
	var wg sync.WaitGroup

	for _, ip := range missing {
		wg.Add(1)
		go func(targetIP string) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				return
			}

			intel := e.lookupMissingIP(ctx, targetIP, abuseKey)
			mu.Lock()
			out[targetIP] = intel
			if intel.Score > maxScore && intel.ReputationSource != "cdn_edge" {
				maxScore = intel.Score
			}
			mu.Unlock()
		}(ip)
	}

	wg.Wait()
	return out, maxScore
}

// SyncIPTelemetry posts Diptera behavioral IP findings back to Neuropetra IP-Intel (:8899/ip-intel) for 2-way sync.
func (e *Enricher) SyncIPTelemetry(ctx context.Context, payload IPTelemetryPayload) error {
	if e == nil || e.ipIntelURL == "" || e.isDry(ctx) {
		return nil
	}
	addr, err := netip.ParseAddr(strings.TrimSpace(payload.IP))
	if err != nil || addr.IsPrivate() || addr.IsLoopback() || addr.IsLinkLocalUnicast() || addr.IsMulticast() {
		return nil
	}
	payload.IP = addr.String()
	b, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, e.ipIntelURL+"/ip-intel", bytes.NewReader(b))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := e.client.Do(req)
	if err != nil {
		return err
	}
	_ = resp.Body.Close()
	return nil
}

func (e *Enricher) lookupBatch(ctx context.Context, ips []string) map[string]IPIntel {
	out := map[string]IPIntel{}
	if e.ipIntelURL == "" || len(ips) == 0 {
		return out
	}

	for start := 0; start < len(ips); start += 100 {
		end := start + 100
		if end > len(ips) {
			end = len(ips)
		}
		reqURL := e.ipIntelURL + "/ip-intel?ips=" + url.QueryEscape(strings.Join(ips[start:end], ","))
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, reqURL, nil)
		if err != nil {
			continue
		}
		resp, err := e.client.Do(req)
		if err != nil {
			continue
		}
		raw, readErr := io.ReadAll(io.LimitReader(resp.Body, 2*1024*1024))
		resp.Body.Close()
		if readErr != nil || resp.StatusCode < 200 || resp.StatusCode >= 300 {
			continue
		}

		var batchResp struct {
			Cached map[string]rawSidecarRecord `json:"cached"`
		}
		if json.Unmarshal(raw, &batchResp) == nil && len(batchResp.Cached) > 0 {
			for k, rec := range batchResp.Cached {
				ip := firstStr(rec.IP, k)
				out[ip] = normalizeSidecarRecord(ip, rec)
			}
		}
	}
	return out
}

func (e *Enricher) lookupMissingIP(ctx context.Context, ip, abuseKey string) IPIntel {
	fallback := IPIntel{
		IP:               ip,
		Country:          "Unknown",
		ASN:              "N/A",
		ReputationSource: "fallback",
	}
	if e.ipIntelURL == "" {
		return fallback
	}

	// If AbuseIPDB key is configured and live run, trigger sidecar edge proxy lookup & persist cache
	if abuseKey != "" {
		if liveIntel, ok := e.checkAbuseViaSidecar(ctx, ip, abuseKey); ok {
			return liveIntel
		}
	}

	// Flat ?ip=... lookup fallback for compatible mocks
	reqURL := e.ipIntelURL + "/ip-intel?ip=" + url.QueryEscape(ip)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, reqURL, nil)
	if err != nil {
		return fallback
	}
	resp, err := e.client.Do(req)
	if err != nil {
		return fallback
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fallback
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
	if err != nil {
		return fallback
	}

	var parsed rawSidecarRecord
	if json.Unmarshal(raw, &parsed) != nil {
		return fallback
	}
	// Sidecar batch endpoint returns {"cached":{}} without top-level fields if queried with ?ip=
	if parsed.IP == "" && parsed.Score == 0 && parsed.AbuseConfidence == 0 && parsed.ISP == "" && parsed.Country == "" && parsed.CountryCode == "" && parsed.CountryCodeCamel == "" {
		return fallback
	}
	return normalizeSidecarRecord(ip, parsed)
}

func (e *Enricher) checkAbuseViaSidecar(ctx context.Context, ip, apiKey string) (IPIntel, bool) {
	body, _ := json.Marshal(map[string]any{
		"ip":           ip,
		"apiKey":       apiKey,
		"maxAgeInDays": 90,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, e.ipIntelURL+"/ip-intel/abuse-check", bytes.NewReader(body))
	if err != nil {
		return IPIntel{}, false
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := e.client.Do(req)
	if err != nil {
		return IPIntel{}, false
	}
	raw, readErr := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
	resp.Body.Close()
	if readErr != nil || resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return IPIntel{}, false
	}
	var out struct {
		OK   bool `json:"ok"`
		Data *struct {
			IPAddress            string `json:"ipAddress"`
			AbuseConfidenceScore int    `json:"abuseConfidenceScore"`
			CountryCode          string `json:"countryCode"`
			ISP                  string `json:"isp"`
			UsageType            string `json:"usageType"`
			Domain               string `json:"domain"`
		} `json:"data"`
	}
	if json.Unmarshal(raw, &out) != nil || !out.OK || out.Data == nil {
		return IPIntel{}, false
	}

	source := "abuseipdb"
	if isCDNIdentity(out.Data.ISP + " " + out.Data.UsageType + " " + out.Data.Domain) {
		source = "cdn_edge"
	}
	intel := IPIntel{
		IP:               ip,
		Score:            out.Data.AbuseConfidenceScore,
		Country:          firstStr(out.Data.CountryCode, "Unknown"),
		ASN:              firstStr(out.Data.ISP, "N/A"),
		ISP:              out.Data.ISP,
		ReputationSource: source,
		CacheHit:         false,
	}

	// Best-effort write-through cache to IP-Intel sidecar
	cachePayload, _ := json.Marshal(map[string]any{
		"ip":                ip,
		"reputation_source": source,
		"abuse_score":       out.Data.AbuseConfidenceScore,
		"country_code":      out.Data.CountryCode,
		"isp":               out.Data.ISP,
		"reputation_json":   out.Data,
	})
	if cReq, cErr := http.NewRequestWithContext(ctx, http.MethodPost, e.ipIntelURL+"/ip-intel", bytes.NewReader(cachePayload)); cErr == nil {
		cReq.Header.Set("Content-Type", "application/json")
		if cResp, cDoErr := e.client.Do(cReq); cDoErr == nil {
			_ = cResp.Body.Close()
		}
	}
	return intel, true
}

// EnrichCVEs resolves CVE summaries (deterministic mock in dry-run mode to keep staging offline-safe).
func (e *Enricher) EnrichCVEs(ctx context.Context, cves []string) map[string]CVEIntel {
	out := make(map[string]CVEIntel, len(cves))
	dry := e.isDry(ctx)
	for _, cve := range cves {
		c := strings.ToUpper(strings.TrimSpace(cve))
		if c == "" {
			continue
		}
		if dry {
			out[c] = CVEIntel{
				CVE:         c,
				Severity:    "HIGH",
				Score:       8.1,
				Description: "Sandbox CVE enrichment placeholder (NVD lookup skipped in dry-run)",
			}
			continue
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://services.nvd.nist.gov/rest/json/cves/2.0?cveId="+url.QueryEscape(c), nil)
		if err != nil {
			continue
		}
		resp, err := e.client.Do(req)
		if err != nil {
			continue
		}
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
		resp.Body.Close()
		var nvd struct {
			Vulnerabilities []struct {
				CVE struct {
					Descriptions []struct {
						Lang  string `json:"lang"`
						Value string `json:"value"`
					} `json:"descriptions"`
				} `json:"cve"`
			} `json:"vulnerabilities"`
		}
		desc := "Referensi NVD tersedia"
		if json.Unmarshal(raw, &nvd) == nil && len(nvd.Vulnerabilities) > 0 {
			for _, d := range nvd.Vulnerabilities[0].CVE.Descriptions {
				if d.Lang == "en" && d.Value != "" {
					desc = d.Value
					break
				}
			}
		}
		out[c] = CVEIntel{CVE: c, Severity: "HIGH", Description: desc}
	}
	return out
}

func isCDNIdentity(identity string) bool {
	lower := strings.ToLower(identity)
	return strings.Contains(lower, "cloudflare") || strings.Contains(lower, "akamai") || strings.Contains(lower, "fastly")
}

func firstStr(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}
