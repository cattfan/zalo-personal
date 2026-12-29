import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  isRecord,
  listFriends,
  listGroupIds,
  REACTIONS,
  react,
  readDirectMessage,
  readGroupMessage,
  readGroups,
  recallMessage,
  sendText,
  ZaloAccountPool,
  ZaloWebError,
  type AccountClientOptions,
  type AccountPoolOptions,
  type BrowserOs,
  type ListenerEvents,
  type PoolStats,
  type QuotableMessage,
  type ReactionName,
  type ReconnectOptions,
  type ReconnectState,
  type SnapshotStore,
  type TextOptions,
  type ZaloAccountClient,
  type ZaloSession,
} from '@nextstudio/zalo-personal';
import { verifyAuthHeader } from './auth.ts';
import { BridgeHttpError, mapErrorToHttp } from './errors.ts';
import {
  SseHub,
  toDirectMessagePayload,
  toGroupMessagePayload,
  type BridgeEvent,
} from './events.ts';
import { buildOpenApiSpec } from './openapi.ts';
import { WebhookDispatcher, type WebhookDispatcherOptions } from './webhook.ts';

const DEFAULT_MAX_BODY_BYTES = 1024 * 1024; // 1 MiB
const DEFAULT_CONNECT_READY_TIMEOUT_MS = 5_000;
const ACCOUNT_ID_RE = /^[A-Za-z0-9_@+=-][A-Za-z0-9._@+=-]{0,127}$/;
const WINDOWS_DEVICE_RE = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;
const VALID_OS = new Set<BrowserOs>(['windows', 'macos', 'linux']);
const GROUP_BATCH_SIZE = 50;

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
};

export interface AccountSummary {
  readonly id: string;
  readonly uid: string | null;
  readonly state: ReconnectState | 'unstarted';
  readonly connected: boolean;
  readonly hasSession: boolean;
  readonly closed: boolean;
  readonly proxy: string | null;
  readonly profile: {
    readonly id: string;
    readonly family: string;
    readonly os: BrowserOs;
  };
}

export interface HealthResponse {
  readonly ok: true;
  readonly uptimeMs: number;
  readonly accounts: {
    readonly total: number;
    readonly ready: number;
    readonly byState: PoolStats['byState'];
  };
}

export interface ConnectAccountResult {
  readonly ok: true;
  readonly account: AccountSummary;
}

export interface BridgeServerOptions {
  /** Bind hostname. Default: '127.0.0.1'. */
  host?: string;
  /** Bind port. Default: 8787 (0 selects an ephemeral port). */
  port?: number;
  /** Static auth token verified via constant-time Bearer or X-API-Key check. */
  token?: string;
  /**
   * Explicitly allow starting without a token (test/local only).
   * Default: false (fails closed if `token` is missing/empty).
   */
  allowUnauthenticated?: boolean;
  /** Whether `GET /openapi.json` requires authentication. Default: true. */
  openapiRequireAuth?: boolean;
  /** Optional externally managed `ZaloAccountPool` (e.g. with simulated transport in tests). */
  pool?: ZaloAccountPool;
  /** Options used to construct an internal `ZaloAccountPool` when `pool` is omitted. */
  poolOptions?: AccountPoolOptions;
  /** Optional encrypted `SnapshotStore` used for account persistence and restore. */
  snapshotStore?: SnapshotStore;
  /** Optional outgoing signed webhook dispatcher or options. */
  webhook?: WebhookDispatcher | WebhookDispatcherOptions;
  /** Maximum JSON request body size in bytes. Default: 1_048_576 (1 MiB). */
  maxBodyBytes?: number;
  /** Interval for SSE `: keepalive` comments in ms. Default: 25_000. */
  sseKeepAliveMs?: number;
  /** Maximum concurrent SSE subscribers. Default: 100. */
  maxSseClients?: number;
  /** Default `ReconnectingListener` options applied by `/v1/accounts/:id/connect`. */
  reconnectOptions?: ReconnectOptions;
  /** Max time to wait for initial WebSocket `onReady` during `/connect` (ms). Default: 5_000. */
  connectReadyTimeoutMs?: number;
  /** Non-fatal error observer (webhook delivery failures, listener callback errors, etc.). */
  onError?: (error: unknown, context: string) => void;
}

