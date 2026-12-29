// Quản trị nhóm. Tạo nhóm, thêm người, vào nhóm bằng link nằm ở outreach.ts, có trần tốc độ.
import { ZaloWebError } from './errors.ts';
import { contextsOf, type ContactContext } from './friends.ts';
import { defined, flagOf, idOf, idsOf, numberOf, recordOf, recordsOf, textOf, type Json } from './json.ts';
import { readPeople, readPeopleMap, readPerson, type ZaloProfile } from './profiles.ts';
import { checkFile, formFile } from './send.ts';
import { callService, getService, type ZaloSession } from './session.ts';

const SETTINGS = ['blockName', 'signAdminMsg', 'setTopicOnly', 'enableMsgHistory', 'joinAppr', 'lockCreatePost', 'lockCreatePoll', 'lockSendMsg', 'lockViewMember'] as const;
/**
 * Tên giữ theo Zalo. blockName: người thường không đổi được tên và ảnh nhóm; signAdminMsg: làm nổi tin của trưởng, phó nhóm; setTopicOnly: không tự ghim tin, ghi chú, bình chọn lên đầu;
 * enableMsgHistory: người mới đọc được tin gần đây; joinAppr: duyệt người vào; lock…: người thường không tạo được ghi chú, bình chọn, không gửi được tin, không xem được thành viên (chỉ cộng đồng).
 */
export type GroupSettings = Record<(typeof SETTINGS)[number], boolean>;

export interface ZaloGroup {
  id: string;
  name: string;
  description: string;
  community: boolean;
  ownerId?: string;
  deputyIds: string[];
  /** Có thể thiếu với nhóm đông: so với totalMembers. */
  memberIds: string[];
  totalMembers: number;
  avatarUrl?: string;
  settings: GroupSettings;
  /** Đang chờ duyệt vào nhóm. */
  pendingIds: string[];
}

export function readGroup(g: Json, fallbackId?: string): ZaloGroup | undefined {
  const id = idOf(g.groupId) ?? fallbackId;
  if (id === undefined) return undefined;
  // Zalo để memberIds rỗng và trả người trong memVerList ("mã_phiên bản"), hoặc trong currentMems khi xem qua link.
  const listed = [idsOf(g.memberIds), idsOf(g.memVerList).map((v) => v.replace(/_\d+$/, '')), readPeople(g.currentMems).map((p) => p.id)].find((l) => l.length > 0) ?? [];
  const setting = recordOf(g.setting);
  return defined({
    id, name: textOf(g.name) ?? '', description: textOf(g.desc) ?? '', community: g.type === 2, ownerId: idOf(g.creatorId), deputyIds: idsOf(g.adminIds), memberIds: listed,
    totalMembers: numberOf(g.totalMember) ?? listed.length, avatarUrl: textOf(g.fullAvt) ?? textOf(g.avt), pendingIds: idsOf(recordOf(g.pendingApprove).uids),
    settings: Object.fromEntries(SETTINGS.map((k) => [k, flagOf(setting[k])])) as GroupSettings,
  });
}

export async function listGroupIds(s: ZaloSession): Promise<string[]> {
  return Object.keys(recordOf((await getService(s, 'group_poll', '/api/group/getlg/v4', null)).gridVerMap));
}

export async function readGroups(s: ZaloSession, groupIds: readonly string[]): Promise<ZaloGroup[]> {
  const r = await callService(s, 'group', '/api/group/getmg-v2', { gridVerMap: JSON.stringify(Object.fromEntries(groupIds.map((id) => [id, 0]))) });
  return Object.entries(recordOf(r.gridInfoMap)).map(([id, g]) => readGroup(recordOf(g), id)).filter((g) => g !== undefined);
}

/** Tên và ảnh của người trong nhóm, kể cả người chưa kết bạn. */
export async function readGroupMembers(s: ZaloSession, memberIds: readonly string[]): Promise<ZaloProfile[]> {
  return readPeopleMap((await getService(s, 'profile', '/api/social/group/members', { friend_pversion_map: memberIds.map((id) => `${id}_0`) })).profiles);
}

