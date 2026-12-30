<a id="readme-top"></a>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/hero-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/hero-light.png">
  <img alt="zalo-personal: TypeScript client for Zalo Web with native Rust BoringSSL transport, multi-account isolation, CLI, MCP server, and HTTP/Webhook bridge" src="./docs/assets/hero-light.png" width="100%">
</picture>

<p align="center">
  <a href="https://github.com/cattfan/zalo-personal/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/cattfan/zalo-personal/actions/workflows/ci.yml/badge.svg"></a>
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-171717?style=flat-square"></a>
  <img alt="TypeScript: strict" src="https://img.shields.io/badge/TypeScript-strict-171717?style=flat-square&logo=typescript&logoColor=white">
  <img alt="Node.js 20.19+, Bun, Deno" src="https://img.shields.io/badge/runtime-Node%2020%2B%20%C2%B7%20Bun%20%C2%B7%20Deno-171717?style=flat-square">
  <img alt="One runtime dependency" src="https://img.shields.io/badge/runtime%20deps-1-171717?style=flat-square">
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> &nbsp;·&nbsp;
  <a href="#cross-platform--ecosystem">Platforms</a> &nbsp;·&nbsp;
  <a href="#architecture">Architecture</a> &nbsp;·&nbsp;
  <a href="#resilience--lifecycle">Resilience</a> &nbsp;·&nbsp;
  <a href="#security--isolation">Security</a> &nbsp;·&nbsp;
  <a href="#api-surface">API</a> &nbsp;·&nbsp;
  <a href="#testing--live-verification">Testing</a>
  <br>
  <sub><a href="./README.md">Tiếng Việt</a> &nbsp;·&nbsp; <b>English</b></sub>
</p>

<br>

**zalo-personal** (`@nextstudio/zalo-personal`) speaks the Zalo Web protocol from **Node.js 20+, Bun and Deno**: QR login, built-in AES-256-GCM session storage, a self-healing realtime listener and **209 typed functions + 7 classes**, all sent through a native Rust BoringSSL stack (`wreq-js`) that looks like a real desktop browser on the wire. Ships with a **CLI**, an **MCP server** (Claude Desktop, Cursor, Antigravity, OpenClaw), and an **HTTP/Webhook/SSE bridge** (Python, Go, Rust, n8n, Docker).

An auto-responder, start to finish:

```ts
import { writeFileSync } from 'node:fs';
import { ZaloAccountClient, readDirectMessage, sendText } from '@nextstudio/zalo-personal';

const account = await ZaloAccountClient.create({ id: 'shop-1', browser: 'chrome', os: 'windows' });
await account.loginWithQr({ onQr: ({ png }) => writeFileSync('qr.png', Buffer.from(png, 'base64')) });

let clientId = Date.now();
await account.listen({
  onMessages(messages) {
    for (const msg of messages.map(readDirectMessage)) {
      if (msg === undefined || msg.fromMe || account.session === undefined) continue;
      sendText(
        account.session,
        { toId: msg.peerId, clientId: clientId++ },
        'Thanks! We will reply shortly.',
      ).catch(console.error);
    }
  },
  onClosed: (kind, code) => console.log(`listener closed: ${kind} (${code})`),
});
```

## Why zalo-personal

