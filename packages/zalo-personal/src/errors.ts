export type TransportCause = 'proxy_connect' | 'proxy_auth' | 'dns' | 'tls' | 'refused' | 'reset' | 'unknown';

/** Lỗi khi nói chuyện với Zalo Web. Không bao giờ mang URL, cookie, mật khẩu proxy hay thân phản hồi: URL của Zalo có mã thiết bị. */
export class ZaloWebError extends Error {
  /** Mã lỗi: network, timeout, http_status, bad_response, zalo_error, qr_expired, qr_declined, not_logged_in, closed, blocked_host, bad_input, bad_proxy, proxy_failed, proxy_auth, rate_limited, unsupported_platform, unsupported_runtime, bad_key, snapshot_unreadable… */
  readonly code: string;
  /** Mã lỗi Zalo trả về, nếu có. */
  readonly zaloCode?: number;
  readonly httpStatus?: number;
  readonly transportCause?: TransportCause;
  /** Chỉ scheme + host (không bao giờ chứa đường dẫn, query, cookie hay tài khoản/mật khẩu) khi bị blocked_host. */
  readonly blockedOrigin?: string;

  constructor(code: string, opts: { zaloCode?: number; httpStatus?: number; transportCause?: TransportCause; blockedOrigin?: string } = {}) {
    super(
      code
      + (opts.zaloCode === undefined ? '' : ` (${opts.zaloCode})`)
      + (opts.httpStatus === undefined ? '' : ` (HTTP ${opts.httpStatus})`)
      + (opts.transportCause === undefined ? '' : ` [${opts.transportCause}]`)
      + (opts.blockedOrigin === undefined ? '' : ` [${opts.blockedOrigin}]`),
    );
    this.name = 'ZaloWebError';
    this.code = code;
    if (opts.zaloCode !== undefined) this.zaloCode = opts.zaloCode;
    if (opts.httpStatus !== undefined) this.httpStatus = opts.httpStatus;
    if (opts.transportCause !== undefined) this.transportCause = opts.transportCause;
    if (opts.blockedOrigin !== undefined) this.blockedOrigin = opts.blockedOrigin;
  }
}

/** Phân loại lỗi ở tầng vận chuyển (wreq-js / Node) mà KHÔNG giữ lại chuỗi thông báo thô (tránh lộ proxy/URL/mật khẩu). */
export function classifyTransportError(err: unknown): ZaloWebError {
  if (err instanceof ZaloWebError) return err;
  const msg = err instanceof Error ? err.message.toLowerCase() : '';
  if (msg.includes('407') || msg.includes('proxy auth') || msg.includes('proxy authentication')) {
    return new ZaloWebError('proxy_auth', { transportCause: 'proxy_auth' });
  }
  if (msg.includes('proxyconnect') || msg.includes('proxy connect') || msg.includes('socks') || msg.includes('proxy')) {
    return new ZaloWebError('proxy_failed', { transportCause: 'proxy_connect' });
  }
  if (msg.includes('timed out') || msg.includes('timeout')) {
    return new ZaloWebError('timeout');
  }
  if (msg.includes('dns') || msg.includes('enotfound') || msg.includes('failed to lookup')) {
    return new ZaloWebError('network', { transportCause: 'dns' });
  }
  if (msg.includes('tls') || msg.includes('ssl') || msg.includes('certificate') || msg.includes('handshake')) {
    return new ZaloWebError('network', { transportCause: 'tls' });
  }
  if (msg.includes('refused') || msg.includes('10061') || msg.includes('econnrefused')) {
    return new ZaloWebError('network', { transportCause: 'refused' });
  }
  if (msg.includes('reset') || msg.includes('econnreset') || msg.includes('broken pipe')) {
    return new ZaloWebError('network', { transportCause: 'reset' });
  }
  return new ZaloWebError('network', { transportCause: 'unknown' });
}

/** Zalo báo gọi quá dày (mã 221), HTTP 429 hoặc Pace nội bộ báo hết lượt (rate_limited). */
export function isRateLimitedError(e: unknown): boolean {
  return e instanceof ZaloWebError && (e.code === 'rate_limited' || e.zaloCode === 221 || e.httpStatus === 429);
}

/** Phiên hết hạn, chưa đăng nhập hoặc bị chặn xác thực vĩnh viễn (not_logged_in, mã Zalo 102, HTTP 401/403). */
export function isAuthError(e: unknown): boolean {
  return e instanceof ZaloWebError && (e.code === 'not_logged_in' || e.zaloCode === 102 || e.httpStatus === 401 || e.httpStatus === 403);
}

/** Lỗi do proxy (sai cấu hình, proxy chết hoặc sai mật khẩu proxy 407). */
export function isProxyError(e: unknown): boolean {
  return e instanceof ZaloWebError && (e.code === 'bad_proxy' || e.code === 'proxy_failed' || e.code === 'proxy_auth');
}

/**
 * Máy hoặc runtime này thiếu thứ thư viện cần, thử lại cũng vậy:
 * - unsupported_platform: không nạp được lõi BoringSSL (wreq-js) vì hệ điều hành/CPU không có bản dựng sẵn hoặc cài thiếu gói nhị phân.
 * - unsupported_runtime: runtime thiếu WebSocket toàn cục (nodeTransport trên Node 20) hoặc zstd của node:zlib (Node trước 22.15).
 * checkPlatformSupport() cho biết trước máy này thiếu gì.
 */
export function isUnsupportedError(e: unknown): boolean {
  return e instanceof ZaloWebError && (e.code === 'unsupported_platform' || e.code === 'unsupported_runtime');
}

/** Lỗi mạng/tạm thời có thể thử lại (mất mạng, quá giờ, proxy tạm đứt, HTTP 429/502/503/504). Không thử lại proxy_auth hay auth error. */
export function isRetryableError(e: unknown): boolean {
  if (!(e instanceof ZaloWebError)) return false;
  if (e.code === 'network' || e.code === 'timeout' || e.code === 'proxy_failed') return true;
  return e.httpStatus === 429 || e.httpStatus === 502 || e.httpStatus === 503 || e.httpStatus === 504;
}
