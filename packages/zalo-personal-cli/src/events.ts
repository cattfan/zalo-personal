// Sự kiện của đường nghe thành đối tượng NDJSON phẳng (một dòng một sự kiện) hoặc một dòng chữ cho người đọc.
// Mỗi sự kiện có type, account và ts (ms lúc in). Không mang cookie, khoá hay deviceId.
import {
  readDirectMessage, readGroupMessage,
  type Json, type ZaloFriendEvent, type ZaloGroupEvent, type ZaloReaction, type ZaloReceipt, type ZaloTyping,
} from '@nextstudio/zalo-personal';
import { clock, plain } from './output.ts';

export interface MessageEvent {
  type: 'message';
  account: string;
  group: boolean;
  /** Người ở đầu kia (1-1) hoặc nhóm: dùng làm --to của lệnh send. */
  threadId: string;
  msgId: string;
  cliMsgId?: string;
  /** Mã người gửi; là uid của chính tài khoản khi fromMe. */
  senderId?: string;
  senderName?: string;
  fromMe: boolean;
  sentAt: number;
  /** Loại tin theo Zalo: webchat (chữ), chat.photo, chat.sticker, share.file… */
  msgType: string;
  /** Có khi tin là chữ. */
  text?: string;
  content: unknown;
  quote?: unknown;
  mentions?: unknown;
  /** Có thì đây là lệnh thu hồi tin mang mã này. */
  recalls?: string;
}

export function messageEvent(account: string, ownUid: string, raw: Json, group: boolean): MessageEvent | undefined {
  if (group) {
    const m = readGroupMessage(raw);
    if (m === undefined) return undefined;
    return {
      type: 'message', account, group: true, threadId: m.groupId, msgId: m.msgId, cliMsgId: m.cliMsgId, senderId: m.senderId ?? ownUid, senderName: m.senderName,
      fromMe: m.fromMe, sentAt: m.sentAt, msgType: m.type, text: typeof m.content === 'string' ? m.content : undefined, content: m.content, quote: m.quote,
      mentions: m.mentions.length > 0 ? m.mentions : undefined, recalls: m.recalls,
    };
  }
  const m = readDirectMessage(raw);
  if (m === undefined) return undefined;
  return {
    type: 'message', account, group: false, threadId: m.peerId, msgId: m.msgId, cliMsgId: m.cliMsgId, senderId: m.fromMe ? ownUid : m.peerId, senderName: m.senderName,
    fromMe: m.fromMe, sentAt: m.sentAt, msgType: m.type, text: typeof m.content === 'string' ? m.content : undefined, content: m.content, quote: m.quote, recalls: m.recalls,
  };
}

export function messageLine(e: MessageEvent): string {
  const who = e.fromMe ? 'me' : plain(e.senderName ?? e.senderId);
  const body = e.recalls !== undefined ? `(recalled ${e.recalls})` : e.text !== undefined ? plain(e.text) : `[${e.msgType}]`;
  return `${clock(e.sentAt)}  ${e.group ? 'group ' : ''}${e.threadId}  ${who}: ${body}`;
}

export const reactionEvent = (account: string, r: ZaloReaction) => ({
  type: 'reaction' as const, account, group: r.group, threadId: r.threadId, userId: r.userId, fromMe: r.fromMe, icon: r.icon, reactionType: r.type, targets: r.targets, at: r.at,
});
export const reactionLine = (r: ZaloReaction): string =>
  `${clock(r.at ?? Date.now())}  ${r.group ? 'group ' : ''}${r.threadId}  ${r.fromMe ? 'me' : plain(r.userId)} ${r.icon === '' ? 'removed a reaction' : `reacted ${plain(r.icon)}`} on ${r.targets.map((t) => t.msgId).join(', ')}`;

export const receiptEvent = (account: string, r: ZaloReceipt) => ({
  type: 'receipt' as const, account, kind: r.kind, group: r.group, threadId: r.threadId, msgId: r.msgId, userIds: r.userIds,
});
export const receiptLine = (r: ZaloReceipt): string => `${clock(Date.now())}  ${r.group ? 'group ' : ''}${r.threadId}  ${r.kind} ${r.msgId}`;

export const typingEvent = (account: string, t: ZaloTyping) => ({ type: 'typing' as const, account, group: t.group, threadId: t.threadId, userId: t.userId });

export const groupEvent = (account: string, g: ZaloGroupEvent) => ({ ...g, type: 'group_event' as const, account });
export const groupLine = (g: ZaloGroupEvent): string =>
  `${clock(g.at ?? Date.now())}  group ${g.groupId}  ${plain(g.act)}${g.members.length > 0 ? ` ${g.members.map((m) => plain(m.name ?? m.id)).join(', ')}` : ''}`;

export const friendEvent = (account: string, f: ZaloFriendEvent) => ({ ...f, type: 'friend_event' as const, account });
export const friendLine = (f: ZaloFriendEvent): string => `${clock(Date.now())}  friend ${plain(f.act)} ${f.userIds.join(', ')}`;