export interface BridgeServer {
  readonly server: Server;
  readonly pool: ZaloAccountPool;
  readonly sse: SseHub;
  readonly webhook: WebhookDispatcher | undefined;
  address(): { host: string; port: number } | undefined;
  url(): string;
  listen(port?: number, host?: string): Promise<{ host: string; port: number; url: string }>;
  connectAccount(id: string, opts?: { force?: boolean }): Promise<ConnectAccountResult>;
  close(opts?: { closePool?: boolean }): Promise<void>;
}

function isValidAccountId(value: unknown): value is string {
  return (
    typeof value === 'string'
    && ACCOUNT_ID_RE.test(value)
    && !value.includes('..')
    && !WINDOWS_DEVICE_RE.test(value)
  );
}

function summarizeAccount(client: ZaloAccountClient): AccountSummary {
  const state = client.reconnector?.state ?? 'unstarted';
  return {
    id: client.id,
    uid: client.uid ?? null,
    state,
    connected: state === 'ready',
    hasSession: client.session !== undefined,
    closed: client.closed,
    proxy: client.proxyRedacted ?? null,
    profile: {
      id: client.profile.id,
      family: client.profile.family,
      os: client.profile.os,
    },
  };
}

function decodePathParam(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new BridgeHttpError(400, 'bad_input', 'Malformed URL path parameter');
  }
}

function normalizePathname(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
}

function writeJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
): void {
  if (res.writableEnded || res.destroyed) return;
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(statusCode, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(payload.byteLength),
    ...extraHeaders,
  });
  res.end(payload);
}

function parsePositiveIntQuery(raw: string | null, name: string, fallback: number, max: number): number {
  if (raw === null || raw.trim() === '') return fallback;
  if (!/^\d+$/.test(raw.trim())) {
    throw new BridgeHttpError(400, 'bad_input', `Query parameter "${name}" must be a positive integer`);
  }
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new BridgeHttpError(400, 'bad_input', `Query parameter "${name}" must be between 1 and ${max}`);
  }
  return value;
}

function parseOptionalBoolQuery(raw: string | null): boolean {
  if (raw === null) return false;
  const v = raw.trim().toLowerCase();
  return v === 'true' || v === '1';
}

function readBodyText(req: IncomingMessage, maxBodyBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const contentLengthHeader = req.headers['content-length'];
    if (typeof contentLengthHeader === 'string' && contentLengthHeader.trim() !== '') {
      const declared = Number(contentLengthHeader.trim());
      if (Number.isFinite(declared) && declared > maxBodyBytes) {
        req.resume();
        reject(
          new BridgeHttpError(
            413,
            'payload_too_large',
            `Request body exceeds limit of ${maxBodyBytes} bytes`,
            { Connection: 'close' },
          ),
        );
        return;
      }
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const cleanup = (): void => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('aborted', onAborted);
    };

    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onData = (chunk: Buffer | string): void => {
      if (settled) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      totalBytes += buf.byteLength;
      if (totalBytes > maxBodyBytes) {
        chunks.length = 0;
        req.resume();
        fail(
          new BridgeHttpError(
            413,
            'payload_too_large',
            `Request body exceeds limit of ${maxBodyBytes} bytes`,
            { Connection: 'close' },
          ),
        );
        return;
      }
      chunks.push(buf);
    };

    const onEnd = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(Buffer.concat(chunks).toString('utf8'));
    };

    const onError = (err: Error): void => {
      fail(err);
    };

    const onAborted = (): void => {
      fail(new BridgeHttpError(400, 'request_aborted', 'Client aborted request body'));
    };

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
  });
}

