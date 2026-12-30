# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.1] - 2026-12-30

### Added

- **Simulator package (`@nextstudio/zalo-personal-sim`)**: the in-memory Zalo Web server and phone used by this repository's tests is now packed with every release, so other projects can test their integration without a real account. `@nextstudio/zalo-personal` is a peer dependency.

## [0.1.0] - 2026-12-30

### Added

- **Core SDK (`@nextstudio/zalo-personal`)**:
  - Native Rust + BoringSSL browser transport via `wreq-js` (TLS JA3/JA4, HTTP/2 SETTINGS, standalone BoringSSL WebSocket TLS without leaked HTML navigation headers, 9 prebuilt OS/CPU targets including macOS, Linux glibc/Alpine musl, Windows, and Android ARM64).
  - Strict per-account isolation (`ZaloAccountClient`) and multi-account orchestration (`ZaloAccountPool`) with deterministic SHA-256 Rendezvous proxy pinning, `maxAccountsPerProxy`, live proxy hot-swap (`setProxy` / `updateProxy`), and shared public asset caches.
  - Self-healing realtime WebSocket listener (`ZaloListener`, `ReconnectingListener`) with jittered exponential backoff, endpoint rotation, session refresh, zombie-socket watchdog (`4000`), Deno early-frame buffering, and clean `expired` halt on auth/proxy-auth failures.
  - **209 functions**, **7 classes**, and **5 constants** covering messaging, media, reactions, groups, polls, reminders, friends, labels, business tools, stickers/GIFs, and WebAssembly-sandboxed phone history sync (`syncFromPhone`).
  - Built-in zero-dependency AES-256-GCM atomic snapshot store (`createEncryptedFileStore`, `generateSnapshotKey`) with `ZPS1` AAD binding, `0600` file permissions, and path-traversal/Windows-device guards.
  - Cross-runtime diagnostics (`detectRuntime`, `checkPlatformSupport`) supporting **Node.js 20.19+ / 22 / 24 / 26 LTS**, **Bun 1.5+**, and **Deno 2.9+**.
- **Ecosystem packages (zero extra runtime dependencies)**:
  - **CLI (`@nextstudio/zalo-personal-cli`)**: `zalo-personal` binary (`doctor`, `keygen`, `login`, `send`, `friends`, `groups`, `listen --ndjson`, `sync`, `logout`).
  - **MCP Server (`@nextstudio/zalo-personal-mcp`)**: `zalo-personal-mcp` JSON-RPC stdio server (MCP 2025-03-26 / 2024-11-05) with 10 tools, `zalo://status` resource, and `--read-only` mode for Claude Desktop, Cursor, Antigravity, Windsurf, and OpenClaw.
  - **HTTP / Webhook / SSE Bridge (`@nextstudio/zalo-personal-bridge`)**: `zalo-personal-bridge` REST API, OpenAPI 3.1.0 schema, SSE `/v1/events` stream, and HMAC-SHA256 signed webhooks with SSRF & retry protection for Python, Go, Rust, n8n, and Docker.
- **Infrastructure, verification & examples**:
  - In-memory Zalo Web + phone simulator (`@nextstudio/zalo-personal-sim`), **507 automated tests across 24 files**, live verification `spike` script, multi-OS GitHub Actions CI, multi-stage `Dockerfile` + `docker-compose.yml`, and runnable examples in `examples/`.
