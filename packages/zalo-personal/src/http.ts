import type { CookieJar } from './cookies.ts';
import { classifyTransportError, ZaloWebError } from './errors.ts';
import { parseJson } from './json.ts';
import { buildRequestHeaders, buildSocketHeaders, type BrowserProfile, type RequestKind } from './profile.ts';

/** Đường ra mạng. Máy giả lập đưa bản khác vào đây; bản thật là createBrowserTransport (wreq-js) hoặc nodeTransport. */
export interface ZaloTransport {
  fetch(url: string, init: RequestInit): Promise<Response>;
  openSocket(url: string, headers: Record<string, string>): WebSocket;
  close?(): Promise<void> | void;
}

type SocketWithHeaders = new (url: string, options: { headers: Record<string, string> }) => WebSocket;
/** Đường ra mạng bằng fetch và WebSocket có sẵn của runtime (TLS của Node, không giả lập trình duyệt). Node 20 chưa có WebSocket toàn cục: openSocket báo unsupported_runtime, hãy dùng createBrowserTransport. */
export const nodeTransport: ZaloTransport = {
  fetch: (url, init) => fetch(url, init),
  openSocket: (url, headers) => {
    const Socket: unknown = (globalThis as { WebSocket?: unknown }).WebSocket;
    if (typeof Socket !== 'function') throw new ZaloWebError('unsupported_runtime');
    // WebSocket của Node nhận thêm headers ngoài chuẩn trình duyệt; kiểu của lib chưa khai.
    return new (Socket as SocketWithHeaders)(url, { headers });
  },
};

export const ZALO_HOSTS: readonly string[] = ['zalo.me', 'zaloapp.com', 'zadn.vn', 'zdn.vn', 'dlfl.vn', 'dlfl.me', 'dlmd.me', 'z-cdn.me'];
const MAX_BODY = 12 * 1024 * 1024;
const MAX_REDIRECTS = 8;

/** Chỉ đi tới máy chủ của Zalo, kể cả khi phản hồi bảo đi nơi khác. */
export function zaloUrl(raw: string, base?: string): URL {
  let url: URL;
  try { url = new URL(raw, base); } catch { throw new ZaloWebError('bad_response'); }
  const secure = url.protocol === 'https:' || url.protocol === 'wss:';
  if (!secure || url.port !== '' || url.username !== '' || !ZALO_HOSTS.some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`))) {
    throw new ZaloWebError('blocked_host', { blockedOrigin: `${url.protocol}//${url.host}` });
  }
  return url;
}

export interface CallOptions {
  method?: 'GET' | 'POST';
  body?: URLSearchParams | FormData;
  headers?: Record<string, string>;
  /** Loại request để sinh Sec-Fetch-* đúng như trình duyệt thật. Mặc định suy ra từ body/accept. */
  kind?: RequestKind;
  timeoutMs?: number;
  signal?: AbortSignal;
}
export interface TextResponse { status: number; text: string; host: string }

function inferKind(opts: CallOptions): RequestKind {
  if (opts.kind !== undefined) return opts.kind;
  if (opts.body instanceof FormData) return 'upload';
  const accept = opts.headers?.accept ?? opts.headers?.Accept;
  if (accept !== undefined && accept.includes('text/html')) return 'document';
  if (accept === '*/*') return 'asset';
  return 'api';
}

export class ZaloHttp {
  readonly jar: CookieJar;
  readonly userAgent: string;
  readonly profile?: BrowserProfile;
  #transport: ZaloTransport;

  constructor(jar: CookieJar, identity: string | BrowserProfile, transport: ZaloTransport = nodeTransport) {
    this.jar = jar;
    if (typeof identity === 'string') {
      this.userAgent = identity;
    } else {
      this.profile = identity;
      this.userAgent = identity.userAgent;
    }
    this.#transport = transport;
  }

