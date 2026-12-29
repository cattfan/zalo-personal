## Summary

<!-- Briefly describe what this PR changes and why. -->

Closes #

## Type of Change

- [ ] Bug fix (non-breaking change that fixes an issue)
- [ ] Feature (non-breaking change that adds functionality)
- [ ] Breaking change (fix or feature that changes existing API/behavior)
- [ ] Documentation, examples, CI, or tooling

## Verification

- [ ] `pnpm typecheck`
- [ ] `pnpm build`
- [ ] `pnpm test`
- [ ] `pnpm spike --sim`
- [ ] `node scripts/check-runtime-smoke.mjs`
- [ ] `node scripts/check-readme-snippets.mjs`

## Security & Isolation Checklist

- [ ] No `.snapshot`, `qr*.png`, `.env*`, `.secrets/`, `*.har`, cookie/session dumps, or real credentials are committed.
- [ ] Per-account isolation (profile, `deviceId`, `CookieJar`, transport pool, proxy) is preserved.
- [ ] `zaloUrl` host allowlist, `ZaloWebError` secret redaction, and WASM sandbox boundaries remain intact.
- [ ] New or changed behavior includes unit or simulator tests.
