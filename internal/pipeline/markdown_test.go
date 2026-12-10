package pipeline

import (
	"strings"
	"testing"

	"github.com/HETSHI-PLAY/diptera/internal/enrich"
)

func TestBuildIOCTableAndGuardrailNegativeTests(t *testing.T) {
	intel := map[string]enrich.IPIntel{
		"185.220.101.42": {
			IP:               "185.220.101.42",
			Score:            100,
			Country:          "DE",
			ASN:              "AS205100",
			ReputationSource: "abuseipdb",
		},
		"2001:db8:85a3::8a2e": {
			IP:               "2001:db8:85a3::8a2e",
			Score:            40,
			Country:          "NL",
			ASN:              "AS12345",
			ReputationSource: "abuseipdb",
		},
	}

	table := BuildIOCTable([]string{"185.220.101.42", "2001:db8:85a3::8a2e"}, intel)
	if !strings.Contains(table, "| IPv4 | 185.220.101.42 |") || !strings.Contains(table, "| IPv6 | 2001:db8:85a3::8a2e |") {
		t.Fatalf("unexpected IoC table:\n%s", table)
	}
	if strings.Contains(table, "[.]") || strings.Contains(table, "[:]") {
		t.Fatalf("negative test failed: IoC table contains defanged IP")
	}

	// Negative test 1: AI outputs defanged IP + bleed (.env, .git, T1595.002, block IP) on Rule 31162 FP
	dirtyAI := `# Laporan Insiden ASOC — WICIDA-0312 (IRIS #9001)
| Klasifikasi | **True Positive** |

## 5. Analisis Teknis
Sumber koneksi tercatat dari 103[.]145[.]22[.]18 dan 2001[:]db8[:]85a3::8a2e menuju endpoint /korti/validasi.
Indikasi pemindaian file sensitif .env dan .git (MITRE T1595.002).
Error HTTP 500 terjadi pada endpoint /korti/validasi.
- Disarankan segera blokir IP sumber 103[.]145[.]22[.]18 di firewall.

## 8. Kesimpulan
Klasifikasi Final: **True Positive**`

	ctx := CaseContext{
		Tenant:         "wicida",
		Host:           "app-srv",
		AlertCategory:  "app_error",
		IsHTTP500:      true,
		Classification: "False Positive",
	}
	cleaned, warnings := CleanAndValidateMarkdown(dirtyAI, ctx, "")

	for _, forbidden := range []string{"[.]", "[:]", ".env", ".git", "T1595.002", "blokir IP"} {
		if strings.Contains(cleaned, forbidden) {
			t.Fatalf("negative test failed: found forbidden token %q in:\n%s", forbidden, cleaned)
		}
	}
	if !strings.Contains(cleaned, "103.145.22.18") || !strings.Contains(cleaned, "2001:db8:85a3::8a2e") {
		t.Fatalf("expected raw refanged IPs in output:\n%s", cleaned)
	}
	if !strings.Contains(cleaned, "| Klasifikasi | **False Positive** |") || !strings.Contains(cleaned, "Klasifikasi Final: **False Positive**") {
		t.Fatalf("lockedClassification not enforced:\n%s", cleaned)
	}
	if !strings.Contains(cleaned, EndOfDocumentMarker) {
		t.Fatalf("missing end of document marker")
	}
	if len(warnings) < 2 {
		t.Fatalf("expected guardrail warnings, got %v", warnings)
	}

	hashTable := BuildIOCTableWithHashes(nil, nil, []string{"44d88612fea8a8f36de82e1278abb02f"}, map[string]enrich.HashIntel{
		"44d88612fea8a8f36de82e1278abb02f": {
			Hash:           "44d88612fea8a8f36de82e1278abb02f",
			HashType:       "MD5",
			Malicious:      58,
			TotalEngines:   70,
			MeaningfulName: "eicar.com",
			Source:         "virustotal",
		},
	})
	if !strings.Contains(hashTable, "| Hash (MD5) | 44d88612fea8a8f36de82e1278abb02f | - | VT: 58/70 |") {
		t.Fatalf("expected hash row in IoC table:\n%s", hashTable)
	}
}
