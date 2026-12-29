# Contributing to zalo-personal

Thank you for helping improve `@nextstudio/zalo-personal` and its companion packages. This project is maintained by Next Studio with a focus on clean protocol fidelity, strict per-account isolation, and minimal dependencies.

## Prerequisites

- **Node.js** `>=20.19` (CI verifies Node 20, 22, and 24 across Linux, macOS, and Windows; Bun and Deno are also verified for runtime compatibility).
- **pnpm** matching the `packageManager` field in the root `package.json` (`corepack enable` handles this automatically).

## Development Setup

```bash
git clone https://github.com/cattfan/zalo-personal.git
cd zalo-personal
pnpm install
pnpm typecheck
pnpm build
pnpm test
```

## Testing & Verification

Every change should pass the full local verification suite before opening a pull request:

```bash
pnpm typecheck                           # Strict TypeScript across all workspace packages
pnpm build                               # Build declaration files and ESM outputs
pnpm test                                # Unit tests + in-memory Zalo Web & phone simulator suite
pnpm spike --sim                         # End-to-end spike harness against the in-memory simulator
node scripts/check-runtime-smoke.mjs     # Runtime API, allowlist, and encrypted store smoke check
node scripts/check-readme-snippets.mjs   # Strict TypeScript check on README.md & README.en.md blocks
```

### In-Memory Simulator vs. Live Testing

- **Default to the simulator (`tooling/zalo-personal-sim`).** It plugs in through `ZaloTransport`, opens no network sockets, and exercises encrypted service endpoints, WebSocket frames, reconnects, and phone history sync deterministically.
- **Live verification (`pnpm spike`)** is only needed when validating real protocol changes against Zalo Web. Always use a **dedicated spare account** — never your primary personal account. The spike harness writes only structural JSON shapes to `.verify/zalo-spike/` and logs out automatically on completion or error.

## Engineering Standards

- **Strict TypeScript:** Follow `tsconfig.base.json` (`strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `verbatimModuleSyntax`, `erasableSyntaxOnly`).
- **Minimal dependencies:** `@nextstudio/zalo-personal` intentionally ships with a single runtime dependency (`wreq-js`). Do not introduce extra runtime dependencies into the core SDK without prior discussion.
- **Isolation invariants:** Never share browser profiles, `deviceId`, `CookieJar`, transport pools, or proxies across accounts. Shared pool state is strictly restricted to public assets (API version and phone-sync WASM bytes).
- **Security invariants:** Preserve the `zaloUrl` host allowlist, `CookieJar` domain scoping, `ZaloWebError` secret redaction, and WebAssembly sandbox boundaries.
- **Tests for behavior changes:** Add unit tests in `packages/*/test/` or simulator tests in `tooling/zalo-personal-sim/test/` for every bug fix or protocol addition.
- **Focused pull requests:** Keep commits logical and scoped to one change. Link the originating issue in the PR description.

## Zero-Secret Policy

Never commit, paste into issues, or attach to pull requests:

- Session snapshots (`*.snapshot`), cookies (`*cookie*.json`), or session dumps (`*session*.json`)
- QR login images (`qr*.png`, `*-qr.png`)
- HAR captures (`*.har`) or raw HTTP/WebSocket traces containing tokens
- Environment files (`.env`, `.env.*` other than `.env.example`) or `.secrets/`
- Real proxy credentials, phone numbers, or user IDs

CI enforces a repository hygiene check on every pull request and push to `main`.

## Reporting Security Issues

Do not open a public issue or pull request for security vulnerabilities. Follow [SECURITY.md](./SECURITY.md) to report privately via GitHub Security Advisories.
