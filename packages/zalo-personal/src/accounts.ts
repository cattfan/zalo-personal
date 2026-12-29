// Quản lý nhiều tài khoản Zalo cá nhân cô lập hoàn toàn trên một máy chủ:
// Mỗi tài khoản giữ cố định 1 BrowserProfile (Chrome/Edge/Firefox/Safari) + 1 deviceId + 1 proxy cố định + 1 transport/TLS pool riêng + 1 CookieJar riêng.
import { createHash } from 'node:crypto';
import { keepAlive } from './account.ts';
import { createBrowserTransport, redactProxyUrl, validateProxyUrl, type BrowserTransportOptions } from './browser-transport.ts';
import { CookieJar, type StoredCookie } from './cookies.ts';
import { newDeviceId } from './crypto.ts';
import { ZaloWebError } from './errors.ts';
import { ZaloHttp, type ZaloTransport } from './http.ts';
import type { ListenerEvents } from './listener.ts';
import { syncFromPhone, type PhoneSyncOptions, type PhoneSyncResult } from './phone-sync.ts';
import { createBrowserProfile, randomBrowserProfile, type BrowserFamily, type BrowserOs, type BrowserProfile, type RandomProfileOptions } from './profile.ts';
import { loginWithQr, type QrAccount, type QrLoginEvents } from './qr-login.ts';
import { ReconnectingListener, type ReconnectOptions, type ReconnectState } from './reconnect.ts';
import { detectApiVersion, logout, openSession, type ApiVersion, type ZaloSession } from './session.ts';
import { instantiateSyncCrypto, loadSyncCryptoBytes, type SyncCrypto, type SyncNote } from './sync-crypto.ts';

/** Trạng thái đầy đủ của một tài khoản để mã hoá và lưu vào DB/tệp; khôi phục giữ nguyên danh tính + proxy + cookie + viewerKey. */
export interface AccountSnapshot {
  readonly version: 1;
  readonly id: string;
  readonly profile: BrowserProfile;
  readonly deviceId: string;
  readonly proxy?: string;
  readonly cookies: StoredCookie[];
  readonly uid?: string;
  readonly viewerKey?: string;
}

export type TransportFactory = (info: { id: string; profile: BrowserProfile; proxy?: string }) => Promise<ZaloTransport> | ZaloTransport;

export interface AccountClientOptions {
  /** Mã định danh nội bộ do bên gọi đặt (vd: channelId hoặc shopId). */
  id: string;
  /** Hồ sơ trình duyệt cố định. Bỏ trống sẽ sinh hồ sơ desktop hiện đại (seeded theo id). */
  profile?: BrowserProfile;
  browser?: BrowserFamily | BrowserProfile['id'];
  os?: BrowserOs;
  profileOptions?: RandomProfileOptions;
  /** Mã thiết bị cố định. Bỏ trống sẽ tạo mới gắn với user-agent của profile. */
  deviceId?: string;
  /** Proxy riêng cố định (http://, https://, socks5://, socks5h://). */
  proxy?: string;
  /** Cookie phiên đã lưu từ lần trước. */
  cookies?: readonly StoredCookie[];
  uid?: string;
  viewerKey?: string;
  /** Gọi tự động mỗi khi cookie xoay hoặc thông tin phiên đổi để bên gọi mã hoá lưu ngay xuống DB/đĩa (chống mất phiên khi crash). */
  onSnapshotChange?(snapshot: AccountSnapshot): void | Promise<void>;
  /** Gom thay đổi cookie trong chừng này ms trước khi gọi onSnapshotChange. Mặc định: 250. 0 để gọi ngay. */
  snapshotDebounceMs?: number;
  /** Chu kỳ tự gọi keepAlive HTTP khi đường nghe đang mở (ms, tự cộng lệch ±20%). Mặc định: 240_000 (4 phút). 0 để tắt. */
  keepAliveIntervalMs?: number;
  /** Tùy chọn riêng cho wreq-js transport (timeout, pool). */
  transportOptions?: Omit<BrowserTransportOptions, 'profile' | 'browser' | 'os' | 'proxy'>;
  /** Ghi đè đường ra mạng (dùng cho test với ZaloWebSim hoặc nodeTransport). Mặc định dùng createBrowserTransport (wreq-js). */
  transportFactory?: TransportFactory;
  /** Nguồn cache ApiVersion dùng chung (thường do ZaloAccountPool truyền vào). */
  resolveApiVersion?: (http: ZaloHttp) => Promise<ApiVersion>;
  /** Nguồn cache bytes WASM dùng chung (thường do ZaloAccountPool truyền vào). */
  resolveWasmBytes?: (http: ZaloHttp, note?: SyncNote) => Promise<Uint8Array>;
}

