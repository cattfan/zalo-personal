import { decodeEvent } from './crypto.ts';
import { classifyTransportError, ZaloWebError } from './errors.ts';
import { readFriendEvent, readGroupEvent, readReaction, readReceipts, readTyping, type ZaloFriendEvent, type ZaloGroupEvent, type ZaloReaction, type ZaloReceipt, type ZaloTyping } from './events.ts';
import { idOf, isRecord, numberOf, parseJson, recordOf, recordsOf, textOf, unpack, type Json } from './json.ts';
import { withApi, type ZaloSession } from './session.ts';

/** duplicate: Zalo Web mở ở nơi khác. kicked: Zalo ngắt. manual: ta đóng. lost: rớt mạng, zombie hoặc máy chủ đóng. */
export type CloseKind = 'manual' | 'duplicate' | 'kicked' | 'lost';

export interface ListenerOptions {
  /** Hạn chờ nhận khung khoá đầu tiên (cmd 1/1) sau khi gọi start() (ms). Mặc định: 20_000. 0 để tắt. */
  readyTimeoutMs?: number;
  /** Trần chu kỳ ping (ms) để giữ NAT/proxy dân cư không bị cắt rảnh. Mặc định: 60_000. */
  maxPingMs?: number;
  /** Phát hiện socket zombie: đóng ép với mã 4000 nếu quá thời gian này không nhận bất kỳ khung nào. Mặc định: 2 * pingMs + 15_000. 0 để tắt. */
  staleTimeoutMs?: number;
  /** Thời gian chờ peer trả Close frame sau khi gọi stop() trước khi đóng cưỡng bức (ms). Mặc định: 1_500. */
  closeGraceMs?: number;
}

export interface ListenerEvents {
  onReady?(): void;
  /** Tin 1-1 mới, nguyên dạng Zalo gửi. Lỗi ném ở callback được chuyển sang onCallbackError để không bị wreq-js nuốt im lặng. */
  onMessages(messages: readonly Json[]): void;
  /** Tin nhóm mới, nguyên dạng Zalo gửi; đọc bằng readGroupMessage. Không khai thì bỏ qua. */
  onGroupMessages?(messages: readonly Json[]): void;
  onReactions?(reactions: readonly ZaloReaction[]): void;
  onReceipts?(receipts: readonly ZaloReceipt[]): void;
  onTyping?(typing: readonly ZaloTyping[]): void;
  onGroupEvents?(events: readonly ZaloGroupEvent[]): void;
  onFriendEvents?(events: readonly ZaloFriendEvent[]): void;
  /** Khoá một lần `transfer_after_login` khi vừa quét QR xong (giúp lớp tài khoản giữ khoá ngay cả khi đường nghe rớt ngắn). */
  onSyncTempKey?(key: string): void;
  /** Mọi khung đã nhận, để soi: không có nội dung. */
  onFrame?(frame: { version: number; cmd: number; sub: number; bytes: number }): void;
  onBadFrame?(code: string, cmd: number): void;
  /** Lỗi từ tầng socket (vd: proxy_failed, proxy_auth, refused) trước khi sự kiện close tới. */
  onSocketError?(error: ZaloWebError): void;
  /** Lỗi ném ra từ callback của người gọi (tránh bị wreq-js nuốt mất và không làm chết luồng nghe). */
  onCallbackError?(error: unknown): void;
  onClosed(kind: CloseKind, code: number): void;
}

