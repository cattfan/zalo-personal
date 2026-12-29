// Biến mọi lỗi thành { code, message } an toàn để trả cho client MCP: không stack, không thông báo thô
// (thông báo của tầng mạng có thể chứa URL proxy, đường dẫn máy hay mã thiết bị).
import { isAuthError, isProxyError, isRateLimitedError, isRetryableError, isUnsupportedError, ZaloWebError } from '@nextstudio/zalo-personal';
import type { SafeError } from './types.ts';

/** Lỗi của chính máy chủ MCP (đầu vào sai, chế độ chỉ đọc, chưa cấu hình…). message do ta viết nên luôn an toàn. */
export class ToolError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'ToolError';
    this.code = code;
  }
}

function hintFor(e: ZaloWebError): string {
  if (isAuthError(e)) return 'The saved Zalo session is no longer valid: log in again with a QR code to refresh the snapshot.';
  if (isRateLimitedError(e)) return 'Too many requests: wait a while before trying again.';
  if (e.code === 'proxy_auth') return 'The proxy rejected its credentials: check ZALO_PROXY.';
  if (isProxyError(e)) return 'The proxy is invalid or unreachable: check ZALO_PROXY.';
  if (isUnsupportedError(e)) return 'This machine or JavaScript runtime lacks a component the Zalo client needs.';
  if (e.code === 'timeout') return 'Zalo did not answer in time.';
  if (isRetryableError(e)) return 'Temporary network problem while reaching Zalo: try again later.';
  switch (e.code) {
    case 'bad_input': return 'Zalo or the client library rejected the input.';
    case 'zalo_error': return 'Zalo refused the request.';
    case 'closed': return 'The Zalo connection is closed.';
    case 'bad_response': return 'Zalo sent an unexpected response.';
    case 'blocked_host': return 'A redirect pointed outside Zalo and was blocked.';
    case 'bad_key': return 'ZALO_SNAPSHOT_KEY must be 32 random bytes encoded as base64 (44 characters) or hex (64 characters).';
    case 'snapshot_unreadable': return 'The saved snapshot could not be decrypted: wrong ZALO_SNAPSHOT_KEY, or the file was changed.';
    default: return 'The Zalo request failed.';
  }
}

/** Chỉ thêm những trường của ZaloWebError vốn an toàn: mã Zalo, mã HTTP, loại lỗi mạng, scheme+host bị chặn. */
function withDetails(hint: string, e: ZaloWebError): string {
  const details = [
    e.zaloCode === undefined ? undefined : `Zalo code ${e.zaloCode}`,
    e.httpStatus === undefined ? undefined : `HTTP ${e.httpStatus}`,
    e.transportCause === undefined ? undefined : `cause ${e.transportCause}`,
    e.blockedOrigin === undefined ? undefined : `blocked ${e.blockedOrigin}`,
  ].filter((d) => d !== undefined);
  return details.length === 0 ? hint : `${hint.replace(/\.$/, '')} (${details.join(', ')}).`;
}

const errnoOf = (e: unknown): string | undefined => {
  const code = typeof e === 'object' && e !== null ? (e as { code?: unknown }).code : undefined;
  return typeof code === 'string' && /^E[A-Z0-9]{2,20}$/.test(code) ? code : undefined;
};

/** Mã và câu an toàn cho mọi lỗi. Lỗi lạ không bao giờ để lộ thông báo gốc. */
export function describeError(e: unknown): SafeError {
  if (e instanceof ToolError) return { code: e.code, message: e.message };
  if (e instanceof ZaloWebError) return { code: e.code, message: withDetails(hintFor(e), e) };
  const errno = errnoOf(e);
  if (errno !== undefined) return { code: 'fs_error', message: `File system error (${errno}).` };
  return { code: 'internal_error', message: 'Unexpected internal error. Details are withheld so that no secret can leak.' };
}

/** Lỗi mạng ở lệnh ghi: không biết Zalo đã nhận hay chưa. */
export function mayHaveReachedZalo(e: unknown): boolean {
  return e instanceof ZaloWebError && (e.code === 'network' || e.code === 'timeout' || e.code === 'aborted');
}

/** Chuỗi in được, ngắn, để ghi log tên client hay tên công cụ lạ mà không đưa ký tự điều khiển vào log. */
export function printable(value: unknown, max = 64): string {
  const text = typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
  const clean = text.replace(/[^\x20-\x7E]/g, '?');
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}