const SYNC_TEMP_KEY_TTL = 120_000;

/** Một tài khoản Zalo cô lập hoàn toàn (TLS, HTTP/2, WebSocket, proxy, cookie jar, deviceId, auto-reconnect, keepAlive, auto-persist snapshot). */
export class ZaloAccountClient {
  readonly id: string;
  readonly profile: BrowserProfile;
  readonly deviceId: string;
  readonly jar: CookieJar;
  readonly http: ZaloHttp;
  #proxy: string | undefined;
  #proxyRedacted: string | undefined;
  readonly #transportFactory: TransportFactory | undefined;
  readonly #transportOptions: Omit<BrowserTransportOptions, 'profile' | 'browser' | 'os' | 'proxy'> | undefined;
  readonly #onSnapshotChange: ((snapshot: AccountSnapshot) => void | Promise<void>) | undefined;
  readonly #snapshotDebounceMs: number;
  readonly #keepAliveIntervalMs: number;
  readonly #resolveApiVersion: ((http: ZaloHttp) => Promise<ApiVersion>) | undefined;
  readonly #resolveWasmBytes: ((http: ZaloHttp, note?: SyncNote) => Promise<Uint8Array>) | undefined;
  #session: ZaloSession | undefined;
  #openingSession: Promise<ZaloSession> | undefined;
  #reconnector: ReconnectingListener | undefined;
  #listenEvents: ListenerEvents | undefined;
  #listenReconnectOpts: ReconnectOptions | undefined;
  #keepAliveTimer: NodeJS.Timeout | undefined;
  #snapshotTimer: NodeJS.Timeout | undefined;
  #snapshotDirty = false;
  #uid: string | undefined;
  #viewerKey: string | undefined;
  #syncTempKey: { key: string; receivedAt: number } | undefined;
  #syncCrypto: SyncCrypto | undefined;
  #closed = false;

