// Đường ra mạng dùng wreq-js (Rust + BoringSSL): giả lập trọn vẹn TLS (JA3/JA4), HTTP/2 và WebSocket của Chrome/Edge/Firefox/Safari,
// hỗ trợ proxy riêng (HTTP/HTTPS/SOCKS5/SOCKS5h) cho từng tài khoản trên cùng một máy chủ.
import type { EmulationOS, Transport, WebSocket as WreqWebSocket, WebSocketBinaryType } from 'wreq-js';
import { classifyTransportError, ZaloWebError } from './errors.ts';
import type { ZaloTransport } from './http.ts';
import { createBrowserProfile, encodeFormData, wsTlsOptionsFor, type BrowserFamily, type BrowserOs, type BrowserProfile } from './profile.ts';
import { loadWreq } from './wreq.ts';

/**
 * WebSocket của wreq-js, sửa thứ tự sự kiện cho đúng như trình duyệt: 'open' luôn tới trước khung đầu tiên.
 * Trên Deno, wreq-js có lúc báo khung đầu (Zalo gửi khoá ngay khi nối) trước 'open', lúc readyState vẫn là 0 và send() ném lỗi;
 * khung đến sớm được giữ lại rồi phát ngay sau 'open'. Trên Node và Bun thứ tự vốn đúng, lớp này chỉ chuyển tiếp.
 */
class OrderedSocket extends EventTarget {
  readonly #ws: WreqWebSocket;
  #opened = false;
  #early: unknown[] = [];

