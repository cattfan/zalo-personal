// Khung thử: máy chủ MCP chạy trên cặp PassThrough trong bộ nhớ, tài khoản đăng nhập vào máy giả lập Zalo (không có mạng).
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { createEncryptedFileStore, generateSnapshotKey, ZaloAccountClient, type AccountSnapshot } from '@nextstudio/zalo-personal';
import { ZaloWebSim } from '@nextstudio/zalo-personal-sim';
import { vi } from 'vitest';
import { createZaloMcpServer, type ZaloMcpServer, type ZaloMcpServerOptions } from '../src/index.ts';

export const KHACH = '800000000000000009';
export const NHOM = '700000000000000005';
export const PROXY_PASSWORD = 'Pr0xyS3cretPw';
export const PROXY = `socks5://mcpuser:${PROXY_PASSWORD}@10.0.0.1:1080`;

export interface Frame {
  jsonrpc: '2.0';
  id?: string | number | null;
  result?: any;
  error?: { code: number; message: string; data?: unknown };
}

export interface ToolResult {
  content: { type: string; text: string }[];
  isError?: boolean;
}

export class McpHarness {
  readonly input = new PassThrough();
  readonly output = new PassThrough();
  readonly logs: string[] = [];
  /** Mọi khung đã nhận, theo thứ tự (lô là một mảng). */
  readonly frames: unknown[] = [];
  /** Dòng ra không phải JSON: phải luôn rỗng. */
  readonly badLines: string[] = [];
  readonly server: ZaloMcpServer;
  #raw = '';
  #pending = '';
  #nextId = 1;
  readonly #waiters = new Map<string | number, (frame: Frame) => void>();

  constructor(opts: Omit<ZaloMcpServerOptions, 'input' | 'output'> = {}) {
    this.output.setEncoding('utf8');
    this.output.on('data', (chunk: string) => { this.#receive(chunk); });
    this.server = createZaloMcpServer({ log: (line) => { this.logs.push(line); }, shutdownGraceMs: 1_000, ...opts, input: this.input, output: this.output });
  }

  #receive(chunk: string): void {
    this.#raw += chunk;
    this.#pending += chunk;
    let nl: number;
    while ((nl = this.#pending.indexOf('\n')) !== -1) {
      const line = this.#pending.slice(0, nl);
      this.#pending = this.#pending.slice(nl + 1);
      let frame: unknown;
      try {
        frame = JSON.parse(line);
      } catch {
        this.badLines.push(line);
        continue;
      }
      this.frames.push(frame);
      if (typeof frame === 'object' && frame !== null && !Array.isArray(frame)) {
        const id = (frame as Frame).id;
        const waiter = id === undefined || id === null ? undefined : this.#waiters.get(id);
        if (waiter !== undefined && id !== undefined && id !== null) {
          this.#waiters.delete(id);
          waiter(frame as Frame);
        }
      }
    }
  }

  /** Toàn bộ chữ máy chủ đã ghi ra output. */
  get rawOutput(): string { return this.#raw; }

  send(message: unknown): void { this.input.write(`${JSON.stringify(message)}\n`); }
  sendRaw(text: string): void { this.input.write(text); }

  request(method: string, params?: unknown, id: string | number = this.#nextId++): Promise<Frame> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.#waiters.delete(id); reject(new Error(`no reply to ${method}`)); }, 4_000);
      this.#waiters.set(id, (frame) => { clearTimeout(timer); resolve(frame); });
      this.send({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) });
    });
  }

  notify(method: string, params?: unknown): void {
    this.send({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) });
  }

  async initialize(protocolVersion = '2025-03-26'): Promise<Frame> {
    const reply = await this.request('initialize', { protocolVersion, capabilities: {}, clientInfo: { name: 'vitest', version: '1.0.0' } });
    this.notify('notifications/initialized');
    return reply;
  }

  async call(name: string, args: unknown = {}): Promise<ToolResult> {
    const frame = await this.request('tools/call', { name, arguments: args });
    if (frame.error !== undefined) throw new Error(`JSON-RPC error ${frame.error.code}: ${frame.error.message}`);
    return frame.result as ToolResult;
  }

  /** Gọi công cụ phải thành công và trả JSON đã giải. */
  async json(name: string, args: unknown = {}): Promise<any> {
    const result = await this.call(name, args);
    if (result.isError === true) throw new Error(`${name} failed: ${result.content[0]?.text ?? ''}`);
    return JSON.parse(result.content[0]?.text ?? 'null');
  }

  /** Gọi công cụ phải thất bại; trả chữ lỗi. */
  async error(name: string, args: unknown = {}): Promise<string> {
    const result = await this.call(name, args);
    if (result.isError !== true) throw new Error(`${name} should have failed: ${result.content[0]?.text ?? ''}`);
    return result.content[0]?.text ?? '';
  }

  async waitForListener(): Promise<void> {
    await vi.waitFor(() => {
      if (this.server.status().listener.state !== 'ready') throw new Error('listener not ready');
    }, { timeout: 3_000 });
  }

  async close(): Promise<void> {
    this.input.end();
    await this.server.closed;
  }
}

export interface LoggedIn {
  sim: ZaloWebSim;
  snapshot: AccountSnapshot;
  /** Những thứ không bao giờ được xuất hiện trong khung MCP hay log. */
  secrets: string[];
}

/** Đăng nhập QR vào máy giả, mở phiên rồi xuất snapshot như lần đăng nhập thật đầu tiên. */
export async function loggedIn(id = 'acc-1', proxy: string | undefined = PROXY): Promise<LoggedIn> {
  const sim = new ZaloWebSim();
  const client = await ZaloAccountClient.create({ id, ...(proxy === undefined ? {} : { proxy }), transportFactory: () => sim.transport, keepAliveIntervalMs: 0 });
  await client.loginWithQr({ onQr: () => undefined });
  const session = await client.openSession();
  const snapshot = client.exportSnapshot();
  const secrets = [session.secretKey, snapshot.deviceId, ...snapshot.cookies.map((c) => c.value).filter((v) => v.length >= 6)];
  if (proxy !== undefined) secrets.push(PROXY_PASSWORD, 'mcpuser');
  await client.close();
  return { sim, snapshot, secrets };
}

export interface TempStore { dir: string; key: string; cleanup(): Promise<void> }

/** Thư mục tạm có khoá mới; có snapshot thì lưu sẵn vào. */
export async function tempStore(snapshot?: AccountSnapshot): Promise<TempStore> {
  const dir = await mkdtemp(path.join(tmpdir(), 'zalo-mcp-'));
  const key = generateSnapshotKey();
  if (snapshot !== undefined) await createEncryptedFileStore({ dir, key }).save(snapshot);
  return { dir, key, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

export const envFor = (store: TempStore, accountId = 'acc-1', extra: Record<string, string> = {}): Record<string, string> => ({
  ZALO_SNAPSHOT_DIR: store.dir, ZALO_SNAPSHOT_KEY: store.key, ZALO_ACCOUNT_ID: accountId, ...extra,
});

/** Lời gọi dịch vụ tới một đường dẫn của máy giả. */
export const callsTo = (sim: ZaloWebSim, apiPath: string): Record<string, unknown>[] => sim.calls.filter((c) => c.path === apiPath).map((c) => c.params);
