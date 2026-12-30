// Lấy tin cũ từ điện thoại, như nút "Đồng bộ tin nhắn" của Zalo Web. Điện thoại phải có mạng và người dùng phải bấm đồng ý trên đó.
// Zalo chỉ chuyển giúp: tin được mã hoá trên điện thoại và mở ở đây (sync-crypto.ts). Tin mới hơn mà máy chủ Zalo còn giữ thì lấy bằng ZaloListener.oldMessages, không cần điện thoại.
import { randomBytes } from 'node:crypto';
import { ZaloWebError } from './errors.ts';
import { flagOf, isRecord, numberOf, recordsOf, textOf, unpack, type Json } from './json.ts';
import type { SyncEvent, ZaloListener } from './listener.ts';
import { typeOfClientType } from './messages.ts';
import { defaultDeviceName } from './profile.ts';
import { decryptGlobalIds } from './profiles.ts';
import type { ZaloSession } from './session.ts';
import type { SyncCrypto, SyncKeys } from './sync-crypto.ts';
import { readConversations, readPartitions, type PackedMessage } from './sync-decode.ts';
import { unzstd } from './zstd.ts';

/** waiting_confirm: điện thoại đang hỏi người dùng. idle: ứng dụng đang ở nền, đã nhờ Zalo đánh thức. */
export type PhoneStatus = 'active' | 'idle' | 'waiting_confirm' | 'confirmed' | 'rejected' | 'cancelled' | 'busy' | 'low_storage' | 'logged_out' | 'unknown';
const STATUS: Record<number, PhoneStatus> = { 1: 'active', 2: 'idle', 3: 'waiting_confirm', 4: 'confirmed', 5: 'confirmed', 6: 'rejected', 7: 'cancelled', 8: 'busy', 9: 'low_storage', 10: 'logged_out' };
const STOPS: ReadonlySet<PhoneStatus> = new Set(['rejected', 'cancelled', 'busy', 'low_storage', 'logged_out']);

/** Tiến độ từng chặng khi đồng bộ tin nhắn từ điện thoại. */
export interface PhoneSyncProgress {
  phase: 'conversations' | 'messages';
  conversationsDone: number;
  conversationsTotal: number;
  messagesSynced: number;
  batchIndex: number;
  totalBatches: number;
}

/** Một hội thoại điện thoại đang giữ. */
export interface PhoneConversation { threadId: string; group: boolean; lastAt: number }
export interface PhoneSyncOptions {
  /** Lấy tin từ mốc này (ms). 0: mọi tin điện thoại còn giữ. */
  from: number;
  /** Tên hiện trên điện thoại khi hỏi. Bỏ trống sẽ lấy theo hồ sơ trình duyệt (vd: "Chrome - Windows"). */
  deviceName?: string;
  onStatus?(status: PhoneStatus): void;
  /** Báo tiến độ từng lượt hội thoại và số tin nhắn đã giải nén xong. */
  onProgress?(progress: PhoneSyncProgress): void;
  /** Chọn hội thoại để lấy tin; hội thoại không được chọn thì tin của nó không rời điện thoại. Không khai thì lấy hết. */
  pick?(conversations: PhoneConversation[]): PhoneConversation[] | Promise<PhoneConversation[]>;
  /** Tin của một hội thoại, cũ trước trong từng lượt, một hội thoại có thể tới nhiều lượt. Cùng dạng với tin ở đường nghe: đọc bằng readDirectMessage hoặc readGroupMessage. Chờ xong lượt này mới lấy lượt sau. */
  onMessages(conversation: PhoneConversation, messages: Json[]): Promise<void> | void;
  signal?: AbortSignal;
  /** Chờ người dùng bấm đồng ý, hoặc chờ điện thoại có mạng lại. */
  confirmMs?: number;
  /** Chờ phần kế tiếp khi điện thoại đã bắt đầu gửi. */
  stallMs?: number;
  /** Khoá một lần từ `transfer_after_login` để điện thoại khỏi hỏi lại. Mặc định tự lấy từ listener nếu vừa quét QR; truyền false để tắt. */
  tempKey?: string | false;
}
export interface PhoneSyncResult {
  conversations: number;
  messages: number;
  /** Tin gửi hỏng hoặc đang gửi dở trên điện thoại: khách chưa từng nhận, nên không tính. */
  unsent: number;
  /** Hội thoại, người gửi mà Zalo không đổi được mã. */
  unresolved: number;
  /** Phần không lấy được; phần còn lại vẫn dùng được. Không có threadId là phần không biết của hội thoại nào. */
  failed: { threadId?: string; code: string }[];
}

