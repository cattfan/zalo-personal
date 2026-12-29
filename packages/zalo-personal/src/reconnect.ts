// Tự động nối lại đường nghe khi rớt mạng: lùi dần theo hàm mũ có lệch ngẫu nhiên (jitter) để nhiều tài khoản trên cùng 1 máy
// không dồn nối lại cùng một thời điểm, chống flap, dừng ngay khi hết phiên/proxy 407, và cô lập lỗi callback.
import { isAuthError, isUnsupportedError, ZaloWebError } from './errors.ts';
import { ZaloListener, type CloseKind, type ListenerEvents, type ListenerOptions } from './listener.ts';
import type { ZaloSession } from './session.ts';

export type ReconnectState = 'idle' | 'connecting' | 'ready' | 'reconnecting' | 'expired' | 'closed';

export interface ReconnectAttemptInfo {
  readonly attempt: number;
  readonly delayMs: number;
  readonly endpoint: number;
  readonly kind: CloseKind;
  readonly code: number;
}

export interface ReconnectOptions {
  /** Độ trễ lần nối lại đầu tiên (ms). Mặc định: 1_000. */
  baseDelayMs?: number;
  /** Độ trễ tối đa (ms). Mặc định: 60_000. */
  maxDelayMs?: number;
  /** Hệ số nhân backoff giữa các lần. Mặc định: 2. */
  factor?: number;
  /** Biên độ lệch ngẫu nhiên (0..1). Mặc định: 0.35. */
  jitter?: number;
  /** Số lần thử nối lại tối đa. Bỏ trống = thử mãi tới khi gọi stop() hoặc gặp lỗi xác thực vĩnh viễn. */
  maxAttempts?: number;
  /** Kết nối phải ổn định ít nhất chừng này ms mới reset số lần thử về 0 (chống flap liên tục). Mặc định: 60_000. */
  stableAfterMs?: number;
  /** Có tự nối lại khi bị Zalo Web nơi khác chiếm đường nghe ('duplicate') không. Mặc định: false. */
  reconnectOnDuplicate?: boolean;
  /** Hàm làm mới phiên (thường gọi openSession) khi bị đá hoặc rớt nhiều lần liên tiếp. */
  refreshSession?: () => Promise<ZaloSession>;
  /** Sau mỗi N lần rớt liên tiếp thì gọi refreshSession một lần. Mặc định: 3. */
  refreshAfterAttempts?: number;
  /** Tùy chọn truyền xuống từng ZaloListener (readyTimeoutMs, maxPingMs, staleTimeoutMs, closeGraceMs). */
  listenerOptions?: ListenerOptions;
  /** Nguồn ngẫu nhiên [0, 1), dùng cho kiểm thử tất định. */
  random?: () => number;
  onReconnecting?(info: ReconnectAttemptInfo): void;
  onReconnected?(info: { attempt: number; endpoint: number }): void;
  onRefreshError?(error: unknown): void;
  /** Gọi khi phiên hết hạn vĩnh viễn (not_logged_in / 102 / HTTP 401-403 / proxy_auth) và đường nghe dừng nối lại. */
  onSessionExpired?(error: unknown): void;
}

/** Tính độ trễ backoff có lệch ngẫu nhiên trong khoảng [delay * (1 - jitter), delay * (1 + jitter)]. */
export function computeBackoffDelay(attempt: number, opts: Pick<ReconnectOptions, 'baseDelayMs' | 'maxDelayMs' | 'factor' | 'jitter' | 'random'> = {}): number {
  const base = Math.max(0, opts.baseDelayMs ?? 1_000);
  const max = Math.max(base, opts.maxDelayMs ?? 60_000);
  const factor = Math.max(1, opts.factor ?? 2);
  const jitter = Math.min(1, Math.max(0, opts.jitter ?? 0.35));
  const raw = Math.min(max, base * factor ** Math.max(0, attempt - 1));
  if (jitter === 0) return Math.round(raw);
  const rng = (opts.random ?? Math.random)();
  const offset = (rng * 2 - 1) * jitter;
  return Math.max(0, Math.round(raw * (1 + offset)));
}

function isPermanentError(e: unknown): boolean {
  if (isAuthError(e)) return true;
  return e instanceof ZaloWebError && (e.code === 'proxy_auth' || e.code === 'bad_proxy');
}

/** Đường nghe có tự nối lại. Giữ đúng một kết nối WebSocket hoạt động cho một tài khoản tại mọi thời điểm. */
export class ReconnectingListener {
  #session: ZaloSession;
  readonly #events: ListenerEvents;
  readonly #opts: ReconnectOptions;
  #listener: ZaloListener | undefined;
  #state: ReconnectState = 'idle';
  #timer: NodeJS.Timeout | undefined;
  #stableTimer: NodeJS.Timeout | undefined;
  #stopped = true;
  #endpoint = 0;
  #attempts = 0;
  #everReady = false;
  #needsRefresh = false;
  #generation = 0;

  constructor(session: ZaloSession, events: ListenerEvents, opts: ReconnectOptions = {}) {
    this.#session = session;
    this.#events = events;
    this.#opts = opts;
  }

