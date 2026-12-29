export interface BridgeEnvConfig {
  readonly host: string;
  readonly port: number;
  readonly token: string;
  readonly snapshotDir?: string;
  readonly snapshotKey?: string;
  readonly webhookUrl?: string;
  readonly webhookSecret?: string;
  readonly webhookAllowPrivate: boolean;
  readonly proxies: readonly string[];
  readonly autoConnectRestored: boolean;
  readonly openapiRequireAuth: boolean;
}

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === '') return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === '1' || normalized === 'true' || normalized === 'yes') return true;
  if (normalized === '0' || normalized === 'false' || normalized === 'no') return false;
  return fallback;
}

function parseProxies(env: NodeJS.ProcessEnv): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const sources = [env.ZALO_PROXIES, env.ZALO_PROXY];
  for (const raw of sources) {
    if (raw === undefined) continue;
    for (const part of raw.split(',')) {
      const trimmed = part.trim();
      if (trimmed.length > 0 && !seen.has(trimmed)) {
        seen.add(trimmed);
        out.push(trimmed);
      }
    }
  }
  return out;
}

/**
 * Parses and validates runtime configuration from environment variables.
 * Fails closed if `ZALO_BRIDGE_TOKEN` is missing or `ZALO_BRIDGE_PORT` is invalid.
 */
export function loadBridgeConfigFromEnv(env: NodeJS.ProcessEnv = process.env): BridgeEnvConfig {
  const host = (env.ZALO_BRIDGE_HOST ?? '127.0.0.1').trim() || '127.0.0.1';
  const rawPort = (env.ZALO_BRIDGE_PORT ?? '8787').trim();
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid ZALO_BRIDGE_PORT: expected integer 0..65535`);
  }

  const token = (env.ZALO_BRIDGE_TOKEN ?? '').trim();
  if (token.length === 0) {
    throw new Error('Missing ZALO_BRIDGE_TOKEN environment variable');
  }

  const snapshotKey = env.ZALO_SNAPSHOT_KEY?.trim() || undefined;
  const snapshotDir = snapshotKey !== undefined
    ? (env.ZALO_SNAPSHOT_DIR?.trim() || './.snapshots')
    : undefined;

  const webhookUrl = env.ZALO_WEBHOOK_URL?.trim() || undefined;
  const webhookSecret = env.ZALO_WEBHOOK_SECRET?.trim() || undefined;
  const webhookAllowPrivate = parseBool(env.ZALO_WEBHOOK_ALLOW_PRIVATE, false);
  const autoConnectRestored = parseBool(env.ZALO_BRIDGE_AUTO_CONNECT, true);
  const openapiRequireAuth = parseBool(env.ZALO_BRIDGE_OPENAPI_AUTH, true);

  return {
    host,
    port,
    token,
    ...(snapshotDir === undefined ? {} : { snapshotDir }),
    ...(snapshotKey === undefined ? {} : { snapshotKey }),
    ...(webhookUrl === undefined ? {} : { webhookUrl }),
    ...(webhookSecret === undefined ? {} : { webhookSecret }),
    webhookAllowPrivate,
    proxies: parseProxies(env),
    autoConnectRestored,
    openapiRequireAuth,
  };
}