/** Zalo Web không hỏi quá 30 hội thoại mỗi lượt. */
const PER_REQUEST = 30;
const IDS_PER_CALL = 50;
const MAX_FILE = 64 * 1024 * 1024;
const NO_LIMIT = 2_147_483_647;

interface Query { partition: string; from: number; to: number; limit: number }
interface Batch { idx: number; url?: string; header: boolean; error: number; partitions: string[] }
interface Ask { type: 'conversation' | 'message'; queries: Query[] }

/** Mỗi phần: 4 byte độ dài rồi dữ liệu. */
function* chunksOf(file: Buffer): Generator<Uint8Array> {
  for (let at = 0; at + 4 <= file.length; ) {
    const end = at + 4 + file.readUInt32LE(at);
    if (end > file.length) throw new ZaloWebError('sync_bad_data');
    yield file.subarray(at + 4, end);
    at = end;
  }
}

class PhoneSync {
  readonly #s: ZaloSession;
  readonly #listener: ZaloListener;
  readonly #crypto: SyncCrypto;
  readonly #opts: PhoneSyncOptions;
  /** Một khoá định danh cho cả lần lấy tin, mỗi lượt hỏi một khoá riêng: như Zalo Web. */
  readonly #identity: SyncKeys;
  #index = 0;
  #tempKey: string | undefined;

  constructor(s: ZaloSession, listener: ZaloListener, crypto: SyncCrypto, opts: PhoneSyncOptions) {
    this.#s = s;
    this.#listener = listener;
    this.#crypto = crypto;
    this.#opts = opts;
    this.#identity = crypto.newKeys();
    this.#tempKey = opts.tempKey === false ? undefined : (opts.tempKey ?? listener.takeSyncTempKey());
  }