  get state(): ReconnectState { return this.#state; }
  get session(): ZaloSession { return this.#session; }
  get listener(): ZaloListener | undefined { return this.#listener; }
  get attempts(): number { return this.#attempts; }

  /** Cập nhật session mới (vd: sau khi refresh ngoài hoặc hot-swap proxy). */
  setSession(session: ZaloSession): void {
    this.#session = session;
  }

  start(): void {
    if (!this.#stopped && this.#state !== 'idle' && this.#state !== 'closed' && this.#state !== 'expired') return;
    this.#stopped = false;
    this.#attempts = 0;
    this.#needsRefresh = false;
    this.#open(++this.#generation);
  }

  stop(): void {
    this.#stopped = true;
    this.#generation++;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    clearTimeout(this.#stableTimer);
    this.#stableTimer = undefined;
    const current = this.#listener;
    this.#listener = undefined;
    // Chuyển state ngay lập tức (không phụ thuộc peer trả Close frame trên socket blackhole) để stop()+start() luôn nhất quán.
    this.#state = 'closed';
    if (current !== undefined) {
      try { current.stop(); } catch { /* đã đóng */ }
    }
  }

  #safeCall(fn: () => void): void {
    try {
      fn();
    } catch (e) {
      try { this.#events.onCallbackError?.(e); } catch { /* bỏ qua lỗi thứ cấp */ }
    }
  }

  #open(gen: number): void {
    if (this.#stopped || gen !== this.#generation) return;
    this.#state = 'connecting';
    const currentEndpoint = this.#endpoint;
    const listener = new ZaloListener(this.#session, {
      ...this.#events,
      onCallbackError: (e) => { this.#events.onCallbackError?.(e); },
      onReady: () => {
        if (this.#stopped || gen !== this.#generation) return;
        const prevAttempts = this.#attempts;
        this.#state = 'ready';
        const reconnected = this.#everReady && prevAttempts > 0;
        this.#everReady = true;

        clearTimeout(this.#stableTimer);
        const stableMs = this.#opts.stableAfterMs ?? 60_000;
        if (stableMs <= 0) {
          this.#attempts = 0;
        } else {
          this.#stableTimer = setTimeout(() => {
            if (!this.#stopped && gen === this.#generation && this.#state === 'ready') this.#attempts = 0;
          }, stableMs);
        }

        if (reconnected) this.#safeCall(() => this.#opts.onReconnected?.({ attempt: prevAttempts, endpoint: currentEndpoint }));
        this.#safeCall(() => this.#events.onReady?.());
      },
      onClosed: (kind, code) => {
        clearTimeout(this.#stableTimer);
        this.#stableTimer = undefined;
        if (this.#listener === listener) this.#listener = undefined;
        const stale = this.#stopped || gen !== this.#generation;
        // Lên lịch nối lại TRƯỚC khi gọi onClosed của người dùng để lỗi trong callback không giết luồng nối lại.
        if (!stale) this.#schedule(gen, kind, code);
        this.#safeCall(() => this.#events.onClosed(kind, code));
      },
    }, this.#opts.listenerOptions);
    this.#listener = listener;
    try {
      listener.start(currentEndpoint);
    } catch (e) {
      if (this.#listener === listener) this.#listener = undefined;
      this.#safeCall(() => this.#opts.onRefreshError?.(e));
      if (!this.#stopped && gen === this.#generation) {
        // Máy này không mở được đường nghe (vd: nodeTransport trên Node 20 không có WebSocket): nối lại cũng vậy, dừng hẳn.
        if (isUnsupportedError(e)) {
          this.#state = 'closed';
        } else if (isPermanentError(e)) {
          this.#state = 'expired';
          this.#safeCall(() => this.#opts.onSessionExpired?.(e));
        } else {
          this.#schedule(gen, 'lost', 1006);
        }
      }
    }
  }

  #shouldRetry(kind: CloseKind): boolean {
    if (kind === 'manual') return false;
    if (kind === 'duplicate') return this.#opts.reconnectOnDuplicate === true;
    if (kind === 'kicked') return this.#opts.refreshSession !== undefined;
    return true;
  }

  #schedule(gen: number, kind: CloseKind, code: number): void {
    if (!this.#shouldRetry(kind)) {
      this.#state = 'closed';
      return;
    }
    const maxAttempts = this.#opts.maxAttempts;
    if (maxAttempts !== undefined && this.#attempts >= maxAttempts) {
      this.#state = 'closed';
      return;
    }
    this.#attempts++;
    const urls = this.#session.socketUrls.length;
    this.#endpoint = urls > 0 ? (this.#endpoint + 1) % urls : 0;
    const delayMs = computeBackoffDelay(this.#attempts, this.#opts);
    const attempt = this.#attempts;
    const endpoint = this.#endpoint;
    this.#state = 'reconnecting';
    this.#safeCall(() => this.#opts.onReconnecting?.({ attempt, delayMs, endpoint, kind, code }));

    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      if (this.#stopped || gen !== this.#generation) return;
      void this.#reconnectNow(gen, kind, attempt).catch((err) => {
        if (this.#stopped || gen !== this.#generation) return;
        this.#safeCall(() => this.#opts.onRefreshError?.(err));
        this.#schedule(gen, kind, 1006);
      });
    }, delayMs);
  }

  async #reconnectNow(gen: number, kind: CloseKind, attempt: number): Promise<void> {
    const refreshEvery = Math.max(1, this.#opts.refreshAfterAttempts ?? 3);
    const needRefresh = this.#opts.refreshSession !== undefined && (this.#needsRefresh || kind === 'kicked' || attempt % refreshEvery === 0);
    if (needRefresh && this.#opts.refreshSession !== undefined) {
      this.#needsRefresh = true;
      try {
        this.#session = await this.#opts.refreshSession();
        this.#needsRefresh = false;
      } catch (e) {
        if (this.#stopped || gen !== this.#generation) return;
        this.#safeCall(() => this.#opts.onRefreshError?.(e));
        if (isPermanentError(e)) {
          this.#state = 'expired';
          this.#safeCall(() => this.#opts.onSessionExpired?.(e));
          return;
        }
        this.#schedule(gen, kind, 1006);
        return;
      }
      if (this.#stopped || gen !== this.#generation) return;
    }
    this.#open(gen);
  }
}
