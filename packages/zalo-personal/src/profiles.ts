import { defined, flagOf, idOf, isRecord, numberOf, recordOf, recordsOf, textOf, type Json } from './json.ts';
import { callService, getService, type ZaloSession } from './session.ts';

export interface ZaloProfile { id: string; name: string; avatarUrl?: string }

/** Một người ở bất kỳ danh sách nào của Zalo: mỗi lệnh đặt tên trường một kiểu. Số điện thoại, ngày sinh Zalo trả kèm không được đọc. */
export function readPerson(p: Json, fallbackId?: string): ZaloProfile | undefined {
  const id = idOf(p.userId) ?? idOf(p.uid) ?? idOf(p.id) ?? fallbackId;
  if (id === undefined) return undefined;
  const name = textOf(p.displayName) ?? textOf(p.display_name) ?? textOf(p.dName) ?? textOf(p.dpn) ?? textOf(p.zaloName) ?? textOf(p.zalo_name) ?? '';
  return defined({ id, name, avatarUrl: textOf(p.avatar) });
}
export const readPeople = (v: unknown): ZaloProfile[] => recordsOf(v).map((p) => readPerson(p)).filter((p) => p !== undefined);
/** Danh sách dạng { mã: người }; vài lệnh gắn đuôi "_0" (phiên bản) vào mã. */
export const readPeopleMap = (v: unknown): ZaloProfile[] => Object.entries(recordOf(v)).flatMap(([key, p]) => (isRecord(p) ? readPerson(p, key.replace(/_\d+$/, '')) ?? [] : []));

/** Tên và ảnh của những người đã có hội thoại. */
export async function readProfiles(s: ZaloSession, ids: readonly string[]): Promise<ZaloProfile[]> {
  const r = await callService(s, 'profile', '/api/social/friend/getprofiles/v2', {
    phonebook_version: s.phonebookVersion, friend_pversion_map: ids.map((id) => `${id}_0`), avatar_size: 120, language: 'vi', show_online_status: 1, imei: s.deviceId,
  });
  return readPeopleMap(r.changed_profiles);
}

/** Như readProfiles nhưng nhẹ hơn; có cả trang chính thức. */
export async function readMiniProfiles(s: ZaloSession, ids: readonly string[]): Promise<ZaloProfile[]> {
  return readPeopleMap(await callService(s, 'profile', '/api/social/friend/getminiprofiles', { friend_ids: ids, avatar_size: 160, incInvalid: 1, srcReq: 5 }));
}

const urlsOf = (r: Json, read: (v: unknown) => string | undefined): { id: string; url: string }[] => Object.entries(r).flatMap(([id, v]) => {
  const url = read(v);
  return url === undefined ? [] : [{ id, url }];
});

export async function readAvatars(s: ZaloSession, ids: readonly string[]): Promise<{ id: string; url: string }[]> {
  return urlsOf(await getService(s, 'profile', '/api/social/profile/avatar-url', { friend_ids: ids, avatar_size: 240, srcReq: -1 }), (v) => textOf(recordOf(v).avatar));
}

/** Ảnh đại diện cỡ đầy đủ. */
export async function readFullAvatar(s: ZaloSession, id: string): Promise<string | undefined> {
  const r = await getService(s, 'profile', '/api/social/profile/avatar', { fid: id, imei: s.deviceId });
  return textOf(r.full_avatar) ?? textOf(r.bk_full_avatar);
}

/** Địa chỉ ảnh mã QR của từng người, dùng cho danh thiếp. */
export async function readQrCodes(s: ZaloSession, ids: readonly string[]): Promise<{ id: string; url: string }[]> {
  return urlsOf(await callService(s, 'friend', '/api/friend/mget-qr', { fids: ids }), textOf);
}

/** at vắng mặt khi người đó giấu trạng thái. */
export async function readLastOnline(s: ZaloSession, id: string): Promise<{ at?: number }> {
  const r = await getService(s, 'profile', '/api/social/profile/lastOnline', { uid: id, conv_type: 1, imei: s.deviceId });
  const at = numberOf(r.lastOnline);
  return at === undefined || at <= 0 || !flagOf(recordOf(r.settings).show_online_status) ? {} : { at };
}

/** Ngành nghề theo số của Zalo: 1 bất động sản, 2 công nghệ, 3 du lịch, 4 giáo dục, 5 bán lẻ, 6 mỹ phẩm, 7 nhà hàng, 8 xe, 9 thời trang, 10 thực phẩm, 11 giải trí, 12 nội bộ, 13 vận tải, 14 viễn thông, 0 khác. */
export interface BusinessInfo { category: number; description?: string; address?: string; website?: string; email?: string }

/** Thông tin kinh doanh công khai của một tài khoản; không phải tài khoản kinh doanh thì undefined. */
export async function readBusiness(s: ZaloSession, id: string): Promise<BusinessInfo | undefined> {
  const { biz } = await callService(s, 'profile', '/api/social/friend/get-bizacc', { fid: id });
  if (!isRecord(biz)) return undefined;
  return defined({ category: numberOf(biz.cate) ?? 0, description: textOf(biz.desc), address: textOf(biz.addr), website: textOf(biz.website), email: textOf(biz.email) });
}

const idPairs = (r: Json): { from: string; to: string }[] => Object.entries(recordOf(r.data)).flatMap(([from, v]) => {
  const to = idOf(v);
  return to === undefined ? [] : [{ from, to }];
});

/** Mã dùng chung giữa các tài khoản → mã người thường gặp. */
export async function decryptGlobalIds(s: ZaloSession, globalIds: readonly string[]): Promise<{ from: string; to: string }[]> {
  return idPairs(await getService(s, 'profile', '/api/gid/decrypt', { globalUids: JSON.stringify(globalIds) }));
}
/** Chiều ngược lại. */
export async function encryptGlobalIds(s: ZaloSession, ids: readonly string[]): Promise<{ from: string; to: string }[]> {
  return idPairs(await getService(s, 'profile', '/api/gid/encrypt', { noiseUids: JSON.stringify(ids) }));
}
