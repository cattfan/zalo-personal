// Chính tài khoản đang nối: hồ sơ, ảnh đại diện, cài đặt riêng tư, trạng thái, thiết bị.
import { ZaloWebError } from './errors.ts';
import { clockStamp, type AvatarImage } from './groups.ts';
import { defined, flagOf, idOf, idsOf, numberOf, recordOf, recordsOf, textOf } from './json.ts';
import { readPerson, type BusinessInfo, type ZaloProfile } from './profiles.ts';
import { checkFile, formFile } from './send.ts';
import { callService, getService, type ZaloSession } from './session.ts';

/** birthday giữ nguyên chữ Zalo trả, thường là ngày/tháng/năm. */
export interface OwnProfile extends ZaloProfile { bio?: string; gender?: 'male' | 'female'; birthday?: string }

export async function readOwnProfile(s: ZaloSession): Promise<OwnProfile> {
  const p = recordOf((await getService(s, 'profile', '/api/social/profile/me-v2', null)).profile);
  const who = readPerson(p);
  if (who === undefined) throw new ZaloWebError('bad_response');
  return defined({ ...who, bio: textOf(p.status), gender: p.gender === 0 ? 'male' as const : p.gender === 1 ? 'female' as const : undefined, birthday: textOf(p.sdob) });
}

/** Ghi lại cả hồ sơ. birthday là năm-tháng-ngày. Tài khoản kinh doanh phải đưa đủ business: thiếu thì Zalo xoá ngành nghề. */
export async function updateOwnProfile(s: ZaloSession, p: { name: string; birthday: string; gender: 'male' | 'female'; business?: BusinessInfo }): Promise<void> {
  if (p.name.trim() === '' || !/^\d{4}-\d{2}-\d{2}$/.test(p.birthday)) throw new ZaloWebError('bad_input');
  const b = p.business;
  await callService(s, 'profile', '/api/social/profile/update', {
    profile: JSON.stringify({ name: p.name, dob: p.birthday, gender: p.gender === 'male' ? 0 : 1 }),
    biz: JSON.stringify(b ? { desc: b.description, cate: b.category, addr: b.address, website: b.website, email: b.email } : {}), language: 'vi',
  });
}
/** Dòng giới thiệu dưới tên. */
export async function updateBio(s: ZaloSession, bio: string): Promise<void> {
  await callService(s, 'profile', '/api/social/profile/status', { status: bio });
}
export async function setLanguage(s: ZaloSession, language: 'VI' | 'EN'): Promise<void> {
  await getService(s, 'profile', '/api/social/profile/updatelang', { language });
}

// ---- Ảnh đại diện ----

export async function changeAvatar(s: ZaloSession, image: AvatarImage): Promise<void> {
  checkFile(s, 'blob', image.bytes);
  const size = { width: image.width, height: image.height };
  await callService(s, 'file', '/api/profile/upavatar', {
    avatarSize: 120, clientId: `${s.uid}${clockStamp()}`, language: 'vi', metaData: JSON.stringify({ origin: size, processed: { ...size, size: image.bytes.byteLength } }),
  }, { method: 'POST', body: formFile('fileContent', image.bytes, 'blob', 'image/jpeg'), inQuery: true, timeoutMs: 60_000 });
}
/** Các ảnh đại diện từng dùng. */
export async function listAvatars(s: ZaloSession, page = 1, count = 50): Promise<{ avatars: { photoId: string; url: string }[]; more: boolean }> {
  const r = await getService(s, 'profile', '/api/social/avatar-list', { page, albumId: '0', count, imei: s.deviceId });
  const avatars = recordsOf(r.photos).flatMap((p) => {
    const [photoId, url] = [idOf(p.photoId), textOf(p.url) ?? textOf(p.thumbnail)];
    return photoId === undefined || url === undefined ? [] : [{ photoId, url }];
  });
  return { avatars, more: flagOf(r.hasMore) };
}
/** Dùng lại một ảnh cũ, không đăng lên nhật ký. */
export async function reuseAvatar(s: ZaloSession, photoId: string): Promise<void> {
  await getService(s, 'profile', '/api/social/reuse-avatar', { photoId, isPostSocial: 0, imei: s.deviceId });
}
export async function deleteAvatars(s: ZaloSession, photoIds: readonly string[]): Promise<{ deletedIds: string[] }> {
  return { deletedIds: idsOf((await getService(s, 'profile', '/api/social/del-avatars', { delPhotos: JSON.stringify(photoIds.map((photoId) => ({ photoId }))), imei: s.deviceId })).delPhotoIds) };
}

