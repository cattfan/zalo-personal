// Đọc hai loại gói protobuf mà điện thoại gửi khi lấy tin: danh sách hội thoại và tin. Trường không biết thì bỏ qua. Mã 64 bit giữ dạng chuỗi.
import { ZaloWebError } from './errors.ts';
import type { Json } from './json.ts';

/** convId và mọi mã người ở đây là mã dùng chung, phải đổi qua decryptGlobalIds mới ra mã thường gặp. */
export interface PackedConversation { convId: string; group: boolean; lastAt: number }
export interface PackedMessage { senderId: string; msgId: string; cliMsgId: string; status: number; type: number; sentAt: number; content: string; attach: Json[]; mentions: { uid: string; pos: number; len: number }[]; quote?: { ownerId: string; msgId: string; cliMsgId: string; text: string }; ttlMs: number }
/** id: "oneone/<convId>" hoặc "group/<convId>". */
export interface PackedPartition { id: string; messages: PackedMessage[] }

const broken = (): ZaloWebError => new ZaloWebError('sync_bad_data');

class Field {
  readonly no: number;
  readonly #value: bigint | Uint8Array;
  constructor(no: number, value: bigint | Uint8Array) { this.no = no; this.#value = value; }
  get bytes(): Uint8Array { if (typeof this.#value === 'bigint') throw broken(); return this.#value; }
  get text(): string { return Buffer.from(this.bytes).toString('utf8'); }
  get #int(): bigint { if (typeof this.#value !== 'bigint') throw broken(); return this.#value; }
  get number(): number { return Number(this.#int); }
  get int32(): number { return Number(BigInt.asIntN(32, this.#int)); }
  get id(): string { return String(BigInt.asIntN(64, this.#int)); }
}

function* fieldsOf(buf: Uint8Array): Generator<Field> {
  let at = 0;
  const varint = (): bigint => {
    let v = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      const b = buf[at++];
      if (b === undefined) throw broken();
      v |= BigInt(b & 0x7f) << shift;
      if (b < 0x80) return v;
    }
    throw broken();
  };
  while (at < buf.length) {
    const tag = Number(varint());
    const [no, wire] = [Math.floor(tag / 8), tag % 8];
    if (wire === 0) yield new Field(no, varint());
    else if (wire === 2) {
      const end = Number(varint()) + at;
      if (end > buf.length) throw broken();
      yield new Field(no, buf.subarray(at, (at = end)));
    } else if (wire === 1 || wire === 5) at += wire === 1 ? 8 : 4;
    else throw broken();
  }
}

function conversation(b: Uint8Array): PackedConversation {
  const c: PackedConversation = { convId: '', group: false, lastAt: 0 };
  for (const f of fieldsOf(b)) {
    if (f.no === 1) c.convId = f.text;
    else if (f.no === 2) c.group = f.number === 2;
    else if (f.no === 4) c.lastAt = f.number;
  }
  return c;
}

const ATTACH: Record<number, string> = { 1: 'type', 2: 'extInfo', 3: 'action', 4: 'params', 5: 'title', 6: 'href', 7: 'thumb', 8: 'description', 9: 'catId', 10: 'id', 11: 'childnumber' };
function attachment(b: Uint8Array): Json {
  const a: Json = {};
  for (const f of fieldsOf(b)) {
    const name = ATTACH[f.no];
    if (name !== undefined) a[name] = f.no >= 9 ? f.int32 : f.text;
  }
  return a;
}

function mention(b: Uint8Array): PackedMessage['mentions'][number] {
  const m = { uid: '', pos: 0, len: 0 };
  for (const f of fieldsOf(b)) {
    if (f.no === 1) m.uid = f.text;
    else if (f.no === 2) m.pos = f.int32;
    else if (f.no === 3) m.len = f.int32;
  }
  return m;
}

function quote(b: Uint8Array): NonNullable<PackedMessage['quote']> {
  const q = { ownerId: '', msgId: '0', cliMsgId: '0', text: '' };
  for (const f of fieldsOf(b)) {
    if (f.no === 2) q.ownerId = f.text;
    else if (f.no === 5) q.cliMsgId = f.id;
    else if (f.no === 6) q.msgId = f.id;
    else if (f.no === 7) q.text = f.text;
  }
  return q;
}

function message(b: Uint8Array): PackedMessage {
  const m: PackedMessage = { senderId: '', msgId: '0', cliMsgId: '0', status: 0, type: 0, sentAt: 0, content: '', attach: [], mentions: [], ttlMs: 0 };
  for (const f of fieldsOf(b)) {
    if (f.no === 1) m.senderId = f.text;
    else if (f.no === 2) m.cliMsgId = f.id;
    else if (f.no === 3) m.status = f.number;
    else if (f.no === 4) m.type = f.int32;
    else if (f.no === 5) m.sentAt = f.number;
    else if (f.no === 6) m.msgId = f.id;
    else if (f.no === 7) m.content = f.text;
    else if (f.no === 8) for (const x of fieldsOf(f.bytes)) {
      if (x.no === 1) m.attach.push(attachment(x.bytes));
      else if (x.no === 2) m.mentions.push(mention(x.bytes));
      else if (x.no === 4) m.quote = quote(x.bytes);
      else if (x.no === 6) m.ttlMs = x.number;
    }
  }
  return m;
}

export const readConversations = (b: Uint8Array): PackedConversation[] => [...fieldsOf(b)].filter((f) => f.no === 2).map((f) => conversation(f.bytes)).filter((c) => c.convId !== '');

export const readPartitions = (b: Uint8Array): PackedPartition[] => [...fieldsOf(b)].filter((f) => f.no === 2).map((f) => {
  const p: PackedPartition = { id: '', messages: [] };
  for (const x of fieldsOf(f.bytes)) {
    if (x.no === 1) p.id = x.text;
    else if (x.no === 2) p.messages.push(message(x.bytes));
  }
  return p;
});
