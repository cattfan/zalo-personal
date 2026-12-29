# @nextstudio/zalo-personal

TypeScript client for Zalo Web: QR login, sessions, a self-healing realtime listener and typed calls for messages, media, groups, friends, labels and phone history sync. Traffic goes through a native Rust BoringSSL stack ([wreq-js](https://www.npmjs.com/package/wreq-js)) that looks like a real desktop browser on the wire. Run one personal account, or hundreds of isolated ones in a single process.

- One runtime dependency (`wreq-js`), ESM only, strict TypeScript types.
- Node.js 20.19+ (20, 22, 24 and 26 lines), Bun and Deno.
- Windows, macOS, Linux (glibc and musl) and Android on ARM64.

Use a spare Zalo account: Zalo may lock accounts that connect this way.

## Install

```bash
npm install @nextstudio/zalo-personal
# or: pnpm add @nextstudio/zalo-personal · bun add @nextstudio/zalo-personal · deno add npm:@nextstudio/zalo-personal
```

## Quick start

```ts
import { writeFileSync } from 'node:fs';
import { createEncryptedFileStore, readDirectMessage, sendText, ZaloAccountClient } from '@nextstudio/zalo-personal';

// Session cookies are credentials: keep them encrypted. Make a key once with generateSnapshotKey().
const store = createEncryptedFileStore({ dir: './sessions', key: process.env.ZALO_SNAPSHOT_KEY ?? '' });

const saved = await store.load('shop-1');
const account = saved
  ? await ZaloAccountClient.fromSnapshot(saved, { onSnapshotChange: store.save })
  : await ZaloAccountClient.create({ id: 'shop-1', browser: 'chrome', os: 'windows', onSnapshotChange: store.save });

if (saved === undefined) {
  // The PNG is a live login credential: show it to the owner, never log or keep it.
  await account.loginWithQr({ onQr: ({ png }) => writeFileSync('qr.png', Buffer.from(png, 'base64')) });
}
await account.openSession();

let clientId = Date.now();
await account.listen({
  onMessages(messages) {
    for (const msg of messages.map(readDirectMessage)) {
      if (msg === undefined || msg.fromMe || account.session === undefined) continue;
      sendText(account.session, { toId: msg.peerId, clientId: clientId++ }, 'Thanks! We will reply shortly.').catch(console.error);
    }
  },
  onClosed: (kind, code) => console.log(`listener closed: ${kind} (${code})`),
});
```

## Runtimes and platforms

The library imports cleanly everywhere. A feature that needs something the runtime or machine lacks fails with a `ZaloWebError` you can test with `isUnsupportedError()`, never with a raw `ReferenceError` or a native loader message.

| Feature | Needs | Error when missing |
| --- | --- | --- |
| `createBrowserTransport`, `createBrowserProfile` (browser TLS, HTTP/2 and WebSocket) | A prebuilt `wreq-js` binary: `darwin-x64`, `darwin-arm64`, `linux-x64-gnu`, `linux-arm64-gnu`, `linux-x64-musl`, `linux-arm64-musl`, `win32-x64-msvc`, `win32-arm64-msvc`, `android-arm64` | `unsupported_platform` |
| `nodeTransport` listener | A global `WebSocket` (Node.js 22+, Bun, Deno) | `unsupported_runtime` |
| `syncFromPhone` | zstd in `node:zlib` (Node.js 22.15+ or 23.8+, Bun, Deno) | `unsupported_runtime` |
| `await using` on clients, pools and transports | `Symbol.asyncDispose` | call `close()` instead |

Check the machine at start-up instead of failing halfway:

```ts
import { checkPlatformSupport } from '@nextstudio/zalo-personal/runtime';

const support = checkPlatformSupport();
// { supported, boringSslReady, target?, runtime: { runtime, version, platform, arch, capabilities }, notes }
if (!support.boringSslReady) console.warn(support.notes.join('\n'));
```

`detectRuntime()` returns the `runtime` part on its own. Neither function throws, and `notes` never contain file paths or raw loader errors.

## Encrypted snapshot store

`createEncryptedFileStore({ dir, key })` keeps one `AccountSnapshot` per account in `<dir>/<id>.snapshot`, with no extra dependency.

- AES-256-GCM. File layout: `ZPS1` | 12-byte IV | 16-byte GCM tag | ciphertext. The header and the account id are bound into the tag, so a changed byte, a wrong key or a file copied to another id's name is rejected with `snapshot_unreadable`.
- Writes go to a `0o600` temp file, are flushed, then renamed over the old file: a crash leaves either the old or the new snapshot, never half of one. Calls for the same id run in call order, so the latest `save` always wins.
- The key is 32 bytes: a `Buffer`/`Uint8Array`, 64 hex characters or 44 base64 characters. Anything else, including a key of 32 identical bytes, throws `bad_key` right away. Errors never contain the key or session data.
- Ids may use letters, digits and `. _ @ + = -` (up to 128 characters, not starting with a dot). Path separators, `..`, NUL and Windows device names throw `bad_input`.

```ts
import { createEncryptedFileStore, generateSnapshotKey } from '@nextstudio/zalo-personal/snapshot-store';

const key = generateSnapshotKey(); // 32 random bytes, base64: store it in your secret manager
const store = createEncryptedFileStore({ dir: './sessions', key });
await store.save(snapshot);
await store.load('shop-1'); // AccountSnapshot | undefined
await store.list();         // ['shop-1', ...]
await store.remove('shop-1');
```

## Entry points

| Import | Contents |
| --- | --- |
| `@nextstudio/zalo-personal` | Everything, including the two below |
| `@nextstudio/zalo-personal/runtime` | `detectRuntime`, `checkPlatformSupport`, `nativeTargetFor`, `NATIVE_TARGETS` |
| `@nextstudio/zalo-personal/snapshot-store` | `createEncryptedFileStore`, `generateSnapshotKey` |

Importing either subpath does not load the native binary; `checkPlatformSupport()` loads it once, to probe it.

## License

MIT