  /** Hỏi điện thoại một lượt rồi mở từng phần theo thứ tự. onLost: phần hỏng, không làm hỏng phần khác. */
  async *ask(req: Ask, onLost: (partitions: string[], code: string) => void): AsyncGenerator<Uint8Array> {
    const key = this.#crypto.newKeys();
    const batches = await this.#collect(req, key);
    for (const b of batches) if (b.url === undefined) onLost(b.partitions, `phone_${b.error}`);
    const usable = batches.filter((b): b is Batch & { url: string } => b.url !== undefined);
    let session: Uint8Array | undefined;
    // Phần đầu mang khoá phiên để mở các phần còn lại; yield từng chunk đã giải nén thay vì tích trữ cả batch trong RAM.
    for (const b of [...usable.filter((x) => x.header), ...usable.filter((x) => !x.header)]) {
      let downloaded: Buffer;
      try {
        downloaded = await this.#s.http.bytes(b.url, MAX_FILE, { kind: 'asset', timeoutMs: 120_000, ...(this.#opts.signal && { signal: this.#opts.signal }) });
      } catch (e) {
        const code = e instanceof ZaloWebError ? e.code : 'sync_bad_data';
        if (b.header || code === 'aborted') throw e instanceof ZaloWebError ? e : new ZaloWebError(code);
        onLost(b.partitions, code);
        continue;
      }
      let chunks: Uint8Array[];
      try {
        chunks = [...chunksOf(downloaded)];
      } catch (e) {
        const code = e instanceof ZaloWebError ? e.code : 'sync_bad_data';
        if (b.header) throw e instanceof ZaloWebError ? e : new ZaloWebError(code);
        onLost(b.partitions, code);
        continue;
      }
      for (const sealed of chunks) {
        let outChunk: Uint8Array | undefined;
        try {
          if (b.header) {
            const head = this.#crypto.openHeader(sealed, this.#identity, key.privateKey);
            session = head.session;
            if (head.plain.length > 0) outChunk = await unzstd(head.plain, MAX_FILE);
          } else {
            if (session === undefined) throw new ZaloWebError('sync_no_key');
            outChunk = await unzstd(this.#crypto.open(sealed, session), MAX_FILE);
          }
        } catch (e) {
          const code = e instanceof ZaloWebError ? e.code : 'sync_bad_data';
          // Runtime không có zstd thì phần nào cũng hỏng như nhau: dừng ngay, báo rõ lý do.
          if (b.header || code === 'aborted' || code === 'unsupported_runtime') throw e instanceof ZaloWebError ? e : new ZaloWebError(code);
          onLost(b.partitions, code);
          break;
        }
        if (outChunk !== undefined) yield outChunk;
      }
    }
  }

  async #collect(req: Ask, key: SyncKeys): Promise<Batch[]> {
    const { confirmMs = 120_000, stallMs = 30_000, signal } = this.#opts;
    const deviceName = this.#opts.deviceName ?? (this.#s.http.profile !== undefined ? defaultDeviceName(this.#s.http.profile) : 'Chrome - Windows');
    if (signal?.aborted === true) throw new ZaloWebError('aborted');
    const syncId = randomBytes(16).toString('hex');
    const target = { syncId, toDevice: 0 };
    const batches = new Map<number, Batch>();
    // Không dùng Promise.withResolvers: Node 20 chưa có.
    let resolve!: (value: undefined) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<undefined>((res, rej) => { resolve = res; reject = rej; });
    // Hỏng trước khi có ai chờ (Zalo từ chối ngay ở lệnh xin): lỗi của lệnh xin được báo, lỗi này thì thôi.
    promise.catch(() => undefined);
    let timer: NodeJS.Timeout | undefined;
    const fail = (code: string, extra: { zaloCode?: number } = {}): void => { reject(new ZaloWebError(code, extra)); };
    const arm = (ms: number, code: string): void => { clearTimeout(timer); timer = setTimeout(() => { fail(code); }, ms); };
    const onAbort = (): void => { fail('aborted'); };
    let total = -1;
    let woken = false;

    const stop = this.#listener.watchSync(syncId, (e: SyncEvent) => {
      if (e === undefined) { fail('closed'); return; }
      if (e.act === 'transfer_status') {
        const status = STATUS[numberOf(e.data.status) ?? 0] ?? 'unknown';
        this.#opts.onStatus?.(status);
        if (STOPS.has(status)) fail(`phone_${status}`);
        else if (status === 'waiting_confirm') arm(confirmMs, 'phone_not_confirmed');
        else if (status === 'idle') {
          arm(confirmMs, 'phone_offline');
          if (!woken) this.#listener.request(592, target, 3_000).catch(() => undefined);
          woken = true;
        } else arm(stallMs, 'phone_stalled');
        return;
      }
      if (e.act !== 'upload_batch' && e.act !== 'transfer_error') return;
      const idx = numberOf(e.data.idx);
      if (idx === undefined) { if (e.act === 'transfer_error') fail('phone_error', { zaloCode: numberOf(e.data.errorCode) ?? -1 }); return; }
      const error = e.act === 'transfer_error' ? numberOf(e.data.errorCode ?? e.data.err) ?? -1 : numberOf(e.data.err) ?? 0;
      const url = error === 0 ? textOf(e.data.msgUrl) : undefined;
      batches.set(idx, { idx, header: numberOf(e.data.batchType) === 2, error, partitions: recordsOf(e.data.scopes).map((x) => textOf(x.partition)).filter((x) => x !== undefined), ...(url !== undefined && { url }) });
      if (flagOf(e.data.isLast)) total = idx + 1;
      if (batches.size === total) resolve(undefined);
      else arm(stallMs, 'phone_stalled');
    });
    signal?.addEventListener('abort', onAbort, { once: true });

    let reason = 2;
    try {
      const b64 = (b: Uint8Array): string => Buffer.from(b).toString('base64');
      const tempKey = this.#tempKey ?? '';
      const ack = await this.#listener.request(590, {
        ...target, syncType: 0, ek: b64(key.publicKey), ik: b64(this.#identity.publicKey), tempKey, deviceName,
        req: { type: req.type, priority: req.type === 'conversation' ? 0 : 2, queries: req.queries, batchSize: 2_000 }, ver: 1, ussidx: this.#index++,
      });
      const refused = ack.code !== 0 ? ack.code : numberOf(ack.data.err) ?? 0;
      if (refused !== 0) throw new ZaloWebError('sync_refused', { zaloCode: refused });
      this.#tempKey = undefined;
      // Điện thoại báo trạng thái trước; im lặng thì thường là không có mạng.
      if (batches.size === 0 && timer === undefined) arm(confirmMs, 'phone_offline');
      await promise;
      reason = 1;
    } catch (e) {
      if (e instanceof ZaloWebError && e.code === 'aborted') reason = 0;
      throw e;
    } finally {
      clearTimeout(timer);
      stop();
      signal?.removeEventListener('abort', onAbort);
      // Luôn trả lượt cho điện thoại; Zalo có nhận hay không thì kết quả vẫn thế.
      this.#listener.request(591, { ...target, reason }, 3_000).catch(() => undefined);
    }
    return [...batches.values()].sort((a, b) => a.idx - b.idx);
  }
}