async function readJsonObject(
  req: IncomingMessage,
  maxBodyBytes: number,
  allowEmpty = false,
): Promise<Record<string, unknown>> {
  const raw = await readBodyText(req, maxBodyBytes);
  if (raw.trim() === '') {
    if (allowEmpty) return {};
    throw new BridgeHttpError(400, 'invalid_json', 'Request body must be a JSON object');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new BridgeHttpError(400, 'invalid_json', 'Request body contains invalid JSON');
  }
  if (!isRecord(parsed)) {
    throw new BridgeHttpError(400, 'invalid_json', 'Request body must be a JSON object');
  }
  return parsed;
}

function requireNonEmptyString(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new BridgeHttpError(400, 'bad_input', `Field "${field}" must be a non-empty string`);
  }
  return value;
}

function optionalBoolean(body: Record<string, unknown>, field: string): boolean | undefined {
  const value = body[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') {
    throw new BridgeHttpError(400, 'bad_input', `Field "${field}" must be a boolean`);
  }
  return value;
}

function parseQuoteInput(raw: unknown): QuotableMessage {
  if (!isRecord(raw)) {
    throw new BridgeHttpError(400, 'bad_input', 'Field "quote" must be an object');
  }
  const msgId = requireNonEmptyString(raw, 'msgId');
  const cliMsgId = requireNonEmptyString(raw, 'cliMsgId');
  const senderId = requireNonEmptyString(raw, 'senderId');
  const type = raw.type === undefined ? 'webchat' : requireNonEmptyString(raw, 'type');
  if (typeof raw.sentAt !== 'number' || !Number.isFinite(raw.sentAt)) {
    throw new BridgeHttpError(400, 'bad_input', 'Field "quote.sentAt" must be a finite number');
  }
  if (raw.content === undefined) {
    throw new BridgeHttpError(400, 'bad_input', 'Field "quote.content" is required');
  }
  if (raw.ttlMs !== undefined && (typeof raw.ttlMs !== 'number' || !Number.isFinite(raw.ttlMs) || raw.ttlMs < 0)) {
    throw new BridgeHttpError(400, 'bad_input', 'Field "quote.ttlMs" must be a non-negative number');
  }
  return {
    msgId,
    cliMsgId,
    senderId,
    type,
    sentAt: raw.sentAt,
    content: raw.content,
    ...(raw.ttlMs === undefined ? {} : { ttlMs: raw.ttlMs }),
    ...(raw.propertyExt === undefined ? {} : { propertyExt: raw.propertyExt }),
  };
}

function isReactionName(value: string): value is ReactionName {
  return Object.hasOwn(REACTIONS, value);
}

/**
 * Creates a zero-third-party-dependency HTTP REST, SSE, and HMAC-SHA256 webhook bridge server
 * wrapping `ZaloAccountPool`. Supports `port: 0` and custom pools for deterministic testing.
 */
