// Danh bạ của tài khoản. Tìm người lạ và gửi lời mời kết bạn nằm ở outreach.ts, có trần tốc độ.
import { defined, flagOf, idOf, idsOf, numberOf, recordOf, recordsOf, textOf, textsOf, unpack, type Json } from './json.ts';
import { readPeople, readPerson, type ZaloProfile } from './profiles.ts';
import { callService, getService, type ZaloSession } from './session.ts';

/** Danh bạ. Mặc định xin một lần đủ mọi người, như Zalo Web. */
export async function listFriends(s: ZaloSession, page = 1, count = 20_000): Promise<ZaloProfile[]> {
  return readPeople((await getService(s, 'profile', '/api/social/friend/getfriends', { incInvalid: 1, page, count, avatar_size: 120, actiontime: 0, imei: s.deviceId })).value);
}

export async function listCloseFriends(s: ZaloSession): Promise<ZaloProfile[]> {
  return readPeople((await getService(s, 'profile', '/api/social/friend/getclosedfriends', {})).value);
}

/** Bạn bè đang mở Zalo và dòng trạng thái của họ, nếu có. */
export async function listOnlineFriends(s: ZaloSession): Promise<{ id: string; status?: string }[]> {
  const r = await getService(s, 'profile', '/api/social/friend/onlines', { imei: s.deviceId });
  return recordsOf(r.onlines).flatMap((o) => {
    const id = idOf(o.userId);
    return id === undefined ? [] : [defined({ id, status: textOf(recordOf(unpack(o.status)).status) })];
  });
}

/** Tên gợi nhớ mà chủ tài khoản đặt cho bạn bè. */
export async function listAliases(s: ZaloSession, page = 1, count = 100): Promise<{ id: string; alias: string }[]> {
  return recordsOf((await getService(s, 'alias', '/api/alias/list', { page, count, imei: s.deviceId })).items).flatMap((a) => {
    const [id, alias] = [idOf(a.userId), textOf(a.alias)];
    return id === undefined || alias === undefined ? [] : [{ id, alias }];
  });
}
export async function setAlias(s: ZaloSession, friendId: string, alias: string): Promise<void> {
  await getService(s, 'alias', '/api/alias/update', { friendId, alias, imei: s.deviceId });
}
export async function removeAlias(s: ZaloSession, friendId: string): Promise<void> {
  await getService(s, 'alias', '/api/alias/remove', { friendId });
}

export interface FriendRequest extends ZaloProfile { message?: string; at?: number }
/** kind request là lời mời đang chờ mình trả lời; suggestion là người Zalo gợi ý. */
export interface IncomingFriend extends FriendRequest { kind: 'request' | 'suggestion'; seen: boolean }

export async function listIncomingFriends(s: ZaloSession): Promise<IncomingFriend[]> {
  const r = await getService(s, 'friend', '/api/friend/recommendsv2/list', { imei: s.deviceId });
  return recordsOf(r.recommItems).flatMap((item): IncomingFriend[] => {
    const d = recordOf(item.dataInfo);
    const who = readPerson(d);
    if (who === undefined) return [];
    return [defined({ ...who, kind: d.recommType === 2 ? 'request' as const : 'suggestion' as const, seen: flagOf(d.isSeenFriendReq), message: textOf(recordOf(d.recommInfo).message), at: numberOf(d.recommTime) })];
  });
}

/** Lời mời mình đã gửi, chưa ai trả lời. */
export async function listSentRequests(s: ZaloSession): Promise<FriendRequest[]> {
  return Object.values(await getService(s, 'friend', '/api/friend/requested/list', { imei: s.deviceId })).flatMap((v) => {
    const who = readPerson(recordOf(v));
    const req = recordOf(recordOf(v).fReqInfo);
    return who === undefined ? [] : [defined({ ...who, message: textOf(req.message), at: numberOf(req.time) })];
  });
}

/** sent: mình đã gửi lời mời. received: người đó đã gửi lời mời cho mình. */
export async function readFriendship(s: ZaloSession, userId: string): Promise<{ friend: boolean; sent: boolean; received: boolean }> {
  const r = await getService(s, 'friend', '/api/friend/reqstatus', { fid: userId, imei: s.deviceId });
  return { friend: flagOf(r.is_friend), sent: flagOf(r.is_requesting), received: flagOf(r.is_requested) };
}

const friendCommand = async (s: ZaloSession, path: string, data: Json): Promise<void> => { await callService(s, 'friend', `/api/friend/${path}`, data); };
export const acceptFriendRequest = (s: ZaloSession, userId: string): Promise<void> => friendCommand(s, 'accept', { fid: userId, language: 'vi' });
export const rejectFriendRequest = (s: ZaloSession, userId: string): Promise<void> => friendCommand(s, 'reject', { fid: userId });
/** Rút lại lời mời mình đã gửi. */
export const cancelFriendRequest = (s: ZaloSession, userId: string): Promise<void> => friendCommand(s, 'undo', { fid: userId });
export const removeFriend = (s: ZaloSession, userId: string): Promise<void> => friendCommand(s, 'remove', { fid: userId, imei: s.deviceId });
export const blockUser = (s: ZaloSession, userId: string): Promise<void> => friendCommand(s, 'block', { fid: userId, imei: s.deviceId });
export const unblockUser = (s: ZaloSession, userId: string): Promise<void> => friendCommand(s, 'unblock', { fid: userId, imei: s.deviceId });
/** Không cho một người xem nhật ký của mình. */
export const setFeedBlocked = (s: ZaloSession, userId: string, blocked: boolean): Promise<void> => friendCommand(s, 'feed/block', { fid: userId, isBlockFeed: blocked ? 1 : 0, imei: s.deviceId });

/** Những nhóm mình cùng ở với từng người. */
export async function listSharedGroups(s: ZaloSession, userIds: readonly string[]): Promise<{ id: string; groupIds: string[] }[]> {
  const r = await callService(s, 'friend', '/api/friend/group/related', { friend_ids: JSON.stringify(userIds), imei: s.deviceId });
  return Object.entries(recordOf(r.groupRelateds)).map(([id, groups]) => ({ id, groupIds: idsOf(groups) }));
}

export interface ContactContext { id: string; purpose?: string; roles: string[] }
export const contextsOf = (r: Json): ContactContext[] => Object.entries(r).map(([id, v]) => defined({ id, purpose: textOf(recordOf(v).purpose), roles: textsOf(recordOf(v).role) }));
/** Mục đích và vai trò Zalo gắn cho bạn bè. */
export const readFriendContexts = async (s: ZaloSession, userIds: readonly string[]): Promise<ContactContext[]> =>
  contextsOf(await callService(s, 'friend', '/api/friend/context/multiget', { fids: userIds, imei: s.deviceId }));