/** Đổi mã dùng chung ra mã thật, nhớ lại cái đã hỏi. */
function resolver(s: ZaloSession): { load: (ids: Iterable<string>) => Promise<void>; get: (id: string) => string | undefined } {
  const known = new Map<string, string | undefined>();
  return {
    get: (id) => known.get(id),
    load: async (ids) => {
      const fresh = [...new Set(ids)].filter((id) => id !== '' && id !== '-1' && !known.has(id));
      for (let i = 0; i < fresh.length; i += IDS_PER_CALL) {
        const part = fresh.slice(i, i + IDS_PER_CALL);
        const found = new Map((await decryptGlobalIds(s, part)).map((p) => [p.from, p.to]));
        for (const id of part) known.set(id, found.get(id));
      }
    },
  };
}

/** Chuyển mã loại tin trong gói đồng bộ của điện thoại sang msgType chuẩn của Zalo Web. */
function syncMsgType(type: number): string {
  switch (type) {
    case 0:
    case 1: return 'webchat';
    case 3:
    case 4: return 'chat.photo';
    case 6: return 'chat.voice';
    case 10: return 'chat.sticker';
    case 12:
    case 15: return 'chat.recommended';
    case 18: return 'chat.location.new';
    case 19: return 'chat.video.msg';
    case 20: return 'chat.info';
    case 22: return 'share.file';
    case 23: return 'chat.gif';
    case 24:
    case 33: return 'chat.undo';
    default: return typeOfClientType(type);
  }
}

/** Tin của điện thoại ở đúng dạng của tin tới qua đường nghe. */
function toLive(s: ZaloSession, c: PhoneConversation, convId: string, m: PackedMessage, idOfGlobal: (id: string) => string | undefined): Json {
  const known = idOfGlobal(m.senderId);
  // Zalo không đổi được mã người gửi: ở 1-1 thì chỉ có hai người; trong nhóm thì giữ mã dùng chung, có tiền tố, để tin không mất.
  const sender = known ?? (c.group ? `gid:${m.senderId}` : m.senderId === convId ? c.threadId : s.uid);
  const isText = m.type === 0 || m.type === 1;
  const inner = isText ? m.content : unpack(m.content);
  return {
    // Tin cũ có khi không còn mã chung: dùng mã phía máy gửi, có tiền tố để không lẫn với mã thật.
    msgId: m.msgId === '0' ? `cli:${m.cliMsgId}` : m.msgId, cliMsgId: m.cliMsgId, ts: m.sentAt, msgType: syncMsgType(m.type), ttl: m.ttlMs,
    uidFrom: sender === s.uid ? '0' : sender, idTo: c.group || sender === s.uid ? c.threadId : '0',
    content: isText ? m.content : (isRecord(inner) ? inner : m.attach[0] ?? m.content),
    ...(m.mentions.length > 0 && { mentions: m.mentions.map((x) => ({ ...x, uid: idOfGlobal(x.uid) ?? x.uid })) }),
    ...(m.quote && { quote: { ownerId: idOfGlobal(m.quote.ownerId), globalMsgId: m.quote.msgId, cliMsgId: m.quote.cliMsgId, msg: m.quote.text } }),
  };
}

