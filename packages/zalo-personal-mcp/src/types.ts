import type { ReconnectState, RuntimeInfo } from '@nextstudio/zalo-personal';

/**
 * starting: đang đọc snapshot. loaded: đã dựng tài khoản, phiên chưa mở. ready: phiên Zalo đã mở.
 * not_configured: thiếu hoặc sai biến môi trường. no_session: chưa có snapshot cho tài khoản này. error: snapshot hỏng, proxy sai…
 */
export type AccountState = 'starting' | 'loaded' | 'ready' | 'not_configured' | 'no_session' | 'error' | 'closed';
export type ListenerState = ReconnectState | 'unstarted' | 'disabled';

/** Lỗi đã làm sạch: mã ổn định và câu tiếng Anh cho người dùng, không bao giờ có cookie, khoá, URL hay nội dung tin. */
export interface SafeError {
  code: string;
  message: string;
}

/** Trạng thái trả qua zalo_status và zalo://status. Không có cookie, khoá, token hay deviceId. */
export interface StatusView {
  server: { name: string; version: string; protocolVersion: string | null; readOnly: boolean; tools: string[] };
  runtime: RuntimeInfo;
  account: { id: string; state: AccountState; sessionReady: boolean; uid: string | null; proxy: string | null; error?: SafeError };
  listener: { enabled: boolean; state: ListenerState; reconnectAttempts: number };
  buffer: { capacity: number; size: number; received: number; dropped: number };
}
