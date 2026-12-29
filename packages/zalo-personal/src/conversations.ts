// Cách hội thoại nằm trong danh sách: ghim, ẩn, tắt báo, lưu trữ, chưa đọc, tự xoá, xoá, báo xấu.
import { createHash } from 'node:crypto';
import { ZaloWebError } from './errors.ts';
import { flagOf, idOf, numberOf, recordOf, recordsOf, textsOf, unpack, type Json } from './json.ts';
import type { MessageRef } from './messages.ts';
import { callService, getService, type ZaloSession } from './session.ts';
import { chatService, target, type Thread } from './thread.ts';

const threadOf = (id: string | undefined, group: boolean): Thread[] => (id === undefined ? [] : [group ? { toId: id, group } : { toId: id }]);

// ---- Ghim: "u…" là người, "g…" là nhóm ----

export async function listPinned(s: ZaloSession): Promise<Thread[]> {
  return textsOf((await getService(s, 'conversation', '/api/pinconvers/list', { imei: s.deviceId })).conversations).flatMap((c) => threadOf(idOf(c.slice(1)), c.startsWith('g')));
}
export async function setPinned(s: ZaloSession, threads: readonly Thread[], pinned: boolean): Promise<void> {
  await callService(s, 'conversation', '/api/pinconvers/updatev2', { actionType: pinned ? 1 : 2, conversations: threads.map((t) => `${t.group === true ? 'g' : 'u'}${t.toId}`) });
}

// ---- Ẩn sau mã PIN ----

/** Zalo trả kèm MD5 của mã PIN bốn số, dò ngược ra ngay được: không đọc. */
export async function listHidden(s: ZaloSession): Promise<Thread[]> {
  return recordsOf((await getService(s, 'conversation', '/api/hiddenconvers/get-all', { imei: s.deviceId })).threads).flatMap((t) => threadOf(idOf(t.thread_id), flagOf(t.is_group)));
}
export async function setHidden(s: ZaloSession, threads: readonly Thread[], hidden: boolean): Promise<void> {
  if (threads.length === 0) throw new ZaloWebError('bad_input');
  const list = JSON.stringify(threads.map((t) => ({ thread_id: t.toId, is_group: t.group === true ? 1 : 0 })));
  await callService(s, 'conversation', '/api/hiddenconvers/add-remove', { add_threads: hidden ? list : '[]', del_threads: hidden ? '[]' : list, imei: s.deviceId });
}
export async function setHiddenPin(s: ZaloSession, pin: string): Promise<void> {
  if (!/^\d{4}$/.test(pin)) throw new ZaloWebError('bad_input');
  await getService(s, 'conversation', '/api/hiddenconvers/update-pin', { new_pin: createHash('md5').update(pin).digest('hex'), imei: s.deviceId });
}
/** Bỏ mã PIN. Ứng dụng Zalo xoá luôn các hội thoại đang ẩn khi làm việc này: hỏi lại người dùng trước. */
export async function resetHiddenPin(s: ZaloSession): Promise<void> {
  await getService(s, 'conversation', '/api/hiddenconvers/reset', {});
}

// ---- Tắt báo ----

/** seconds -1 là tắt mãi. startedAt tính bằng giây. */
export interface MutedThread extends Thread { seconds: number; startedAt: number }
export async function listMuted(s: ZaloSession): Promise<MutedThread[]> {
  const r = await getService(s, 'profile', '/api/social/profile/getmute', { imei: s.deviceId });
  const read = (list: unknown, group: boolean): MutedThread[] => recordsOf(list).flatMap((m) => threadOf(idOf(m.id), group).map((t) => ({ ...t, seconds: numberOf(m.duration) ?? -1, startedAt: numberOf(m.startTime) ?? 0 })));
  return [...read(r.chatEntries, false), ...read(r.groupChatEntries, true)];
}
/** seconds: -1 là tắt mãi, null là bật lại. */
export async function setMuted(s: ZaloSession, t: Thread, seconds: number | null): Promise<void> {
  await callService(s, 'profile', '/api/social/profile/setmute', {
    toid: t.toId, duration: seconds ?? -1, action: seconds === null ? 3 : 1, startTime: Math.floor(Date.now() / 1000), muteType: t.group === true ? 2 : 1, imei: s.deviceId,
  });
}

// ---- Lưu trữ ----

