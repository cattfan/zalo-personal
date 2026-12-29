// Các khung không phải tin nhắn: cảm xúc, đã nhận, đã xem, đang gõ, việc của nhóm, việc kết bạn.
import { defined, flagOf, idOf, idsOf, isRecord, numberOf, recordOf, recordsOf, textOf, unpack, type Json } from './json.ts';

export interface ZaloReaction {
  /** Người ở đầu kia, hoặc nhóm. */
  threadId: string;
  group: boolean;
  /** Không có khi chính tài khoản đang nối thả. */
  userId?: string;
  fromMe: boolean;
  targets: { msgId: string; cliMsgId?: string }[];
  /** Ký hiệu của Zalo, ví dụ "/-heart". Rỗng là gỡ cảm xúc. */
  icon: string;
  type: number;
  at?: number;
}

export function readReaction(r: Json, group: boolean): ZaloReaction | undefined {
  const from = idOf(r.uidFrom);
  const threadId = group || from === undefined ? idOf(r.idTo) : from;
  const content = recordOf(unpack(r.content));
  const targets = recordsOf(content.rMsg).flatMap((m) => {
    const msgId = idOf(m.gMsgID);
    return msgId === undefined ? [] : [defined({ msgId, cliMsgId: idOf(m.cMsgID) })];
  });
  if (r.uidFrom === undefined || threadId === undefined || targets.length === 0) return undefined;
  return defined({ threadId, group, userId: from, fromMe: from === undefined, targets, icon: textOf(content.rIcon) ?? '', type: numberOf(content.rType) ?? -1, at: numberOf(r.ts) });
}

export interface ZaloReceipt { kind: 'delivered' | 'seen'; threadId: string; group: boolean; msgId: string; userIds: string[] }

/** Khung 502 (1-1) và 522 (nhóm). Zalo thật gửi cả seenUids / seen=1 ngay bên trong mảng delivereds. */
export function readReceipts(body: Json, group: boolean): ZaloReceipt[] {
  const out: ZaloReceipt[] = [];
  for (const r of recordsOf(body.delivereds)) {
    const deliveredUids = idsOf(r.deliveredUids);
    const seenUids = idsOf(r.seenUids);
    const msgId = idOf(r.msgId) ?? idOf(r.realMsgId);
    const threadId = group ? idOf(r.groupId) : idOf(r.idTo) ?? deliveredUids[0] ?? seenUids[0];
    if (threadId === undefined || msgId === undefined) continue;
    if (deliveredUids.length > 0 || (!flagOf(r.seen) && seenUids.length === 0)) {
      out.push({ kind: 'delivered', threadId, group, msgId, userIds: group || deliveredUids.length > 0 ? deliveredUids : [threadId] });
    }
    if (seenUids.length > 0 || flagOf(r.seen)) {
      out.push({ kind: 'seen', threadId, group, msgId, userIds: group || seenUids.length > 0 ? seenUids : [threadId] });
    }
  }
  for (const r of recordsOf(group ? body.groupSeens : body.seens)) {
    const userIds = idsOf(r.seenUids);
    const threadId = group ? idOf(r.groupId) : idOf(r.idTo) ?? userIds[0];
    const msgId = idOf(r.msgId) ?? idOf(r.realMsgId);
    if (threadId === undefined || msgId === undefined) continue;
    out.push({ kind: 'seen', threadId, group, msgId, userIds: group || userIds.length > 0 ? userIds : [threadId] });
  }
  return out;
}

export interface ZaloTyping { threadId: string; group: boolean; userId: string }

/** data là phần ruột của một đối tượng JSON, thiếu hai dấu ngoặc nhọn. */
export function readTyping(a: Json): ZaloTyping | undefined {
  if (a.act_type !== 'typing' || (a.act !== 'typing' && a.act !== 'gtyping')) return undefined;
  const data = recordOf(typeof a.data === 'string' ? unpack(`{${a.data}}`) : a.data);
  const group = a.act === 'gtyping';
  const userId = idOf(data.uid);
  const threadId = group ? idOf(data.gid) : userId;
  return userId === undefined || threadId === undefined ? undefined : { threadId, group, userId };
}

export interface ZaloGroupEvent {
  /** Tên việc theo Zalo: join, leave, remove_member, add_admin, update_setting, join_request, new_link, update_board… */
  act: string;
  groupId: string;
  groupName?: string;
  /** Người làm việc đó. */
  actorId?: string;
  /** Người bị tác động: vào, rời, bị mời ra, xin vào. */
  members: { id: string; name?: string }[];
  /** Ghi chú, bình chọn, nhắc hẹn liên quan. */
  topicId?: string;
  link?: string;
  at?: number;
}

export function readGroupEvent(content: Json): ZaloGroupEvent | undefined {
  const act = textOf(content.act);
  const data = recordOf(unpack(content.data));
  const groupId = idOf(data.groupId) ?? idOf(data.group_id);
  // Duyệt một người vào nhóm thì Zalo gửi cả join lẫn join_reject: bỏ cái sau.
  if (act === undefined || act === 'join_reject' || groupId === undefined) return undefined;
  const list = Array.isArray(data.updateMembers) ? data.updateMembers : Array.isArray(data.uids) ? data.uids : [];
  const members = list.flatMap((m: unknown) => {
    const id = idOf(isRecord(m) ? m.id : m);
    return id === undefined ? [] : [defined({ id, name: isRecord(m) ? textOf(m.dName) : undefined })];
  });
  const topic = recordOf(unpack(data.groupTopic ?? data.topic));
  return defined({
    act, groupId, members, groupName: textOf(data.groupName), actorId: idOf(data.actorId) ?? idOf(data.sourceId) ?? idOf(data.editorId) ?? idOf(data.creatorId),
    topicId: idOf(topic.id) ?? idOf(data.topicId), link: textOf(recordOf(data.info).group_link), at: numberOf(data.time),
  });
}

export interface ZaloFriendEvent {
  /** add, remove, block, unblock, block_call, unblock_call, req_v2 (lời mời), undo_req, reject, seen_fr_req, pin_create, pin_unpin… */
  act: string;
  /** Những người ở đầu kia. */
  userIds: string[];
  /** Lời mời kết bạn: chính tài khoản đang nối gửi đi. */
  fromMe?: boolean;
  message?: string;
}

export function readFriendEvent(content: Json, ownUid: string): ZaloFriendEvent | undefined {
  const act = textOf(content.act);
  // Mỗi lời mời Zalo gửi cả req lẫn req_v2: bỏ cái trước.
  if (act === undefined || act === 'req') return undefined;
  // data là mã người trần, danh sách mã, hoặc một đối tượng. unpack giữ mã quá 2^53 ở dạng chuỗi.
  const data = unpack(content.data) ?? content.data;
  if (Array.isArray(data)) return { act, userIds: idsOf(data) };
  if (!isRecord(data)) return { act, userIds: idsOf([data]) };
  const [from, to] = [idOf(data.fromUid), idOf(data.toUid)];
  if (from === undefined && to === undefined) return { act, userIds: idsOf([data.conversationId]) };
  const fromMe = from === ownUid;
  return defined({ act, userIds: idsOf([fromMe ? to : from]), fromMe, message: textOf(data.message) });
}