  constructor(ws: WreqWebSocket) {
    super();
    this.#ws = ws;
    ws.addEventListener('open', () => {
      this.#opened = true;
      this.dispatchEvent(new Event('open'));
      const early = this.#early;
      this.#early = [];
      for (const data of early) if (ws.readyState === 1) this.#message(data);
    });
    ws.addEventListener('message', (e) => {
      if (this.#opened) this.#message(e.data);
      else this.#early.push(e.data);
    });
    // CloseEvent chỉ là biến toàn cục từ Node 23: dựng Event thường mang code, reason, wasClean.
    ws.addEventListener('close', (e) => {
      this.#early = [];
      this.dispatchEvent(Object.assign(new Event('close'), { code: e.code, reason: e.reason, wasClean: e.wasClean }));
    });
    ws.addEventListener('error', (e) => {
      this.dispatchEvent(Object.assign(new Event('error'), e.message === undefined ? {} : { message: e.message }));
    });
  }

  #message(data: unknown): void { this.dispatchEvent(new MessageEvent('message', { data })); }

  get url(): string { return this.#ws.url; }
  get readyState(): number { return this.#opened || this.#ws.readyState > 1 ? this.#ws.readyState : 0; }
  get protocol(): string { return this.#ws.protocol; }
  get extensions(): string { return this.#ws.extensions; }
  get bufferedAmount(): number { return this.#ws.bufferedAmount; }
  get binaryType(): WebSocketBinaryType { return this.#ws.binaryType; }
  set binaryType(value: WebSocketBinaryType) { this.#ws.binaryType = value; }
  send(data: Parameters<WreqWebSocket['send']>[0]): void { this.#ws.send(data); }
  close(code?: number, reason?: string): void { this.#ws.close(code, reason); }
}

const PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks4:', 'socks4a:', 'socks5:', 'socks5h:']);

export interface BrowserTransportOptions {
  /** Hồ sơ trình duyệt đã tạo sẵn. Ưu tiên hơn browser/os. */
  profile?: BrowserProfile;
  /** Họ trình duyệt hoặc phiên bản cụ thể nếu chưa tạo profile. Mặc định: 'chrome' (Chromium mới nhất). */
  browser?: BrowserFamily | BrowserProfile['id'];
  os?: BrowserOs;
  /** Proxy riêng cho tài khoản này (http://, https://, socks5://, socks5h://). Cả HTTP lẫn WebSocket đều đi qua đây. */
  proxy?: string;
  /** Thời gian chờ kết nối TCP (ms). Mặc định: 15_000. */
  connectTimeoutMs?: number;
  /** Thời gian giữ kết nối rảnh trong pool (ms). Mặc định: 60_000. */
  poolIdleTimeoutMs?: number;
  /** Số kết nối rảnh tối đa mỗi host. Mặc định: 4 (an toàn FD khi chạy 100+ tài khoản). */
  poolMaxIdlePerHost?: number;
  /** Tổng số kết nối tối đa trong pool của tài khoản này. Mặc định: 16. */
  poolMaxSize?: number;
}

export interface BrowserTransport extends ZaloTransport {
  readonly profile: BrowserProfile;
  /** Địa chỉ proxy đã che mật khẩu, dùng để theo dõi/kiểm tra. */
  readonly proxyRedacted?: string;
  close(): Promise<void>;
  [Symbol.asyncDispose](): Promise<void>;
}

/** Kiểm tra cú pháp proxy; sai thì báo bad_proxy mà không để lộ chuỗi proxy hay mật khẩu. */
export function validateProxyUrl(raw: string): string {
  let u: URL;
  try { u = new URL(raw); } catch { throw new ZaloWebError('bad_proxy'); }
  if (!PROXY_PROTOCOLS.has(u.protocol) || u.hostname === '') throw new ZaloWebError('bad_proxy');
  return u.href;
}

/** Che tài khoản/mật khẩu trong địa chỉ proxy để an toàn khi in chẩn đoán. */
export function redactProxyUrl(raw: string): string {
  const u = new URL(validateProxyUrl(raw));
  if (u.username !== '' || u.password !== '') {
    u.username = '***';
    u.password = '***';
  }
  return u.href;
}

function toHeaderTuples(headers: RequestInit['headers']): [string, string][] {
  if (headers === undefined) return [];
  if (headers instanceof Headers) return [...headers.entries()];
  if (Array.isArray(headers)) {
    const out: [string, string][] = [];
    for (const pair of headers) {
      if (pair[0] !== undefined && pair[1] !== undefined) out.push([pair[0], pair[1]]);
    }
    return out;
  }
  const out: [string, string][] = [];
  for (const [k, v] of Object.entries(headers as Record<string, string | undefined>)) {
    if (v !== undefined) out.push([k, v]);
  }
  return out;
}

/** Chèn content-type vào đúng vị trí chuẩn theo từng họ trình duyệt (không đứng index 0, không bị đẩy sau cookie). */
function insertContentType(tuples: [string, string][], family: BrowserFamily, contentType: string): [string, string][] {
  const existing = tuples.findIndex(([k]) => k.toLowerCase() === 'content-type');
  if (existing !== -1) {
    const out = tuples.slice();
    out[existing] = ['content-type', contentType];
    return out;
  }
  const anchor = family === 'firefox' ? 'accept-encoding' : family === 'safari' ? 'accept' : 'user-agent';
  const idx = tuples.findIndex(([k]) => k.toLowerCase() === anchor);
  const out = tuples.slice();
  if (idx === -1) {
    out.push(['content-type', contentType]);
  } else {
    const insertAt = family === 'chrome' || family === 'edge' ? idx : idx + 1;
    out.splice(insertAt, 0, ['content-type', contentType]);
  }
  return out;
}

/**
 * Tạo đường ra mạng cô lập cho một tài khoản Zalo:
 * - HTTP: TLS ClientHello (JA3/JA4), HTTP/2 SETTINGS & pseudo-header khớp trình duyệt đã chọn (mặc định Chromium mới nhất)
 * - WebSocket: dùng standalone BoringSSL TLS emulation (ALPN HTTP/1.1) khớp trình duyệt, tuyệt đối KHÔNG bị nhồi header điều hướng HTML
 * - Pool kết nối & bộ đệm TLS riêng biệt cho từng tài khoản với giới hạn FD an toàn khi chạy 100+ tài khoản
 * - Cả HTTP và WebSocket đều đi qua cùng một proxy cố định (nếu cấu hình)
 * - Upload multipart dùng boundary giống trình duyệt thật (không lộ undici)
 * Hệ điều hành/CPU không có bản dựng sẵn của wreq-js (xem checkPlatformSupport): ném ZaloWebError('unsupported_platform'), không lộ đường dẫn máy.
 */
export async function createBrowserTransport(opts: BrowserTransportOptions = {}): Promise<BrowserTransport> {
  const wreq = loadWreq();
  const profile = opts.profile ?? createBrowserProfile({
    ...(opts.browser === undefined ? {} : { browser: opts.browser }),
    ...(opts.os === undefined ? {} : { os: opts.os }),
  });
  const proxy = opts.proxy === undefined ? undefined : validateProxyUrl(opts.proxy);
  const proxyRedacted = proxy === undefined ? undefined : redactProxyUrl(proxy);

  let native: Transport;
  try {
    native = await wreq.createTransport({
      browser: profile.id,
      os: profile.os as EmulationOS,
      connectTimeout: opts.connectTimeoutMs ?? 15_000,
      poolIdleTimeout: opts.poolIdleTimeoutMs ?? 60_000,
      poolMaxIdlePerHost: opts.poolMaxIdlePerHost ?? 4,
      poolMaxSize: opts.poolMaxSize ?? 16,
      ...(proxy === undefined ? {} : { proxy }),
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message.toLowerCase() : '';
    if (msg.includes('profile') || msg.includes('browser') || msg.includes('os')) throw new ZaloWebError('bad_input');
    throw classifyTransportError(e);
  }

  const sockets = new Set<WreqWebSocket>();
  const wsTls = wsTlsOptionsFor(profile);
  let closed = false;

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    for (const ws of [...sockets]) {
      try { ws.close(1000); } catch { /* đã đóng */ }
    }
    sockets.clear();
    await native.close();
  };

  return {
    profile,
    ...(proxyRedacted === undefined ? {} : { proxyRedacted }),
    async fetch(url: string, init: RequestInit): Promise<Response> {
      if (closed) throw new ZaloWebError('closed');
      let tuples = toHeaderTuples(init.headers);
      let body: Buffer | string | undefined;

      if (init.body instanceof FormData) {
        const encoded = await encodeFormData(profile, init.body);
        body = encoded.body;
        tuples = insertContentType(tuples, profile.family, encoded.contentType);
      } else if (init.body instanceof URLSearchParams) {
        body = init.body.toString();
        tuples = insertContentType(tuples, profile.family, 'application/x-www-form-urlencoded;charset=UTF-8');
      } else if (typeof init.body === 'string') {
        body = init.body;
      } else if (init.body instanceof Uint8Array) {
        body = Buffer.from(init.body);
      } else if (init.body instanceof ArrayBuffer) {
        body = Buffer.from(init.body);
      } else if (init.body !== undefined && init.body !== null) {
        throw new ZaloWebError('bad_input');
      }

      try {
        const res = await wreq.fetch(url, {
          transport: native,
          disableDefaultHeaders: true,
          method: init.method ?? 'GET',
          redirect: init.redirect ?? 'manual',
          headers: tuples,
          ...(body === undefined ? {} : { body }),
          ...(init.signal === undefined || init.signal === null ? {} : { signal: init.signal }),
        });
        return res as unknown as Response;
      } catch (e) {
        if (init.signal?.aborted === true) throw e;
        throw classifyTransportError(e);
      }
    },
    openSocket(url: string, headers: Record<string, string>): WebSocket {
      if (closed) throw new ZaloWebError('closed');
      const ws = new wreq.WebSocket(url, [], {
        // Dùng standalone emulation (không truyền browser/os) để giữ TLS BoringSSL chuẩn trình duyệt
        // mà KHÔNG bị wreq-js nhồi 10 header điều hướng HTML (Sec-Fetch-Mode: navigate, Accept: text/html...) vào WS upgrade.
        emulation: {
          tlsOptions: wsTls,
          headers,
        },
        binaryType: 'arraybuffer',
        ...(proxy === undefined ? {} : { proxy }),
      });
      sockets.add(ws);
      ws.addEventListener('close', () => { sockets.delete(ws); });
      return new OrderedSocket(ws) as unknown as WebSocket;
    },
    close,
    [Symbol.asyncDispose]: close,
  };
}
