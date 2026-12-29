# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| `0.2.x` | Yes |
| `0.1.x` | Security fixes only |

## Reporting a Vulnerability

Please report suspected security vulnerabilities privately through **GitHub Security Advisories**:

- https://github.com/cattfan/zalo-personal/security/advisories/new

Do **not** open a public GitHub issue, discussion, or pull request for undisclosed vulnerabilities.

When reporting, include:

- The affected package and version (e.g. `@nextstudio/zalo-personal`, `@nextstudio/zalo-personal-bridge`, `@nextstudio/zalo-personal-mcp`, `@nextstudio/zalo-personal-cli`)
- A clear description of the issue and impact
- Minimal reproduction steps or a proof of concept (with all real cookies, tokens, and proxy credentials removed)

We aim to acknowledge reports within **48 hours** and provide an initial triage and remediation timeline within **5 business days**.

## Security Invariants (In Scope)

The following guarantees are considered security boundaries of this repository. Any bypass is treated as a security bug:

1. **Host allowlist (`zaloUrl`)**
   - Every HTTP request, WebSocket connection, and redirect hop (maximum 8 hops; 12 MiB API response cap) is validated before cookies are attached.
   - Only `https:` and `wss:` schemes, default ports, no URL userinfo, and hostnames matching `zalo.me`, `zaloapp.com`, `zadn.vn`, `zdn.vn`, `dlfl.vn` (and their subdomains) are permitted.
2. **Cookie scoping (`CookieJar`)**
   - Accepts cookies strictly for `zalo.me` and `zaloapp.com`, enforcing `Secure`, `hostOnly`, `Path`, and expiration attributes.
3. **Error redaction (`ZaloWebError`)**
   - Error instances carry structured codes (`code`, `zaloCode`, `httpStatus`, `transportCause`) and never embed URLs, query strings, cookies, `deviceId`, response bodies, or proxy passwords. Blocked hosts report `scheme://host` only.
4. **WebAssembly sandbox (phone history sync)**
   - The phone-sync WebAssembly module receives isolated linear memory and a random source only — zero access to network, filesystem, `process`, environment variables, or cookies. JavaScript strings returned by the module are never evaluated.
5. **Per-account isolation (`ZaloAccountClient` & `ZaloAccountPool`)**
   - Each account maintains its own browser profile, `deviceId`, `CookieJar`, `wreq-js` transport/connection pool, and pinned proxy. Pool-level sharing is limited strictly to public non-user assets (API version and WASM bytes).

## Operator Secret-Handling Rules

`@nextstudio/zalo-personal` has no built-in database and logs no secrets. Operators running the SDK, CLI, MCP server, or HTTP bridge must enforce the following rules:

- **Snapshots (`AccountSnapshot`):** Snapshots hold live session cookies and optional proxy credentials. Always encrypt snapshots at rest with AES-256-GCM (use `createEncryptedFileStore` with a 32-byte key from `generateSnapshotKey()`), store files with `0600` permissions inside a `0700` directory, and keep the encryption key in a secret manager or runtime environment variable (`ZALO_SNAPSHOT_KEY`).
- **QR login images:** A QR PNG is a live login credential. Show it only to the account owner, never log its base64 payload, never persist it to shared storage, and delete temporary QR files immediately after login.
- **Proxy URLs:** Supply proxy URLs via runtime environment variables or secret stores. Never log raw proxy strings; use `account.proxyRedacted` and `pool.stats()` for diagnostics.
- **Bridge & webhooks (`@nextstudio/zalo-personal-bridge`):** Bind to `127.0.0.1` by default (or place behind a TLS-terminating reverse proxy), require a strong `ZALO_BRIDGE_TOKEN`, and always verify incoming webhook HMAC-SHA256 signatures (`X-Zalo-Signature`) with a constant-time comparison (`crypto.timingSafeEqual` / `hmac.compare_digest` / `hmac.Equal`).
- **Version control hygiene:** Never commit `.snapshot`, `qr*.png`, `*-qr.png`, `.env*`, `.secrets/`, `*.har`, `*cookie*.json`, or `*session*.json`.
