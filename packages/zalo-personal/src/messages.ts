import { ZaloWebError } from './errors.ts';
import { defined, idOf, isRecord, numberOf, recordOf, recordsOf, textOf, unpack, type Json } from './json.ts';

/** Tin được trích dẫn, như Zalo chép vào tin trả lời. */
export interface QuotedMessage { msgId?: string; senderId?: string; text?: string }

export interface DirectMessage {
  msgId: string;
  cliMsgId?: string;
  /** Người ở đầu kia của hội thoại. */
  peerId: string;
  fromMe: boolean;
  /** ms */
  sentAt: number;
  type: string;
  senderName?: string;
  /** Có thì đây là lệnh thu hồi tin mang mã này. */
  recalls?: string;
  quote?: QuotedMessage;
  content: unknown;
}

export interface Mention { userId: string; pos: number; len: number }
export interface GroupMessage extends Omit<DirectMessage, 'peerId'> {
  groupId: string;
  /** Không có khi tin là của chính tài khoản đang nối. */
  senderId?: string;
  /** userId là 'all' khi nhắc cả nhóm. */
  mentions: Mention[];
}

const recallOf = (content: unknown): string | undefined => (isRecord(content) && 'deleteMsg' in content ? idOf(content.globalMsgId) : undefined);
function quoteOf(v: unknown): QuotedMessage | undefined {
  return isRecord(v) ? defined({ msgId: idOf(v.globalMsgId), senderId: idOf(v.ownerId), text: textOf(v.msg) }) : undefined;
}

/** Tin 1-1 ở dạng gọn. "0" là chính tài khoản đang nối. Thiếu mã, thiếu người hay thiếu giờ thì undefined: không đoán. */
export function readDirectMessage(m: Json): DirectMessage | undefined {
  const msgId = idOf(m.msgId);
  const from = idOf(m.uidFrom);
  const peerId = from ?? idOf(m.idTo);
  const sentAt = numberOf(m.ts);
  if (msgId === undefined || peerId === undefined || sentAt === undefined || m.uidFrom === undefined) return undefined;
  return defined({
    msgId, peerId, fromMe: from === undefined, sentAt, type: textOf(m.msgType) ?? 'unknown', content: m.content,
    cliMsgId: idOf(m.cliMsgId), senderName: textOf(m.dName), recalls: recallOf(m.content), quote: quoteOf(m.quote),
  });
}

/** Tin nhóm ở dạng gọn; cùng luật với tin 1-1. idTo luôn là nhóm. */
export function readGroupMessage(m: Json): GroupMessage | undefined {
  const msgId = idOf(m.msgId);
  const groupId = idOf(m.idTo);
  const sentAt = numberOf(m.ts);
  if (msgId === undefined || groupId === undefined || sentAt === undefined || m.uidFrom === undefined) return undefined;
  const senderId = idOf(m.uidFrom);
  const mentions = recordsOf(m.mentions).flatMap((x): Mention[] => {
    const userId = idOf(x.uid);
    const [pos, len] = [numberOf(x.pos), numberOf(x.len)];
    return userId === undefined || pos === undefined || len === undefined ? [] : [{ userId: userId === '-1' ? 'all' : userId, pos, len }];
  });
  return defined({
    msgId, groupId, senderId, fromMe: senderId === undefined, sentAt, type: textOf(m.msgType) ?? 'unknown', content: m.content, mentions,
    cliMsgId: idOf(m.cliMsgId), senderName: textOf(m.dName), recalls: recallOf(m.content), quote: quoteOf(m.quote),
  });
}

/** Thứ mà mọi lệnh trên một tin đã có đòi: thả cảm xúc, thu hồi, xoá, đã xem. senderId là mã thật, kể cả khi là tin của mình. */
export interface MessageRef { msgId: string; cliMsgId: string; senderId: string; type: string }
/** Thêm phần cần để trích dẫn. */
export interface QuotableMessage extends MessageRef { sentAt: number; content: unknown; ttlMs?: number; propertyExt?: unknown }

/** Dựng từ tin nguyên dạng Zalo gửi, 1-1 hay nhóm. Thiếu mã nào thì undefined. */
export function messageRef(ownUid: string, m: Json): QuotableMessage | undefined {
  const [msgId, cliMsgId, sentAt] = [idOf(m.msgId), idOf(m.cliMsgId), numberOf(m.ts)];
  if (msgId === undefined || cliMsgId === undefined || sentAt === undefined || m.uidFrom === undefined) return undefined;
  return defined({ msgId, cliMsgId, senderId: idOf(m.uidFrom) ?? ownUid, type: textOf(m.msgType) ?? 'webchat', sentAt, content: m.content, ttlMs: numberOf(m.ttl), propertyExt: m.propertyExt ?? undefined });
}

/** Mã loại tin mà lệnh trích dẫn dùng. Loại lạ tính là tin chữ, như Zalo Web. */
const CLIENT_TYPES: Record<string, number> = {
  webchat: 1, 'chat.voice': 31, 'chat.photo': 32, 'chat.sticker': 36, 'chat.doodle': 37, 'chat.recommended': 38, 'chat.link': 38, 'chat.location.new': 43, 'chat.video.msg': 44, 'share.file': 46, 'chat.gif': 49,
};

/** Chiều ngược lại, cho tin lấy từ điện thoại. Loại lạ giữ số để còn nhận ra. */
export const typeOfClientType = (n: number): string => (n === 38 ? 'chat.recommended' : Object.keys(CLIENT_TYPES).find((k) => CLIENT_TYPES[k] === n) ?? `sync.${n}`);

/** Tham số trích dẫn của lệnh gửi chữ. Zalo không nhận trích dẫn bình chọn. */
export function quoteParams(q: QuotableMessage, group: boolean): Json {
  const text = typeof q.content === 'string';
  if (q.type === 'group.poll' || (q.type === 'webchat' && !text)) throw new ZaloWebError('bad_input');
  const content = recordOf(q.content);
  const todo = q.type === 'chat.todo';
  const attach = text ? q.propertyExt
    : todo ? { properties: { color: 0, size: 0, type: 0, subType: 0, ext: '{"shouldParseLinkOrContact":0}' } }
    : { ...content, thumbUrl: content.thumb, oriUrl: content.href, normalUrl: content.href };
  return {
    qmsgOwner: q.senderId, qmsgId: q.msgId, qmsgCliId: q.cliMsgId, qmsgType: CLIENT_TYPES[q.type] ?? 1, qmsgTs: String(q.sentAt), qmsgTTL: q.ttlMs ?? 0,
    qmsg: text ? q.content : todo ? textOf(recordOf(recordOf(unpack(content.params)).item).content) ?? '' : '',
    ...(group && attach !== undefined ? { qmsgAttach: JSON.stringify(attach) } : {}),
  };
}