- **Browser-grade traffic.** Rust `wreq` and BoringSSL, through `wreq-js`, reproduce a real Chrome, Edge, Firefox or Safari build: TLS ClientHello (JA3/JA4), HTTP/2 settings, header order, Client Hints and `Sec-Fetch-*`. The WebSocket handshake uses the same BoringSSL fingerprint without leaking HTML navigation headers. No headless browser, no Node OpenSSL fingerprint.
- **Cross-runtime & cross-platform.** Runs on **Node.js 20.19 / 22 / 24 / 26 LTS**, **Bun 1.5+**, and **Deno 2.9+**, backed by 9 prebuilt BoringSSL native targets across macOS (Intel & Apple Silicon), Linux (x64/arm64, glibc & Alpine musl), Windows (x64/arm64), and Android ARM64 (Termux).
- **One account, one identity.** Each `ZaloAccountClient` owns a fixed browser profile, `deviceId`, cookie jar, connection pool and proxy. `ZaloAccountPool` scales to hundreds of accounts per process with SHA-256 rendezvous proxy pinning, `maxAccountsPerProxy`, and live proxy hot-swap (`updateProxy`).
- **A listener that stays up.** Jittered exponential backoff, endpoint rotation, session refresh, zombie-socket watchdog (`4000`) and keep-alive. When a session or proxy credential really expires, it stops cleanly.
- **Complete ecosystem out of the box.** Call it directly from TypeScript/JS, operate from the shell with the **CLI** (`listen --ndjson`), wire AI editors via the **MCP server** (`@nextstudio/zalo-personal-mcp`), or connect Python, Go, Rust, n8n and Docker through the **HTTP/Webhook/SSE bridge** (`@nextstudio/zalo-personal-bridge`).
- **Safe defaults.** Every request and redirect hop passes a strict host allowlist, errors never carry URLs, cookies or proxy passwords, encrypted AES-256-GCM snapshot storage (`createEncryptedFileStore`) is built in, and phone-sync decryption runs in a sandboxed WebAssembly module with zero JS execution.

## Cross-platform & ecosystem

| Package | Command / Role | Extra runtime deps | Best for |
|---|---|---:|---|
| [`@nextstudio/zalo-personal`](./packages/zalo-personal) | Core SDK (209 functions, 7 classes, `createEncryptedFileStore`, `checkPlatformSupport`) | 1 (`wreq-js`) | Direct Node.js, Bun or Deno apps |
| [`@nextstudio/zalo-personal-cli`](./packages/zalo-personal-cli) | `zalo-personal` (`doctor`, `keygen`, `login`, `send`, `friends`, `groups`, `listen --ndjson`, `sync`, `logout`) | 0 | Shell ops, cron jobs, Unix/`jq` pipelines, Termux |
| [`@nextstudio/zalo-personal-mcp`](./packages/zalo-personal-mcp) | `zalo-personal-mcp` (10 MCP tools + `zalo://status`, optional `--read-only`) | 0 | Claude Desktop, Cursor, Antigravity, Windsurf, OpenClaw |
| [`@nextstudio/zalo-personal-bridge`](./packages/zalo-personal-bridge) | `zalo-personal-bridge` (HTTP REST, OpenAPI 3.1, SSE `/v1/events`, HMAC-SHA256 Webhooks) | 0 | Python, Go, Rust, PHP, Java, C#, n8n, Make, Docker |
| [`@nextstudio/zalo-personal-sim`](./tooling/zalo-personal-sim) | In-memory Zalo Web server and phone simulator | 0 | Testing your app without a real account |

| Runtime / OS | Support | Notes |
|---|---|---|
| **Node.js 22.15+ / 24 LTS / 26** | Full | Includes native `zstd` for `syncFromPhone` and `await using` |
| **Node.js 20.19+ / 22.0–22.14** | Full (except `syncFromPhone`) | Detects missing `zstd` lazily at call time; all other APIs work |
| **Bun 1.5+ & Deno 2.9+** | Full | Verified via automated runtime tests & CI smoke suite |
| **macOS · Linux (glibc & Alpine musl) · Windows · Android ARM64** | 9 prebuilt BoringSSL targets | Run `checkPlatformSupport()` or `zalo-personal doctor` to inspect your host |

Ready-to-use integrations live in [`examples/`](./examples): [Claude Desktop MCP](./examples/mcp-claude-desktop.json), [Cursor MCP](./examples/mcp-cursor.json), [n8n Webhook Auto-Reply](./examples/n8n-webhook-workflow.json), [Python client](./examples/python-bridge-client.py), [Go client](./examples/go-bridge-client.go), and production containers via [`Dockerfile`](./Dockerfile) + [`docker-compose.yml`](./docker-compose.yml).

## Architecture

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/architecture-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/architecture-light.svg">
  <img alt="Architecture: the caller drives ZaloAccountPool; each ZaloAccountClient has its own ZaloHttp, CookieJar, ReconnectingListener, wreq-js transport and pinned proxy, and talks to Zalo Web over HTTPS, WSS and the sync CDN" src="./docs/assets/architecture-light.svg" width="100%">
</picture>

