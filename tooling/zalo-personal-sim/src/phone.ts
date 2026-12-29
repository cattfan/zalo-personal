// Điện thoại giả: giữ tin cũ và trả lời lệnh đồng bộ tin nhắn theo đúng thứ tự và định dạng gói của Zalo Web. Gói không mã hoá: đi cùng mô-đun giả ở wasm.ts.
import * as zlib from 'node:zlib';
import type { Json } from '@nextstudio/zalo-personal';

/** zstd của node:zlib chỉ có từ Node 22.15 và 23.8. */
export const simHasZstd = typeof (zlib as Partial<typeof zlib>).zstdCompressSync === 'function';

/** Khung zstd hợp lệ chỉ gồm khối thô (không nén), bộ giải nén zstd nào cũng mở được: để điện thoại giả vẫn gửi đúng định dạng trên runtime không có zstd. */
export function zstdStored(data: Buffer): Buffer {
  const BLOCK = 128 * 1024;
  // Magic, Frame_Header_Descriptor 0 (không ghi cỡ nội dung, không checksum), Window_Descriptor 2^17 = 128 KiB.
  const parts: Buffer[] = [Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x38])];
  let at = 0;
  do {
    const size = Math.min(BLOCK, data.length - at);
    // Block_Header 3 byte: Last_Block (bit 0), Block_Type 0 = Raw (bit 1-2), Block_Size (bit 3-23).
    const header = (size << 3) | (at + size >= data.length ? 1 : 0);
    parts.push(Buffer.from([header & 0xff, (header >> 8) & 0xff, (header >> 16) & 0xff]), data.subarray(at, at + size));
    at += size;
  } while (at < data.length);
  return Buffer.concat(parts);
}

const zstdCompressSync = (b: Buffer): Buffer => (simHasZstd ? zlib.zstdCompressSync(b) : zstdStored(b));

type Value = string | number | bigint | Buffer;
/** Một gói protobuf từ các cặp [số trường, giá trị]: chuỗi và Buffer là trường có độ dài, số là varint. */
export function pack(...fields: [no: number, value: Value | undefined][]): Buffer {
  const varint = (n: bigint): Buffer => { const out: number[] = []; let v = BigInt.asUintN(64, n); do { out.push(Number(v & 0x7fn) | (v > 0x7fn ? 0x80 : 0)); v >>= 7n; } while (v > 0n); return Buffer.from(out); };
  return Buffer.concat(fields.flatMap(([no, v]) => {
    if (v === undefined) return [];
    if (typeof v === 'number' || typeof v === 'bigint') return [varint(BigInt(no * 8)), varint(BigInt(v))];
    const b = Buffer.from(v as string);
    return [varint(BigInt(no * 8 + 2)), varint(BigInt(b.length)), b];
  }));
}

export interface PhoneMessage { id?: string; cid: string; from: string; at: number; type?: number; status?: number; text: string; meta?: Buffer }
export interface PhoneThread { id: string; group?: boolean; messages: PhoneMessage[] }

/** Mã dùng chung của một mã thật. Mã bắt đầu bằng "LOST" thì Zalo không đổi lại được. */
export const noised = (id: string): string => (id.startsWith('LOST') ? id : `NOISE-${id}`);
export const denoised = (id: string): string | undefined => (id.startsWith('NOISE-') ? id.slice(6) : id.startsWith('LOST') ? '' : undefined);

const file = (...chunks: Buffer[]): Buffer => Buffer.concat(chunks.flatMap((c) => { const n = Buffer.alloc(4); n.writeUInt32LE(c.length); return [n, c]; }));
const partitionOf = (t: PhoneThread): string => `${t.group === true ? 'group' : 'oneone'}/${noised(t.id)}`;
const lastOf = (t: PhoneThread): PhoneMessage | undefined => t.messages.at(-1);