/** Lệnh xin dữ liệu cũ và tên danh sách trong trả lời. */
const HISTORY = { 510: 'msgs', 511: 'groupMsgs', 610: 'reacts', 611: 'reactGroups' } as const;
type HistoryCommand = keyof typeof HISTORY;
const isHistory = (cmd: number): cmd is HistoryCommand => cmd in HISTORY;
/** Lệnh lấy tin từ điện thoại: xin, thôi, đánh thức. Zalo trả lời bằng đúng mã lệnh, kèm lại mã yêu cầu. */
export type SyncCommand = 590 | 591 | 592;
export interface SyncReply { code: number; data: Json }
/** Việc của một lần lấy tin từ điện thoại; undefined là đường nghe đã đóng. */
export type SyncEvent = { act: string; data: Json } | undefined;
interface Pending { cmd: number; resolve: (r: SyncReply) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
interface FileWaiter { resolve: (url: string) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
const FILE_DONE_KEEP = 200;
/** Hạn mặc định của khoá đồng bộ một lần (`transfer_after_login`) gửi ngay sau khi quét QR. */
const SYNC_TEMP_KEY_MAX_AGE = 120_000;
interface Waiter { resolve: (m: Json[]) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }

/** Một lần nối tới đường nghe của Zalo. Muốn tự nối lại khi rớt mạng thì bọc bằng ReconnectingListener. */
export class ZaloListener {
  readonly #session: ZaloSession;
  readonly #events: ListenerEvents;
  readonly #opts: ListenerOptions;
  #ws: WebSocket | undefined;
  #cipherKey: string | undefined;
  #ping: NodeJS.Timeout | undefined;
  #readyTimer: NodeJS.Timeout | undefined;
  #closeTimer: NodeJS.Timeout | undefined;
  #requests = 0;
  #closing: CloseKind | undefined;
  #lastFrameAt = 0;
  #syncTempKey: { key: string; receivedAt: number } | undefined;
  readonly #history = new Map<HistoryCommand, Waiter>();
  readonly #pending = new Map<string, Pending>();
  readonly #syncs = new Map<string, (e: SyncEvent) => void>();
  readonly #filesDone = new Map<string, string>();
  readonly #fileWaiters = new Map<string, FileWaiter>();

  constructor(session: ZaloSession, events: ListenerEvents, opts: ListenerOptions = {}) {
    this.#session = session;
    this.#events = events;
    this.#opts = opts;
  }

