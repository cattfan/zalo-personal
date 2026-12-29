// Lỗi của CLI và cách đổi mọi lỗi thành một dòng dễ hiểu cùng mã thoát ổn định cho script.
import { isAuthError, isRateLimitedError, ZaloWebError } from '@nextstudio/zalo-personal';
import { BIN } from './version.ts';

/** Mã thoát: script dựa vào đây để biết nên làm gì tiếp (đăng nhập lại, sửa lệnh, thử lại). */
export const EXIT = {
  ok: 0,
  /** Gọi Zalo hỏng, mạng, proxy… */
  failure: 1,
  /** Sai lệnh hoặc thiếu tham số. */
  usage: 2,
  /** Thiếu hoặc sai ZALO_SNAPSHOT_KEY, chưa có phiên lưu, tệp phiên không mở được. */
  config: 3,
  /** Phiên đã hết hạn hoặc bị đăng xuất: chạy login lại. */
  auth: 4,
  /** Bị dừng bằng Ctrl+C hoặc tín hiệu. */
  interrupted: 130,
} as const;

/** Lỗi đã có câu chữ cho người dùng. message và hint không bao giờ chứa khoá, cookie, deviceId hay mật khẩu proxy. */
export class CliError extends Error {
  readonly code: string;
  readonly exitCode: number;
  readonly hint: string | undefined;
  /** Lệnh để in dòng Usage kèm theo (lỗi cú pháp). */
  readonly usageOf: string | undefined;

  constructor(code: string, message: string, exitCode: number, opts: { hint?: string; usageOf?: string } = {}) {
    super(message);
    this.name = 'CliError';
    this.code = code;
    this.exitCode = exitCode;
    this.hint = opts.hint;
    this.usageOf = opts.usageOf;
  }
}

export const usageError = (command: string | undefined, message: string): CliError =>
  new CliError('usage', message, EXIT.usage, {
    hint: `Run "${BIN}${command === undefined ? '' : ` ${command}`} --help" for usage.`,
    ...(command === undefined ? {} : { usageOf: command }),
  });

export interface ErrorReport { code: string; message: string; hint?: string; exitCode: number }

const DOCTOR = `Run "${BIN} doctor" to see what this machine is missing.`;

/** Một lỗi bất kỳ thành câu cho người dùng. Lỗi lạ chỉ lấy message; bên in vẫn che bí mật lần nữa. */
export function describeError(e: unknown, account: string | undefined): ErrorReport {
  if (e instanceof CliError) return { code: e.code, message: e.message, exitCode: e.exitCode, ...(e.hint === undefined ? {} : { hint: e.hint }) };
  const relogin = `Log in again: ${BIN} login${account === undefined || account === 'default' ? '' : ` --account ${account}`}`;
  if (e instanceof ZaloWebError) {
    const r = (message: string, exitCode: number = EXIT.failure, hint?: string): ErrorReport => ({ code: e.code, message, exitCode, ...(hint === undefined ? {} : { hint }) });
    if (isAuthError(e)) return r('The Zalo session has expired or was signed out.', EXIT.auth, relogin);
    if (e.code.startsWith('sync_') || e.code.startsWith('phone_')) {
      return r(`Syncing from the phone failed (${e.code}).`, EXIT.failure, 'Keep the Zalo app open and online on the phone, approve the request there, then try again.');
    }
    switch (e.code) {
      case 'aborted': return r('Cancelled.', EXIT.interrupted);
      case 'qr_expired': return r('The QR code expired before the login was confirmed.', EXIT.failure, 'Run login again and scan the new code within 100 seconds.');
      case 'qr_declined': return r('The login was declined on the phone.');
      case 'bad_key': return r('ZALO_SNAPSHOT_KEY is not a valid key.', EXIT.config, `Use 32 random bytes as base64 or hex, for example from "${BIN} keygen".`);
      case 'snapshot_unreadable': return r('The saved session could not be decrypted: wrong ZALO_SNAPSHOT_KEY, or the file was changed.', EXIT.config, 'Use the key that was set at login, or log in again to replace the file.');
      case 'unsupported_platform': return r('The BoringSSL transport (wreq-js) is not available on this machine.', EXIT.failure, DOCTOR);
      case 'unsupported_runtime': return r('This JavaScript runtime lacks a feature this command needs.', EXIT.failure, DOCTOR);
      case 'bad_proxy': return r('The proxy address is not valid.', EXIT.usage, 'Use http://, https://, socks5:// or socks5h:// with a host, for example socks5://10.0.0.1:1080.');
      case 'proxy_auth': return r('The proxy rejected its username or password (HTTP 407).');
      case 'proxy_failed': return r('Could not connect through the proxy.', EXIT.failure, 'Check that the proxy is up, or log in again with another --proxy.');
      case 'network': return r(`Network error${e.transportCause === undefined || e.transportCause === 'unknown' ? '' : ` (${e.transportCause})`}.`, EXIT.failure, 'Check the connection and try again.');
      case 'timeout': return r('Zalo did not answer in time.', EXIT.failure, 'Try again.');
      case 'rate_limited': return r('Zalo is rate limiting this account.', EXIT.failure, 'Wait a while before sending again.');
      case 'bad_input': return r('Zalo rejected the input.', EXIT.usage);
      case 'zalo_error': return isRateLimitedError(e)
        ? r('Zalo is rate limiting this account.', EXIT.failure, 'Wait a while before sending again.')
        : r(`Zalo returned an error${e.zaloCode === undefined ? '' : ` (code ${e.zaloCode})`}.`);
      default: return r(`Zalo request failed: ${e.message}.`);
    }
  }
  const message = e instanceof Error && e.message !== '' ? e.message : String(e);
  return { code: 'internal', message, exitCode: EXIT.failure };
}