Each account lives inside its own boundary: profile, `deviceId`, `CookieJar`, `wreq-js` pool and pinned proxy, for HTTPS and WSS alike. The only things a pool shares are public assets: the Zalo Web API version and the bytes of the phone-sync WebAssembly module.

## Quick start

Requires **Node.js 20.19+** (Node 22/24 LTS recommended), **Bun 1.5+** or **Deno 2.9+**, plus **pnpm 12** when building from source.

```bash
git clone https://github.com/cattfan/zalo-personal.git
cd zalo-personal
pnpm install
pnpm build
```

Link the built package from your app's `package.json` (`link:` for pnpm, `file:` for npm; once published to npm, install `@nextstudio/zalo-personal` directly):

```json
{
  "type": "module",
  "dependencies": {
    "@nextstudio/zalo-personal": "link:../zalo-personal/packages/zalo-personal"
  }
}
```

Generate a 32-byte encryption key for on-disk session snapshots:

```bash
node -e "import('./packages/zalo-personal/dist/src/index.js').then((m) => console.log('ZALO_SNAPSHOT_KEY=' + m.generateSnapshotKey()))"
```

### 1 · One account

Log in once with a QR code, persist the encrypted session with the built-in `createEncryptedFileStore`, and answer every direct message.

**`single.ts`**

```ts
import { writeFileSync } from 'node:fs';
import {
  createEncryptedFileStore,
  isAuthError,
  readDirectMessage,
  sendText,
  ZaloAccountClient,
  type QrLoginEvents,
} from '@nextstudio/zalo-personal';

const store = createEncryptedFileStore({
  dir: './.zalo-snapshots',
  key: process.env.ZALO_SNAPSHOT_KEY ?? '',
});

const qr: QrLoginEvents = {
  // The PNG is a live login credential: show it to the owner, never log or keep it.
  onQr: ({ png, second }) => {
    writeFileSync('qr.png', Buffer.from(png, 'base64'));
    console.log(second ? 'Zalo wants a second scan: qr.png was updated.' : 'Scan qr.png with the Zalo app.');
  },
  onScanned: ({ name }) => console.log(`Scanned by ${name}. Confirm on the phone.`),
};

const saved = await store.load('shop-1');
const account = saved
  ? await ZaloAccountClient.fromSnapshot(saved, { onSnapshotChange: store.save })
  : await ZaloAccountClient.create({ id: 'shop-1', browser: 'chrome', os: 'windows', onSnapshotChange: store.save });

if (saved === undefined) await account.loginWithQr(qr);

// Saved cookies usually still work. When Zalo rejects them, scan once more.
await account.openSession().catch(async (error: unknown) => {
  if (!isAuthError(error)) throw error;
  await account.loginWithQr(qr);
  return account.openSession();
});

let clientId = Date.now();

async function reply(toId: string, text: string): Promise<void> {
  // Read the session at send time: the listener may have refreshed it.
  const session = account.session ?? (await account.openSession());
  await sendText(session, { toId, clientId: clientId++ }, text);
}

await account.listen(
  {
    onReady: () => console.log('Listening.'),
    onMessages(messages) {
      for (const msg of messages.map(readDirectMessage)) {
        if (msg === undefined || msg.fromMe) continue;
        reply(msg.peerId, 'Thanks! We will reply shortly.').catch(console.error);
      }
    },
    onClosed: (kind, code) => console.log(`Listener closed: ${kind} (${code})`),
  },
  { onSessionExpired: () => console.warn('Session expired. Restart to scan a new QR.') },
);

// close() stops the listener, flushes the last snapshot and releases the transport.
process.once('SIGINT', () => {
  account.close().catch(console.error);
});
```

`createEncryptedFileStore` seals each account into `<id>.snapshot` (`ZPS1` AES-256-GCM format binding `id` via AAD, atomic `0o600` + `fsync` writes, path-traversal and Windows reserved-name protection).

### 2 · Many accounts on one host

Restore saved accounts, log in new ones, then connect them all with bounded concurrency.

**`pool.ts`**

