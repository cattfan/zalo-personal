// Máy chủ MCP (Model Context Protocol) qua stdio cho một tài khoản Zalo cá nhân. Không cần gói nào ngoài @nextstudio/zalo-personal.
// - stdout chỉ chứa khung JSON-RPC; chẩn đoán ra stderr qua log(), không bao giờ có cookie, khoá, proxy hay nội dung tin.
// - Mọi lỗi công cụ thành kết quả { isError: true } với mã ổn định; lỗi giao thức thành lỗi JSON-RPC; máy chủ không sập vì client gửi sai.
// - Thử được hoàn toàn trong bộ nhớ: input/output là luồng bất kỳ, tài khoản hoặc ZaloTransport đưa từ ngoài vào.
import process from 'node:process';
import type { Readable, Writable } from 'node:stream';
import {
  createEncryptedFileStore, createPace, detectRuntime, redactProxyUrl, ZaloAccountClient, ZaloWebError,
  type AccountSnapshot, type Pace, type ReconnectingListener, type ReconnectOptions, type SnapshotStore, type ZaloSession, type ZaloTransport,
} from '@nextstudio/zalo-personal';
import { loadConfig, type Env, type McpConfig } from './config.ts';
import { describeError, mayHaveReachedZalo, printable, ToolError } from './errors.ts';
import { ErrorCode, failure, isRequestId, LineSplitter, RpcError, success, type RpcResponse } from './jsonrpc.ts';
import { MessageBuffer } from './messages.ts';
import { validate } from './schema.ts';
import { TOOL_MAP, TOOLS, type ToolContext, type ToolDefinition } from './tools.ts';
import type { AccountState, SafeError, StatusView } from './types.ts';
import { SERVER_NAME, SERVER_VERSION } from './version.ts';

export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-03-26', '2024-11-05'] as const;
export const LATEST_PROTOCOL_VERSION = '2025-03-26';
export const STATUS_URI = 'zalo://status';
const MAX_LINE_CHARS = 4 * 1024 * 1024;
const MAX_BATCH = 100;

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

export interface ZaloMcpServerOptions {
  /** Luồng nhận khung JSON-RPC (process.stdin khi chạy thật). */
  input: Readable;
  /** Luồng gửi khung JSON-RPC (process.stdout khi chạy thật). Không ghi gì khác vào đây. */
  output: Writable;
  /** Biến môi trường ZALO_*. Mặc định: rỗng (không đọc process.env ngầm). */
  env?: Env;
  /** Đối số dòng lệnh (--read-only). */
  argv?: readonly string[];
  /** Ghi đè ZALO_READ_ONLY và --read-only. */
  readOnly?: boolean;
  /** Ghi đè ZALO_MAX_BUFFER. */
  maxBuffer?: number;
  /** Tài khoản đã dựng sẵn: bỏ qua kho snapshot. Máy chủ không đóng tài khoản này khi tắt, chỉ dừng đường nghe nó đã mở. */
  account?: ZaloAccountClient;
  /** Đường ra mạng cho tài khoản mở từ snapshot (vd: máy giả lập). Mặc định: createBrowserTransport của thư viện. */
  transport?: ZaloTransport;
  /** Nhịp cho zalo_find_user_by_phone. Mặc định: nghỉ 1–2,5 s giữa hai lần, tối đa 30 lần mỗi giờ. */
  pace?: Pace;
  /** Mở đường nghe thời gian thực để đệm tin mới. Mặc định: true. */
  listen?: boolean;
  reconnect?: ReconnectOptions;
  /** Nhận từng dòng chẩn đoán (đã an toàn). Mặc định: stderr. */
  log?: (line: string) => void;
  /** Thời gian chờ việc đang chạy và lưu snapshot khi tắt (ms). Mặc định: 3000. */
  shutdownGraceMs?: number;
}

/** Ghi chẩn đoán ra stderr; stdout dành riêng cho khung JSON-RPC. */
export const stderrLog = (line: string): void => {
  try {
    process.stderr.write(`[${SERVER_NAME}] ${line}\n`);
  } catch { /* stderr đã đóng */ }
};

export const defaultPace = (): Pace => createPace({ minDelayMs: 1_000, maxDelayMs: 2_500, limits: { find_user: { max: 30, windowMs: 3_600_000 } } });

/** Chờ các promise xong, nhưng không quá ms. */
async function settleWithin(promises: readonly Promise<unknown>[], ms: number): Promise<void> {
  if (promises.length === 0) return;
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
  try {
    await Promise.race([Promise.allSettled(promises), limit]);
  } finally {
    clearTimeout(timer);
  }
}

