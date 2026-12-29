import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createEncryptedFileStore,
  generateSnapshotKey,
  ZaloAccountPool,
  type SnapshotStore,
} from '@nextstudio/zalo-personal';
import { ZaloWebSim } from '@nextstudio/zalo-personal-sim';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createBridgeServer,
  loadBridgeConfigFromEnv,
  validateWebhookUrl,
  verifyWebhookSignature,
  WebhookDispatcher,
  type BridgeServer,
} from '../src/index.ts';

const PEER_ID = '800000000000000009';
const GROUP_ID = '700000000000000005';
const BRIDGE_TOKEN = 'test-bridge-token-9f8e7d6c5b4a3210';
const WEBHOOK_SECRET = 'test-webhook-hmac-secret-1234567890';

interface CapturedWebhook {
  readonly method: string;
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  readonly rawBody: Buffer;
  readonly json: Record<string, unknown>;
}

interface MockWebhookServer {
  readonly url: string;
  readonly received: CapturedWebhook[];
  readonly setHandler: (fn: (reqCount: number) => { status: number; headers?: Record<string, string> }) => void;
  readonly close: () => Promise<void>;
}

async function startMockWebhookServer(): Promise<MockWebhookServer> {
  const received: CapturedWebhook[] = [];
  let count = 0;
  let responder: (reqCount: number) => { status: number; headers?: Record<string, string> } = () => ({ status: 200 });

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      count++;
      const rawBody = Buffer.concat(chunks);
      let json: Record<string, unknown> = {};
      try {
        json = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>;
      } catch {
        /* non-json body */
      }
      received.push({
        method: req.method ?? 'POST',
        path: req.url ?? '/',
        headers: req.headers,
        rawBody,
        json,
      });
      const reply = responder(count);
      res.writeHead(reply.status, { 'Content-Type': 'application/json', ...reply.headers });
      res.end('{"ok":true}');
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${addr.port}/webhooks/zalo`,
    received,
    setHandler: (fn) => { responder = fn; },
    close: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}

interface ParsedSseFrame {
  readonly id?: string;
  readonly event?: string;
  readonly data?: Record<string, unknown>;
  readonly comment?: string;
}

function createSseReader(res: Response): {
  frames: ParsedSseFrame[];
  comments: string[];
  stop: () => Promise<void>;
} {
  const frames: ParsedSseFrame[] = [];
  const comments: string[] = [];
  const body = res.body;
  if (body === null) {
    throw new Error('SSE response has no body');
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const pump = (async (): Promise<void> => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        for (;;) {
          const splitAt = buffer.indexOf('\n\n');
          if (splitAt === -1) break;
          const block = buffer.slice(0, splitAt);
          buffer = buffer.slice(splitAt + 2);
          const lines = block.split('\n');
          let id: string | undefined;
          let event: string | undefined;
          const dataLines: string[] = [];
          for (const line of lines) {
            if (line.startsWith(':')) {
              const comment = line.slice(1).trim();
              comments.push(comment);
              frames.push({ comment });
            } else if (line.startsWith('id:')) {
              id = line.slice(3).trim();
            } else if (line.startsWith('event:')) {
              event = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trim());
            }
          }
          if (dataLines.length > 0) {
            const parsed = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
            frames.push({
              ...(id === undefined ? {} : { id }),
              ...(event === undefined ? {} : { event }),
              data: parsed,
            });
          }
        }
      }
    } catch {
      /* expected on abort/close */
    }
  })();

  return {
    frames,
    comments,
    stop: async () => {
      await reader.cancel().catch(() => undefined);
      await pump;
    },
  };
}

describe('@nextstudio/zalo-personal-bridge', () => {
  const bridges: BridgeServer[] = [];
  const webhooks: MockWebhookServer[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const b of bridges.splice(0)) {
      await b.close();
    }
    for (const w of webhooks.splice(0)) {
      await w.close();
    }
    for (const d of tempDirs.splice(0)) {
      await rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  async function setupBridgeWithSim(opts: {
    webhookUrl?: string;
    webhookSecret?: string;
    openapiRequireAuth?: boolean;
    sseKeepAliveMs?: number;
    snapshotStore?: SnapshotStore;
    seedLoggedInAccount?: string;
    proxy?: string;
  } = {}) {
    const sims = new Map<string, ZaloWebSim>();
    const pool = new ZaloAccountPool({
      keepAliveIntervalMs: 0,
      ...(opts.snapshotStore === undefined ? {} : { onSnapshotChange: (snap) => opts.snapshotStore!.save(snap) }),
      transportFactory: ({ id }) => {
        let sim = sims.get(id);
        if (sim === undefined) {
          sim = new ZaloWebSim();
          sims.set(id, sim);
        }
        return sim.transport;
      },
    });

    if (opts.seedLoggedInAccount !== undefined) {
      const client = await pool.add({
        id: opts.seedLoggedInAccount,
        ...(opts.proxy === undefined ? {} : { proxy: opts.proxy }),
      });
      await client.loginWithQr({ onQr: () => undefined });
    }

    const bridge = createBridgeServer({
      host: '127.0.0.1',
      port: 0,
      token: BRIDGE_TOKEN,
      ...(opts.openapiRequireAuth === undefined ? {} : { openapiRequireAuth: opts.openapiRequireAuth }),
      ...(opts.sseKeepAliveMs === undefined ? {} : { sseKeepAliveMs: opts.sseKeepAliveMs }),
      ...(opts.snapshotStore === undefined ? {} : { snapshotStore: opts.snapshotStore }),
      reconnectOptions: { baseDelayMs: 20, jitter: 0 },
      pool,
      ...(opts.webhookUrl === undefined
        ? {}
        : {
            webhook: {
              url: opts.webhookUrl,
              secret: opts.webhookSecret ?? WEBHOOK_SECRET,
              allowPrivateNetwork: true,
              baseRetryDelayMs: 25,
              maxAttempts: 3,
              timeoutMs: 2_000,
            },
          }),
    });
    bridges.push(bridge);
    const bound = await bridge.listen();
    return { bridge, pool, sims, baseUrl: bound.url };
  }

  it('serves GET /healthz without auth, enforces constant-time Bearer and X-API-Key auth on /v1/*, and serves OpenAPI 3.1.0', async () => {
    const { baseUrl } = await setupBridgeWithSim({
      seedLoggedInAccount: 'shop-1',
      proxy: 'socks5://alice:super-secret-pass@10.0.0.7:1080',
    });

    // 1. Unauthenticated /healthz returns 200 with security headers and zero secrets
    const healthRes = await fetch(`${baseUrl}/healthz`);
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(healthRes.headers.get('cache-control')).toBe('no-store');
    const healthRaw = await healthRes.text();
    expect(healthRaw).not.toContain('super-secret-pass');
    expect(healthRaw).not.toContain('10.0.0.7');
    const health = JSON.parse(healthRaw) as { ok: boolean; uptimeMs: number; accounts: { total: number } };
    expect(health.ok).toBe(true);
    expect(typeof health.uptimeMs).toBe('number');
    expect(health.accounts.total).toBe(1);

    // 2. /v1/* rejects missing and invalid tokens with 401
    const unauthAccounts = await fetch(`${baseUrl}/v1/accounts`);
    expect(unauthAccounts.status).toBe(401);
    expect(unauthAccounts.headers.get('www-authenticate')).toContain('Bearer');

    const wrongBearer = await fetch(`${baseUrl}/v1/accounts`, {
      headers: { Authorization: 'Bearer wrong-token' },
    });
    expect(wrongBearer.status).toBe(401);

    const wrongApiKey = await fetch(`${baseUrl}/v1/accounts`, {
      headers: { 'X-API-Key': 'wrong-key' },
    });
    expect(wrongApiKey.status).toBe(401);

    const unauthOpenApi = await fetch(`${baseUrl}/openapi.json`);
    expect(unauthOpenApi.status).toBe(401);

    // 3. Valid Bearer and X-API-Key both work
    const bearerRes = await fetch(`${baseUrl}/v1/accounts`, {
      headers: { Authorization: `Bearer ${BRIDGE_TOKEN}` },
    });
    expect(bearerRes.status).toBe(200);
    const bearerRaw = await bearerRes.text();
    expect(bearerRaw).not.toContain('super-secret-pass');
    const bearerJson = JSON.parse(bearerRaw) as {
      accounts: { id: string; proxy: string | null }[];
      stats: { total: number; proxiesInUse: Record<string, number> };
    };
    expect(bearerJson.accounts).toHaveLength(1);
    expect(bearerJson.accounts[0]).toMatchObject({
      id: 'shop-1',
      proxy: 'socks5://***:***@10.0.0.7:1080',
    });
    expect(bearerJson.stats.proxiesInUse).toEqual({ 'socks5://***:***@10.0.0.7:1080': 1 });

    const apiKeyRes = await fetch(`${baseUrl}/v1/accounts`, {
      headers: { 'X-API-Key': BRIDGE_TOKEN },
    });
    expect(apiKeyRes.status).toBe(200);

    // 4. GET /openapi.json returns valid OpenAPI 3.1.0 schema documenting all routes
    const openApiRes = await fetch(`${baseUrl}/openapi.json`, {
      headers: { 'X-API-Key': BRIDGE_TOKEN },
    });
    expect(openApiRes.status).toBe(200);
    const spec = (await openApiRes.json()) as {
      openapi: string;
      info: { title: string };
      paths: Record<string, unknown>;
    };
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.info.title).toBe('@nextstudio/zalo-personal-bridge');
    for (const expectedPath of [
      '/healthz',
      '/openapi.json',
      '/v1/accounts',
      '/v1/accounts/{id}',
      '/v1/accounts/{id}/connect',
      '/v1/accounts/{id}/friends',
      '/v1/accounts/{id}/groups',
      '/v1/messages/text',
      '/v1/accounts/{id}/messages/text',
      '/v1/messages/react',
      '/v1/messages/recall',
      '/v1/events',
    ]) {
      expect(spec.paths).toHaveProperty(expectedPath);
    }

    // 5. Configurable unauthenticated /openapi.json
    const publicBridge = await setupBridgeWithSim({ openapiRequireAuth: false });
    const publicSpecRes = await fetch(`${publicBridge.baseUrl}/openapi.json`);
    expect(publicSpecRes.status).toBe(200);
  });

  it('runs end-to-end friends, groups, text, alias text, react, recall, and account CRUD against ZaloWebSim', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'zalo-bridge-snap-'));
    tempDirs.push(dir);
    const snapshotStore = createEncryptedFileStore({ dir, key: generateSnapshotKey() });

    const { baseUrl, pool, sims } = await setupBridgeWithSim({
      seedLoggedInAccount: 'shop-1',
      snapshotStore,
    });
    const authHeaders = {
      Authorization: `Bearer ${BRIDGE_TOKEN}`,
      'Content-Type': 'application/json',
    };

    // Connect account
    const connectRes = await fetch(`${baseUrl}/v1/accounts/shop-1/connect`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${BRIDGE_TOKEN}` },
    });
    expect(connectRes.status).toBe(200);
    const connectBody = (await connectRes.json()) as { ok: boolean; account: { id: string; state: string; connected: boolean } };
    expect(connectBody).toMatchObject({
      ok: true,
      account: { id: 'shop-1', state: 'ready', connected: true },
    });

    // Save snapshot so we can test restore & deleteSnapshot later
    await snapshotStore.save(pool.get('shop-1')!.exportSnapshot());

    // Friends
    const friendsRes = await fetch(`${baseUrl}/v1/accounts/shop-1/friends`, {
      headers: { Authorization: `Bearer ${BRIDGE_TOKEN}` },
    });
    expect(friendsRes.status).toBe(200);
    const friendsBody = (await friendsRes.json()) as { count: number; friends: { id: string; name: string }[] };
    expect(friendsBody.count).toBe(2);
    expect(friendsBody.friends[0]).toMatchObject({ id: PEER_ID, name: 'Khách A' });

    // Groups
    const groupsRes = await fetch(`${baseUrl}/v1/accounts/shop-1/groups`, {
      headers: { Authorization: `Bearer ${BRIDGE_TOKEN}` },
    });
    expect(groupsRes.status).toBe(200);
    const groupsBody = (await groupsRes.json()) as { count: number; groups: { id: string; name: string }[] };
    expect(groupsBody.count).toBe(1);
    expect(groupsBody.groups[0]).toMatchObject({ id: GROUP_ID, name: 'Nhóm thử' });

    // POST /v1/messages/text (exact route called by Python, Go, and n8n examples)
    const sendRes = await fetch(`${baseUrl}/v1/messages/text`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        accountId: 'shop-1',
        toId: PEER_ID,
        text: 'Hello from bridge REST!',
        clientId: 10001,
      }),
    });
    expect(sendRes.status).toBe(200);
    const sendBody = (await sendRes.json()) as { ok: boolean; msgId: string; clientId: number };
    expect(sendBody.ok).toBe(true);
    expect(sendBody.clientId).toBe(10001);
    expect(typeof sendBody.msgId).toBe('string');

    // POST /v1/accounts/:id/messages/text alias with group & quote
    const aliasSendRes = await fetch(`${baseUrl}/v1/accounts/shop-1/messages/text`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        toId: GROUP_ID,
        group: true,
        text: 'Group reply with quote',
        quote: {
          msgId: sendBody.msgId,
          cliMsgId: '10001',
          senderId: PEER_ID,
          type: 'webchat',
          sentAt: Date.now(),
          content: 'Hello from bridge REST!',
        },
      }),
    });
    expect(aliasSendRes.status).toBe(200);
    const aliasBody = (await aliasSendRes.json()) as { ok: boolean; group: boolean; msgId: string };
    expect(aliasBody.ok).toBe(true);
    expect(aliasBody.group).toBe(true);

    // POST /v1/messages/react
    const reactRes = await fetch(`${baseUrl}/v1/messages/react`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        accountId: 'shop-1',
        toId: PEER_ID,
        msgId: sendBody.msgId,
        cliMsgId: '10001',
        reaction: 'heart',
      }),
    });
    expect(reactRes.status).toBe(200);
    const reactBody = (await reactRes.json()) as { ok: boolean; msgIds: string[] };
    expect(reactBody.ok).toBe(true);
    expect(reactBody.msgIds.length).toBeGreaterThan(0);

    // POST /v1/messages/recall
    const recallRes = await fetch(`${baseUrl}/v1/messages/recall`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        accountId: 'shop-1',
        toId: PEER_ID,
        msgId: sendBody.msgId,
        cliMsgId: '10001',
      }),
    });
    expect(recallRes.status).toBe(200);
    const recallBody = (await recallRes.json()) as { ok: boolean; msgId: string };
    expect(recallBody.ok).toBe(true);
    expect(recallBody.msgId).toBe(sendBody.msgId);

    const sim = sims.get('shop-1')!;
    expect(sim.calls.some((c) => c.path === '/api/message/sms')).toBe(true);
    expect(sim.calls.some((c) => c.path === '/api/group/quote')).toBe(true);
    expect(sim.calls.some((c) => c.path === '/api/message/reaction')).toBe(true);
    expect(sim.calls.some((c) => c.path === '/api/message/undo')).toBe(true);

    // POST /v1/accounts adds a new account; duplicate returns 409
    const addRes = await fetch(`${baseUrl}/v1/accounts`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ id: 'shop-2', browser: 'firefox', os: 'linux' }),
    });
    expect(addRes.status).toBe(201);
    const addBody = (await addRes.json()) as { restored: boolean; account: { id: string; profile: { family: string; os: string } } };
    expect(addBody.restored).toBe(false);
    expect(addBody.account.profile).toMatchObject({ family: 'firefox', os: 'linux' });

    const dupRes = await fetch(`${baseUrl}/v1/accounts`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ id: 'shop-2' }),
    });
    expect(dupRes.status).toBe(409);

    // DELETE /v1/accounts/shop-1?deleteSnapshot=true removes account & encrypted snapshot
    const delRes = await fetch(`${baseUrl}/v1/accounts/shop-1?deleteSnapshot=true`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${BRIDGE_TOKEN}` },
    });
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as { ok: boolean; removed: boolean; snapshotDeleted: boolean };
    expect(delBody).toMatchObject({ ok: true, removed: true, snapshotDeleted: true });
    expect(await snapshotStore.load('shop-1')).toBeUndefined();
  });

  it('streams live incoming messages, reactions, receipts, and close events to BOTH SSE (/v1/events) and HMAC-SHA256 signed webhook', async () => {
    const mockWebhook = await startMockWebhookServer();
    webhooks.push(mockWebhook);

    const { bridge, baseUrl, sims } = await setupBridgeWithSim({
      seedLoggedInAccount: 'shop-1',
      webhookUrl: mockWebhook.url,
      webhookSecret: WEBHOOK_SECRET,
      sseKeepAliveMs: 80,
    });

    // Connect account listener
    const connectRes = await fetch(`${baseUrl}/v1/accounts/shop-1/connect`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${BRIDGE_TOKEN}` },
    });
    expect(connectRes.status).toBe(200);

    // Open SSE stream on GET /v1/events
    const abortController = new AbortController();
    const sseRes = await fetch(`${baseUrl}/v1/events`, {
      headers: { Authorization: `Bearer ${BRIDGE_TOKEN}` },
      signal: abortController.signal,
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');
    const sse = createSseReader(sseRes);

    await vi.waitFor(() => expect(sse.comments).toContain('connected'));
    await vi.waitFor(() => expect(sse.comments).toContain('keepalive'));
    expect(bridge.sse.clientCount).toBe(1);

    // Simulated peer sends a direct message
    const sim = sims.get('shop-1')!;
    sim.receive({
      msgId: '888001',
      cliMsgId: '555001',
      uidFrom: PEER_ID,
      content: 'Hello live SSE & Webhook!',
    });

    // Verify (a) real SSE frame received
    await vi.waitFor(() => {
      const msgFrame = sse.frames.find((f) => f.event === 'message');
      expect(msgFrame).toBeDefined();
    });
    const sseMsg = sse.frames.find((f) => f.event === 'message')!;
    expect(sseMsg.data).toMatchObject({
      event: 'message',
      accountId: 'shop-1',
      message: {
        msgId: '888001',
        cliMsgId: '555001',
        peerId: PEER_ID,
        fromMe: false,
        content: 'Hello live SSE & Webhook!',
        text: 'Hello live SSE & Webhook!',
        group: false,
      },
    });

    // Verify (b) real HTTP POST to mock webhook with exact HMAC-SHA256 signature
    await vi.waitFor(() => {
      expect(mockWebhook.received.some((r) => r.json.event === 'message')).toBe(true);
    });
    const hook = mockWebhook.received.find((r) => r.json.event === 'message')!;
    const sigHeader = String(hook.headers['x-zalo-signature'] ?? '');
    const sig256Header = String(hook.headers['x-zalo-signature-256'] ?? '');
    const expectedSig = `sha256=${createHmac('sha256', WEBHOOK_SECRET).update(hook.rawBody).digest('hex')}`;
    expect(sigHeader).toBe(expectedSig);
    expect(sig256Header).toBe(expectedSig);
    expect(verifyWebhookSignature(hook.rawBody, sigHeader, WEBHOOK_SECRET)).toBe(true);
    expect(verifyWebhookSignature(hook.rawBody, sigHeader, 'wrong-secret')).toBe(false);
    expect(hook.json).toMatchObject({
      event: 'message',
      accountId: 'shop-1',
      message: {
        msgId: '888001',
        peerId: PEER_ID,
        fromMe: false,
        text: 'Hello live SSE & Webhook!',
        content: 'Hello live SSE & Webhook!',
      },
    });

    // Trigger group message, reaction, receipt, typing, and socket duplicate close
    sim.receiveGroup({
      msgId: '888002',
      cliMsgId: '555002',
      uidFrom: PEER_ID,
      idTo: GROUP_ID,
      content: 'Hello group!',
    });
    await vi.waitFor(() => {
      expect(sse.frames.some((f) => f.event === 'message' && (f.data?.message as { group?: boolean })?.group === true)).toBe(true);
    });
    await vi.waitFor(() => {
      expect(mockWebhook.received.some((r) => r.json.event === 'message' && (r.json.message as { group?: boolean })?.group === true)).toBe(true);
    });

    sim.push(612, {
      reacts: [{
        actionId: '1',
        msgId: '888003',
        cliMsgId: '1',
        msgType: 'chat.reaction',
        uidFrom: PEER_ID,
        idTo: '0',
        content: JSON.stringify({ rMsg: [{ gMsgID: 888001, cMsgID: 555001, msgType: 1 }], rIcon: '/-heart', rType: 5 }),
        ts: String(Date.now()),
        ttl: 0,
      }],
      reactGroups: [],
    });
    await vi.waitFor(() => {
      expect(sse.frames.some((f) => f.event === 'reaction')).toBe(true);
    });

    sim.push(502, {
      delivereds: [{ msgId: '888001', idTo: PEER_ID, deliveredUids: [PEER_ID], seen: 1, seenUids: [PEER_ID] }],
    });
    await vi.waitFor(() => {
      expect(sse.frames.some((f) => f.event === 'receipt')).toBe(true);
    });

    sim.push(602, {
      actions: [{ act_type: 'typing', act: 'typing', data: `"uid":"${PEER_ID}"` }],
    });
    await vi.waitFor(() => {
      expect(sse.frames.some((f) => f.event === 'typing')).toBe(true);
    });

    sim.drop(3000);
    await vi.waitFor(() => {
      expect(sse.frames.some((f) => f.event === 'closed')).toBe(true);
    });

    // Clean disconnect cleanup on SSE client close
    abortController.abort();
    await sse.stop();
    await vi.waitFor(() => expect(bridge.sse.clientCount).toBe(0));
  });

  it('emits expired event on session expiry, filters SSE by accountId, and restores encrypted snapshots via POST /v1/accounts', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'zalo-bridge-restore-'));
    tempDirs.push(dir);
    const snapshotStore = createEncryptedFileStore({ dir, key: generateSnapshotKey() });

    const { baseUrl, pool, sims } = await setupBridgeWithSim({
      seedLoggedInAccount: 'shop-1',
      snapshotStore,
    });

    // Save snapshot of logged-in shop-1, delete it from memory (keeping snapshot), then restore via POST /v1/accounts
    await snapshotStore.save(pool.get('shop-1')!.exportSnapshot());
    const delMemRes = await fetch(`${baseUrl}/v1/accounts/shop-1`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${BRIDGE_TOKEN}` },
    });
    expect(delMemRes.status).toBe(200);
    expect(pool.has('shop-1')).toBe(false);

    const restoreRes = await fetch(`${baseUrl}/v1/accounts`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${BRIDGE_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ id: 'shop-1' }),
    });
    expect(restoreRes.status).toBe(201);
    const restoreBody = (await restoreRes.json()) as { restored: boolean; account: { id: string } };
    expect(restoreBody.restored).toBe(true);
    expect(restoreBody.account.id).toBe('shop-1');

    // Connect with fast reconnect so kicked + loggedOut emits `expired`
    const sim = sims.get('shop-1')!;
    const client = pool.get('shop-1')!;
    const connectRes = await fetch(`${baseUrl}/v1/accounts/shop-1/connect`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${BRIDGE_TOKEN}` },
    });
    expect(connectRes.status).toBe(200);
    expect(client.reconnector?.state).toBe('ready');

    // Open two SSE streams: one matching shop-1, one filtered to other-account
    const acMatch = new AbortController();
    const acOther = new AbortController();
    const matchRes = await fetch(`${baseUrl}/v1/events?accountId=shop-1`, {
      headers: { Authorization: `Bearer ${BRIDGE_TOKEN}` },
      signal: acMatch.signal,
    });
    const otherRes = await fetch(`${baseUrl}/v1/events?accountId=other-account`, {
      headers: { Authorization: `Bearer ${BRIDGE_TOKEN}` },
      signal: acOther.signal,
    });
    const matchSse = createSseReader(matchRes);
    const otherSse = createSseReader(otherRes);
    await vi.waitFor(() => expect(matchSse.comments).toContain('connected'));
    await vi.waitFor(() => expect(otherSse.comments).toContain('connected'));

    // Force session expiration on reconnect (sim logged out + kicked code 3003 triggers refreshSession -> not_logged_in)
    sim.loggedIn = false;
    sim.drop(3003);

    await vi.waitFor(
      () => expect(matchSse.frames.some((f) => f.event === 'expired')).toBe(true),
      { timeout: 5_000 },
    );
    expect(otherSse.frames.some((f) => f.event === 'expired')).toBe(false);

    acMatch.abort();
    acOther.abort();
    await matchSse.stop();
    await otherSse.stop();
  });

  it('retries webhook on 5xx up to 3 attempts, rejects SSRF targets & redirects, and never crashes listener', async () => {
    const mockWebhook = await startMockWebhookServer();
    webhooks.push(mockWebhook);
    mockWebhook.setHandler((attempt) => ({ status: attempt < 3 ? 503 : 200 }));

    const dispatcher = new WebhookDispatcher({
      url: mockWebhook.url,
      secret: WEBHOOK_SECRET,
      allowPrivateNetwork: true,
      maxAttempts: 3,
      baseRetryDelayMs: 15,
      timeoutMs: 2_000,
    });

    dispatcher.enqueue({
      event: 'message',
      accountId: 'shop-1',
      timestamp: new Date().toISOString(),
      message: {
        msgId: '1',
        peerId: PEER_ID,
        fromMe: false,
        sentAt: Date.now(),
        type: 'webchat',
        content: 'retry test',
        text: 'retry test',
        group: false,
      },
    });

    await dispatcher.flush();
    expect(mockWebhook.received).toHaveLength(3);
    expect(dispatcher.stats().delivered).toBe(1);
    expect(dispatcher.stats().failed).toBe(0);
    await dispatcher.close();

    // Redirect rejection (3xx must not be followed)
    const redirectServer = await startMockWebhookServer();
    webhooks.push(redirectServer);
    redirectServer.setHandler(() => ({
      status: 302,
      headers: { Location: 'http://169.254.169.254/latest/meta-data/' },
    }));
    const redirectErrors: unknown[] = [];
    const redirectDispatcher = new WebhookDispatcher({
      url: redirectServer.url,
      allowPrivateNetwork: true,
      maxAttempts: 3,
      baseRetryDelayMs: 10,
      onDeliveryError: (err) => { redirectErrors.push(err); },
    });
    redirectDispatcher.enqueue({
      event: 'ready',
      accountId: 'shop-1',
      timestamp: new Date().toISOString(),
    });
    await redirectDispatcher.flush();
    expect(redirectServer.received).toHaveLength(1);
    expect(redirectDispatcher.stats().failed).toBe(1);
    expect(redirectErrors).toHaveLength(1);
    await redirectDispatcher.close();

    // Static SSRF validation checks
    expect(() => validateWebhookUrl('file:///etc/passwd')).toThrow();
    expect(() => validateWebhookUrl('http://user:pass@example.com/hook')).toThrow();
    expect(() => validateWebhookUrl('http://169.254.169.254/latest/meta-data/')).toThrow();
    expect(() => validateWebhookUrl('http://[::ffff:169.254.169.254]/')).toThrow();
    expect(() => validateWebhookUrl('http://metadata.google.internal/computeMetadata/v1/')).toThrow();
    expect(() => validateWebhookUrl('http://127.0.0.1:8080/hook')).toThrow();
    expect(() => validateWebhookUrl('http://localhost:8080/hook')).toThrow();
    expect(() => validateWebhookUrl('http://10.0.0.5:8080/hook')).toThrow();
    // Cloud metadata remains blocked even when allowPrivateNetwork is true
    expect(() => validateWebhookUrl('http://169.254.169.254/latest/meta-data/', { allowPrivateNetwork: true })).toThrow();
    expect(() => validateWebhookUrl('http://metadata.google.internal/', { allowPrivateNetwork: true })).toThrow();
    // Loopback allowed explicitly when allowPrivateNetwork is true
    expect(validateWebhookUrl('http://127.0.0.1:8080/hook', { allowPrivateNetwork: true }).hostname).toBe('127.0.0.1');
  });

  it('rejects oversized body (>1 MiB) with 413, invalid JSON with 400, and maps ZaloWebError cleanly without leaking secrets', async () => {
    const { baseUrl, pool, sims } = await setupBridgeWithSim({
      seedLoggedInAccount: 'shop-1',
      proxy: 'socks5://bob:top-secret-proxy-pw@10.0.0.8:1080',
    });
    const authHeaders = {
      Authorization: `Bearer ${BRIDGE_TOKEN}`,
      'Content-Type': 'application/json',
    };

    // 1. Oversized body (> 1 MiB) -> 413
    const hugeBody = JSON.stringify({
      accountId: 'shop-1',
      toId: PEER_ID,
      text: 'x'.repeat(1024 * 1024 + 64),
    });
    const tooLargeRes = await fetch(`${baseUrl}/v1/messages/text`, {
      method: 'POST',
      headers: authHeaders,
      body: hugeBody,
    });
    expect(tooLargeRes.status).toBe(413);
    const tooLargeJson = (await tooLargeRes.json()) as { error: { code: string } };
    expect(tooLargeJson.error.code).toBe('payload_too_large');

    // 2. Invalid JSON -> 400
    const badJsonRes = await fetch(`${baseUrl}/v1/messages/text`, {
      method: 'POST',
      headers: authHeaders,
      body: '{"accountId":"shop-1", broken',
    });
    expect(badJsonRes.status).toBe(400);
    const badJson = (await badJsonRes.json()) as { error: { code: string } };
    expect(badJson.error.code).toBe('invalid_json');

    // Non-object JSON -> 400
    const arrayJsonRes = await fetch(`${baseUrl}/v1/messages/text`, {
      method: 'POST',
      headers: authHeaders,
      body: '["not","an","object"]',
    });
    expect(arrayJsonRes.status).toBe(400);

    // Invalid reaction -> 400; wrong HTTP method -> 405
    const badReactRes = await fetch(`${baseUrl}/v1/messages/react`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        accountId: 'shop-1',
        toId: PEER_ID,
        msgId: '1',
        cliMsgId: '1',
        reaction: 'not_a_real_reaction',
      }),
    });
    expect(badReactRes.status).toBe(400);

    const wrongMethodRes = await fetch(`${baseUrl}/v1/messages/text`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${BRIDGE_TOKEN}` },
    });
    expect(wrongMethodRes.status).toBe(405);
    expect(wrongMethodRes.headers.get('allow')).toBe('POST');

    // 3. Unknown account -> 404
    const missingAccountRes = await fetch(`${baseUrl}/v1/accounts/does-not-exist/friends`, {
      headers: { Authorization: `Bearer ${BRIDGE_TOKEN}` },
    });
    expect(missingAccountRes.status).toBe(404);
    expect((await missingAccountRes.json()) as Record<string, unknown>).toMatchObject({
      error: { code: 'account_not_found' },
    });

    // 4. Unauthenticated Zalo account -> 401 (not_logged_in)
    await pool.add({ id: 'unlogged-account' });
    const notLoggedRes = await fetch(`${baseUrl}/v1/accounts/unlogged-account/friends`, {
      headers: { Authorization: `Bearer ${BRIDGE_TOKEN}` },
    });
    expect(notLoggedRes.status).toBe(401);
    const notLoggedBody = await notLoggedRes.text();
    expect(notLoggedBody).not.toContain('top-secret-proxy-pw');
    expect(notLoggedBody).not.toContain(BRIDGE_TOKEN);
    expect(JSON.parse(notLoggedBody) as Record<string, unknown>).toMatchObject({
      error: { code: 'not_logged_in' },
    });

    // 5. ZaloWebError rate limit (zaloCode 221) -> 429 without leaking secrets
    const sim = sims.get('shop-1')!;
    sim.faults.set('/api/message/sms', 221);
    const rateLimitedRes = await fetch(`${baseUrl}/v1/messages/text`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ accountId: 'shop-1', toId: PEER_ID, text: 'hello' }),
    });
    expect(rateLimitedRes.status).toBe(429);
    const rateRaw = await rateLimitedRes.text();
    expect(rateRaw).not.toContain('top-secret-proxy-pw');
    expect(rateRaw).not.toContain('zpsid');
    expect(JSON.parse(rateRaw) as Record<string, unknown>).toMatchObject({
      error: { code: 'zalo_error', zaloCode: 221 },
    });
  });

  it('loads and validates environment configuration cleanly', () => {
    expect(() => loadBridgeConfigFromEnv({})).toThrow('ZALO_BRIDGE_TOKEN');

    const cfg = loadBridgeConfigFromEnv({
      ZALO_BRIDGE_HOST: '0.0.0.0',
      ZALO_BRIDGE_PORT: '9090',
      ZALO_BRIDGE_TOKEN: 'secret-token',
      ZALO_SNAPSHOT_DIR: '/data/snapshots',
      ZALO_SNAPSHOT_KEY: generateSnapshotKey(),
      ZALO_WEBHOOK_URL: 'https://hooks.example.com/zalo',
      ZALO_WEBHOOK_SECRET: 'hook-secret',
      ZALO_PROXY: 'socks5://p1.example:1080',
      ZALO_PROXIES: 'socks5://p1.example:1080, socks5://p2.example:1080',
    });

    expect(cfg.host).toBe('0.0.0.0');
    expect(cfg.port).toBe(9090);
    expect(cfg.token).toBe('secret-token');
    expect(cfg.snapshotDir).toBe('/data/snapshots');
    expect(cfg.webhookUrl).toBe('https://hooks.example.com/zalo');
    expect(cfg.webhookSecret).toBe('hook-secret');
    expect(cfg.proxies).toEqual(['socks5://p1.example:1080', 'socks5://p2.example:1080']);
  });
});