/** Lấy tin cũ từ điện thoại, hội thoại mới nhất trước. Dừng giữa chừng thì phần đã giao qua onMessages vẫn đúng; chạy lại sẽ giao lại, bên nhận chống trùng bằng msgId. */
export async function syncFromPhone(s: ZaloSession, listener: ZaloListener, crypto: SyncCrypto, opts: PhoneSyncOptions): Promise<PhoneSyncResult> {
  const sync = new PhoneSync(s, listener, crypto, opts);
  const ids = resolver(s);
  const out: PhoneSyncResult = { conversations: 0, messages: 0, unsent: 0, unresolved: 0, failed: [] };
  const byPartition = new Map<string, PhoneConversation>();
  const lost = (partitions: string[], code: string): void => {
    if (partitions.length === 0) out.failed.push({ code });
    for (const p of partitions) { const c = byPartition.get(p); out.failed.push({ code, ...(c && { threadId: c.threadId }) }); }
  };

  const packed = new Map<string, { group: boolean; convId: string; lastAt: number }>();
  for await (const b of sync.ask({ type: 'conversation', queries: [{ partition: '', from: opts.from, to: Number.MAX_SAFE_INTEGER, limit: NO_LIMIT }] }, lost)) {
    for (const c of readConversations(b)) packed.set(`${c.group ? 'group' : 'oneone'}/${c.convId}`, c);
  }
  await ids.load([...packed.values()].map((c) => c.convId));
  for (const [partition, c] of packed) {
    const threadId = ids.get(c.convId);
    if (threadId === undefined) out.unresolved++;
    else byPartition.set(partition, { threadId, group: c.group, lastAt: c.lastAt });
  }

  const newest = [...byPartition.values()].sort((a, b) => b.lastAt - a.lastAt);
  const chosen = new Set((opts.pick === undefined ? newest : await opts.pick(newest)).map((c) => `${c.group ? 'g' : 'u'}${c.threadId}`));
  const wanted = [...byPartition].filter(([, c]) => chosen.has(`${c.group ? 'g' : 'u'}${c.threadId}`)).sort(([, a], [, b]) => b.lastAt - a.lastAt);
  out.conversations = wanted.length;
  const totalBatches = Math.ceil(wanted.length / PER_REQUEST);
  opts.onProgress?.({ phase: 'conversations', conversationsDone: 0, conversationsTotal: wanted.length, messagesSynced: 0, batchIndex: 0, totalBatches });
  const doneThreads = new Set<string>();
  for (let i = 0; i < wanted.length; i += PER_REQUEST) {
    const batchIndex = Math.floor(i / PER_REQUEST) + 1;
    const queries = wanted.slice(i, i + PER_REQUEST).map(([partition, c]) => ({ partition, from: opts.from, to: c.lastAt, limit: NO_LIMIT }));
    for await (const b of sync.ask({ type: 'message', queries }, lost)) {
      const parts = readPartitions(b);
      await ids.load(parts.flatMap((p) => p.messages.flatMap((m) => [m.senderId, m.quote?.ownerId ?? '', ...m.mentions.map((x) => x.uid)])));
      for (const p of parts) {
        const c = byPartition.get(p.id);
        if (c === undefined) { lost([], 'sync_unknown_partition'); continue; }
        doneThreads.add(p.id);
        // 1 gửi hỏng, 2 đang gửi.
        const sent = p.messages.filter((m) => m.status !== 1 && m.status !== 2);
        out.unsent += p.messages.length - sent.length;
        out.unresolved += sent.filter((m) => ids.get(m.senderId) === undefined).length;
        out.messages += sent.length;
        if (sent.length > 0) await opts.onMessages(c, sent.sort((a, z) => a.sentAt - z.sentAt).map((m) => toLive(s, c, p.id.slice(p.id.indexOf('/') + 1), m, ids.get)));
      }
      opts.onProgress?.({ phase: 'messages', conversationsDone: doneThreads.size, conversationsTotal: wanted.length, messagesSynced: out.messages, batchIndex, totalBatches });
    }
  }
  return out;
}
