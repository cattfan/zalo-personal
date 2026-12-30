#!/usr/bin/env node
import process from 'node:process';
import { createEncryptedFileStore } from '@nextstudio/zalo-personal';
import { loadBridgeConfigFromEnv } from './config.ts';
import { createBridgeServer } from './server.ts';

const VERSION = '0.2.0';

function printHelp(): void {
  process.stdout.write(
    [
      `zalo-personal-bridge v${VERSION}`,
      '',
      'HTTP REST, HMAC-SHA256 Signed Webhook, and SSE bridge for @nextstudio/zalo-personal.',
      '',
      'Environment variables:',
      '  ZALO_BRIDGE_HOST           Bind address (default: 127.0.0.1)',
      '  ZALO_BRIDGE_PORT           Bind port (default: 8787)',
      '  ZALO_BRIDGE_TOKEN          Required auth token (Bearer / X-API-Key)',
      '  ZALO_SNAPSHOT_DIR          Encrypted snapshot directory (default: ./.snapshots)',
      '  ZALO_SNAPSHOT_KEY          32-byte base64 or 64-char hex AES-256-GCM key',
      '  ZALO_WEBHOOK_URL           Optional outgoing webhook endpoint URL',
      '  ZALO_WEBHOOK_SECRET        Optional HMAC-SHA256 signing secret',
      '  ZALO_WEBHOOK_ALLOW_PRIVATE Allow loopback/RFC1918 webhook targets (default: false)',
      '  ZALO_PROXY / ZALO_PROXIES  Optional comma-separated proxy pool',
      '',
    ].join('\n'),
  );
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    printHelp();
    return;
  }
  if (args.includes('--version') || args.includes('-v')) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }

  const config = loadBridgeConfigFromEnv(process.env);
  const snapshotStore = config.snapshotDir !== undefined && config.snapshotKey !== undefined
    ? createEncryptedFileStore({ dir: config.snapshotDir, key: config.snapshotKey })
    : undefined;

  const bridge = createBridgeServer({
    host: config.host,
    port: config.port,
    token: config.token,
    openapiRequireAuth: config.openapiRequireAuth,
    ...(snapshotStore === undefined ? {} : { snapshotStore }),
    ...(config.proxies.length > 0 ? { poolOptions: { proxies: config.proxies } } : {}),
    ...(config.webhookUrl === undefined
      ? {}
      : {
          webhook: {
            url: config.webhookUrl,
            ...(config.webhookSecret === undefined ? {} : { secret: config.webhookSecret }),
            allowPrivateNetwork: config.webhookAllowPrivate,
          },
        }),
    onError: (err, context) => {
      const msg = err instanceof Error ? err.message : 'unknown error';
      process.stderr.write(`[bridge] ${context}: ${msg}\n`);
    },
  });

  let restoredCount = 0;
  if (snapshotStore !== undefined) {
    const ids = await snapshotStore.list();
    for (const id of ids) {
      try {
        const snapshot = await snapshotStore.load(id);
        if (snapshot !== undefined) {
          await bridge.pool.restore(snapshot);
          restoredCount++;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'unknown error';
        process.stderr.write(`[bridge] Failed to restore snapshot "${id}": ${msg}\n`);
      }
    }
  }

  const bound = await bridge.listen(config.port, config.host);
  process.stdout.write(
    `[bridge] Listening on ${bound.url} (accounts: ${bridge.pool.size}, snapshots: ${snapshotStore !== undefined ? 'encrypted' : 'memory'}, webhook: ${bridge.webhook !== undefined ? 'enabled' : 'disabled'})\n`,
  );

  let shuttingDown = false;

  if (restoredCount > 0 && config.autoConnectRestored) {
    void (async () => {
      for (const client of bridge.pool.list()) {
        if (shuttingDown) return;
        try {
          await bridge.connectAccount(client.id);
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'unknown error';
          process.stderr.write(`[bridge] Failed to connect restored account "${client.id}": ${msg}\n`);
        }
      }
    })();
  }

  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stdout.write(`[bridge] Received ${signal}, shutting down...\n`);
    bridge
      .close()
      .then(() => {
        process.exit(0);
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : 'unknown error';
        process.stderr.write(`[bridge] Shutdown error: ${msg}\n`);
        process.exit(1);
      });
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

void main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`[bridge] Startup failed: ${msg}\n`);
  process.exit(1);
});