```ts
import { writeFileSync } from 'node:fs';
import {
  createEncryptedFileStore,
  readDirectMessage,
  sendText,
  ZaloAccountPool,
} from '@nextstudio/zalo-personal';

const store = createEncryptedFileStore({
  dir: './.zalo-snapshots',
  key: process.env.ZALO_SNAPSHOT_KEY ?? '',
});

const pool = new ZaloAccountPool({
  proxies: ['socks5h://user:pass@proxy-1.example:1080', 'socks5h://user:pass@proxy-2.example:1080'],
  maxAccountsPerProxy: 5,
  profileOptions: { families: ['chrome', 'edge'], os: ['windows', 'macos'] },
  maxConcurrentConnects: 3,
  onSnapshotChange: store.save,
});

for (const id of ['shop-1', 'shop-2', 'shop-3']) {
  const snapshot = await store.load(id);
  if (snapshot !== undefined) {
    await pool.restore(snapshot); // same profile, deviceId, proxy and cookies as last run
  } else {
    const account = await pool.add({ id }); // new identity; proxy pinned by rendezvous hashing
    await account.loginWithQr({ onQr: ({ png }) => writeFileSync(`${id}-qr.png`, Buffer.from(png, 'base64')) });
  }
}

let clientId = Date.now();

const { ok, failed } = await pool.connectAll(
  (account) => ({
    onMessages(messages) {
      const session = account.session;
      if (session === undefined) return;
      for (const msg of messages.map(readDirectMessage)) {
        if (msg === undefined || msg.fromMe) continue;
        sendText(
          session,
          { toId: msg.peerId, clientId: clientId++ },
          'Thanks! We will reply shortly.',
        ).catch(console.error);
      }
    },
    onClosed: (kind, code) => console.log(`[${account.id}] closed: ${kind} (${code})`),
  }),
  (account) => ({ onSessionExpired: () => console.warn(`[${account.id}] needs a new QR login`) }),
);

console.log(`connected ${ok.length}, failed ${failed.length}`, pool.stats());

process.once('SIGTERM', () => {
  pool.closeAll().catch(console.error);
});
```

`pool.stats()` counts accounts by listener state and proxy usage, with proxy credentials redacted. `connectAll` reports per-account failures in `failed` and never rejects because of a single account.

### 3 · Run with CLI, MCP Server, or Docker Bridge

```bash
# Check runtime & BoringSSL readiness and generate an encryption key via CLI
node packages/zalo-personal-cli/dist/src/cli.js doctor
node packages/zalo-personal-cli/dist/src/cli.js keygen

# Log in and stream realtime events as NDJSON for jq / Python / Go pipelines
ZALO_SNAPSHOT_KEY="<key>" node packages/zalo-personal-cli/dist/src/cli.js login --account shop-1
ZALO_SNAPSHOT_KEY="<key>" node packages/zalo-personal-cli/dist/src/cli.js listen --account shop-1 --ndjson

# Launch the HTTP REST + HMAC Webhook + SSE bridge via Docker Compose (n8n / Python / Go)
docker compose up -d --build
```

<details>
<summary><b>More recipes</b>: opt-in pacing · phone history sync · platform check</summary>

<br>

**Pacing.** No call is throttled unless you pass a `Pace`. Limits count people, not calls: a call that reaches ten people uses ten turns.

```ts
import { createPace, findUserByPhone, sendFriendRequest, type ZaloSession } from '@nextstudio/zalo-personal';

// Opt-in and per account. Past a limit it throws `rate_limited` before anything reaches Zalo.
const pace = createPace({
  minDelayMs: 3_000,
  maxDelayMs: 8_000,
  limits: {
    find_user: { max: 30, windowMs: 60 * 60_000 },
    friend_request: { max: 20, windowMs: 24 * 60 * 60_000 },
  },
});

export async function connectByPhone(session: ZaloSession, phone: string): Promise<boolean> {
  const user = await findUserByPhone(session, pace, phone); // undefined: no account, or not searchable by phone
  if (user === undefined) return false;
  await sendFriendRequest(session, pace, user.id, 'Hi! This is the shop you contacted.');
  return true;
}
```

**History from the phone.** Pulls conversations older than the server retains, the same way Zalo Web's "sync messages" button does. Decryption runs in a WebAssembly sandbox (requires native `zstd`: Node 22.15+, Node 24/26, Bun, or Deno).