export async function listArchived(s: ZaloSession): Promise<Thread[]> {
  return recordsOf((await getService(s, 'label', '/api/archivedchat/list', { version: 1, imei: s.deviceId })).items).flatMap((i) => threadOf(idOf(i.id), flagOf(i.type)));
}
export async function setArchived(s: ZaloSession, threads: readonly Thread[], archived: boolean): Promise<void> {
  await callService(s, 'label', '/api/archivedchat/update', { actionType: archived ? 0 : 1, ids: threads.map((t) => ({ id: t.toId, type: t.group === true ? 1 : 0 })), imei: s.deviceId, version: Date.now() });
}

// ---- Đánh dấu chưa đọc ----

export async function listUnreadMarks(s: ZaloSession): Promise<(Thread & { at: number })[]> {
  const data = recordOf(unpack((await getService(s, 'conversation', '/api/conv/getUnreadMark', {})).data));
  const read = (list: unknown, group: boolean) => recordsOf(list).flatMap((m) => threadOf(idOf(m.id), group).map((t) => ({ ...t, at: numberOf(m.ts) ?? 0 })));
  return [...read(data.convsUser, false), ...read(data.convsGroup, true)];
}
export async function addUnreadMark(s: ZaloSession, t: Thread): Promise<void> {
  const ts = Date.now();
  const list = [{ id: t.toId, cliMsgId: String(ts), fromUid: '0', ts }];
  await callService(s, 'conversation', '/api/conv/addUnreadMark', { param: JSON.stringify({ convsUser: t.group === true ? [] : list, convsGroup: t.group === true ? list : [], imei: s.deviceId }) });
}
export async function removeUnreadMark(s: ZaloSession, t: Thread): Promise<void> {
  const [here, other] = t.group === true ? ['convsGroup', 'convsUser'] : ['convsUser', 'convsGroup'];
  await callService(s, 'conversation', '/api/conv/removeUnreadMark', { param: JSON.stringify({ [here]: [t.toId], [other]: [], [`${here}Data`]: [{ id: t.toId, ts: Date.now() }], [`${other}Data`]: [] }) });
}

// ---- Tin tự xoá ----

const DAY = 86_400_000;
export type AutoDeleteDays = 0 | 1 | 7 | 14;
export async function listAutoDelete(s: ZaloSession): Promise<(Thread & { ttlMs: number })[]> {
  return recordsOf((await getService(s, 'conversation', '/api/conv/autodelete/getConvers', {})).convers).flatMap((c) => threadOf(idOf(c.destId), flagOf(c.isGroup)).map((t) => ({ ...t, ttlMs: numberOf(c.ttl) ?? 0 })));
}
/** Áp cho cả hai đầu; 0 là tắt. */
export async function setAutoDelete(s: ZaloSession, t: Thread, days: AutoDeleteDays): Promise<void> {
  await callService(s, 'conversation', '/api/conv/autodelete/updateConvers', { threadId: t.toId, isGroup: t.group === true ? 1 : 0, ttl: days * DAY, clientLang: 'vi' });
}

/** Xoá cả hội thoại ở phía mình, tính tới tin cuối cho trước. Không hoàn tác được. */
export async function deleteConversation(s: ZaloSession, t: Thread, last: Pick<MessageRef, 'msgId' | 'cliMsgId' | 'senderId'>): Promise<void> {
  await callService(s, chatService(t), t.group === true ? '/api/group/deleteconver' : '/api/message/deleteconver', {
    ...target(t), cliMsgId: String(Date.now()), conver: { ownerId: last.senderId, cliMsgId: last.cliMsgId, globalMsgId: last.msgId }, onlyMe: 1, imei: s.deviceId,
  }, { query: { nretry: 0 } });
}

const REASONS = { sensitive: 1, annoying: 2, fraud: 3, other: 0 } as const;
/** Báo xấu một người hoặc một nhóm với Zalo. content chỉ dùng khi lý do là other. */
export async function reportAbuse(s: ZaloSession, t: Thread, reason: keyof typeof REASONS, content = ''): Promise<void> {
  if (reason === 'other' && content.trim() === '') throw new ZaloWebError('bad_input');
  const text = reason === 'other' ? content : undefined;
  const data: Json = t.group === true
    ? { uidTo: t.toId, type: 14, reason: REASONS[reason], content: text ?? '', imei: s.deviceId }
    : { idTo: t.toId, objId: 'person.profile', reason: String(REASONS[reason]), content: text };
  await callService(s, 'profile', t.group === true ? '/api/social/profile/reportabuse' : '/api/report/abuse-v2', data);
}
