// Việc trên những tin đã có, và báo đang gõ. Không có lệnh nào ở đây tạo ra tin mới cho khách.
import { ZaloWebError } from './errors.ts';
import { idsOf, numericId, stringifyJson, unpack, type Json } from './json.ts';
import type { MessageRef } from './messages.ts';
import { callService, type ZaloSession } from './session.ts';
import { chatService, target, type Thread } from './thread.ts';

/** Ký hiệu và số loại của từng cảm xúc, theo bảng của Zalo Web. */
export const REACTIONS = {
  heart: ['/-heart', 5], like: ['/-strong', 3], haha: [':>', 0], wow: [':o', 32], cry: [':-((', 2], angry: [':-h', 20], kiss: [':-*', 8], joy: [':\')', 7], shit: ['/-shit', 66],
  rose: ['/-rose', 120], broken_heart: ['/-break', 65], dislike: ['/-weak', 4], love: [';xx', 29], confused: [';-/', 51], wink: [';-)', 45], fade: ['/-fade', 121], sun: ['/-li', 67],
  birthday: ['/-bd', 126], bomb: ['/-bome', 127], ok: ['/-ok', 68], peace: ['/-v', 69], thanks: ['/-thanks', 70], punch: ['/-punch', 71], share: ['/-share', 72], pray: ['_()_', 73],
  no: ['/-no', 131], bad: ['/-bad', 132], love_you: ['/-loveu', 133], sad: ['--b', 1], very_sad: [':((', 16], cool: ['x-)', 21], nerd: ['8-)', 22], big_smile: [';-d', 23],
  sunglasses: ['b-)', 26], neutral: [':--|', 30], sad_face: ['p-(', 35], bye: [':-bye', 36], sleepy: ['|-)', 38], wipe: [':wipe', 39], dig: [':-dig', 42], anguish: ['&-(', 44],
  handclap: [':handclap', 46], angry_face: ['>-|', 47], f_chair: [':-f', 48], l_chair: [':-l', 49], r_chair: [':-r', 50], silent: [';-x', 52], surprise: [':-o', 53],
  embarrassed: [';-s', 54], afraid: [';-a', 60], sad2: [':-<', 61], big_laugh: [':))', 62], rich: ['$-)', 63], beer: ['/-beer', 99],
} as const satisfies Record<string, readonly [icon: string, type: number]>;
export type ReactionName = keyof typeof REACTIONS;

const base = (t: Thread): string => (t.group === true ? '/api/group' : '/api/message');

/** Thả một cảm xúc; null là gỡ hết cảm xúc của mình. */
export async function react(s: ZaloSession, to: Thread, m: Pick<MessageRef, 'msgId' | 'cliMsgId'>, reaction: ReactionName | null): Promise<{ msgIds: string[] }> {
  const [rIcon, rType] = reaction === null ? ['', -1] : REACTIONS[reaction];
  const message = stringifyJson({ rMsg: [{ gMsgID: numericId(m.msgId), cMsgID: numericId(m.cliMsgId), msgType: 1 }], rIcon, rType, source: 6 });
  const r = await callService(s, 'reaction', `${base(to)}/reaction`, { react_list: [{ message, clientId: Date.now() }], ...target(to), ...(to.group === true && { imei: s.deviceId }) });
  return { msgIds: idsOf(unpack(r.msgIds)) };
}

/** Thu hồi tin của chính mình ở cả hai đầu. Zalo báo lại bằng một tin chat.undo qua đường nghe. */
export async function recallMessage(s: ZaloSession, to: Thread, m: Pick<MessageRef, 'msgId' | 'cliMsgId'>): Promise<void> {
  await callService(s, chatService(to), to.group === true ? '/api/group/undomsg' : '/api/message/undo', {
    msgId: m.msgId, clientId: Date.now(), cliMsgIdUndo: m.cliMsgId, ...target(to), ...(to.group === true && { visibility: 0, imei: s.deviceId }),
  });
}

/** Xoá tin ở phía mình; everyone là xoá tin của người khác cho cả nhóm (trưởng, phó nhóm). Tin của mình muốn xoá ở mọi nơi thì dùng recallMessage. */
export async function deleteMessage(s: ZaloSession, to: Thread, m: MessageRef, everyone = false): Promise<void> {
  if (everyone && (to.group !== true || m.senderId === s.uid)) throw new ZaloWebError('bad_input');
  await callService(s, chatService(to), to.group === true ? '/api/group/deletemsg' : '/api/message/delete', {
    ...target(to), cliMsgId: Date.now(), msgs: [{ cliMsgId: m.cliMsgId, globalMsgId: m.msgId, ownerId: m.senderId, destId: to.toId }], onlyMe: everyone ? 0 : 1, ...(to.group !== true && { imei: s.deviceId }),
  });
}

/** Số tin tối đa Zalo nhận trong một lần báo. */
const MAX_RECEIPTS = 50;

function receipts(to: Thread, messages: readonly MessageRef[]): Json[] {
  if (messages.length === 0 || messages.length > MAX_RECEIPTS) throw new ZaloWebError('bad_input');
  // "0" ở nơi nhận là chính tài khoản đang nối. st, at, cmd, ts luôn là 0 trong lời gọi của Zalo Web.
  return messages.map((m) => ({ cmi: m.cliMsgId, gmi: m.msgId, si: m.senderId, di: to.group === true ? to.toId : '0', mt: m.type, st: 0, at: 0, cmd: 0, ts: 0 }));
}

/** Báo đã nhận những tin người khác gửi tới hội thoại này. */
export async function markDelivered(s: ZaloSession, to: Thread, messages: readonly MessageRef[], seen = false): Promise<void> {
  const group = to.group === true;
  const msgInfos = JSON.stringify({ seen: seen ? 1 : 0, data: receipts(to, messages), ...(group && { grid: to.toId }) });
  await callService(s, chatService(to), `${base(to)}/deliveredv2`, { msgInfos, ...(group && { imei: s.deviceId }) });
}

/** Báo đã xem: người gửi thấy ngay. */
export async function markSeen(s: ZaloSession, to: Thread, messages: readonly MessageRef[]): Promise<void> {
  const group = to.group === true;
  const msgInfos = JSON.stringify({ data: receipts(to, messages), [group ? 'grid' : 'senderId']: to.toId });
  await callService(s, chatService(to), `${base(to)}/seenv2`, { msgInfos, ...(group && { imei: s.deviceId }) }, { query: { nretry: 0 } });
}

/** Báo đang gõ, một lần. page: người ở đầu kia là một trang chính thức. */
export async function sendTyping(s: ZaloSession, to: Thread & { page?: boolean }): Promise<void> {
  await callService(s, chatService(to), `${base(to)}/typing`, { ...target(to), ...(to.group !== true && { destType: to.page === true ? 5 : 3 }), imei: s.deviceId });
}