```ts
import { downloadMedia, parseMessage, readDirectMessage, readGroupMessage, type ZaloAccountClient } from '@nextstudio/zalo-personal';

// Needs a running listener (account.listen) and the owner's approval on the phone.
export async function importPhoneHistory(account: ZaloAccountClient): Promise<void> {
  const result = await account.syncFromPhone({
    from: 0, // everything the phone still holds
    onStatus: (status) => console.log('phone:', status),
    onProgress: (p) => console.log(`[${p.phase}] ${p.conversationsDone}/${p.conversationsTotal} threads · ${p.messagesSynced} msgs`),
    async onMessages(conversation, messages) {
      for (const raw of messages) {
        const msg = conversation.group ? readGroupMessage(raw) : readDirectMessage(raw);
        if (msg === undefined) continue;
        const parsed = parseMessage(msg);
        if (parsed.kind === 'photo' && parsed.url !== undefined) {
          // Automatically rewrites Zalo Mobile /jxl/ photos to browser-safe /jpg/
          const media = await downloadMedia(account, parsed.url);
          console.log(conversation.threadId, media.contentType, media.bytes.byteLength);
        }
      }
    },
  });
  console.log(result); // { conversations, messages, unsent, unresolved, failed }
}
```

**Startup platform diagnostics.**

```ts
import { checkPlatformSupport } from '@nextstudio/zalo-personal';

const support = checkPlatformSupport();
console.log(support.runtime.runtime, support.target, support.boringSslReady);
if (support.notes.length > 0) console.warn(support.notes.join('\n'));
```

</details>

## Resilience & lifecycle

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/lifecycle-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/lifecycle-light.svg">
  <img alt="Listener lifecycle: idle, connecting, ready, reconnecting with backoff and session refresh, then expired on auth failure or closed on stop" src="./docs/assets/lifecycle-light.svg" width="100%">
</picture>

`account.listen()` runs a `ReconnectingListener`, which keeps exactly one live WebSocket per account. If your callbacks throw, the errors go to `onCallbackError` and the reconnect loop keeps running.

| State | Meaning |
|---|---|
| `idle` | Created, not started |
| `connecting` | Socket opening; waits up to 20 s for the first key frame |
| `ready` | Live. Keep-alive fires about every 4 min (±20 %) |
| `reconnecting` | Backing off before trying the next socket endpoint |
| `expired` | Session or proxy credentials rejected. Stops and fires `onSessionExpired` |
| `closed` | Stopped by you, by `maxAttempts`, or by Zalo Web opening elsewhere |

| Option | Default | Effect |
|---|---|---|
| `baseDelayMs` · `maxDelayMs` | 1 s · 60 s | Backoff range |
| `factor` · `jitter` | 2 · ±35 % | Growth per attempt, random spread |
| `stableAfterMs` | 60 s | Attempts reset only after a connection holds this long |
| `refreshAfterAttempts` | 3 | Re-opens the session every N failures, and always after `kicked` |
| `reconnectOnDuplicate` | `false` | Whether to take the line back from another Zalo Web tab |
| `listenerOptions.staleTimeoutMs` | 2 × ping + 15 s | Silent socket is force-closed with code `4000` |

Errors are `ZaloWebError` instances with a stable `code`, plus `zaloCode`, `httpStatus` or `transportCause` when known. Four predicates sort them:

| Predicate | True for | Usual response |
|---|---|---|
| `isAuthError` | `not_logged_in`, Zalo `102`, HTTP `401` / `403` | Scan a new QR |
| `isProxyError` | `bad_proxy`, `proxy_failed`, `proxy_auth` (407) | Swap the proxy |
| `isRateLimitedError` | Zalo `221`, HTTP `429`, a `Pace` limit | Slow down |
| `isRetryableError` | `network`, `timeout`, `proxy_failed`, HTTP `429` / `502` / `503` / `504` | Retry with backoff |

You can swap a dead proxy while the account is running. `setProxy` and `pool.updateProxy` build a new transport while preserving the cookie jar, profile and `deviceId`:

```ts
import { isProxyError, sendText, type ZaloAccountClient, type ZaloAccountPool } from '@nextstudio/zalo-personal';

const SPARE_PROXY = 'socks5h://user:pass@proxy-3.example:1080';

export async function sendOrSwapProxy(
  pool: ZaloAccountPool,
  account: ZaloAccountClient,
  toId: string,
  text: string,
): Promise<void> {
  const session = account.session ?? (await account.openSession());
  try {
    await sendText(session, { toId, clientId: Date.now() }, text);
  } catch (error) {
    if (!isProxyError(error)) throw error;
    // New transport on the spare proxy; cookies, profile and deviceId stay. A running listener restarts on the new route.
    await pool.updateProxy(account.id, SPARE_PROXY);
    await sendText(session, { toId, clientId: Date.now() }, text);
  }
}
```

## Security & isolation

| Boundary | Scope | Guarantee |
|---|---|---|
| Browser profile · `deviceId` | Per account | Fixed for the account's lifetime and stored in its snapshot |
| `CookieJar` | Per account | Accepts only `zalo.me` and `zaloapp.com` cookies; honours `Secure`, host-only, `Path` and expiry |
| TLS · HTTP/2 · WebSocket | Per account | Own `wreq-js` transport, 16 pooled connections by default; `close()` ends every socket |
| Proxy | Per account | HTTPS and WSS share one route; credentials redacted in `stats()` and `proxyRedacted` |
| On-disk snapshots | Per account | AES-256-GCM (`ZPS1`), `id` bound via AAD, `0o600` atomic writes, plaintext zero-filled |
| API version · WASM bytes | Shared per pool | Public assets only, with no cookies and no user data |

- **Host allowlist.** `zaloUrl` checks every request and every redirect hop before any cookie is attached. It allows `https:` and `wss:` only, with no custom port and no userinfo, to `zalo.me`, `zaloapp.com`, `zadn.vn`, `zdn.vn`, `dlfl.vn`, `dlfl.me`, `dlmd.me`, `z-cdn.me` and their subdomains. It follows at most 8 redirects and caps API responses at 12 MiB.
- **Errors carry codes, not secrets.** No `ZaloWebError` contains a URL, query string, cookie, `deviceId` or proxy password. A blocked host is reported as `scheme://host` only.
- **WebAssembly sandbox.** Zalo Web's phone-sync module gets only its own memory and a random source: no network, files, environment, `process` or cookies. The library never runs JavaScript the module hands back.
- **Security policy.** See [`SECURITY.md`](./SECURITY.md) for responsible vulnerability reporting.

## API surface

The `@nextstudio/zalo-personal` root exports **209 functions**, **7 classes**, and **5 constants**, typed under `strict` and `noUncheckedIndexedAccess`.

| Area | Exports | Highlights |
|---|---:|---|
| Accounts & sessions | 8 | `ZaloAccountClient`, `ZaloAccountPool`, `createEncryptedFileStore`, `generateSnapshotKey`, `loginWithQr`, `openSession`, `logout` |
| Transport, identity & runtime | 19 | `createBrowserTransport`, `createBrowserProfile`, `randomBrowserProfile`, `detectRuntime`, `checkPlatformSupport`, `ZaloHttp`, `CookieJar` |
| Realtime | 6 | `ZaloListener`, `ReconnectingListener`, `readDirectMessage`, `readGroupMessage`, `messageRef` |
| Sending | 15 | `sendText`, `sendPhoto`, `sendFile`, `sendGif`, `sendSticker`, `sendVoice`, `sendVideo`, `sendLink` |
| Message actions | 6 | `react`, `recallMessage`, `deleteMessage`, `markSeen`, `markDelivered`, `sendTyping` |
| History | 6 | `readGroupHistory`, `readGroupCloudHistory`, `syncFromPhone`, `loadSyncCrypto` |
| Contacts & outreach | 39 | `listFriends`, `readProfiles`, `findUserByPhone`, `sendFriendRequest`, `createGroup`, `createPace` |
| Groups & boards | 41 | `readGroups`, `readGroupMembers`, `updateGroupSettings`, `createPoll`, `createReminder`, `createNote` |
| Inbox & account | 33 | `setPinned`, `setMuted`, `setArchived`, `writeLabels`, `readOwnProfile`, `updateSetting` |
| Business tools | 25 | `addQuickMessage`, `createAutoReply`, `createProduct`, `listBankAccounts`, `sendBankCard` |
| Stickers & GIFs | 12 | `searchStickers`, `suggestStickers`, `searchGifs`, `listTrendingGifs` |
| Errors | 6 | `ZaloWebError`, `isAuthError`, `isProxyError`, `isRateLimitedError`, `isRetryableError` |

