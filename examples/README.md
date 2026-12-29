# Examples

Runnable examples for `@nextstudio/zalo-personal` and its companion MCP server and HTTP bridge.

| File | Target | Description |
| --- | --- | --- |
| [`single-bot.ts`](./single-bot.ts) | `@nextstudio/zalo-personal` | Single-account auto-reply bot with QR login, encrypted snapshot persistence (`createEncryptedFileStore`), and graceful shutdown. |
| [`multi-account-pool.ts`](./multi-account-pool.ts) | `@nextstudio/zalo-personal` | Multi-account pool with deterministic proxy pinning, staggered startup, encrypted snapshots, and pool health telemetry. |
| [`mcp-claude-desktop.json`](./mcp-claude-desktop.json) | `@nextstudio/zalo-personal-mcp` | Ready-to-paste Claude Desktop MCP server configuration (`claude_desktop_config.json`). |
| [`mcp-cursor.json`](./mcp-cursor.json) | `@nextstudio/zalo-personal-mcp` | Ready-to-paste Cursor MCP server configuration (`.cursor/mcp.json`). |
| [`n8n-webhook-workflow.json`](./n8n-webhook-workflow.json) | `@nextstudio/zalo-personal-bridge` | Importable n8n workflow that verifies `X-Zalo-Signature` HMAC-SHA256 webhooks and replies through the HTTP bridge. |
| [`python-bridge-client.py`](./python-bridge-client.py) | `@nextstudio/zalo-personal-bridge` | Minimal Python 3 stdlib client for sending messages and verifying HMAC-SHA256 webhook signatures. |
| [`go-bridge-client.go`](./go-bridge-client.go) | `@nextstudio/zalo-personal-bridge` | Idiomatic Go stdlib client (`net/http`, `crypto/hmac`) for health checks, sending text, and webhook signature verification. |

## Environment Setup

Generate a 32-byte AES-256-GCM snapshot key locally (never commit keys or `.snapshot` files):

```bash
node -e "console.log('ZALO_SNAPSHOT_KEY=' + require('node:crypto').randomBytes(32).toString('base64'))"
```

Run the TypeScript examples directly with Node.js (22.6+ / 24+) or Bun after installing `@nextstudio/zalo-personal`:

```bash
# Single-account bot
ZALO_SNAPSHOT_KEY="<32-byte-base64>" node examples/single-bot.ts

# Multi-account pool
ZALO_SNAPSHOT_KEY="<32-byte-base64>" \
ZALO_ACCOUNT_IDS="shop-1,shop-2" \
ZALO_PROXIES="socks5h://user:pass@proxy-1.example:1080,socks5h://user:pass@proxy-2.example:1080" \
node examples/multi-account-pool.ts
```

Run the bridge language clients once `@nextstudio/zalo-personal-bridge` is running (locally or via `docker compose up -d`):

```bash
# Python 3 (stdlib only)
ZALO_BRIDGE_URL="http://127.0.0.1:8787" \
ZALO_BRIDGE_TOKEN="<bridge-token>" \
ZALO_WEBHOOK_SECRET="<webhook-secret>" \
ZALO_ACCOUNT_ID="shop-1" \
ZALO_TO_ID="<recipient-uid>" \
python3 examples/python-bridge-client.py

# Go (stdlib only)
ZALO_BRIDGE_URL="http://127.0.0.1:8787" \
ZALO_BRIDGE_TOKEN="<bridge-token>" \
ZALO_WEBHOOK_SECRET="<webhook-secret>" \
ZALO_ACCOUNT_ID="shop-1" \
ZALO_TO_ID="<recipient-uid>" \
go run examples/go-bridge-client.go
```

## Security Reminder

- Always develop and test on a **dedicated spare account**.
- Never commit `.env`, `*.snapshot`, `qr*.png`, or `*-qr.png` files.
- Always verify incoming bridge webhooks with constant-time HMAC-SHA256 comparison before acting on payloads.