  private constructor(
    id: string,
    profile: BrowserProfile,
    deviceId: string,
    proxy: string | undefined,
    jar: CookieJar,
    http: ZaloHttp,
    opts: AccountClientOptions,
  ) {
    this.id = id;
    this.profile = profile;
    this.deviceId = deviceId;
    this.#proxy = proxy;
    this.#proxyRedacted = proxy === undefined ? undefined : redactProxyUrl(proxy);
    this.jar = jar;
    this.http = http;
    this.#transportFactory = opts.transportFactory;
    this.#transportOptions = opts.transportOptions;
    this.#onSnapshotChange = opts.onSnapshotChange;
    this.#snapshotDebounceMs = Math.max(0, opts.snapshotDebounceMs ?? 250);
    this.#keepAliveIntervalMs = opts.keepAliveIntervalMs ?? 240_000;
    this.#resolveApiVersion = opts.resolveApiVersion;
    this.#resolveWasmBytes = opts.resolveWasmBytes;
    this.#uid = opts.uid;
    this.#viewerKey = opts.viewerKey;

    this.jar.onChange(() => { this.#scheduleSnapshot(); });
  }

  static async create(opts: AccountClientOptions): Promise<ZaloAccountClient> {
    if (opts.id.trim() === '') throw new ZaloWebError('bad_input');
    const proxy = opts.proxy === undefined ? undefined : validateProxyUrl(opts.proxy);
    const profile = opts.profile ?? (opts.browser !== undefined || opts.os !== undefined
      ? createBrowserProfile({ ...(opts.browser === undefined ? {} : { browser: opts.browser }), ...(opts.os === undefined ? {} : { os: opts.os }) })
      : randomBrowserProfile({ seed: opts.id, ...opts.profileOptions }));
    const deviceId = opts.deviceId ?? newDeviceId(profile.userAgent);
    const jar = new CookieJar(opts.cookies);
    const transport = opts.transportFactory !== undefined
      ? await opts.transportFactory({ id: opts.id, profile, ...(proxy === undefined ? {} : { proxy }) })
      : await createBrowserTransport({ profile, ...(proxy === undefined ? {} : { proxy }), ...opts.transportOptions });
    const http = new ZaloHttp(jar, profile, transport);
    return new ZaloAccountClient(opts.id, profile, deviceId, proxy, jar, http, opts);
  }

  static async fromSnapshot(snapshot: AccountSnapshot, opts: Omit<AccountClientOptions, 'id' | 'profile' | 'deviceId' | 'proxy' | 'cookies' | 'uid' | 'viewerKey'> = {}): Promise<ZaloAccountClient> {
    return ZaloAccountClient.create({
      ...opts,
      id: snapshot.id,
      profile: snapshot.profile,
      deviceId: snapshot.deviceId,
      ...(snapshot.proxy === undefined ? {} : { proxy: snapshot.proxy }),
      cookies: snapshot.cookies,
      ...(snapshot.uid === undefined ? {} : { uid: snapshot.uid }),
      ...(snapshot.viewerKey === undefined ? {} : { viewerKey: snapshot.viewerKey }),
    });
  }

  get session(): ZaloSession | undefined { return this.#session; }
  get reconnector(): ReconnectingListener | undefined { return this.#reconnector; }
  get uid(): string | undefined { return this.#session?.uid ?? this.#uid; }
  get viewerKey(): string | undefined { return this.#session?.viewerKey ?? this.#viewerKey; }
  /** Địa chỉ proxy đã che mật khẩu; dùng exportSnapshot() nếu cần lưu proxy gốc có mã hoá. */
  get proxyRedacted(): string | undefined { return this.#proxyRedacted; }
  get closed(): boolean { return this.#closed; }

  #ensureOpen(): void {
    if (this.#closed) throw new ZaloWebError('closed');
  }

  #scheduleSnapshot(): void {
    if (this.#onSnapshotChange === undefined || this.#closed) return;
    this.#snapshotDirty = true;
    if (this.#snapshotDebounceMs === 0) {
      this.#flushSnapshot();
      return;
    }
    if (this.#snapshotTimer !== undefined) return;
    this.#snapshotTimer = setTimeout(() => {
      this.#snapshotTimer = undefined;
      this.#flushSnapshot();
    }, this.#snapshotDebounceMs);
  }

  #flushSnapshot(): void {
    clearTimeout(this.#snapshotTimer);
    this.#snapshotTimer = undefined;
    if (!this.#snapshotDirty || this.#onSnapshotChange === undefined) return;
    this.#snapshotDirty = false;
    try {
      void Promise.resolve(this.#onSnapshotChange(this.exportSnapshot())).catch(() => undefined);
    } catch {
      /* không để lỗi ở nơi lưu snapshot làm gián đoạn phiên Zalo */
    }
  }

  #stopKeepAlive(): void {
    clearTimeout(this.#keepAliveTimer);
    this.#keepAliveTimer = undefined;
  }

  #armKeepAlive(): void {
    this.#stopKeepAlive();
    if (this.#keepAliveIntervalMs <= 0 || this.#closed) return;
    const jitter = 0.8 + Math.random() * 0.4;
    const delay = Math.max(5_000, Math.round(this.#keepAliveIntervalMs * jitter));
    this.#keepAliveTimer = setTimeout(() => {
      this.#keepAliveTimer = undefined;
      if (this.#closed || this.#session === undefined || this.#reconnector?.state !== 'ready') return;
      void keepAlive(this.#session)
        .catch(() => undefined)
        .finally(() => {
          if (!this.#closed && this.#reconnector?.state === 'ready') this.#armKeepAlive();
        });
    }, delay);
  }

  async loginWithQr(events: QrLoginEvents, signal?: AbortSignal): Promise<QrAccount> {
    this.#ensureOpen();
    return loginWithQr(this.http, events, signal);
  }

  /** Mở hoặc làm mới phiên (có khóa single-flight để gọi song song không ghi đè secretKey của nhau). */
  async openSession(): Promise<ZaloSession> {
    this.#ensureOpen();
    if (this.#openingSession !== undefined) return this.#openingSession;
    const run = (async (): Promise<ZaloSession> => {
      const apiVersion = this.#resolveApiVersion === undefined ? undefined : await this.#resolveApiVersion(this.http);
      this.#ensureOpen();
      const s = await openSession(this.http, this.deviceId, {
        ...(apiVersion === undefined ? {} : { apiVersion }),
        ...(this.#viewerKey === undefined ? {} : { viewerKey: this.#viewerKey }),
      });
      this.#ensureOpen();
      const metaChanged = s.uid !== this.#uid || (s.viewerKey !== undefined && s.viewerKey !== this.#viewerKey);
      this.#session = s;
      this.#uid = s.uid;
      if (s.viewerKey !== undefined) this.#viewerKey = s.viewerKey;
      if (metaChanged) this.#scheduleSnapshot();
      return s;
    })();
    this.#openingSession = run;
    try {
      return await run;
    } finally {
      if (this.#openingSession === run) this.#openingSession = undefined;
    }
  }

  /**
   * Đổi proxy nóng (hot-swap) cho tài khoản khi proxy cũ chết, giữ nguyên CookieJar, BrowserProfile và deviceId.
   * Nếu đường nghe đang chạy, tự động khởi động lại qua proxy mới.
   */
  async setProxy(proxy: string | undefined): Promise<void> {
    this.#ensureOpen();
    const validated = proxy === undefined ? undefined : validateProxyUrl(proxy);
    const nextTransport = this.#transportFactory !== undefined
      ? await this.#transportFactory({ id: this.id, profile: this.profile, ...(validated === undefined ? {} : { proxy: validated }) })
      : await createBrowserTransport({ profile: this.profile, ...(validated === undefined ? {} : { proxy: validated }), ...this.#transportOptions });
    this.#ensureOpen();
    const wasActive = this.#reconnector !== undefined && this.#reconnector.state !== 'closed' && this.#reconnector.state !== 'expired';
    this.#stopKeepAlive();
    this.#reconnector?.stop();
    this.#proxy = validated;
    this.#proxyRedacted = validated === undefined ? undefined : redactProxyUrl(validated);
    await this.http.replaceTransport(nextTransport);
    this.#scheduleSnapshot();
    if (wasActive && this.#listenEvents !== undefined) {
      await this.listen(this.#listenEvents, this.#listenReconnectOpts);
    }
  }

  /** Mở đường nghe có tự nối lại và tự động keepAlive. Nếu chưa mở phiên thì mở luôn trước khi nghe. */
  async listen(events: ListenerEvents, reconnectOpts: ReconnectOptions = {}): Promise<ReconnectingListener> {
    this.#ensureOpen();
    const session = this.#session ?? await this.openSession();
    this.#ensureOpen();
    this.#stopKeepAlive();
    this.#reconnector?.stop();
    this.#listenEvents = events;
    this.#listenReconnectOpts = reconnectOpts;
    const wrappedEvents: ListenerEvents = {
      ...events,
      onReady: () => {
        this.#armKeepAlive();
        events.onReady?.();
      },
      onSyncTempKey: (key) => {
        this.#syncTempKey = { key, receivedAt: Date.now() };
        events.onSyncTempKey?.(key);
      },
      onClosed: (kind, code) => {
        this.#stopKeepAlive();
        events.onClosed(kind, code);
      },
    };
    const rec = new ReconnectingListener(session, wrappedEvents, {
      refreshSession: () => this.openSession(),
      ...reconnectOpts,
    });
    this.#reconnector = rec;
    rec.start();
    return rec;
  }

  #takeAccountTempKey(): string | undefined {
    const kept = this.#syncTempKey;
    this.#syncTempKey = undefined;
    if (kept === undefined || Date.now() - kept.receivedAt > SYNC_TEMP_KEY_TTL) return undefined;
    return kept.key;
  }

  /** Lấy tin nhắn cũ từ điện thoại trên đường nghe đang mở. Giữ được tempKey cả khi WS vừa nối lại và tái dùng WASM cache. */
  async syncFromPhone(opts: PhoneSyncOptions & { crypto?: SyncCrypto; cryptoNote?: SyncNote }): Promise<PhoneSyncResult> {
    this.#ensureOpen();
    const session = this.#session;
    const listener = this.#reconnector?.listener;
    if (session === undefined || listener === undefined) throw new ZaloWebError('closed');
    let crypto = opts.crypto;
    if (crypto === undefined) {
      if (this.#syncCrypto === undefined || this.#syncCrypto.trapped) {
        const bytes = this.#resolveWasmBytes !== undefined
          ? await this.#resolveWasmBytes(this.http, opts.cryptoNote)
          : await loadSyncCryptoBytes(this.http, opts.cryptoNote);
        this.#syncCrypto = instantiateSyncCrypto(bytes, opts.cryptoNote);
      }
      crypto = this.#syncCrypto;
    }
    const accountKey = opts.tempKey === undefined ? this.#takeAccountTempKey() : undefined;
    return syncFromPhone(session, listener, crypto, {
      ...opts,
      ...(opts.tempKey === undefined && accountKey !== undefined ? { tempKey: accountKey } : {}),
    });
  }

  async logout(): Promise<void> {
    this.#stopKeepAlive();
    this.#reconnector?.stop();
    this.#reconnector = undefined;
    this.#session = undefined;
    if (!this.#closed) {
      try {
        await logout(this.http);
      } finally {
        this.jar.clear();
        this.#flushSnapshot();
      }
    }
  }

  exportSnapshot(): AccountSnapshot {
    return {
      version: 1,
      id: this.id,
      profile: this.profile,
      deviceId: this.deviceId,
      ...(this.#proxy === undefined ? {} : { proxy: this.#proxy }),
      cookies: this.jar.toJSON(),
      ...(this.uid === undefined ? {} : { uid: this.uid }),
      ...(this.viewerKey === undefined ? {} : { viewerKey: this.viewerKey }),
    };
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#flushSnapshot();
    this.#closed = true;
    this.#stopKeepAlive();
    clearTimeout(this.#snapshotTimer);
    this.#snapshotTimer = undefined;
    this.#reconnector?.stop();
    this.#reconnector = undefined;
    this.#session = undefined;
    await this.http.close();
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close();
  }
}

export interface AccountPoolOptions {
  /** Danh sách proxy cố định; tài khoản mới không khai proxy riêng sẽ được ghim tất định theo id bằng Rendezvous Hashing (không phụ thuộc thứ tự khởi động). */
  proxies?: readonly string[];
  /** Số tài khoản tối đa trên một proxy (nếu đặt). Vượt quá sẽ ném `proxy_capacity_exceeded`. */
  maxAccountsPerProxy?: number;
  /** Tùy chọn sinh hồ sơ trình duyệt cho các tài khoản mới. */
  profileOptions?: RandomProfileOptions;
  /** Số tài khoản kết nối/mở phiên đồng thời tối đa để tránh dồn đột biến khi khởi động máy chủ. Mặc định: 3. */
  maxConcurrentConnects?: number;
  /** Khoảng lệch ngẫu nhiên (ms) giữa các lần khởi động tài khoản. Mặc định: 250..1200ms. */
  staggerMs?: { min: number; max: number };
  /** Thời gian cache ApiVersion dùng chung giữa tất cả tài khoản (ms). Mặc định: 30 phút. 0 để tắt. */
  apiVersionCacheTtlMs?: number;
  /** Hook gọi tự động khi bất kỳ tài khoản nào trong pool xoay cookie/thay đổi snapshot. */
  onSnapshotChange?(snapshot: AccountSnapshot): void | Promise<void>;
  /** Chu kỳ keepAlive mặc định cho tài khoản trong pool (ms). */
  keepAliveIntervalMs?: number;
  transportOptions?: Omit<BrowserTransportOptions, 'profile' | 'browser' | 'os' | 'proxy'>;
  transportFactory?: TransportFactory;
  random?: () => number;
}

export interface ConnectAllResult {
  readonly ok: string[];
  readonly failed: { id: string; error: unknown }[];
}

export interface PoolStats {
  readonly total: number;
  readonly byState: Record<ReconnectState | 'unstarted', number>;
  readonly proxiesInUse: Record<string, number>;
}

/** Rendezvous Hashing (HRW): cùng 1 accountId + danh sách proxy luôn chọn cùng 1 proxy bất kể thứ tự add(). */
function pickRendezvousProxy(accountId: string, proxies: readonly string[], counts: Map<string, number>, maxPerProxy?: number): string {
  const eligible = maxPerProxy === undefined ? proxies : proxies.filter((p) => (counts.get(p) ?? 0) < maxPerProxy);
  if (eligible.length === 0) throw new ZaloWebError('proxy_capacity_exceeded');
  let best = eligible[0]!;
  let bestScore = '';
  for (const proxy of eligible) {
    const score = createHash('sha256').update(`${accountId}\0${proxy}`).digest('hex');
    if (score > bestScore) {
      bestScore = score;
      best = proxy;
    }
  }
  return best;
}

/** Quản lý nhiều tài khoản Zalo trên một máy chủ: tách hoàn toàn danh tính/TLS/proxy/cookie, ghim proxy tất định, dùng chung cache asset, khởi động lệch nhịp, cô lập lỗi. */
export class ZaloAccountPool {
  readonly #opts: AccountPoolOptions;
  readonly #proxies: readonly string[];
  readonly #accounts = new Map<string, ZaloAccountClient>();
  readonly #pendingAdds = new Set<string>();
  readonly #proxyByAccount = new Map<string, string>();
  readonly #proxyCounts = new Map<string, number>();
  #apiCache: { version: ApiVersion; expiresAt: number } | undefined;
  #apiInflight: Promise<ApiVersion> | undefined;
  #wasmBytes: Uint8Array | undefined;
  #wasmInflight: Promise<Uint8Array> | undefined;

  constructor(opts: AccountPoolOptions = {}) {
    this.#opts = opts;
    this.#proxies = (opts.proxies ?? []).map(validateProxyUrl);
  }

  get size(): number { return this.#accounts.size; }
  has(id: string): boolean { return this.#accounts.has(id); }
  get(id: string): ZaloAccountClient | undefined { return this.#accounts.get(id); }
  list(): ZaloAccountClient[] { return [...this.#accounts.values()]; }

  #resolveApiVersion = async (http: ZaloHttp): Promise<ApiVersion> => {
    const ttl = this.#opts.apiVersionCacheTtlMs ?? 30 * 60_000;
    if (ttl > 0 && this.#apiCache !== undefined && Date.now() < this.#apiCache.expiresAt) return this.#apiCache.version;
    if (this.#apiInflight !== undefined) return this.#apiInflight;
    const p = detectApiVersion(http).then(({ type, version, detected }) => {
      const result: ApiVersion = { type, version };
      if (ttl > 0 && detected) this.#apiCache = { version: result, expiresAt: Date.now() + ttl };
      return result;
    });
    this.#apiInflight = p;
    try {
      return await p;
    } finally {
      if (this.#apiInflight === p) this.#apiInflight = undefined;
    }
  };

  #resolveWasmBytes = async (http: ZaloHttp, note?: SyncNote): Promise<Uint8Array> => {
    if (this.#wasmBytes !== undefined) return this.#wasmBytes;
    if (this.#wasmInflight !== undefined) return this.#wasmInflight;
    const p = loadSyncCryptoBytes(http, note).then((bytes) => {
      this.#wasmBytes = bytes;
      return bytes;
    });
    this.#wasmInflight = p;
    try {
      return await p;
    } finally {
      if (this.#wasmInflight === p) this.#wasmInflight = undefined;
    }
  };

  #trackProxy(id: string, proxy: string | undefined): void {
    const prev = this.#proxyByAccount.get(id);
    if (prev !== undefined) {
      const nextCount = (this.#proxyCounts.get(prev) ?? 1) - 1;
      if (nextCount <= 0) this.#proxyCounts.delete(prev);
      else this.#proxyCounts.set(prev, nextCount);
      this.#proxyByAccount.delete(id);
    }
    if (proxy !== undefined) {
      this.#proxyByAccount.set(id, proxy);
      this.#proxyCounts.set(proxy, (this.#proxyCounts.get(proxy) ?? 0) + 1);
    }
  }

  #pickProxy(id: string, explicit?: string): string | undefined {
    if (explicit !== undefined) {
      const validated = validateProxyUrl(explicit);
      const cap = this.#opts.maxAccountsPerProxy;
      if (cap !== undefined && (this.#proxyCounts.get(validated) ?? 0) >= cap) throw new ZaloWebError('proxy_capacity_exceeded');
      return validated;
    }
    if (this.#proxies.length === 0) return undefined;
    return pickRendezvousProxy(id, this.#proxies, this.#proxyCounts, this.#opts.maxAccountsPerProxy);
  }

  async add(opts: Omit<AccountClientOptions, 'transportFactory' | 'transportOptions' | 'resolveApiVersion' | 'resolveWasmBytes'> & { transportFactory?: TransportFactory }): Promise<ZaloAccountClient> {
    if (this.#accounts.has(opts.id) || this.#pendingAdds.has(opts.id)) throw new ZaloWebError('duplicate_account');
    this.#pendingAdds.add(opts.id);
    const proxy = this.#pickProxy(opts.id, opts.proxy);
    this.#trackProxy(opts.id, proxy);
    try {
      const client = await ZaloAccountClient.create({
        ...opts,
        ...(proxy === undefined ? {} : { proxy }),
        ...(this.#opts.profileOptions === undefined ? {} : { profileOptions: { ...this.#opts.profileOptions, ...opts.profileOptions } }),
        ...(this.#opts.transportOptions === undefined ? {} : { transportOptions: this.#opts.transportOptions }),
        ...(opts.onSnapshotChange !== undefined ? { onSnapshotChange: opts.onSnapshotChange } : this.#opts.onSnapshotChange !== undefined ? { onSnapshotChange: this.#opts.onSnapshotChange } : {}),
        ...(opts.keepAliveIntervalMs !== undefined ? { keepAliveIntervalMs: opts.keepAliveIntervalMs } : this.#opts.keepAliveIntervalMs !== undefined ? { keepAliveIntervalMs: this.#opts.keepAliveIntervalMs } : {}),
        ...(opts.transportFactory !== undefined ? { transportFactory: opts.transportFactory } : this.#opts.transportFactory !== undefined ? { transportFactory: this.#opts.transportFactory } : {}),
        resolveApiVersion: this.#resolveApiVersion,
        resolveWasmBytes: this.#resolveWasmBytes,
      });
      this.#accounts.set(client.id, client);
      return client;
    } catch (e) {
      this.#trackProxy(opts.id, undefined);
      throw e;
    } finally {
      this.#pendingAdds.delete(opts.id);
    }
  }

  async restore(snapshot: AccountSnapshot, opts: { transportFactory?: TransportFactory; onSnapshotChange?: AccountClientOptions['onSnapshotChange'] } = {}): Promise<ZaloAccountClient> {
    if (this.#accounts.has(snapshot.id) || this.#pendingAdds.has(snapshot.id)) throw new ZaloWebError('duplicate_account');
    this.#pendingAdds.add(snapshot.id);
    const proxy = snapshot.proxy === undefined ? undefined : validateProxyUrl(snapshot.proxy);
    this.#trackProxy(snapshot.id, proxy);
    try {
      const client = await ZaloAccountClient.fromSnapshot(snapshot, {
        ...(this.#opts.transportOptions === undefined ? {} : { transportOptions: this.#opts.transportOptions }),
        ...(opts.onSnapshotChange !== undefined ? { onSnapshotChange: opts.onSnapshotChange } : this.#opts.onSnapshotChange !== undefined ? { onSnapshotChange: this.#opts.onSnapshotChange } : {}),
        ...(this.#opts.keepAliveIntervalMs !== undefined ? { keepAliveIntervalMs: this.#opts.keepAliveIntervalMs } : {}),
        ...(opts.transportFactory !== undefined ? { transportFactory: opts.transportFactory } : this.#opts.transportFactory !== undefined ? { transportFactory: this.#opts.transportFactory } : {}),
        resolveApiVersion: this.#resolveApiVersion,
        resolveWasmBytes: this.#resolveWasmBytes,
      });
      this.#accounts.set(client.id, client);
      return client;
    } catch (e) {
      this.#trackProxy(snapshot.id, undefined);
      throw e;
    } finally {
      this.#pendingAdds.delete(snapshot.id);
    }
  }

  /** Đổi proxy nóng cho một tài khoản trong pool và cập nhật bộ đếm phân bổ proxy. */
  async updateProxy(id: string, proxy: string | undefined): Promise<void> {
    const client = this.#accounts.get(id);
    if (client === undefined) throw new ZaloWebError('account_not_found');
    const validated = proxy === undefined ? undefined : validateProxyUrl(proxy);
    const prev = this.#proxyByAccount.get(id);
    const cap = this.#opts.maxAccountsPerProxy;
    if (validated !== undefined && validated !== prev && cap !== undefined && (this.#proxyCounts.get(validated) ?? 0) >= cap) {
      throw new ZaloWebError('proxy_capacity_exceeded');
    }
    await client.setProxy(validated);
    this.#trackProxy(id, validated);
  }

  async connect(id: string, events?: ListenerEvents, reconnectOpts?: ReconnectOptions): Promise<ZaloSession> {
    const client = this.#accounts.get(id);
    if (client === undefined) throw new ZaloWebError('account_not_found');
    const session = await client.openSession();
    if (events !== undefined) await client.listen(events, reconnectOpts);
    return session;
  }

  /** Kết nối toàn bộ tài khoản trong pool với giới hạn song song và độ trễ lệch nhịp; lỗi một tài khoản không ảnh hưởng tài khoản khác. */
  async connectAll(
    eventsFor?: (client: ZaloAccountClient) => ListenerEvents | undefined,
    reconnectOpts?: ReconnectOptions | ((client: ZaloAccountClient) => ReconnectOptions | undefined),
  ): Promise<ConnectAllResult> {
    const ids = [...this.#accounts.keys()];
    const maxConc = Math.max(1, this.#opts.maxConcurrentConnects ?? 3);
    const stagger = this.#opts.staggerMs ?? { min: 250, max: 1_200 };
    const rng = this.#opts.random ?? Math.random;
    const ok: string[] = [];
    const failed: { id: string; error: unknown }[] = [];
    let cursor = 0;

    const worker = async (slot: number): Promise<void> => {
      let first = true;
      for (;;) {
        const idx = cursor++;
        const id = ids[idx];
        if (id === undefined) return;
        const waitMs = first && slot === 0
          ? 0
          : Math.round(stagger.min + Math.max(0, stagger.max - stagger.min) * rng());
        first = false;
        if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
        const client = this.#accounts.get(id);
        if (client === undefined || client.closed) continue;
        try {
          const ev = eventsFor?.(client);
          const rec = typeof reconnectOpts === 'function' ? reconnectOpts(client) : reconnectOpts;
          await this.connect(id, ev, rec);
          ok.push(id);
        } catch (error) {
          failed.push({ id, error });
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(maxConc, ids.length) }, (_, slot) => worker(slot)));
    return { ok, failed };
  }

  disconnect(id: string): void {
    this.#accounts.get(id)?.reconnector?.stop();
  }

  async remove(id: string): Promise<boolean> {
    const client = this.#accounts.get(id);
    if (client === undefined) return false;
    this.#accounts.delete(id);
    this.#trackProxy(id, undefined);
    await client.close();
    return true;
  }

  /** Thống kê nhanh trạng thái toàn bộ tài khoản và độ phủ proxy (đã che mật khẩu) để theo dõi vận hành. */
  stats(): PoolStats {
    const byState: Record<ReconnectState | 'unstarted', number> = {
      unstarted: 0, idle: 0, connecting: 0, ready: 0, reconnecting: 0, expired: 0, closed: 0,
    };
    for (const c of this.#accounts.values()) {
      const s = c.reconnector?.state ?? 'unstarted';
      byState[s]++;
    }
    const proxiesInUse: Record<string, number> = {};
    for (const [proxy, count] of this.#proxyCounts) proxiesInUse[redactProxyUrl(proxy)] = count;
    return { total: this.#accounts.size, byState, proxiesInUse };
  }

  exportAll(): AccountSnapshot[] {
    return this.list().map((c) => c.exportSnapshot());
  }

  async closeAll(): Promise<void> {
    const all = this.list();
    this.#accounts.clear();
    this.#proxyByAccount.clear();
    this.#proxyCounts.clear();
    await Promise.allSettled(all.map((c) => c.close()));
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.closeAll();
  }
}
