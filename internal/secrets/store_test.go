package secrets

import (
	"strings"
	"testing"

	"github.com/HETSHI-PLAY/diptera/internal/crypto"
)

func TestSealAndOpenJSONRoundTrip(t *testing.T) {
	c, err := crypto.NewCipher("test-master-key-for-secrets-unit-test")
	if err != nil {
		t.Fatalf("NewCipher: %v", err)
	}

	type oauthCred struct {
		ClientID     string `json:"clientId"`
		ClientSecret string `json:"clientSecret"`
		RefreshToken string `json:"refreshToken"`
	}

	in := oauthCred{
		ClientID:     "client-123.apps.googleusercontent.com",
		ClientSecret: "GOCSPX-super-secret-value",
		RefreshToken: "1//0refresh-token-value",
	}

	sealed, err := SealJSON(c, in)
	if err != nil {
		t.Fatalf("SealJSON: %v", err)
	}
	if strings.Contains(sealed, in.ClientSecret) || strings.Contains(sealed, in.RefreshToken) {
		t.Fatalf("ciphertext leaked secret plaintext")
	}

	var out oauthCred
	if err := OpenJSON(c, sealed, &out); err != nil {
		t.Fatalf("OpenJSON: %v", err)
	}
	if out != in {
		t.Fatalf("round-trip mismatch: got %+v want %+v", out, in)
	}

	otherCipher, _ := crypto.NewCipher("wrong-key")
	if err := OpenJSON(otherCipher, sealed, &out); err == nil {
		t.Fatalf("expected error opening ciphertext with wrong master key")
	}
}