export function createBridgeServer(options: BridgeServerOptions = {}): BridgeServer {
  const defaultHost = options.host ?? '127.0.0.1';
  const defaultPort = options.port ?? 8787;
  const token = options.token ?? '';
  const allowUnauthenticated = options.allowUnauthenticated === true;
  if (!allowUnauthenticated && token.trim() === '') {
    throw new Error('Bridge token is required unless allowUnauthenticated is explicitly enabled');
  }

  const openapiRequireAuth = options.openapiRequireAuth !== false;
  const maxBodyBytes = Math.max(1024, options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES);
  const connectReadyTimeoutMs = Math.max(0, options.connectReadyTimeoutMs ?? DEFAULT_CONNECT_READY_TIMEOUT_MS);
  const snapshotStore = options.snapshotStore;
  const onError = options.onError;

  const pool = options.pool ?? new ZaloAccountPool({
    ...options.poolOptions,
    ...(snapshotStore !== undefined && options.poolOptions?.onSnapshotChange === undefined
      ? { onSnapshotChange: (snapshot) => snapshotStore.save(snapshot) }
      : {}),
  });

  const sse = new SseHub({
    ...(options.sseKeepAliveMs === undefined ? {} : { keepAliveMs: options.sseKeepAliveMs }),
    ...(options.maxSseClients === undefined ? {} : { maxClients: options.maxSseClients }),
  });

  const webhook = options.webhook === undefined
    ? undefined
    : options.webhook instanceof WebhookDispatcher
      ? options.webhook
      : new WebhookDispatcher({
          onDeliveryError: (err) => { onError?.(err, 'webhook_delivery'); },
          ...options.webhook,
        });

  const openApiSpec = buildOpenApiSpec();
  const startedAt = Date.now();
  let clientIdCounter = Date.now();
  let listening = false;
  let closed = false;

  const nextClientId = (): number => {
    const now = Date.now();
    clientIdCounter = Math.max(now, clientIdCounter + 1);
    return clientIdCounter;
  };

  const emitEvent = (event: BridgeEvent, dispatchWebhook = true): void => {
    sse.broadcast(event);
    if (dispatchWebhook) {
      webhook?.enqueue(event);
    }
  };

  const requireAuth = (req: IncomingMessage): void => {
    if (allowUnauthenticated && token.length === 0) return;
    const check = verifyAuthHeader(req.headers, token);
    if (!check.ok) {
      throw new BridgeHttpError(
        401,
        'unauthorized',
        'Valid Authorization: Bearer <token> or X-API-Key header required',
        { 'WWW-Authenticate': 'Bearer realm="zalo-personal-bridge"' },
      );
    }
  };

  const ensureAccount = (id: string): ZaloAccountClient => {
    const client = pool.get(id);
    if (client === undefined) {
      throw new ZaloWebError('account_not_found');
    }
    return client;
  };

  const ensureSession = async (id: string): Promise<ZaloSession> => {
    const client = ensureAccount(id);
    return client.session ?? await client.openSession();
  };

  const connectAccount = async (
    id: string,
    connectOpts: { force?: boolean } = {},
  ): Promise<ConnectAccountResult> => {
    const client = ensureAccount(id);
    if (!connectOpts.force && client.reconnector?.state === 'ready') {
      return { ok: true, account: summarizeAccount(client) };
    }

    await client.openSession();

    let settled = false;
    let resolveReady: (() => void) | undefined;
    const readyPromise = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    const settleReady = (): void => {
      if (settled) return;
      settled = true;
      resolveReady?.();
    };

    const listenerEvents: ListenerEvents = {
      onReady: () => {
        settleReady();
        emitEvent({
          event: 'ready',
          accountId: id,
          timestamp: new Date().toISOString(),
        }, false);
      },
      onMessages: (rawMessages) => {
        const timestamp = new Date().toISOString();
        for (const raw of rawMessages) {
          const parsed = readDirectMessage(raw);
          if (parsed === undefined) continue;
          emitEvent({
            event: 'message',
            accountId: id,
            timestamp,
            message: toDirectMessagePayload(parsed),
          });
        }
      },
      onGroupMessages: (rawMessages) => {
        const timestamp = new Date().toISOString();
        for (const raw of rawMessages) {
          const parsed = readGroupMessage(raw);
          if (parsed === undefined) continue;
          emitEvent({
            event: 'message',
            accountId: id,
            timestamp,
            message: toGroupMessagePayload(parsed),
          });
        }
      },
      onReactions: (reactions) => {
        const timestamp = new Date().toISOString();
        for (const reaction of reactions) {
          emitEvent({
            event: 'reaction',
            accountId: id,
            timestamp,
            reaction,
          });
        }
      },
      onReceipts: (receipts) => {
        const timestamp = new Date().toISOString();
        for (const receipt of receipts) {
          emitEvent({
            event: 'receipt',
            accountId: id,
            timestamp,
            receipt,
          });
        }
      },
      onTyping: (typingList) => {
        const timestamp = new Date().toISOString();
        for (const typing of typingList) {
          emitEvent({
            event: 'typing',
            accountId: id,
            timestamp,
            typing,
          });
        }
      },
      onGroupEvents: (groupEvents) => {
        const timestamp = new Date().toISOString();
        for (const groupEvent of groupEvents) {
          emitEvent({
            event: 'group_event',
            accountId: id,
            timestamp,
            groupEvent,
          });
        }
      },
      onFriendEvents: (friendEvents) => {
        const timestamp = new Date().toISOString();
        for (const friendEvent of friendEvents) {
          emitEvent({
            event: 'friend_event',
            accountId: id,
            timestamp,
            friendEvent,
          });
        }
      },
      onCallbackError: (err) => {
        onError?.(err, 'listener_callback');
      },
      onClosed: (kind, code) => {
        settleReady();
        emitEvent({
          event: 'closed',
          accountId: id,
          timestamp: new Date().toISOString(),
          kind,
          code,
        });
      },
    };

    const baseReconnect = options.reconnectOptions;
    const reconnectOpts: ReconnectOptions = {
      ...baseReconnect,
      onSessionExpired: (err) => {
        settleReady();
        emitEvent({
          event: 'expired',
          accountId: id,
          timestamp: new Date().toISOString(),
          code: err instanceof ZaloWebError ? err.code : 'session_expired',
        });
        baseReconnect?.onSessionExpired?.(err);
      },
    };

    await client.listen(listenerEvents, reconnectOpts);

    if (connectReadyTimeoutMs > 0 && !settled) {
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          readyPromise,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, connectReadyTimeoutMs);
            timer.unref?.();
          }),
        ]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    }

    return {
      ok: true,
      account: summarizeAccount(client),
    };
  };

  const handleSendText = async (
    accountId: string,
    body: Record<string, unknown>,
    res: ServerResponse,
  ): Promise<void> => {
    const toId = requireNonEmptyString(body, 'toId');
    const text = requireNonEmptyString(body, 'text');
    const group = optionalBoolean(body, 'group') ?? false;

    let clientId: number;
    if (body.clientId === undefined) {
      clientId = nextClientId();
    } else if (typeof body.clientId === 'number' && Number.isSafeInteger(body.clientId) && body.clientId > 0) {
      clientId = body.clientId;
    } else {
      throw new BridgeHttpError(400, 'bad_input', 'Field "clientId" must be a positive safe integer');
    }

    const textOpts: TextOptions = {};
    if (body.quote !== undefined) {
      textOpts.quote = parseQuoteInput(body.quote);
    }
    if (body.ttlMs !== undefined) {
      if (typeof body.ttlMs !== 'number' || !Number.isFinite(body.ttlMs) || body.ttlMs < 0) {
        throw new BridgeHttpError(400, 'bad_input', 'Field "ttlMs" must be a non-negative number');
      }
      textOpts.ttlMs = body.ttlMs;
    }
    if (body.urgency !== undefined) {
      if (body.urgency !== 'important' && body.urgency !== 'urgent') {
        throw new BridgeHttpError(400, 'bad_input', 'Field "urgency" must be "important" or "urgent"');
      }
      textOpts.urgency = body.urgency;
    }

    const session = await ensureSession(accountId);
    const sent = await sendText(
      session,
      { toId, clientId, ...(group ? { group: true } : {}) },
      text,
      textOpts,
    );

    writeJson(res, 200, {
      ok: true,
      accountId,
      toId,
      group,
      clientId,
      msgId: sent.msgId ?? null,
    });
  };

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = (req.method ?? 'GET').toUpperCase();
    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = normalizePathname(parsedUrl.pathname);

    // 1. Unauthenticated healthcheck for Docker & orchestrators
    if (pathname === '/healthz') {
      if (method !== 'GET') {
        throw new BridgeHttpError(405, 'method_not_allowed', 'Method not allowed', { Allow: 'GET' });
      }
      const stats = pool.stats();
      const payload: HealthResponse = {
        ok: true,
        uptimeMs: Math.max(0, Date.now() - startedAt),
        accounts: {
          total: stats.total,
          ready: stats.byState.ready,
          byState: stats.byState,
        },
      };
      writeJson(res, 200, payload);
      return;
    }

    // 2. OpenAPI 3.1.0 schema (authenticated by default, configurable)
    if (pathname === '/openapi.json') {
      if (openapiRequireAuth) {
        requireAuth(req);
      }
      if (method !== 'GET') {
        throw new BridgeHttpError(405, 'method_not_allowed', 'Method not allowed', { Allow: 'GET' });
      }
      writeJson(res, 200, openApiSpec);
      return;
    }

    // 3. All /v1/* routes require authentication before routing
    if (pathname === '/v1' || pathname.startsWith('/v1/')) {
      requireAuth(req);
    } else {
      throw new BridgeHttpError(404, 'not_found', 'Route not found');
    }

    // GET /v1/events (SSE)
    if (pathname === '/v1/events') {
      if (method !== 'GET') {
        throw new BridgeHttpError(405, 'method_not_allowed', 'Method not allowed', { Allow: 'GET' });
      }
      const filterAccountId = parsedUrl.searchParams.get('accountId')?.trim() || undefined;
      const accepted = sse.subscribe(req, res, filterAccountId);
      if (!accepted) {
        throw new BridgeHttpError(503, 'too_many_subscribers', 'Maximum SSE subscriber limit reached');
      }
      return;
    }

    // GET / POST /v1/accounts
    if (pathname === '/v1/accounts') {
      if (method === 'GET') {
        writeJson(res, 200, {
          accounts: pool.list().map(summarizeAccount),
          stats: pool.stats(),
        });
        return;
      }
      if (method === 'POST') {
        const body = await readJsonObject(req, maxBodyBytes);
        const id = requireNonEmptyString(body, 'id');
        if (!isValidAccountId(id)) {
          throw new BridgeHttpError(400, 'bad_input', 'Invalid account id format');
        }

        const browser = body.browser === undefined ? undefined : requireNonEmptyString(body, 'browser');
        let os: BrowserOs | undefined;
        if (body.os !== undefined) {
          if (typeof body.os !== 'string' || !VALID_OS.has(body.os as BrowserOs)) {
            throw new BridgeHttpError(400, 'bad_input', 'Field "os" must be one of: windows, macos, linux');
          }
          os = body.os as BrowserOs;
        }
        const proxy = body.proxy === undefined ? undefined : requireNonEmptyString(body, 'proxy');
        const shouldRestore = optionalBoolean(body, 'restore') ?? true;

        if (shouldRestore && snapshotStore !== undefined) {
          const snapshot = await snapshotStore.load(id);
          if (snapshot !== undefined) {
            const client = await pool.restore(snapshot);
            if (proxy !== undefined) {
              await pool.updateProxy(id, proxy);
            }
            writeJson(res, 201, {
              restored: true,
              account: summarizeAccount(client),
            });
            return;
          }
        }

        const client = await pool.add({
          id,
          ...(browser === undefined ? {} : { browser: browser as AccountClientOptions['browser'] }),
          ...(os === undefined ? {} : { os }),
          ...(proxy === undefined ? {} : { proxy }),
        });

        writeJson(res, 201, {
          restored: false,
          account: summarizeAccount(client),
        });
        return;
      }
      throw new BridgeHttpError(405, 'method_not_allowed', 'Method not allowed', { Allow: 'GET, POST' });
    }

    // POST /v1/messages/text
    if (pathname === '/v1/messages/text') {
      if (method !== 'POST') {
        throw new BridgeHttpError(405, 'method_not_allowed', 'Method not allowed', { Allow: 'POST' });
      }
      const body = await readJsonObject(req, maxBodyBytes);
      const accountId = requireNonEmptyString(body, 'accountId');
      await handleSendText(accountId, body, res);
      return;
    }

    // POST /v1/messages/react
    if (pathname === '/v1/messages/react') {
      if (method !== 'POST') {
        throw new BridgeHttpError(405, 'method_not_allowed', 'Method not allowed', { Allow: 'POST' });
      }
      const body = await readJsonObject(req, maxBodyBytes);
      const accountId = requireNonEmptyString(body, 'accountId');
      const toId = requireNonEmptyString(body, 'toId');
      const msgId = requireNonEmptyString(body, 'msgId');
      const cliMsgId = requireNonEmptyString(body, 'cliMsgId');
      const group = optionalBoolean(body, 'group') ?? false;

      let reaction: ReactionName | null;
      if (body.reaction === null) {
        reaction = null;
      } else if (typeof body.reaction === 'string' && isReactionName(body.reaction)) {
        reaction = body.reaction;
      } else {
        throw new BridgeHttpError(400, 'bad_input', 'Field "reaction" must be a supported reaction name or null');
      }

      const session = await ensureSession(accountId);
      const result = await react(
        session,
        { toId, ...(group ? { group: true } : {}) },
        { msgId, cliMsgId },
        reaction,
      );
      writeJson(res, 200, {
        ok: true,
        accountId,
        toId,
        group,
        msgIds: result.msgIds,
      });
      return;
    }

    // POST /v1/messages/recall
    if (pathname === '/v1/messages/recall') {
      if (method !== 'POST') {
        throw new BridgeHttpError(405, 'method_not_allowed', 'Method not allowed', { Allow: 'POST' });
      }
      const body = await readJsonObject(req, maxBodyBytes);
      const accountId = requireNonEmptyString(body, 'accountId');
      const toId = requireNonEmptyString(body, 'toId');
      const msgId = requireNonEmptyString(body, 'msgId');
      const cliMsgId = requireNonEmptyString(body, 'cliMsgId');
      const group = optionalBoolean(body, 'group') ?? false;

      const session = await ensureSession(accountId);
      await recallMessage(
        session,
        { toId, ...(group ? { group: true } : {}) },
        { msgId, cliMsgId },
      );
      writeJson(res, 200, {
        ok: true,
        accountId,
        toId,
        group,
        msgId,
        cliMsgId,
      });
      return;
    }

    // Parameterized account routes: /v1/accounts/:id/...
    const segments = pathname.split('/').filter((s) => s.length > 0);
    if (segments[0] === 'v1' && segments[1] === 'accounts' && segments[2] !== undefined) {
      const accountId = decodePathParam(segments[2]);

      // DELETE /v1/accounts/:id
      if (segments.length === 3) {
        if (method !== 'DELETE') {
          throw new BridgeHttpError(405, 'method_not_allowed', 'Method not allowed', { Allow: 'DELETE' });
        }
        const deleteSnapshot = parseOptionalBoolQuery(parsedUrl.searchParams.get('deleteSnapshot'));
        const removed = await pool.remove(accountId);
        let snapshotDeleted = false;
        if (deleteSnapshot && snapshotStore !== undefined && isValidAccountId(accountId)) {
          snapshotDeleted = await snapshotStore.remove(accountId);
        }
        if (!removed && !snapshotDeleted) {
          throw new ZaloWebError('account_not_found');
        }
        writeJson(res, 200, {
          ok: true,
          id: accountId,
          removed,
          snapshotDeleted,
        });
        return;
      }

      // POST /v1/accounts/:id/connect
      if (segments.length === 4 && segments[3] === 'connect') {
        if (method !== 'POST') {
          throw new BridgeHttpError(405, 'method_not_allowed', 'Method not allowed', { Allow: 'POST' });
        }
        const body = await readJsonObject(req, maxBodyBytes, true);
        const force = optionalBoolean(body, 'force') ?? false;
        const result = await connectAccount(accountId, { force });
        writeJson(res, 200, result);
        return;
      }

      // GET /v1/accounts/:id/friends
      if (segments.length === 4 && segments[3] === 'friends') {
        if (method !== 'GET') {
          throw new BridgeHttpError(405, 'method_not_allowed', 'Method not allowed', { Allow: 'GET' });
        }
        const page = parsePositiveIntQuery(parsedUrl.searchParams.get('page'), 'page', 1, 10_000);
        const count = parsePositiveIntQuery(parsedUrl.searchParams.get('count'), 'count', 20_000, 20_000);
        const session = await ensureSession(accountId);
        const friends = await listFriends(session, page, count);
        writeJson(res, 200, {
          accountId,
          count: friends.length,
          friends,
        });
        return;
      }

      // GET /v1/accounts/:id/groups
      if (segments.length === 4 && segments[3] === 'groups') {
        if (method !== 'GET') {
          throw new BridgeHttpError(405, 'method_not_allowed', 'Method not allowed', { Allow: 'GET' });
        }
        const session = await ensureSession(accountId);
        const groupIds = await listGroupIds(session);
        const groups = [];
        for (let i = 0; i < groupIds.length; i += GROUP_BATCH_SIZE) {
          const batch = groupIds.slice(i, i + GROUP_BATCH_SIZE);
          if (batch.length === 0) continue;
          groups.push(...(await readGroups(session, batch)));
        }
        writeJson(res, 200, {
          accountId,
          count: groups.length,
          groups,
        });
        return;
      }

      // POST /v1/accounts/:id/messages/text
      if (segments.length === 5 && segments[3] === 'messages' && segments[4] === 'text') {
        if (method !== 'POST') {
          throw new BridgeHttpError(405, 'method_not_allowed', 'Method not allowed', { Allow: 'POST' });
        }
        const body = await readJsonObject(req, maxBodyBytes);
        await handleSendText(accountId, body, res);
        return;
      }
    }

    throw new BridgeHttpError(404, 'not_found', 'Route not found');
  };

  const server = createServer((req, res) => {
    void handleRequest(req, res).catch((err: unknown) => {
      if (!(err instanceof BridgeHttpError) && !(err instanceof ZaloWebError)) {
        onError?.(err, 'http_handler');
      }
      if (res.headersSent) {
        if (!res.writableEnded && !res.destroyed) {
          res.end();
        }
        return;
      }
      const mapped = mapErrorToHttp(err);
      writeJson(res, mapped.statusCode, mapped.body, mapped.headers);
    });
  });

  const getAddress = (): { host: string; port: number } | undefined => {
    const addr = server.address();
    if (addr === null || typeof addr === 'string') return undefined;
    const info: AddressInfo = addr;
    const host = info.address === '::' || info.address === '0.0.0.0' ? '127.0.0.1' : info.address;
    return { host, port: info.port };
  };

  const getUrl = (): string => {
    const addr = getAddress();
    if (addr === undefined) return `http://${defaultHost}:${defaultPort}`;
    const hostPart = addr.host.includes(':') ? `[${addr.host}]` : addr.host;
    return `http://${hostPart}:${addr.port}`;
  };

  const listen = (port = defaultPort, host = defaultHost): Promise<{ host: string; port: number; url: string }> => {
    if (closed) {
      return Promise.reject(new Error('Bridge server is closed'));
    }
    return new Promise((resolve, reject) => {
      const onErrorListen = (err: Error): void => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = (): void => {
        server.off('error', onErrorListen);
        listening = true;
        const addr = getAddress() ?? { host, port };
        resolve({ host: addr.host, port: addr.port, url: getUrl() });
      };
      server.once('error', onErrorListen);
      server.once('listening', onListening);
      server.listen(port, host);
    });
  };

  const close = async (closeOpts: { closePool?: boolean } = {}): Promise<void> => {
    if (closed) return;
    closed = true;
    sse.closeAll();

    if (listening) {
      listening = false;
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections?.();
        server.closeAllConnections?.();
      });
    }

    if (webhook !== undefined) {
      await webhook.close();
    }
    if (closeOpts.closePool !== false) {
      await pool.closeAll();
    }
  };

  return {
    server,
    pool,
    sse,
    webhook,
    address: getAddress,
    url: getUrl,
    listen,
    connectAccount,
    close,
  };
}
