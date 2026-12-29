# `@nextstudio/zalo-personal-bridge`

Zero-extra-dependency HTTP REST, OpenAPI 3.1, Server-Sent Events (SSE), and HMAC-SHA256 signed webhook bridge for [`@nextstudio/zalo-personal`](../zalo-personal). Connects Python, Go, Rust, PHP, Java, C#, n8n, Make, Zapier, and Docker services to Zalo Personal accounts over a hardened local or containerized HTTP API.

## Environment variables

| Variable | Default | Description |
|---|---|---|
| `ZALO_BRIDGE_HOST` | `127.0.0.1` | Bind address (`0.0.0.0` in Docker behind a reverse proxy) |
| `ZALO_BRIDGE_PORT` | `8787` | Listening port |
| `ZALO_BRIDGE_TOKEN` | *(required)* | Bearer / `X-API-Key` secret checked with `crypto.timingSafeEqual` |
| `ZALO_SNAPSHOT_DIR` | *(optional)* | Directory for encrypted AES-256-GCM snapshots |
| `ZALO_SNAPSHOT_KEY` | *(optional)* | 32-byte base64/hex key for `createEncryptedFileStore` |
| `ZALO_WEBHOOK_URL` | *(optional)* | Target URL for signed realtime webhook events |
| `ZALO_WEBHOOK_SECRET` | *(optional)* | HMAC-SHA256 secret (`X-Zalo-Signature: sha256=<hex>`) |
| `ZALO_PROXY` / `ZALO_PROXIES` | *(optional)* | Single proxy or comma-separated proxy pool |

## Endpoints

- `GET /healthz` — unauthenticated health probe for Docker/Kubernetes
- `GET /openapi.json` — OpenAPI 3.1.0 schema
- `GET /v1/accounts` · `POST /v1/accounts` · `DELETE /v1/accounts/:id` · `POST /v1/accounts/:id/connect`
- `GET /v1/accounts/:id/friends` · `GET /v1/accounts/:id/groups`
- `POST /v1/messages/text` · `POST /v1/accounts/:id/messages/text` · `POST /v1/messages/react` · `POST /v1/messages/recall`
- `GET /v1/events` — SSE stream (`event: message`, `reaction`, `receipt`, `typing`, `closed`, `expired`)

## License

[MIT](./LICENSE) © 2026 cattfan