function redactedProxy(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  try {
    return redactProxyUrl(raw);
  } catch {
    return 'invalid';
  }
}

export class ZaloMcpServer {
  readonly #opts: ZaloMcpServerOptions;
  readonly #config: McpConfig;
  readonly #readOnly: boolean;
  readonly #listenEnabled: boolean;
  readonly #log: (line: string) => void;
  readonly #graceMs: number;
  readonly #buffer: MessageBuffer;
  readonly #pace: Pace;
  readonly #tools: readonly ToolDefinition[];
  readonly #splitter = new LineSplitter(MAX_LINE_CHARS);
  readonly #inflight = new Set<Promise<void>>();
  readonly #pendingSaves = new Set<Promise<void>>();
  readonly #ctx: ToolContext;
  readonly closed: Promise<void>;
  #resolveClosed!: () => void;

  #account: ZaloAccountClient | undefined;
  #ownsAccount = false;
  #accountState: AccountState = 'starting';
  #accountError: SafeError | undefined;
  #lastError: SafeError | undefined;
  #listener: ReconnectingListener | undefined;
  #listenerStarting: Promise<void> | undefined;
  #boot: Promise<void> = Promise.resolve();
  #protocolVersion: string | undefined;
  #nextClientId = Date.now();
  #started = false;
  #inputEnded = false;
  #outputBroken = false;
  #closing = false;
  #closePromise: Promise<void> | undefined;

