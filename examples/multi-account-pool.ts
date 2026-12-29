/**
 * Multi-account Zalo pool using @nextstudio/zalo-personal with deterministic
 * rendezvous proxy pinning, staggered startup, and encrypted snapshot storage.
 *
 * Run:
 *   ZALO_SNAPSHOT_KEY="<32-byte-base64>" \
 *   ZALO_ACCOUNT_IDS="shop-1,shop-2,shop-3" \
 *   ZALO_PROXIES="socks5h://user:pass@proxy-1.example:1080,socks5h://user:pass@proxy-2.example:1080" \
 *   node examples/multi-account-pool.ts
 */
import { rmSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import {
  createEncryptedFileStore,
  isProxyError,
  readDirectMessage,
  sendText,
  ZaloAccountPool,
} from '@nextstudio/zalo-personal';

const snapshotDir = process.env.ZALO_SNAPSHOT_DIR ?? './.snapshots';
const snapshotKey = process.env.ZALO_SNAPSHOT_KEY;
if (!snapshotKey) {
  throw new Error('Missing ZALO_SNAPSHOT_KEY (32 random bytes, base64-encoded).');
}

const accountIds = (process.env.ZALO_ACCOUNT_IDS ?? 'shop-1,shop-2')
  .split(',')
  .map((id) => id.trim())
  .filter(Boolean);

const proxies = (process.env.ZALO_PROXIES ?? '')
  .split(',')
  .map((proxy) => proxy.trim())
  .filter(Boolean);

const store = createEncryptedFileStore({ dir: snapshotDir, key: snapshotKey });

const pool = new ZaloAccountPool({
  ...(proxies.length > 0 ? { proxies, maxAccountsPerProxy: 5 } : {}),
  profileOptions: { families: ['chrome', 'edge', 'firefox'], os: ['windows', 'macos'] },
  maxConcurrentConnects: 3,
  onSnapshotChange: (snapshot) => store.save(snapshot),
});

for (const id of accountIds) {
  const snapshot = await store.load(id);
  if (snapshot !== undefined) {
    await pool.restore(snapshot);
    console.log(`[pool] Restored account "${id}" (proxy: ${pool.get(id)?.proxyRedacted ?? 'direct'})`);
    continue;
  }

  const account = await pool.add({ id });
  const qrPath = `${id}-qr.png`;
  try {
    await account.loginWithQr({
      onQr({ png, second }) {
        writeFileSync(qrPath, Buffer.from(png, 'base64'), { mode: 0o600 });
        console.log(`[${id}] ${second ? 'Updated' : 'Created'} ${qrPath} — scan with Zalo mobile app.`);
      },
      onScanned({ name }) {
        console.log(`[${id}] Scanned by ${name}. Confirm on phone.`);
      },
    });
  } finally {
    rmSync(qrPath, { force: true });
  }
}

let nextClientId = Date.now();

const { ok, failed } = await pool.connectAll(
  (account) => ({
    onReady: () => console.log(`[${account.id}] Listening.`),
    onMessages(rawMessages) {
      const session = account.session;
      if (session === undefined) return;
      for (const msg of rawMessages.map(readDirectMessage)) {
        if (msg === undefined || msg.fromMe) continue;
        sendText(
          session,
          { toId: msg.peerId, clientId: nextClientId++ },
          'Thanks for messaging us! Our team will respond shortly.',
        ).catch((err: unknown) => {
          if (isProxyError(err)) {
            console.warn(`[${account.id}] Proxy error detected — swap via pool.updateProxy(id, spareProxy).`);
          } else {
            console.error(`[${account.id}] Send failed:`, err);
          }
        });
      }
    },
    onClosed(kind, code) {
      console.log(`[${account.id}] Listener closed: ${kind} (${code})`);
    },
  }),
  (account) => ({
    onSessionExpired() {
      console.warn(`[${account.id}] Session expired; re-authenticate with QR login.`);
    },
  }),
);

console.log(`[pool] Connected: ${ok.length}, Failed: ${failed.length}`, pool.stats());
for (const failure of failed) {
  console.error(`[pool] Account "${failure.id}" failed to connect:`, failure.error);
}

const shutdown = (): void => {
  console.log('[pool] Closing all accounts...');
  pool
    .closeAll()
    .catch((err: unknown) => console.error('[pool] Shutdown error:', err))
    .finally(() => process.exit(0));
};

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
