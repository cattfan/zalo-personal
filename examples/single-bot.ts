/**
 * Single-account Zalo auto-responder using @nextstudio/zalo-personal
 * with built-in AES-256-GCM encrypted snapshot persistence.
 *
 * Run:
 *   ZALO_SNAPSHOT_KEY="<32-byte-base64>" node examples/single-bot.ts
 * Generate a key:
 *   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
 */
import { rmSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import {
  createEncryptedFileStore,
  isAuthError,
  readDirectMessage,
  sendText,
  ZaloAccountClient,
  type QrLoginEvents,
} from '@nextstudio/zalo-personal';

const accountId = process.env.ZALO_ACCOUNT_ID ?? 'shop-1';
const snapshotDir = process.env.ZALO_SNAPSHOT_DIR ?? './.snapshots';
const snapshotKey = process.env.ZALO_SNAPSHOT_KEY;

if (!snapshotKey) {
  throw new Error('Missing ZALO_SNAPSHOT_KEY (32 random bytes, base64-encoded).');
}

const store = createEncryptedFileStore({ dir: snapshotDir, key: snapshotKey });
const qrPath = `${accountId}-qr.png`;

const qrEvents: QrLoginEvents = {
  // The QR PNG is a live login credential: show it only to the account owner and delete after login.
  onQr({ png, second }) {
    writeFileSync(qrPath, Buffer.from(png, 'base64'), { mode: 0o600 });
    console.log(
      second
        ? `[${accountId}] Second scan requested — updated ${qrPath}.`
        : `[${accountId}] Scan ${qrPath} with the Zalo mobile app.`,
    );
  },
  onScanned({ name }) {
    console.log(`[${accountId}] Scanned by ${name}. Confirm login on your phone.`);
  },
};

const loginWithQrAndCleanup = async (account: ZaloAccountClient): Promise<void> => {
  try {
    await account.loginWithQr(qrEvents);
  } finally {
    rmSync(qrPath, { force: true });
  }
};

const saved = await store.load(accountId);
const account = saved
  ? await ZaloAccountClient.fromSnapshot(saved, {
      onSnapshotChange: (snapshot) => store.save(snapshot),
    })
  : await ZaloAccountClient.create({
      id: accountId,
      browser: 'chrome',
      os: 'windows',
      ...(process.env.ZALO_PROXY ? { proxy: process.env.ZALO_PROXY } : {}),
      onSnapshotChange: (snapshot) => store.save(snapshot),
    });

if (saved === undefined) {
  await loginWithQrAndCleanup(account);
}

await account.openSession().catch(async (error: unknown) => {
  if (!isAuthError(error)) throw error;
  console.warn(`[${accountId}] Saved cookies rejected; starting a fresh QR login.`);
  await loginWithQrAndCleanup(account);
  return account.openSession();
});

let nextClientId = Date.now();

async function replyText(toId: string, text: string): Promise<void> {
  const session = account.session ?? (await account.openSession());
  await sendText(session, { toId, clientId: nextClientId++ }, text);
}

await account.listen(
  {
    onReady: () => console.log(`[${accountId}] Realtime listener ready.`),
    onMessages(rawMessages) {
      for (const msg of rawMessages.map(readDirectMessage)) {
        if (msg === undefined || msg.fromMe) continue;
        replyText(msg.peerId, 'Thanks for reaching out! We will reply shortly.').catch((err: unknown) => {
          console.error(`[${accountId}] Reply failed:`, err);
        });
      }
    },
    onClosed(kind, code) {
      console.log(`[${accountId}] Listener closed: ${kind} (${code})`);
    },
  },
  {
    onSessionExpired() {
      console.warn(`[${accountId}] Session expired. Restart to scan a new QR code.`);
    },
  },
);

const shutdown = (): void => {
  console.log(`[${accountId}] Shutting down...`);
  account
    .close()
    .catch((err: unknown) => console.error(`[${accountId}] Close error:`, err))
    .finally(() => process.exit(0));
};

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
