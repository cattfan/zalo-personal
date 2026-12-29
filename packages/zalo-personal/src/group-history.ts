// Tin cũ của một nhóm. Đường nghe cũng có lệnh lấy tin cũ (oldGroupMessages), nhưng cho mọi nhóm cùng lúc.
import { flagOf, idOf, isRecord, recordsOf, unpack, type Json } from './json.ts';
import { getService, type ZaloSession } from './session.ts';

/** Nguyên dạng Zalo gửi, như ở đường nghe: đọc bằng readGroupMessage. */
export interface GroupHistory { messages: Json[]; more: boolean }
/** Chỗ đọc tiếp. old: trang sau nằm ở kho tin cũ, Zalo tự cho biết. */
export interface CloudCursor { before: string; old: boolean }

// Trả lời có lúc là đối tượng, có lúc là chuỗi JSON.
const bodyOf = (r: Json): Json => {
  const v = 'value' in r ? unpack(r.value) : r;
  return isRecord(v) ? v : {};
};

/** Tin gần nhất của một nhóm (Zalo đã xoá /api/group/history trả 404 nên dùng dịch vụ group_cloud_message). */
export async function readGroupHistory(s: ZaloSession, groupId: string, count = 50): Promise<GroupHistory> {
  const b = bodyOf(await getService(s, 'group_cloud_message', '/api/cm/getrecentv2', {
    groupId, globalMsgId: '0', count, msgIds: [], imei: s.deviceId, src: 1,
  }, { query: { nretry: 0 } }));
  return { messages: recordsOf(b.groupMsgs), more: flagOf(b.hasMore) };
}

/** Tin nhóm Zalo giữ trên máy chủ, mỗi trang tối đa 50 tin (Zalo thật trả cũ trước). Hết thì không có next. */
export async function readGroupCloudHistory(s: ZaloSession, groupId: string, from?: CloudCursor): Promise<{ messages: Json[]; next?: CloudCursor }> {
  const b = bodyOf(await getService(s, 'group_cloud_message', from?.old === true ? '/api/cm/getoldv2' : '/api/cm/getrecentv2', {
    groupId, globalMsgId: from?.before ?? '0', count: 50, msgIds: [], imei: s.deviceId, src: from === undefined ? 1 : 3,
  }, { query: { nretry: 0 } }));
  const messages = recordsOf(b.groupMsgs);
  const before = idOf(b.lastMsgId);
  // Trang rỗng vì bị lọc: Zalo vẫn ghi còn tin, xin tiếp sẽ lặp mãi.
  const end = !flagOf(b.hasMore) || before === undefined || before === from?.before || (messages.length === 0 && flagOf(b.isFiltered));
  return end ? { messages } : { messages, next: { before, old: flagOf(b.isOld) } };
}
