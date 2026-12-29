// Bộ đệm vòng trong bộ nhớ cho tin mới nhận qua đường nghe: tác tử xem được hội thoại gần đây mà không có gì ghi xuống đĩa.
// Giữ cả bản thô (để trích dẫn, thả cảm xúc, thu hồi) lẫn bản gọn trả cho client. Đóng máy chủ là xoá sạch.
import { readDirectMessage, readGroupMessage, type Json, type Mention, type QuotedMessage } from '@nextstudio/zalo-personal';

export interface MessageView {
  kind: 'direct' | 'group';
  /** Người ở đầu kia (1-1) hoặc mã nhóm: dùng làm toId khi trả lời. */
  threadId: string;
  msgId: string;
  cliMsgId?: string;
  /** Không có khi là tin của chính tài khoản. */
  senderId?: string;
  senderName?: string;
  fromMe: boolean;
  /** ms */
  sentAt: number;
  sentAtIso: string;
  type: string;
  /** Tin chữ. */
  text?: string;
  /** Nội dung không phải chữ (ảnh, tệp, sticker, link…), nguyên dạng Zalo gửi hoặc { truncated } khi quá lớn. */
  attachment?: unknown;
  quote?: QuotedMessage;
  mentions?: Mention[];
  /** Đây là lệnh thu hồi tin mang mã này. */
  recalls?: string;
  /** Tin này đã bị thu hồi. */
  recalled?: boolean;
}

export interface BufferEntry {
  readonly view: MessageView;
  readonly raw: Json;
}

export interface MessageFilter {
  peerId?: string;
  groupId?: string;
  limit?: number;
  includeOwn?: boolean;
}

const MAX_ATTACHMENT_CHARS = 4_000;

function attachmentOf(content: unknown): unknown {
  if (content === undefined || content === null) return undefined;
  try {
    const text = JSON.stringify(content);
    if (text === undefined) return undefined;
    return text.length <= MAX_ATTACHMENT_CHARS ? content : { truncated: true, chars: text.length };
  } catch {
    return { truncated: true };
  }
}

const isoOf = (ms: number): string => {
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
};

/** Bỏ các khoá undefined để JSON trả về gọn và so sánh trong test dễ. */
function compact<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

const bodyOf = (content: unknown): { text?: string; attachment?: unknown } =>
  (typeof content === 'string' ? { text: content } : { attachment: attachmentOf(content) });

export function directMessageView(raw: Json): MessageView | undefined {
  const m = readDirectMessage(raw);
  if (m === undefined) return undefined;
  return compact<MessageView>({
    kind: 'direct', threadId: m.peerId, msgId: m.msgId, cliMsgId: m.cliMsgId,
    senderId: m.fromMe ? undefined : m.peerId, senderName: m.fromMe ? undefined : m.senderName, fromMe: m.fromMe,
    sentAt: m.sentAt, sentAtIso: isoOf(m.sentAt), type: m.type, ...bodyOf(m.content), quote: m.quote, recalls: m.recalls,
  });
}

export function groupMessageView(raw: Json): MessageView | undefined {
  const m = readGroupMessage(raw);
  if (m === undefined) return undefined;
  return compact<MessageView>({
    kind: 'group', threadId: m.groupId, msgId: m.msgId, cliMsgId: m.cliMsgId,
    senderId: m.senderId, senderName: m.fromMe ? undefined : m.senderName, fromMe: m.fromMe,
    sentAt: m.sentAt, sentAtIso: isoOf(m.sentAt), type: m.type, ...bodyOf(m.content), quote: m.quote,
    mentions: m.mentions.length > 0 ? m.mentions : undefined, recalls: m.recalls,
  });
}

/** Bộ đệm vòng cố định sức chứa; đầy thì bỏ tin cũ nhất. capacity 0: không giữ gì. */
export class MessageBuffer {
  readonly capacity: number;
  readonly #slots: (BufferEntry | undefined)[];
  #start = 0;
  #size = 0;
  #received = 0;
  #dropped = 0;

  constructor(capacity: number) {
    this.capacity = Number.isFinite(capacity) ? Math.max(0, Math.trunc(capacity)) : 0;
    this.#slots = new Array<BufferEntry | undefined>(this.capacity).fill(undefined);
  }

  get size(): number { return this.#size; }
  /** Số tin hợp lệ đã nhận kể từ lúc chạy (kể cả tin đã bị đẩy ra). */
  get received(): number { return this.#received; }
  /** Số tin bị đẩy ra vì đầy. */
  get dropped(): number { return this.#dropped; }

  /** Nhận một lô tin thô từ đường nghe; trả số tin đã giữ. Tin trùng mã (vd: sau khi nối lại) bị bỏ qua. */
  add(raws: readonly Json[], group: boolean): number {
    let kept = 0;
    for (const raw of raws) {
      const view = group ? groupMessageView(raw) : directMessageView(raw);
      if (view === undefined) continue;
      if (this.find(view.msgId) !== undefined) continue;
      if (view.recalls !== undefined) {
        const target = this.find(view.recalls);
        if (target !== undefined) target.view.recalled = true;
      }
      this.#received++;
      if (this.capacity === 0) continue;
      const entry: BufferEntry = { view, raw };
      if (this.#size < this.capacity) {
        this.#slots[(this.#start + this.#size) % this.capacity] = entry;
        this.#size++;
      } else {
        this.#slots[this.#start] = entry;
        this.#start = (this.#start + 1) % this.capacity;
        this.#dropped++;
      }
      kept++;
    }
    return kept;
  }

  *#newestFirst(): Generator<BufferEntry> {
    for (let i = this.#size - 1; i >= 0; i--) {
      const entry = this.#slots[(this.#start + i) % this.capacity];
      if (entry !== undefined) yield entry;
    }
  }

  find(msgId: string): BufferEntry | undefined {
    for (const entry of this.#newestFirst()) if (entry.view.msgId === msgId) return entry;
    return undefined;
  }

  /** Tin khớp bộ lọc, cũ trước mới sau, tối đa limit tin mới nhất. */
  list(filter: MessageFilter = {}): MessageView[] {
    const limit = Math.max(0, filter.limit ?? 20);
    const out: MessageView[] = [];
    for (const { view } of this.#newestFirst()) {
      if (out.length >= limit) break;
      if (filter.peerId !== undefined && (view.kind !== 'direct' || view.threadId !== filter.peerId)) continue;
      if (filter.groupId !== undefined && (view.kind !== 'group' || view.threadId !== filter.groupId)) continue;
      if (filter.includeOwn === false && view.fromMe) continue;
      out.push({ ...view });
    }
    return out.reverse();
  }

  clear(): void {
    this.#slots.fill(undefined);
    this.#start = 0;
    this.#size = 0;
  }
}