export class SimPhone {
  threads: PhoneThread[] = [];
  /** Trạng thái báo trước khi gửi: 1 đang mở, 2 ở nền, 3 đang hỏi, 4 đồng ý, 6 từ chối, 8 bận… Rỗng: điện thoại im lặng. */
  status: number[] = [1, 3, 4];
  /** Mã lỗi Zalo trả ngay ở lệnh xin. */
  refuse = 0;
  /** Hội thoại (mã thật) mà điện thoại báo không gửi được. */
  broken = new Set<string>();
  /** Hội thoại (mã thật) có tệp hỏng. */
  garbled = new Set<string>();
  /** Báo danh sách rồi không gửi gì nữa. */
  stall = false;
  readonly requests: Json[] = [];
  readonly disposed: Json[] = [];
  woken = 0;
  readonly #files = new Map<string, Buffer>();

  download(path: string): Buffer | undefined { return this.#files.get(path); }

  /** Lệnh tới từ đường nghe; push gửi việc về, reply trả lời lệnh. */
  handle(cmd: number, data: Json, push: (event: Json) => void, reply: (body: Json) => void): void {
    if (cmd === 591) { this.disposed.push(data); reply({}); return; }
    if (cmd === 592) { this.woken++; reply({}); this.status = [1, 3, 4]; this.#serve(data, push); return; }
    this.requests.push(data);
    reply({ err: this.refuse });
    if (this.refuse === 0) this.#serve(data, push);
  }

  #serve(data: Json, push: (event: Json) => void): void {
    const syncId = data.syncId as string;
    const ask = (data.req ?? this.requests.at(-1)?.req) as { type: string; queries: { partition: string; from: number; to: number }[] };
    const send = (act: string, body: Json): void => { push({ act_type: 'transfer_sync2', act, data: JSON.stringify({ syncId, ...body }) }); };
    const statuses = typeof data.tempKey === 'string' && data.tempKey !== '' ? [1, 5] : this.status;
    for (const status of statuses) send('transfer_status', { status });
    if (this.stall || (!statuses.includes(4) && !statuses.includes(5))) return;
    const put = (name: string, body: Buffer): string => { const path = `/${syncId}/${name}`; this.#files.set(path, body); return `https://transfersync.zaloapp.com${path}`; };

    const parts: { scopes: string[]; body?: Buffer }[] = [];
    if (ask.type === 'conversation') {
      const from = ask.queries[0]?.from ?? 0;
      const list = this.threads.filter((t) => (lastOf(t)?.at ?? 0) >= from).map((t): [number, Buffer] => [2, pack([1, noised(t.id)], [2, t.group === true ? 2 : 1], [3, 1], [4, lastOf(t)?.at], [5, BigInt(lastOf(t)?.id ?? 0)], [6, BigInt(lastOf(t)?.cid ?? 0)])]);
      parts.push({ scopes: [''], body: file(zstdCompressSync(pack([1, 1], ...list))) });
    } else {
      for (const q of ask.queries) {
        const t = this.threads.find((x) => partitionOf(x) === q.partition);
        if (t === undefined) continue;
        if (this.broken.has(t.id)) { parts.push({ scopes: [q.partition] }); continue; }
        const messages = t.messages.filter((m) => m.at >= q.from && m.at <= q.to).map((m): [number, Buffer] => [2, pack([1, noised(m.from)], [2, BigInt(m.cid)], [3, m.status ?? 5], [4, m.type ?? 1], [5, m.at], [6, m.id === undefined ? undefined : BigInt(m.id)], [7, m.text], [8, m.meta])]);
        const chunk = zstdCompressSync(pack([1, 1], [2, pack([1, q.partition], ...messages)]));
        parts.push({ scopes: [q.partition], body: this.garbled.has(t.id) ? Buffer.from('hong') : file(chunk) });
      }
    }
    // Gói khoá tới sau cùng: người nhận phải tự xếp lại. Zalo thật gửi isLast là số 1/0 (không phải boolean).
    parts.forEach((p, i) => { send(p.body === undefined ? 'transfer_error' : 'upload_batch', { idx: i + 1, isLast: i === parts.length - 1 ? 1 : 0, err: 0, ...(p.body === undefined ? { errorCode: 7 } : { msgUrl: put(String(i + 1), p.body) }), batchType: 1, scopes: p.scopes.map((partition) => ({ partition })) }); });
    send('upload_batch', { idx: 0, isLast: parts.length === 0 ? 1 : 0, err: 0, msgUrl: put('0', file(zstdCompressSync(Buffer.alloc(0)))), batchType: 2, scopes: [] });
  }
}