  /** Dấu thời gian (ms) của khung cuối cùng nhận từ Zalo (kể cả pong 4 byte). */
  get lastFrameAt(): number { return this.#lastFrameAt; }

  start(endpoint = 0): void {
    if (this.#ws !== undefined) throw new ZaloWebError('already_started');
    this.#closing = undefined;
    this.#cipherKey = undefined;
    this.#lastFrameAt = 0;
    const { http, socketUrls, api } = this.#session;
    const raw = socketUrls[endpoint % socketUrls.length] ?? '';
    const fullUrl = withApi(api, raw, { t: Date.now() });
    const cookieUrl = new URL(fullUrl.replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:'));
    const cookie = http.jar.header(cookieUrl);
    const ws = http.transport.openSocket(fullUrl, http.socketHeaders(cookie));
    ws.binaryType = 'arraybuffer';
    ws.addEventListener('message', (e) => {
      if (this.#ws !== ws) return;
      if (e.data instanceof ArrayBuffer) this.#receive(ws, Buffer.from(e.data));
    });
    ws.addEventListener('close', (e) => {
      if (this.#ws !== ws) return;
      this.#closed(ws, e.code);
    });
    ws.addEventListener('error', (e) => {
      if (this.#ws !== ws) return;
      const rawMsg = isRecord(e) && typeof e.message === 'string' ? e.message : '';
      if (rawMsg !== '') this.#callUser(() => this.#events.onSocketError?.(classifyTransportError(new Error(rawMsg))));
    });
    this.#ws = ws;

    const readyMs = this.#opts.readyTimeoutMs ?? 20_000;
    if (readyMs > 0) {
      this.#readyTimer = setTimeout(() => {
        if (this.#ws !== ws || this.#cipherKey !== undefined) return;
        this.#forceClose(ws, 'lost', 1006);
      }, readyMs);
    }
  }

  stop(): void {
    const ws = this.#ws;
    if (ws === undefined) return;
    this.#closing ??= 'manual';
    this.#clearTimers();
    try { ws.close(1000); } catch { /* đã đóng */ }
    const graceMs = this.#opts.closeGraceMs ?? 1_500;
    if (graceMs <= 0) {
      this.#closed(ws, 1000);
      return;
    }
    this.#closeTimer = setTimeout(() => {
      if (this.#ws === ws) this.#closed(ws, 1000);
    }, graceMs);
  }

  #forceClose(ws: WebSocket, kind: CloseKind, code: number): void {
    this.#closing ??= kind;
    this.#clearTimers();
    try { ws.close(code === 1006 ? 1000 : code); } catch { /* đã đóng */ }
    this.#closed(ws, code);
  }

  #clearTimers(): void {
    clearInterval(this.#ping);
    this.#ping = undefined;
    clearTimeout(this.#readyTimer);
    this.#readyTimer = undefined;
    clearTimeout(this.#closeTimer);
    this.#closeTimer = undefined;
  }

  #callUser(fn: () => void): void {
    try {
      fn();
    } catch (e) {
      if (this.#events.onCallbackError !== undefined) {
        try { this.#events.onCallbackError(e); } catch { /* tránh đệ quy lỗi */ }
      } else {
        throw e;
      }
    }
  }

  #closed(ws: WebSocket, code: number): void {
    if (this.#ws !== ws) return;
    this.#clearTimers();
    this.#ws = undefined;
    this.#cipherKey = undefined;
    this.#syncTempKey = undefined;
    const kind = this.#closing ?? (code === 3000 ? 'duplicate' : code === 3003 ? 'kicked' : 'lost');
    this.#closing = undefined;
    for (const w of [...this.#history.values(), ...this.#pending.values(), ...this.#fileWaiters.values()]) {
      clearTimeout(w.timer);
      w.reject(new ZaloWebError('closed'));
    }
    this.#history.clear();
    this.#pending.clear();
    this.#fileWaiters.clear();
    this.#filesDone.clear();
    const syncListeners = [...this.#syncs.values()];
    this.#syncs.clear();
    for (const tell of syncListeners) tell(undefined);
    this.#callUser(() => this.#events.onClosed(kind, code));
  }

  #send(cmd: number, sub: number, data: Json): void {
    if (this.#ws?.readyState !== 1) throw new ZaloWebError('closed');
    const body = Buffer.from(JSON.stringify(data), 'utf8');
    const head = Buffer.alloc(4);
    head.writeUInt8(1, 0);
    head.writeUInt16LE(cmd, 1);
    head.writeUInt8(sub, 3);
    this.#ws.send(Buffer.concat([head, body]));
  }

  #startHeartbeat(ws: WebSocket): void {
    clearInterval(this.#ping);
    const maxPing = this.#opts.maxPingMs ?? 60_000;
    const pingMs = maxPing > 0 ? Math.min(this.#session.pingMs, maxPing) : this.#session.pingMs;
    const staleMs = this.#opts.staleTimeoutMs === undefined ? pingMs * 2 + 15_000 : this.#opts.staleTimeoutMs;
    this.#ping = setInterval(() => {
      if (this.#ws !== ws || this.#closing !== undefined) return;
      if (staleMs > 0 && this.#lastFrameAt > 0 && Date.now() - this.#lastFrameAt > staleMs) {
        this.#forceClose(ws, 'lost', 4000);
        return;
      }
      try {
        this.#send(2, 1, { eventId: Date.now() });
      } catch {
        this.#forceClose(ws, 'lost', 1006);
      }
    }, pingMs);
  }

  #receive(ws: WebSocket, raw: Buffer): void {
    if (raw.length < 4) return;
    this.#lastFrameAt = Date.now();
    const [version, cmd, sub] = [raw.readUInt8(0), raw.readUInt16LE(1), raw.readUInt8(3)];
    this.#callUser(() => this.#events.onFrame?.({ version, cmd, sub, bytes: raw.length - 4 }));
    if (raw.length === 4 || this.#closing !== undefined) return;
    let deliver: (() => void) | undefined;
    try {
      const frame = parseJson(raw.toString('utf8', 4));
      if (!isRecord(frame)) throw new ZaloWebError('bad_frame');
      if (cmd === 1 && sub === 1 && typeof frame.key === 'string') {
        clearTimeout(this.#readyTimer);
        this.#readyTimer = undefined;
        this.#cipherKey = frame.key;
        this.#startHeartbeat(ws);
        deliver = () => { this.#events.onReady?.(); };
      } else if (cmd === 3000) {
        this.#closing ??= 'duplicate';
        ws.close(3000);
      } else deliver = this.#read(cmd, sub, frame);
    } catch (e) {
      this.#callUser(() => this.#events.onBadFrame?.(e instanceof ZaloWebError ? e.code : 'bad_frame', cmd));
      return;
    }
    if (deliver !== undefined) this.#callUser(deliver);
  }

  #read(cmd: number, sub: number, frame: Json): (() => void) | undefined {
    const e = this.#events;
    const body = (): Json => {
      const data = recordOf(decodeEvent(frame, this.#cipherKey).data);
      this.#session.inspect?.(`khung ${cmd}`, data);
      return data;
    };
    const pass = <T>(send: ((items: readonly T[]) => void) | undefined, items: readonly (T | undefined)[]): (() => void) | undefined => {
      const list = items.filter((x) => x !== undefined);
      return send === undefined || list.length === 0 ? undefined : () => send(list);
    };
    if ((cmd === 501 || cmd === 551) && sub === 0) return pass((m) => e.onMessages(m), recordsOf(body().msgs));
    if (cmd === 521 && sub === 0) return e.onGroupMessages && pass((m) => e.onGroupMessages?.(m), recordsOf(body().groupMsgs));
    if (cmd === 612) {
      const b = body();
      return pass((r) => e.onReactions?.(r), [...recordsOf(b.reacts).map((r) => readReaction(r, false)), ...recordsOf(b.reactGroups).map((r) => readReaction(r, true))]);
    }
    if ((cmd === 502 || cmd === 522) && sub === 0) return pass((r) => e.onReceipts?.(r), readReceipts(body(), cmd === 522));
    if (cmd === 602 && sub === 0) return pass((t) => e.onTyping?.(t), recordsOf(body().actions).map(readTyping));
    if (cmd >= 590 && cmd <= 592) {
      this.#answer(cmd, frame);
      return undefined;
    }
    if (isHistory(cmd) && (sub === 1 || cmd >= 610)) {
      const old = recordsOf(body()[HISTORY[cmd]]);
      const w = this.#history.get(cmd);
      this.#history.delete(cmd);
      if (w !== undefined) { clearTimeout(w.timer); w.resolve(old); }
      return undefined;
    }
    if (cmd !== 601 || sub !== 0) return undefined;
    const controls = recordsOf(body().controls).map((c) => recordOf(c.content));
    for (const c of controls) {
      if (c.act_type === 'file_done') this.#fileDone(c);
      if (c.act_type === 'transfer_sync2' || c.act === 'transfer_after_login') {
        const data = recordOf(unpack(c.data));
        if (c.act === 'transfer_after_login') this.#keepSyncTempKey(data);
        this.#syncs.get(textOf(data.syncId) ?? '')?.({ act: textOf(c.act) ?? '', data });
      }
    }
    const groups = pass((g) => e.onGroupEvents?.(g), controls.filter((c) => c.act_type === 'group').map(readGroupEvent));
    const friends = pass((f) => e.onFriendEvents?.(f), controls.filter((c) => c.act_type === 'fr').map((c) => readFriendEvent(c, this.#session.uid)));
    return () => { groups?.(); friends?.(); };
  }

  #answer(cmd: number, frame: Json): void {
    // Có lúc mã hoá như sự kiện, có lúc JSON trần.
    const outer = typeof frame.data === 'string' && typeof frame.encrypt === 'number' ? decodeEvent(frame, this.#cipherKey) : frame;
    const data = isRecord(outer.data) ? outer.data : outer;
    this.#session.inspect?.(`khung ${cmd}`, outer);
    const waiting = [...this.#pending].filter(([, p]) => p.cmd === cmd);
    const id = [data.reqId, outer.reqId, frame.reqId].find((x) => typeof x === 'string');
    const [key, p] = (id === undefined ? waiting[0] : waiting.find(([k]) => k === id)) ?? [];
    if (key === undefined || p === undefined) return;
    clearTimeout(p.timer);
    this.#pending.delete(key);
    p.resolve({ code: numberOf(outer.error_code) ?? 0, data });
  }

  /** Gửi một lệnh lấy tin từ điện thoại và chờ Zalo nhận. Dùng qua syncFromPhone. */
  request(cmd: SyncCommand, data: Json, timeoutMs = 10_000): Promise<SyncReply> {
    const reqId = `req_${this.#requests++}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.#pending.delete(reqId); reject(new ZaloWebError('timeout')); }, timeoutMs);
      this.#pending.set(reqId, { cmd, resolve, reject, timer });
      try {
        this.#send(cmd, 0, { data, reqId });
      } catch (e) {
        clearTimeout(timer);
        this.#pending.delete(reqId);
        reject(e instanceof Error ? e : new ZaloWebError('closed'));
      }
    });
  }

  /** Nghe việc của một lần lấy tin; trả về hàm để thôi nghe. */
  watchSync(syncId: string, tell: (e: SyncEvent) => void): () => void {
    this.#syncs.set(syncId, tell);
    return () => { this.#syncs.delete(syncId); };
  }

  /** Giữ khoá đồng bộ một lần khi người dùng tick "Đồng bộ tin nhắn" lúc quét QR (`transfer_after_login`). */
  #keepSyncTempKey(data: Json): void {
    const key = textOf(data.temp_key);
    const pc = data.pc === undefined || data.pc === null ? 0 : numberOf(data.pc);
    if (key === undefined || key === '' || pc !== 0) return;
    const ts = numberOf(data.ts);
    if (ts !== undefined && ts > 0 && Math.abs(Date.now() - ts) > SYNC_TEMP_KEY_MAX_AGE) return;
    this.#syncTempKey = { key, receivedAt: Date.now() };
    this.#callUser(() => this.#events.onSyncTempKey?.(key));
  }

  /** Lấy (dùng một lần) khoá đồng bộ sau khi quét QR để điện thoại không hỏi xác nhận lần hai. */
  takeSyncTempKey(maxAgeMs = SYNC_TEMP_KEY_MAX_AGE): string | undefined {
    const kept = this.#syncTempKey;
    this.#syncTempKey = undefined;
    if (kept === undefined || Date.now() - kept.receivedAt > maxAgeMs) return undefined;
    return kept.key;
  }

  #fileDone(content: Json): void {
    const id = idOf(content.fileId);
    const url = isRecord(content.data) && typeof content.data.url === 'string' ? content.data.url : undefined;
    if (id === undefined || url === undefined) return;
    const waiter = this.#fileWaiters.get(id);
    if (waiter !== undefined) {
      clearTimeout(waiter.timer);
      this.#fileWaiters.delete(id);
      waiter.resolve(url);
      return;
    }
    // Tin báo có thể tới trước khi lời gọi tải lên trả về mã tệp: giữ lại một lúc.
    this.#filesDone.set(id, url);
    const oldest = this.#filesDone.size > FILE_DONE_KEEP ? this.#filesDone.keys().next().value : undefined;
    if (oldest !== undefined) this.#filesDone.delete(oldest);
  }

  /** Địa chỉ của tệp đã tải lên; Zalo báo qua đường nghe chứ không trong phản hồi HTTP. */
  fileDone(fileId: string, timeoutMs: number): Promise<string> {
    const early = this.#filesDone.get(fileId);
    if (early !== undefined) {
      this.#filesDone.delete(fileId);
      return Promise.resolve(early);
    }
    if (this.#ws === undefined) return Promise.reject(new ZaloWebError('closed'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.#fileWaiters.delete(fileId); reject(new ZaloWebError('timeout')); }, timeoutMs);
      this.#fileWaiters.set(fileId, { resolve, reject, timer });
    });
  }

  /** Xin một trang tin 1-1 cũ, tính từ mã tin cho trước. */
  oldMessages(lastId: string | null, timeoutMs = 15_000): Promise<Json[]> { return this.#old(510, lastId, timeoutMs); }
  /** Như trên, cho tin của mọi nhóm; đọc bằng readGroupMessage. */
  oldGroupMessages(lastId: string | null, timeoutMs = 15_000): Promise<Json[]> { return this.#old(511, lastId, timeoutMs); }
  /** Cảm xúc cũ của mọi hội thoại 1-1, hoặc của mọi nhóm. */
  async oldReactions(group: boolean, lastId: string | null, timeoutMs = 15_000): Promise<ZaloReaction[]> {
    return (await this.#old(group ? 611 : 610, lastId, timeoutMs)).map((r) => readReaction(r, group)).filter((r) => r !== undefined);
  }

  /** Mỗi loại mỗi lúc một lệnh: Zalo không cho biết trang nào của lệnh nào. */
  #old(cmd: HistoryCommand, lastId: string | null, timeoutMs: number): Promise<Json[]> {
    if (this.#history.has(cmd)) return Promise.reject(new ZaloWebError('busy'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.#history.delete(cmd); reject(new ZaloWebError('timeout')); }, timeoutMs);
      this.#history.set(cmd, { resolve, reject, timer });
      try {
        this.#send(cmd, 1, { first: true, lastId, preIds: [], req_id: `req_${this.#requests++}` });
      } catch (e) {
        clearTimeout(timer);
        this.#history.delete(cmd);
        reject(e instanceof Error ? e : new ZaloWebError('closed'));
      }
    });
  }
}