export const readGroupContexts = async (s: ZaloSession, groupIds: readonly string[]): Promise<ContactContext[]> =>
  contextsOf(await callService(s, 'group', '/api/group/userctx/multiget', { grids: groupIds, imei: s.deviceId }));

// ---- Đổi thông tin ----

export async function renameGroup(s: ZaloSession, groupId: string, name: string): Promise<void> {
  if (name.trim() === '') throw new ZaloWebError('bad_input');
  await callService(s, 'group', '/api/group/updateinfo', { grid: groupId, gname: name, imei: s.deviceId });
}

export interface AvatarImage { bytes: Uint8Array; width: number; height: number }

/** "giờ:phút ngày/tháng/năm": Zalo Web ghép vào mã của lần tải ảnh đại diện. */
export function clockStamp(d = new Date()): string {
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${two(d.getHours())}:${two(d.getMinutes())} ${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()}`;
}

export async function changeGroupAvatar(s: ZaloSession, groupId: string, image: AvatarImage): Promise<void> {
  checkFile(s, 'blob', image.bytes);
  await callService(s, 'file', '/api/group/upavatar', { grid: groupId, avatarSize: 120, clientId: `g${groupId}${clockStamp()}`, imei: s.deviceId, originWidth: image.width, originHeight: image.height },
    { method: 'POST', body: formFile('fileContent', image.bytes, 'blob', 'image/jpeg'), inQuery: true, timeoutMs: 60_000 });
}

/** Ghi lại TOÀN BỘ cài đặt: đọc bằng readGroups rồi sửa, đừng dựng từ đầu. Mã lỗi 166: không đủ quyền. */
export async function updateGroupSettings(s: ZaloSession, groupId: string, settings: GroupSettings): Promise<void> {
  await getService(s, 'group', '/api/group/setting/update', {
    ...Object.fromEntries(SETTINGS.map((k) => [k, settings[k] ? 1 : 0])), bannFeature: 0, dirtyMedia: 0, banDuration: 0, blocked_members: [], grid: groupId, imei: s.deviceId,
  });
}

/** Lên cộng đồng: không quay lại nhóm thường được. */
export async function upgradeToCommunity(s: ZaloSession, groupId: string): Promise<void> {
  await getService(s, 'group', '/api/group/upgrade/community', { grId: groupId, language: 'vi' });
}

// ---- Thành viên ----

export async function changeGroupOwner(s: ZaloSession, groupId: string, memberId: string): Promise<void> {
  await getService(s, 'group', '/api/group/change-owner', { grid: groupId, newAdminId: memberId, imei: s.deviceId, language: 'vi' });
}
export async function setGroupDeputies(s: ZaloSession, groupId: string, memberIds: readonly string[], deputy: boolean): Promise<void> {
  await getService(s, 'group', `/api/group/admins/${deputy ? 'add' : 'remove'}`, { grid: groupId, members: memberIds, imei: s.deviceId });
}
export async function removeGroupMembers(s: ZaloSession, groupId: string, memberIds: readonly string[]): Promise<{ failedIds: string[] }> {
  return { failedIds: idsOf((await callService(s, 'group', '/api/group/kickout', { grid: groupId, members: memberIds, imei: s.deviceId })).errorMembers) };
}
/** Người bị chặn không vào lại được nhóm. */
export async function setGroupBlocked(s: ZaloSession, groupId: string, memberIds: readonly string[], blocked: boolean): Promise<void> {
  await getService(s, 'group', `/api/group/blockedmems/${blocked ? 'add' : 'remove'}`, { grid: groupId, members: memberIds });
}
export async function listGroupBlocked(s: ZaloSession, groupId: string, page = 1, count = 50): Promise<{ members: ZaloProfile[]; more: boolean }> {
  const r = await getService(s, 'group', '/api/group/blockedmems/list', { grid: groupId, page, count, imei: s.deviceId });
  return { members: readPeople(r.blocked_members), more: flagOf(r.has_more) };
}

export async function listPendingMembers(s: ZaloSession, groupId: string): Promise<ZaloProfile[]> {
  return readPeople((await getService(s, 'group', '/api/group/pending-mems/list', { grid: groupId, imei: s.deviceId })).users);
}
/** result theo Zalo: 0 xong, 166 không đủ quyền, 170 không còn trong danh sách chờ, 178 đã ở trong nhóm. */
export async function reviewPendingMembers(s: ZaloSession, groupId: string, memberIds: readonly string[], approve: boolean): Promise<{ id: string; result: number }[]> {
  const r = await getService(s, 'group', '/api/group/pending-mems/review', { grid: groupId, members: memberIds, isApprove: approve ? 1 : 0 });
  return Object.entries(r).map(([id, v]) => ({ id, result: numberOf(v) ?? -1 }));
}

// ---- Link và lời mời ----

export interface GroupLink { enabled: boolean; link?: string; expiresAt?: number }
const linkOf = (r: Json): GroupLink => defined({ enabled: flagOf(r.enabled), link: textOf(r.link), expiresAt: numberOf(r.expiration_date) });
export const readGroupLink = async (s: ZaloSession, groupId: string): Promise<GroupLink> => linkOf(await getService(s, 'group', '/api/group/link/detail', { grid: groupId, imei: s.deviceId }));
/** Bật link; gọi khi đang bật là đổi sang link mới, link cũ hết dùng được. */
export const enableGroupLink = async (s: ZaloSession, groupId: string): Promise<GroupLink> => linkOf(await getService(s, 'group', '/api/group/link/new', { grid: groupId, imei: s.deviceId }));
export async function disableGroupLink(s: ZaloSession, groupId: string): Promise<void> {
  await getService(s, 'group', '/api/group/link/disable', { grid: groupId });
}

/** Lời mời vào nhóm mà người khác gửi cho mình. */
export interface GroupInvite { group: ZaloGroup; inviter?: ZaloProfile; expiresAt?: number }
function inviteOf(r: Json): GroupInvite | undefined {
  const group = readGroup(recordOf(r.groupInfo));
  return group && defined({ group, inviter: readPerson(recordOf(r.inviterInfo)), expiresAt: numberOf(r.expiredTs) });
}
export async function listGroupInvites(s: ZaloSession, page = 0, perPage = 12): Promise<{ invites: GroupInvite[]; more: boolean }> {
  const r = await getService(s, 'group', '/api/group/inv-box/list', { mpage: 1, page, invPerPage: perPage, mcount: 10, lastGroupId: null, avatar_size: 120, member_avatar_size: 120 });
  return { invites: recordsOf(r.invitations).map(inviteOf).filter((i) => i !== undefined), more: flagOf(r.hasMore) };
}
export async function readGroupInvite(s: ZaloSession, groupId: string): Promise<GroupInvite | undefined> {
  return inviteOf(await getService(s, 'group', '/api/group/inv-box/inv-info', { grId: groupId, mcount: 10, mpage: 1 }));
}
/** Bỏ lời mời; blockFuture: không nhận lời mời của các nhóm này nữa. */
export async function deleteGroupInvites(s: ZaloSession, groupIds: readonly string[], blockFuture = false): Promise<{ deletedIds: string[] }> {
  const r = await getService(s, 'group', '/api/group/inv-box/mdel-inv', { invitations: JSON.stringify(groupIds.map((grid) => ({ grid }))), block: blockFuture ? 1 : 0 });
  // "delInvitaionIds" là chữ Zalo đang trả về.
  return { deletedIds: idsOf(r.delInvitaionIds) };
}

// ---- Rời và giải tán ----

/** silent: chỉ trưởng, phó nhóm biết mình rời. */
export async function leaveGroup(s: ZaloSession, groupId: string, silent = false): Promise<void> {
  await callService(s, 'group', '/api/group/leave', { grids: [groupId], imei: s.deviceId, silent: silent ? 1 : 0, language: 'vi' });
}
/** Không hoàn tác được. */
export async function disperseGroup(s: ZaloSession, groupId: string): Promise<void> {
  await callService(s, 'group', '/api/group/disperse', { grid: groupId, imei: s.deviceId });
}