  constructor(opts: ZaloMcpServerOptions) {
    this.#opts = opts;
    this.#config = loadConfig(opts.env ?? {}, opts.argv ?? []);
    this.#readOnly = opts.readOnly ?? this.#config.readOnly;
    this.#listenEnabled = opts.listen ?? true;
    this.#log = opts.log ?? stderrLog;
    this.#graceMs = Math.max(0, opts.shutdownGraceMs ?? 3_000);
    this.#buffer = new MessageBuffer(opts.maxBuffer ?? this.#config.maxBuffer);
    this.#pace = opts.pace ?? defaultPace();
    this.#tools = this.#readOnly ? TOOLS.filter((t) => !t.write) : TOOLS;
    this.closed = new Promise<void>((resolve) => { this.#resolveClosed = resolve; });
    this.#ctx = {
      session: () => this.#session(),
      buffer: this.#buffer,
      pace: this.#pace,
      nextClientId: () => {
        this.#nextClientId = Math.max(this.#nextClientId + 1, Date.now());
        return this.#nextClientId;
      },
      status: () => this.status(),
    };
  }

  get readOnly(): boolean { return this.#readOnly; }
  /** Công cụ client thấy (không có công cụ ghi khi chạy chỉ đọc). */
  get tools(): readonly ToolDefinition[] { return this.#tools; }
  /** Tài khoản đang dùng, khi đã mở được. */
  get account(): ZaloAccountClient | undefined { return this.#account; }
  /** Xong khi đã thử mở tài khoản (thành công hay không) và đường nghe đã được khởi động. */
  get booted(): Promise<void> { return this.#boot; }

  /** Bắt đầu đọc input và mở tài khoản ở nền; MCP trả lời được ngay cả khi tài khoản chưa sẵn sàng. */
  start(): this {
    if (this.#started) return this;
    this.#started = true;
    const { input, output } = this.#opts;
    input.on('data', this.#onData);
    input.on('end', this.#onEnd);
    input.on('close', this.#onEnd);
    input.on('error', this.#onInputError);
    output.on('error', this.#onOutputError);
    for (const w of this.#config.warnings) this.#log(w);
    this.#log(`starting ${SERVER_NAME} ${SERVER_VERSION} for account "${this.#opts.account?.id ?? this.#config.accountId}"${this.#readOnly ? ' (read-only)' : ''}`);
    this.#boot = this.#bootstrap().catch((e: unknown) => { this.#fail('error', describeError(e)); });
    return this;
  }

  status(): StatusView {
    const account = this.#account;
    const sessionReady = account !== undefined && !account.closed && account.session !== undefined;
    const base = this.#closePromise !== undefined && this.#accountState !== 'not_configured' && this.#accountState !== 'no_session' ? 'closed' : this.#accountState;
    const state: AccountState = base === 'loaded' && sessionReady ? 'ready' : base === 'ready' && !sessionReady ? 'loaded' : base;
    const error = this.#accountError ?? this.#lastError;
    const rec = this.#listener;
    return {
      server: { name: SERVER_NAME, version: SERVER_VERSION, protocolVersion: this.#protocolVersion ?? null, readOnly: this.#readOnly, tools: this.#tools.map((t) => t.name) },
      runtime: detectRuntime(),
      account: {
        id: account?.id ?? this.#config.accountId,
        state,
        sessionReady,
        uid: account?.uid ?? null,
        proxy: account !== undefined ? account.proxyRedacted ?? null : redactedProxy(this.#config.proxy),
        ...(error === undefined ? {} : { error }),
      },
      listener: { enabled: this.#listenEnabled, state: !this.#listenEnabled ? 'disabled' : rec?.state ?? 'unstarted', reconnectAttempts: rec?.attempts ?? 0 },
      buffer: { capacity: this.#buffer.capacity, size: this.#buffer.size, received: this.#buffer.received, dropped: this.#buffer.dropped },
    };
  }

  /** Dừng đọc input, chờ việc đang chạy (tối đa shutdownGraceMs), dừng đường nghe, đóng tài khoản tự mở và lưu snapshot. Gọi nhiều lần vẫn an toàn. */
  close(): Promise<void> {
    if (this.#closePromise !== undefined) return this.#closePromise;
    this.#closing = true;
    this.#closePromise = (async () => {
      const { input, output } = this.#opts;
      input.off('data', this.#onData);
      input.off('end', this.#onEnd);
      input.off('close', this.#onEnd);
      output.off('error', this.#onOutputError);
      await settleWithin([...this.#inflight, this.#boot], this.#graceMs);
      try { this.#listener?.stop(); } catch { /* đã dừng */ }
      if (this.#ownsAccount && this.#account !== undefined) {
        await this.#account.close().catch((e: unknown) => { this.#log(`closing the Zalo client failed: ${describeError(e).code}`); });
      }
      await settleWithin([...this.#pendingSaves], this.#graceMs);
      // Nội dung tin chỉ sống trong bộ nhớ trong lúc chạy.
      this.#buffer.clear();
      input.off('error', this.#onInputError);
      this.#log('stopped');
      this.#resolveClosed();
    })();
    return this.#closePromise;
  }

  // ---- Tài khoản ----

  #fail(state: AccountState, error: SafeError): void {
    this.#accountState = state;
    this.#accountError = error;
    this.#log(`account unavailable: ${error.code}`);
  }

  async #bootstrap(): Promise<void> {
    const injected = this.#opts.account;
    if (injected !== undefined) {
      this.#account = injected;
      this.#accountState = injected.session === undefined ? 'loaded' : 'ready';
    } else {
      const account = await this.#openFromSnapshot();
      if (account === undefined) return;
      if (this.#closing) {
        await account.close().catch(() => undefined);
        return;
      }
      this.#account = account;
      this.#ownsAccount = true;
      this.#accountState = 'loaded';
    }
    if (this.#listenEnabled) await this.#startListener();
  }

  async #openFromSnapshot(): Promise<ZaloAccountClient | undefined> {
    const config = this.#config;
    if (config.errors.length > 0 || config.snapshotDir === undefined || config.snapshotKey === undefined) {
      this.#fail('not_configured', { code: 'not_configured', message: config.errors.join(' ') });
      return undefined;
    }
    let store: SnapshotStore;
    try {
      store = createEncryptedFileStore({ dir: config.snapshotDir, key: config.snapshotKey });
    } catch (e) {
      this.#fail('not_configured', e instanceof ZaloWebError && e.code === 'bad_key'
        ? { code: 'not_configured', message: 'ZALO_SNAPSHOT_KEY must be 32 random bytes encoded as base64 (44 characters) or hex (64 characters).' }
        : { code: 'not_configured', message: 'ZALO_SNAPSHOT_DIR is not a usable folder path.' });
      return undefined;
    }
    let snapshot: AccountSnapshot | undefined;
    try {
      snapshot = await store.load(config.accountId);
    } catch (e) {
      this.#fail(e instanceof ZaloWebError && e.code === 'bad_input' ? 'not_configured' : 'error', describeError(e));
      return undefined;
    }
    if (snapshot === undefined) {
      this.#fail('no_session', {
        code: 'no_session',
        message: `No saved session for account "${config.accountId}" in ZALO_SNAPSHOT_DIR. Log in once with a QR code (for example with the zalo-personal CLI) using the same ZALO_SNAPSHOT_DIR, ZALO_SNAPSHOT_KEY and ZALO_ACCOUNT_ID.`,
      });
      return undefined;
    }
    const saved = snapshot;
    // ZALO_PROXY chỉ áp cho lần chạy này: snapshot lưu lại vẫn giữ proxy cũ của nó.
    const source: AccountSnapshot = config.proxy === undefined ? saved : { ...saved, proxy: config.proxy };
    const transport = this.#opts.transport;
    try {
      return await ZaloAccountClient.fromSnapshot(source, {
        onSnapshotChange: (next) => this.#persist(store, saved, next),
        ...(transport === undefined ? {} : { transportFactory: () => transport }),
      });
    } catch (e) {
      this.#fail('error', describeError(e));
      return undefined;
    }
  }

  #persist(store: SnapshotStore, saved: AccountSnapshot, next: AccountSnapshot): Promise<void> {
    let snapshot = next;
    if (this.#config.proxy !== undefined) {
      const { proxy: _runtimeProxy, ...rest } = next;
      snapshot = saved.proxy === undefined ? rest : { ...rest, proxy: saved.proxy };
    }
    const job = store.save(snapshot).catch((e: unknown) => { this.#log(`saving the session snapshot failed: ${describeError(e).code}`); });
    this.#pendingSaves.add(job);
    void job.finally(() => { this.#pendingSaves.delete(job); });
    return job;
  }

  #startListener(): Promise<void> {
    const account = this.#account;
    if (account === undefined || this.#closing || this.#listener !== undefined) return Promise.resolve();
    if (this.#listenerStarting !== undefined) return this.#listenerStarting;
    const run = (async () => {
      try {
        const user = this.#opts.reconnect ?? {};
        const rec = await account.listen({
          onReady: () => { this.#log('realtime listener ready'); },
          onMessages: (messages) => { this.#buffer.add(messages, false); },
          onGroupMessages: (messages) => { this.#buffer.add(messages, true); },
          onSocketError: (e) => { this.#log(`realtime socket error: ${e.code}`); },
          onCallbackError: (e) => { this.#log(`realtime callback failed: ${describeError(e).code}`); },
          onClosed: (kind, code) => { if (!this.#closing) this.#log(`realtime listener closed (${kind}, ${code})`); },
        }, {
          ...user,
          onReconnecting: (info) => {
            this.#log(`realtime listener reconnecting (attempt ${info.attempt}, in ${info.delayMs} ms)`);
            user.onReconnecting?.(info);
          },
          onSessionExpired: (e) => {
            this.#lastError = describeError(e);
            this.#log(`Zalo session expired: ${this.#lastError.code}`);
            user.onSessionExpired?.(e);
          },
        });
        if (this.#closing) {
          rec.stop();
          return;
        }
        this.#listener = rec;
        this.#lastError = undefined;
      } catch (e) {
        this.#lastError = describeError(e);
        this.#log(`could not open the Zalo session: ${this.#lastError.code}`);
      } finally {
        this.#listenerStarting = undefined;
      }
    })();
    this.#listenerStarting = run;
    return run;
  }

  async #session(): Promise<ZaloSession> {
    await this.#boot;
    if (this.#closing) throw new ToolError('closed', 'The server is shutting down.');
    const account = this.#account;
    if (account === undefined) {
      throw new ToolError(this.#accountError?.code ?? 'not_ready', this.#accountError?.message ?? 'The Zalo account is not ready yet.');
    }
    if (account.closed) throw new ToolError('closed', 'The Zalo client is closed.');
    let session: ZaloSession;
    try {
      session = account.session ?? await account.openSession();
    } catch (e) {
      this.#lastError = describeError(e);
      throw e;
    }
    // Lần mở phiên đầu thất bại (vd: mất mạng lúc khởi động): mở lại đường nghe khi phiên đã có.
    if (this.#listenEnabled && this.#listener === undefined && !this.#closing) void this.#startListener();
    return session;
  }

  // ---- Luồng vào/ra ----

  readonly #onData = (chunk: string | Uint8Array): void => {
    const { lines, oversized } = this.#splitter.push(chunk);
    for (let i = 0; i < oversized; i++) this.#write(failure(null, ErrorCode.InvalidRequest, `Invalid Request: a message must be one line of at most ${MAX_LINE_CHARS} characters`));
    for (const line of lines) this.#track(this.#handleLine(line));
  };

  readonly #onEnd = (): void => {
    if (this.#inputEnded) return;
    this.#inputEnded = true;
    for (const line of this.#splitter.end()) this.#track(this.#handleLine(line));
    this.#log('input closed, shutting down');
    void this.close();
  };

  readonly #onInputError = (): void => {
    this.#log('input stream error, shutting down');
    void this.close();
  };

  readonly #onOutputError = (): void => {
    this.#outputBroken = true;
    this.#log('output stream error, shutting down');
    void this.close();
  };

  #track(job: Promise<void>): void {
    const safe = job.catch((e: unknown) => { this.#log(`unexpected failure while handling a message: ${e instanceof Error ? e.name : typeof e}`); });
    this.#inflight.add(safe);
    void safe.finally(() => { this.#inflight.delete(safe); });
  }

  #write(frame: RpcResponse | RpcResponse[]): void {
    const out = this.#opts.output;
    if (this.#outputBroken || out.destroyed || out.writableEnded) return;
    let text: string;
    try {
      text = JSON.stringify(frame);
    } catch {
      const id = !Array.isArray(frame) && isRequestId(frame.id) ? frame.id : null;
      text = JSON.stringify(failure(id, ErrorCode.InternalError, 'Internal error: the result could not be encoded'));
    }
    try {
      out.write(`${text}\n`);
    } catch {
      this.#onOutputError();
    }
  }

  async #handleLine(line: string): Promise<void> {
    if (line.trim() === '') return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      this.#write(failure(null, ErrorCode.ParseError, 'Parse error: each line must be one JSON-RPC message'));
      return;
    }
    if (Array.isArray(parsed)) {
      if (parsed.length === 0 || parsed.length > MAX_BATCH) {
        this.#write(failure(null, ErrorCode.InvalidRequest, `Invalid Request: a batch must hold 1 to ${MAX_BATCH} messages`));
        return;
      }
      const replies = (await Promise.all(parsed.map((m) => this.#handleMessage(m)))).filter((r): r is RpcResponse => r !== undefined);
      if (replies.length > 0) this.#write(replies);
      return;
    }
    const reply = await this.#handleMessage(parsed);
    if (reply !== undefined) this.#write(reply);
  }

  async #handleMessage(msg: unknown): Promise<RpcResponse | undefined> {
    if (!isRecord(msg)) return failure(null, ErrorCode.InvalidRequest, 'Invalid Request: expected a JSON-RPC object');
    const hasId = Object.hasOwn(msg, 'id');
    const id = isRequestId(msg.id) ? msg.id : null;
    if (typeof msg.method !== 'string') {
      // Trả lời của client cho một yêu cầu: máy chủ này không gửi yêu cầu nào nên bỏ qua.
      if (hasId && (Object.hasOwn(msg, 'result') || Object.hasOwn(msg, 'error'))) return undefined;
      return failure(id, ErrorCode.InvalidRequest, 'Invalid Request: method must be a string');
    }
    if (msg.jsonrpc !== '2.0') return failure(id, ErrorCode.InvalidRequest, 'Invalid Request: jsonrpc must be "2.0"');
    const params = msg.params;
    if (params !== undefined && params !== null && typeof params !== 'object') {
      return hasId ? failure(id, ErrorCode.InvalidParams, 'Invalid params: params must be an object') : undefined;
    }
    if (!hasId) {
      this.#notification(msg.method);
      return undefined;
    }
    if (id === null) return failure(null, ErrorCode.InvalidRequest, 'Invalid Request: id must be a string or a number');
    try {
      return success(id, await this.#dispatch(msg.method, isRecord(params) ? params : {}));
    } catch (e) {
      if (e instanceof RpcError) return failure(id, e.code, e.message, e.data);
      this.#log(`internal error in ${printable(msg.method)}: ${e instanceof Error ? e.name : typeof e}`);
      return failure(id, ErrorCode.InternalError, 'Internal error');
    }
  }

  #notification(method: string): void {
    // notifications/initialized, notifications/cancelled, notifications/roots/list_changed…: không cần làm gì.
    if (method === 'notifications/initialized') this.#log('client ready');
  }

  async #dispatch(method: string, params: Json): Promise<unknown> {
    switch (method) {
      case 'initialize': return this.#initialize(params);
      case 'ping': return {};
      case 'tools/list': return { tools: this.#tools.map((t) => this.#describeTool(t)) };
      case 'tools/call': return this.#callTool(params);
      case 'resources/list': return {
        resources: [{ uri: STATUS_URI, name: 'Zalo status', description: 'Account, session and realtime listener status as JSON (no secrets).', mimeType: 'application/json' }],
      };
      case 'resources/templates/list': return { resourceTemplates: [] };
      case 'resources/read': return this.#readResource(params);
      default: throw new RpcError(ErrorCode.MethodNotFound, `Method not found: ${printable(method)}`);
    }
  }

  #initialize(params: Json): unknown {
    const requested = params.protocolVersion;
    if (typeof requested !== 'string') throw new RpcError(ErrorCode.InvalidParams, 'Invalid params: initialize needs protocolVersion');
    const version = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested) ? requested : LATEST_PROTOCOL_VERSION;
    this.#protocolVersion = version;
    const client = isRecord(params.clientInfo) ? params.clientInfo : {};
    this.#log(`client "${printable(client.name) || 'unknown'}" ${printable(client.version, 32)} connected (protocol ${version})`);
    return {
      protocolVersion: version,
      capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } },
      serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      instructions: this.#instructions(),
    };
  }

  #instructions(): string {
    const lines = [
      `Tools for one Zalo personal account (account id "${this.#opts.account?.id ?? this.#config.accountId}"). Call zalo_status first when unsure whether the session works.`,
      'User, group and message ids are strings of digits: pass them as strings, never as numbers.',
      'zalo_read_recent_messages only holds messages received since this server started, kept in memory and never written to disk.',
    ];
    lines.push(this.#readOnly
      ? 'This server is read-only: sending, reacting and recalling are disabled.'
      : 'zalo_send_text, zalo_react and zalo_recall_message act on a real account and reach real people: confirm with the user before using them.');
    return lines.join('\n');
  }

  #describeTool(t: ToolDefinition): Json {
    const base: Json = { name: t.name, description: t.description, inputSchema: t.inputSchema };
    // annotations có từ MCP 2025-03-26.
    return this.#protocolVersion === '2024-11-05' ? base : { ...base, annotations: t.annotations };
  }

  async #callTool(params: Json): Promise<unknown> {
    const name = params.name;
    if (typeof name !== 'string' || name === '') throw new RpcError(ErrorCode.InvalidParams, 'Invalid params: tools/call needs a tool name');
    const tool = TOOL_MAP.get(name);
    if (tool === undefined) throw new RpcError(ErrorCode.InvalidParams, `Unknown tool: ${printable(name)}`);
    const started = Date.now();
    if (tool.write && this.#readOnly) {
      return this.#toolFailure(tool, new ToolError('read_only', `${tool.name} is disabled: this server runs read-only (--read-only or ZALO_READ_ONLY).`), started);
    }
    const args = params.arguments ?? {};
    if (!isRecord(args)) return this.#toolFailure(tool, new ToolError('bad_input', 'arguments must be an object.'), started);
    const problems = validate(tool.inputSchema, args);
    if (problems.length > 0) return this.#toolFailure(tool, new ToolError('bad_input', `Invalid arguments: ${problems.join('; ')}.`), started);
    try {
      const value = await tool.run(this.#ctx, args);
      this.#log(`${tool.name} ok (${Date.now() - started} ms)`);
      return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] };
    } catch (e) {
      return this.#toolFailure(tool, e, started);
    }
  }

  #toolFailure(tool: ToolDefinition, e: unknown, started: number): unknown {
    const err = describeError(e);
    let message = err.message;
    if (tool.write && mayHaveReachedZalo(e)) message += ' The request may still have reached Zalo: check zalo_read_recent_messages before retrying, to avoid sending twice.';
    this.#log(`${tool.name} failed: ${err.code} (${Date.now() - started} ms)${err.code === 'internal_error' && e instanceof Error ? ` [${e.name}]` : ''}`);
    return { content: [{ type: 'text', text: `${err.code}: ${message}` }], isError: true };
  }

  #readResource(params: Json): unknown {
    const uri = params.uri;
    if (typeof uri !== 'string') throw new RpcError(ErrorCode.InvalidParams, 'Invalid params: resources/read needs a uri');
    if (uri !== STATUS_URI) throw new RpcError(ErrorCode.ResourceNotFound, 'Resource not found', { uri: printable(uri, 200) });
    return { contents: [{ uri: STATUS_URI, mimeType: 'application/json', text: JSON.stringify(this.status(), null, 2) }] };
  }
}

/** Dựng và khởi động máy chủ trên cặp luồng cho trước. */
export function createZaloMcpServer(opts: ZaloMcpServerOptions): ZaloMcpServer {
  return new ZaloMcpServer(opts).start();
}