// ---- Cài đặt riêng tư ----

/** Tên khi đọc → tên khi ghi: Zalo đặt khác nhau ở hai mục cuối. */
const SETTINGS = {
  view_birthday: 'view_birthday', show_online_status: 'show_online_status', display_seen_status: 'display_seen_status', receive_message: 'receive_message', accept_stranger_call: 'accept_stranger_call',
  add_friend_via_phone: 'add_friend_via_phone', add_friend_via_qr: 'add_friend_via_qr', add_friend_via_group: 'add_friend_via_group', add_friend_via_contact: 'add_friend_via_contact',
  display_on_recommend_friend: 'display_on_recommend_friend', archived_chat_status: 'archivedChatStatus', quick_message_status: 'quickMessageStatus',
} as const;
export type AccountSetting = keyof typeof SETTINGS;

/** Số của Zalo: 0 tắt, 1 bật. Riêng view_birthday 2 là chỉ ngày tháng; receive_message 1 mọi người, 2 bạn bè; accept_stranger_call 2 bạn bè, 3 mọi người, 4 bạn bè và người từng liên hệ. */
export async function readSettings(s: ZaloSession): Promise<Partial<Record<AccountSetting, number>>> {
  const r = await getService(s, 'wpa', '/api/setting/me', {});
  return Object.fromEntries(Object.keys(SETTINGS).flatMap((k) => {
    const v = r[k];
    const n = typeof v === 'boolean' ? Number(v) : numberOf(v);
    return n === undefined ? [] : [[k, n]];
  }));
}
export async function updateSetting(s: ZaloSession, setting: AccountSetting, value: number): Promise<void> {
  await getService(s, 'wpa', '/api/setting/update', { [SETTINGS[setting]]: value });
}

// ---- Trạng thái và thiết bị ----

/** Báo đang mở hay vừa đóng Zalo; bạn bè thấy nếu cài đặt cho phép. */
export async function setOnline(s: ZaloSession, online: boolean): Promise<void> {
  await getService(s, 'profile', `/api/social/profile/${online ? 'ping' : 'deactive'}`, { status: online ? 1 : 0, imei: s.deviceId });
}
/** Báo cửa sổ Zalo Web chuyển xuống nền. */
export async function setInBackground(s: ZaloSession): Promise<void> {
  await callService(s, 'profile', '/api/social/profile/changefgtobg', {});
}
/** Giữ phiên HTTP. Trả lời của lệnh này không mã hoá. */
export async function keepAlive(s: ZaloSession): Promise<void> {
  await getService(s, 'chat', '/keepalive', { imei: s.deviceId }, { plain: true });
}
/** Thiết bị chính và số thiết bị phụ. Khoá và chữ ký Zalo trả kèm không được đọc. */
export async function listDevices(s: ZaloSession): Promise<{ id: string; lastActiveAt?: number; companions: number }[]> {
  return recordsOf((await getService(s, 'aext', '/api/devices/linked', { imei: s.deviceId })).devices).flatMap((d) => {
    const id = idOf(d.masterId);
    return id === undefined ? [] : [defined({ id, lastActiveAt: numberOf(d.lastUpdateTs), companions: Array.isArray(d.companions) ? d.companions.length : 0 })];
  });
}