  get transport(): ZaloTransport { return this.#transport; }

  /** Thay đường ra mạng (vd: hot-swap sang proxy mới khi proxy cũ chết) mà giữ nguyên CookieJar và BrowserProfile. */
  async replaceTransport(next: ZaloTransport): Promise<void> {
    const prev = this.#transport;
    this.#transport = next;
    await prev.close?.();
  }

  /** Bộ header cho WebSocket upgrade nhất quán với hồ sơ trình duyệt của phiên này. */
  socketHeaders(cookie: string): Record<string, string> {
    if (this.profile !== undefined) return buildSocketHeaders(this.profile, cookie);
    return {
      origin: 'https://chat.zalo.me',
      'user-agent': this.userAgent,
      'accept-language': 'vi-VN,vi;q=0.9',
      ...(cookie === '' ? {} : { cookie }),
    };
  }

  /** Đóng đường ra mạng (giải phóng pool kết nối và bộ đệm TLS của tài khoản này). */
  async close(): Promise<void> {
    await this.#transport.close?.();
  }

  async text(raw: string, opts: CallOptions = {}): Promise<TextResponse> {
    const { bytes, ...r } = await this.#call(raw, opts, MAX_BODY);
    return { ...r, text: bytes.toString('utf8') };
  }

  /** Tải một tệp; quá maxBytes thì bỏ giữa chừng. */
  async bytes(raw: string, maxBytes: number, opts: CallOptions = {}): Promise<Buffer> {
    const r = await this.#call(raw, opts, maxBytes);
    if (r.status < 200 || r.status >= 300) throw new ZaloWebError('http_status', { httpStatus: r.status });
    return r.bytes;
  }

  #headersFor(
    url: URL,
    kind: RequestKind,
    referer: string | undefined,
    origin: string | undefined,
    contentType: string | undefined,
    cookie: string,
    extra?: Record<string, string>,
  ): Record<string, string> {
    if (this.profile !== undefined) {
      return buildRequestHeaders(this.profile, url, {
        kind,
        ...(referer === undefined ? {} : { referer }),
        ...(origin === undefined ? {} : { origin }),
        ...(contentType === undefined ? {} : { contentType }),
        cookie,
        ...(extra === undefined ? {} : { extra }),
      });
    }
    return {
      accept: 'application/json, text/plain, */*',
      'accept-language': 'vi-VN,vi;q=0.9,en;q=0.5',
      ...(origin === undefined ? {} : { origin }),
      ...(referer === undefined ? {} : { referer }),
      'user-agent': this.userAgent,
      ...extra,
      ...(cookie === '' ? {} : { cookie }),
    };
  }

  async #call(raw: string, opts: CallOptions, maxBytes: number): Promise<{ status: number; bytes: Buffer; host: string }> {
    const timeout = AbortSignal.timeout(opts.timeoutMs ?? 15_000);
    const signal = opts.signal === undefined ? timeout : AbortSignal.any([timeout, opts.signal]);
    let url = zaloUrl(raw);
    let method = opts.method ?? 'GET';
    let body = opts.body;
    let kind = inferKind(opts);

    // Tách origin/referer/content-type khỏi opts.headers để xử lý chuyển hướng đúng theo chuẩn Fetch.
    let referer: string | undefined = kind === 'document' ? undefined : 'https://chat.zalo.me/';
    let origin: string | undefined = kind === 'api' || kind === 'upload' || kind === 'asset' ? 'https://chat.zalo.me' : undefined;
    let extra: Record<string, string> | undefined;
    if (opts.headers !== undefined) {
      extra = {};
      for (const [k, v] of Object.entries(opts.headers)) {
        const low = k.toLowerCase();
        if (low === 'referer') referer = v;
        else if (low === 'origin') origin = v;
        else extra[low] = v;
      }
      if (Object.keys(extra).length === 0) extra = undefined;
    }

    try {
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const cookie = this.jar.header(url);
        const contentType = body instanceof URLSearchParams ? 'application/x-www-form-urlencoded;charset=UTF-8' : undefined;
        const res = await this.#transport.fetch(url.href, {
          method,
          redirect: 'manual',
          signal,
          headers: this.#headersFor(url, kind, referer, origin, contentType, cookie, extra),
          ...(body === undefined ? {} : { body }),
        });
        for (const line of res.headers.getSetCookie()) this.jar.accept(url.hostname, line);
        const location = res.headers.get('location');
        if (res.status >= 300 && res.status < 400 && location !== null) {
          await res.body?.cancel();
          const prevOrigin = url.origin;
          url = zaloUrl(location, url.href);
          // Theo RFC 9110 / Fetch: 307 và 308 phải giữ nguyên method và body; chỉ 301/302/303 mới hạ xuống GET.
          if (res.status !== 307 && res.status !== 308) {
            method = 'GET';
            body = undefined;
            if (kind === 'upload') kind = 'api';
          }
          // Chuyển hướng khác origin trong CORS: đặt Origin: null theo Fetch spec; giữ nguyên referrer ban đầu nếu đã có.
          if (origin !== undefined && url.origin !== prevOrigin) origin = 'null';
          if (referer === undefined && kind === 'document') referer = `${prevOrigin}/`;
          continue;
        }
        return { status: res.status, bytes: await readLimited(res, maxBytes), host: url.hostname };
      }
    } catch (e) {
      if (e instanceof ZaloWebError) throw e;
      if (opts.signal?.aborted === true) throw new ZaloWebError('aborted');
      if (timeout.aborted) throw new ZaloWebError('timeout');
      throw classifyTransportError(e);
    }
    throw new ZaloWebError('bad_response');
  }

  async json(raw: string, opts: CallOptions = {}): Promise<unknown> {
    const r = await this.text(raw, opts);
    if (r.status < 200 || r.status >= 300) throw new ZaloWebError('http_status', { httpStatus: r.status });
    try { return parseJson(r.text); } catch { throw new ZaloWebError('bad_response', { httpStatus: r.status }); }
  }
}

async function readLimited(res: Response, maxBytes: number): Promise<Buffer> {
  if (res.body === null) return Buffer.alloc(0);
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new ZaloWebError('response_too_large');
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}
