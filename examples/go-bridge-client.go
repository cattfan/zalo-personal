// Clean Go stdlib client for @nextstudio/zalo-personal-bridge.
//
// Run:
//   ZALO_BRIDGE_URL="http://127.0.0.1:8787" \
//   ZALO_BRIDGE_TOKEN="<token>" \
//   ZALO_ACCOUNT_ID="shop-1" \
//   ZALO_TO_ID="<recipient-uid>" \
//   go run examples/go-bridge-client.go
package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

type BridgeClient struct {
	BaseURL string
	Token   string
	HTTP    *http.Client
}

type SendTextRequest struct {
	AccountID string `json:"accountId"`
	ToID      string `json:"toId"`
	Text      string `json:"text"`
}

func NewBridgeClient(baseURL, token string) *BridgeClient {
	return &BridgeClient{
		BaseURL: strings.TrimRight(baseURL, "/"),
		Token:   token,
		HTTP:    &http.Client{Timeout: 15 * time.Second},
	}
}

func (c *BridgeClient) Health(ctx context.Context) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.BaseURL+"/healthz", nil)
	if err != nil {
		return err
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("bridge healthz failed: HTTP %d", resp.StatusCode)
	}
	return nil
}

func (c *BridgeClient) SendText(ctx context.Context, payload SendTextRequest) (map[string]any, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.BaseURL+"/v1/messages/text", bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	req.Header.Set("Content-Type", "application/json")

	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("bridge returned HTTP %d", resp.StatusCode)
	}

	var out map[string]any
	if err := json.Unmarshal(body, &out); err != nil {
		return nil, err
	}
	return out, nil
}

// VerifyWebhookSignature validates X-Zalo-Signature (HMAC-SHA256) in constant time.
func VerifyWebhookSignature(payload []byte, signatureHeader, secret string) bool {
	if secret == "" {
		return false
	}
	receivedHex := strings.TrimSpace(strings.TrimPrefix(signatureHeader, "sha256="))
	received, err := hex.DecodeString(receivedHex)
	if err != nil {
		return false
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write(payload)
	return hmac.Equal(mac.Sum(nil), received)
}

func envOr(key, fallback string) string {
	if val := os.Getenv(key); val != "" {
		return val
	}
	return fallback
}

func main() {
	baseURL := envOr("ZALO_BRIDGE_URL", "http://127.0.0.1:8787")
	token := os.Getenv("ZALO_BRIDGE_TOKEN")
	accountID := envOr("ZALO_ACCOUNT_ID", "shop-1")
	toID := os.Getenv("ZALO_TO_ID")

	sampleBody := []byte(`{"event":"message","accountId":"shop-1"}`)
	mac := hmac.New(sha256.New, []byte("demo-secret"))
	mac.Write(sampleBody)
	sampleSig := "sha256=" + hex.EncodeToString(mac.Sum(nil))
	if !VerifyWebhookSignature(sampleBody, sampleSig, "demo-secret") {
		fmt.Fprintln(os.Stderr, "HMAC-SHA256 verification failed")
		os.Exit(1)
	}
	fmt.Println("HMAC-SHA256 webhook verification OK.")

	if token == "" || toID == "" {
		fmt.Println("Set ZALO_BRIDGE_TOKEN and ZALO_TO_ID to send a live message via the bridge.")
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	client := NewBridgeClient(baseURL, token)
	if err := client.Health(ctx); err != nil {
		fmt.Fprintf(os.Stderr, "Health check failed: %v\n", err)
		os.Exit(1)
	}

	res, err := client.SendText(ctx, SendTextRequest{
		AccountID: accountID,
		ToID:      toID,
		Text:      "Hello from Go via zalo-personal-bridge!",
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "SendText failed: %v\n", err)
		os.Exit(1)
	}
	fmt.Printf("Sent: %v\n", res)
}
