package enrich

import (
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

// IPIntel holds normalized reputation, ASN, and geolocation for a source IP.
type IPIntel struct {
	IP               string `json:"ip"`
	IsPrivate        bool   `json:"isPrivate"`
	Score            int    `json:"score"`
	Country          string `json:"country"`
	ASN              string `json:"asn"`
	ISP              string `json:"isp"`
	ReputationSource string `json:"reputationSource"` // abuseipdb | virustotal | cdn_edge | private | fallback
	CacheHit         bool   `json:"cacheHit"`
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
	client      *http.Client
}

// NewEnricher creates an Enricher targeting ipIntelURL.
func NewEnricher(ipIntelURL string, sandboxMode bool) *Enricher {
	return &Enricher{
		ipIntelURL:  strings.TrimRight(strings.TrimSpace(ipIntelURL), "/"),
		sandboxMode: sandboxMode,
		client: &http.Client{
			Timeout: 4 * time.Second,
			Transport: &http.Transport{
				DialContext: (&net.Dialer{Timeout: 2 * time.Second}).DialContext,
			},
		},
	}
}

// EnrichIPs concurrently enriches unique IPv4/IPv6 addresses via the IP-Intel sidecar
// while classifying private RFC-1918 and Cloudflare/CDN edge addresses.
func (e *Enricher) EnrichIPs(ctx context.Context, ips []string) (map[string]IPIntel, int) {
	out := make(map[string]IPIntel, len(ips))
	var mu sync.Mutex
	var maxScore int

	var publicIPs []string
	for _, raw := range ips {
		ip := strings.TrimSpace(raw)
		if ip == "" {
			continue
		}
		addr, err := netip.ParseAddr(ip)
		if err != nil {
			continue
		}
		if addr.IsPrivate() || addr.IsLoopback() || addr.IsLinkLocalUnicast() || addr.IsMulticast() {
			out[addr.String()] = IPIntel{
				IP:               addr.String(),
				IsPrivate:        true,
				Country:          "Internal",
				ASN:              "RFC-1918 / Local",
				ReputationSource: "private",
			}
			continue
		}
		publicIPs = append(publicIPs, addr.String())
	}

	if len(publicIPs) == 0 {
		return out, 0
	}

	sem := make(chan struct{}, 5)
	var wg sync.WaitGroup

	for _, ip := range publicIPs {
		wg.Add(1)
		go func(targetIP string) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				return
			}

			intel := e.lookupOneIP(ctx, targetIP)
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

func (e *Enricher) lookupOneIP(ctx context.Context, ip string) IPIntel {
	fallback := IPIntel{
		IP:               ip,
		Country:          "Unknown",
		ASN:              "N/A",
		ReputationSource: "fallback",
	}
	if e.ipIntelURL == "" {
		return fallback
	}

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

	var parsed struct {
		IP               string `json:"ip"`
		Score            int    `json:"abuse_score"`
		AbuseConfidence  int    `json:"abuseConfidenceScore"`
		Country          string `json:"country"`
		CountryCode      string `json:"countryCode"`
		ASN              string `json:"asn"`
		ISP              string `json:"isp"`
		AS               string `json:"as"`
		ReputationSource string `json:"reputation_source"`
		ReputationJSON   struct {
			AbuseConfidenceScore int    `json:"abuseConfidenceScore"`
			ISP                  string `json:"isp"`
			CountryCode          string `json:"countryCode"`
		} `json:"reputation_json"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return fallback
	}

	score := parsed.Score
	if score == 0 && parsed.AbuseConfidence > 0 {
		score = parsed.AbuseConfidence
	}
	if score == 0 && parsed.ReputationJSON.AbuseConfidenceScore > 0 {
		score = parsed.ReputationJSON.AbuseConfidenceScore
	}

	country := firstStr(parsed.CountryCode, parsed.Country, parsed.ReputationJSON.CountryCode, "Unknown")
	isp := firstStr(parsed.ISP, parsed.ReputationJSON.ISP, parsed.AS)
	asn := firstStr(parsed.ASN, parsed.AS, isp, "N/A")
	source := firstStr(parsed.ReputationSource, "abuseipdb")

	if isCDNIdentity(isp + " " + asn) {
		source = "cdn_edge"
	}

	return IPIntel{
		IP:               ip,
		Score:            score,
		Country:          country,
		ASN:              asn,
		ISP:              isp,
		ReputationSource: source,
		CacheHit:         true,
	}
}

// EnrichCVEs resolves CVE summaries (deterministic mock in sandbox mode to keep staging offline-safe).
func (e *Enricher) EnrichCVEs(ctx context.Context, cves []string) map[string]CVEIntel {
	out := make(map[string]CVEIntel, len(cves))
	for _, cve := range cves {
		c := strings.ToUpper(strings.TrimSpace(cve))
		if c == "" {
			continue
		}
		if e.sandboxMode {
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