The full export list is in [`packages/zalo-personal/src/index.ts`](./packages/zalo-personal/src/index.ts), with module notes in [`docs/api-reference.md`](./docs/api-reference.md).

## Testing & live verification

```bash
pnpm test                              # 507 tests in 24 files (SDK + CLI + MCP + Bridge + Simulator)
pnpm typecheck                         # strict TypeScript across all workspace packages
pnpm spike --sim                       # live-verification script end to end against the simulator (also --gia-lap)
node scripts/check-runtime-smoke.mjs   # cross-runtime smoke test for Node 20+, Bun, and Deno
node scripts/check-readme-snippets.mjs # strict TypeScript check for every README code block
pnpm spike                             # run on a real spare account: scan the QR, follow the prompts
pnpm spike --browser firefox --os linux --proxy socks5h://user:pass@host:1080
```

The simulator in `tooling/zalo-personal-sim` is an in-memory Zalo Web server and phone. It plugs in through `ZaloTransport`, opens no network port, and serves encrypted service calls, WebSocket frames and phone-sync batches. The spike script never stores cookies, message text or user IDs; it writes only the JSON shape of each response to `.verify/zalo-spike/`, and logs out at the end whether it passes or fails.

Last live run on a spare account (`chrome_149` on Windows through `wreq-js`, Zalo Web API version 700):

| Area | Result |
|---|---|
| QR login, including Zalo's second-scan round | Pass |
| Reopen session from saved cookies · logout | Pass |
| WebSocket listener | 30 min, 0 bad frames |
| Read-only calls | 10 / 10 |
| One-to-one messages and events | 16 / 16 |
| Group messages, mentions and history | Pass |
| Delivery and seen receipts | Pass |
| Phone-sync WebAssembly module | Loads from `chat.zalo.me` |
| `syncFromPhone` | Fixed after that run; one more live pass pending |
| Outreach, settings writes, bank calls | Simulator only, by design |

<details>
<summary><b>Repository layout</b></summary>

<br>

```text
zalo-personal/
├── packages/
│   ├── zalo-personal/          Core SDK (@nextstudio/zalo-personal)
│   ├── zalo-personal-cli/      CLI (zalo-personal)
│   ├── zalo-personal-mcp/      MCP stdio server (Claude Desktop, Cursor, Antigravity, OpenClaw)
│   └── zalo-personal-bridge/   HTTP REST + OpenAPI 3.1 + HMAC Webhook + SSE bridge
├── tooling/zalo-personal-sim/  Zalo Web and phone simulator, integration tests, spike script
├── examples/                   TypeScript, MCP, n8n, Python, and Go examples
├── scripts/                    cross-runtime smoke and README TypeScript snippet checks
├── docs/                       API reference and Archify diagrams
└── assets/logo/                Next Studio marks
```

</details>

## Disclaimer

zalo-personal is an independent project. It is not affiliated with, endorsed by or supported by Zalo or its owner. It calls the same endpoints as the Zalo Web client, and those endpoints can change without notice. Zalo may sign out, restrict or lock accounts that it considers automated. Develop on spare accounts, keep each account's profile, `deviceId` and proxy stable, and follow Zalo's terms and the law where you operate, including consent from the people you message.

## Contributing & license

See [`CONTRIBUTING.md`](./CONTRIBUTING.md), [`CHANGELOG.md`](./CHANGELOG.md), and [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md).

[MIT](./LICENSE) © 2026 cattfan

<br>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/logo/png/lockup-on-dark@4x.png">
    <source media="(prefers-color-scheme: light)" srcset="./assets/logo/png/lockup-on-light@4x.png">
    <img alt="Next Studio" src="./assets/logo/png/lockup-on-light@4x.png" width="140">
  </picture>
  <br>
  <sub>Designed and built by Next Studio</sub>
</p>

<p align="right"><a href="#readme-top">Back to top ↑</a></p>
