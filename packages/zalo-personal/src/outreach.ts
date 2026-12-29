// Lệnh tìm người lạ, kết bạn, tạo nhóm, mời vào nhóm. Không áp đặt trần cứng: có thể gọi thẳng không cần pace,
// hoặc truyền Pace tùy chỉnh (hoặc tạo bằng createPace) nếu bên gọi muốn tự điều nhịp theo từng tài khoản.
import { ZaloWebError } from './errors.ts';
import { readGroup, type ZaloGroup } from './groups.ts';
import { idOf, idsOf, numberOf, recordOf } from './json.ts';
import { readPerson, type ZaloProfile } from './profiles.ts';
import { callService, getService, type ZaloSession } from './session.ts';

export type PaceKind = 'find_user' | 'find_group' | 'friend_request' | 'add_member' | 'join_group';
/** Trần tốc độ tùy chọn của tài khoản. take chờ tới lượt, hoặc ném lỗi khi hết phần; ném lỗi thì không có gì được gửi tới Zalo. */
export interface Pace {
  take(kind: PaceKind): Promise<void>;
  /** Tuỳ chọn: giữ chỗ nguyên tử nhiều lượt cùng lúc để không đốt quota dở dang nếu hết lượt giữa danh sách. */
  takeBatch?(kind: PaceKind, count: number): Promise<void>;
}

/** Không giới hạn: cho qua ngay lập tức. Đây là mặc định khi không truyền pace. */
export const unlimitedPace: Pace = {
  take: () => Promise.resolve(),
  takeBatch: () => Promise.resolve(),
};

export interface PaceConfig {
  /** Khoảng nghỉ tối thiểu giữa hai lượt liên tiếp (ms). Mặc định: 0. */
  minDelayMs?: number;
  /** Khoảng nghỉ tối đa (ms) nếu muốn lệch ngẫu nhiên (jitter) giữa các lượt. */
  maxDelayMs?: number;
  /** Giới hạn số lượt tối đa trong cửa sổ trượt windowMs theo từng loại việc (bỏ trống = không giới hạn). */
  limits?: Partial<Record<PaceKind, { max: number; windowMs: number }>>;
  random?: () => number;
}

/**
 * Tạo Pace tùy chỉnh an toàn khi gọi đồng thời (tuần tự hóa bằng hàng đợi promise, kiểm tra quota nguyên tử trước khi ngủ,
 * chỉ ghi dấu thời gian sau khi qua độ trễ).
 */
export function createPace(config: PaceConfig = {}): Pace {
  const minDelay = Math.max(0, config.minDelayMs ?? 0);
  const maxDelay = Math.max(minDelay, config.maxDelayMs ?? minDelay);
  const rng = config.random ?? Math.random;
  const stamps = new Map<PaceKind, number[]>();
  let lastAt = 0;
  let chain: Promise<void> = Promise.resolve();

  const runSerialized = (fn: () => Promise<void>): Promise<void> => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => undefined);
    return next;
  };

  const reserve = async (kind: PaceKind, count: number): Promise<void> => {
    const rule = config.limits?.[kind];
    if (rule !== undefined) {
      const now = Date.now();
      const active = (stamps.get(kind) ?? []).filter((t) => now - t < rule.windowMs);
      if (active.length + count > rule.max) {
        stamps.set(kind, active);
        throw new ZaloWebError('rate_limited');
      }
    }

    for (let i = 0; i < count; i++) {
      if (maxDelay > 0 && lastAt > 0) {
        const targetDelay = Math.round(minDelay + (maxDelay - minDelay) * rng());
        const waitMs = lastAt + targetDelay - Date.now();
        if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
      }
      const executedAt = Date.now();
      lastAt = executedAt;
      if (rule !== undefined) {
        const active = (stamps.get(kind) ?? []).filter((t) => executedAt - t < rule.windowMs);
        if (active.length >= rule.max) {
          stamps.set(kind, active);
          throw new ZaloWebError('rate_limited');
        }
        active.push(executedAt);
        stamps.set(kind, active);
      }
    }
  };

  return {
    take: (kind) => runSerialized(() => reserve(kind, 1)),
    takeBatch: (kind, count) => runSerialized(() => reserve(kind, count)),
  };
}

function isPaceArg(v: unknown): v is Pace | undefined {
  return v === undefined || (typeof v === 'object' && v !== null && 'take' in v && typeof (v as { take: unknown }).take === 'function');
}

/** Trần đếm theo người, không theo lệnh: một lệnh chạm mười người thì lấy mười lượt. */
async function takeEach(pace: Pace, kind: PaceKind, items: readonly unknown[]): Promise<void> {
  if (items.length === 0) throw new ZaloWebError('bad_input');
  if (pace.takeBatch !== undefined) {
    await pace.takeBatch(kind, items.length);
    return;
  }
  for (let i = 0; i < items.length; i++) await pace.take(kind);
}

/** Zalo nhận số dạng 84…, không có dấu cộng, dấu cách; xử lý cả dạng 0084… và 09…. */
function phoneOf(raw: string): string {
  const digits = raw.replace(/[\s.()+-]/g, '').replace(/^00/, '').replace(/^0/, '84');
  if (!/^\d{8,15}$/.test(digits)) throw new ZaloWebError('bad_input');
  return digits;
}

/** 216: không có tài khoản, hoặc người đó không cho tìm bằng số điện thoại. */
const NOT_FOUND = 216;
const orNotFound = (e: unknown): undefined => {
  if (e instanceof ZaloWebError && e.zaloCode === NOT_FOUND) return undefined;
  throw e;
};

export async function findUserByPhone(s: ZaloSession, phone: string): Promise<ZaloProfile | undefined>;
export async function findUserByPhone(s: ZaloSession, pace: Pace | undefined, phone: string): Promise<ZaloProfile | undefined>;
export async function findUserByPhone(s: ZaloSession, paceOrPhone: Pace | string | undefined, maybePhone?: string): Promise<ZaloProfile | undefined> {
  const [pace, phone] = isPaceArg(paceOrPhone) ? [paceOrPhone ?? unlimitedPace, maybePhone ?? ''] : [unlimitedPace, paceOrPhone];
  const number = phoneOf(phone);
  await pace.take('find_user');
  const r = await getService(s, 'friend', '/api/friend/profile/get', { phone: number, avatar_size: 240, language: 'vi', imei: s.deviceId, reqSrc: 40 }).catch(orNotFound);
  return r && readPerson(r);
}

export async function findUserByUsername(s: ZaloSession, username: string): Promise<ZaloProfile | undefined>;
export async function findUserByUsername(s: ZaloSession, pace: Pace | undefined, username: string): Promise<ZaloProfile | undefined>;
export async function findUserByUsername(s: ZaloSession, paceOrName: Pace | string | undefined, maybeName?: string): Promise<ZaloProfile | undefined> {
  const [pace, username] = isPaceArg(paceOrName) ? [paceOrName ?? unlimitedPace, maybeName ?? ''] : [unlimitedPace, paceOrName];
  if (username.trim() === '') throw new ZaloWebError('bad_input');
  await pace.take('find_user');
  const r = await getService(s, 'friend', '/api/friend/search/by-user-name', { user_name: username.trim(), avatar_size: 240 }).catch(orNotFound);
  return r && readPerson(r);
}

/** Số nào không có tài khoản thì không có trong kết quả. phone là dạng 84…. */
export async function findUsersByPhone(s: ZaloSession, phones: readonly string[]): Promise<(ZaloProfile & { phone: string })[]>;
export async function findUsersByPhone(s: ZaloSession, pace: Pace | undefined, phones: readonly string[]): Promise<(ZaloProfile & { phone: string })[]>;
export async function findUsersByPhone(s: ZaloSession, paceOrPhones: Pace | readonly string[] | undefined, maybePhones?: readonly string[]): Promise<(ZaloProfile & { phone: string })[]> {
  const [pace, phones] = isPaceArg(paceOrPhones) ? [paceOrPhones ?? unlimitedPace, maybePhones ?? []] : [unlimitedPace, paceOrPhones];
  const numbers = phones.map(phoneOf);
  await takeEach(pace, 'find_user', numbers);
  const r = await getService(s, 'friend', '/api/friend/profile/multiget', { phones: numbers, avatar_size: 240, language: 'vi' });
  return Object.entries(r).flatMap(([phone, v]) => {
    const who = readPerson(recordOf(v));
    return who === undefined ? [] : [{ ...who, phone }];
  });
}

export async function sendFriendRequest(s: ZaloSession, userId: string, message: string): Promise<void>;
export async function sendFriendRequest(s: ZaloSession, pace: Pace | undefined, userId: string, message: string): Promise<void>;
export async function sendFriendRequest(s: ZaloSession, paceOrUser: Pace | string | undefined, userOrMsg: string, maybeMsg?: string): Promise<void> {
  const [pace, userId, message] = isPaceArg(paceOrUser)
    ? [paceOrUser ?? unlimitedPace, userOrMsg, maybeMsg ?? '']
    : [unlimitedPace, paceOrUser, userOrMsg];
  await pace.take('friend_request');
  await callService(s, 'friend', '/api/friend/sendreq', { toid: userId, msg: message, reqsrc: 30, imei: s.deviceId, language: 'vi', srcParams: JSON.stringify({ uidTo: userId }) });
}

/** Tạo nhóm là đưa người vào nhóm: tính như thêm từng người nếu có truyền pace. */
export async function createGroup(s: ZaloSession, name: string, memberIds: readonly string[]): Promise<{ groupId: string; addedIds: string[]; failedIds: string[] }>;
export async function createGroup(s: ZaloSession, pace: Pace | undefined, name: string, memberIds: readonly string[]): Promise<{ groupId: string; addedIds: string[]; failedIds: string[] }>;
export async function createGroup(s: ZaloSession, paceOrName: Pace | string | undefined, nameOrMembers: string | readonly string[], maybeMembers?: readonly string[]): Promise<{ groupId: string; addedIds: string[]; failedIds: string[] }> {
  const [pace, name, memberIds] = isPaceArg(paceOrName)
    ? [paceOrName ?? unlimitedPace, nameOrMembers as string, maybeMembers ?? []]
    : [unlimitedPace, paceOrName, nameOrMembers as readonly string[]];
  if (name.trim() === '') throw new ZaloWebError('bad_input');
  await takeEach(pace, 'add_member', memberIds);
  const r = await callService(s, 'group', '/api/group/create/v2', {
    clientId: Date.now(), gname: name, gdesc: null, members: memberIds, membersTypes: memberIds.map(() => -1), nameChanged: 1, createLink: 1, clientLang: 'vi', imei: s.deviceId, zsource: 601,
  }, { inQuery: true, method: 'POST' });
  const groupId = idOf(r.groupId);
  if (groupId === undefined) throw new ZaloWebError('bad_response');
  // "sucessMembers" là chữ Zalo đang trả về.
  return { groupId, addedIds: idsOf(r.sucessMembers), failedIds: idsOf(r.errorMembers) };
}

export async function addGroupMembers(s: ZaloSession, groupId: string, userIds: readonly string[]): Promise<{ failedIds: string[] }>;
export async function addGroupMembers(s: ZaloSession, pace: Pace | undefined, groupId: string, userIds: readonly string[]): Promise<{ failedIds: string[] }>;
export async function addGroupMembers(s: ZaloSession, paceOrGroup: Pace | string | undefined, groupOrUsers: string | readonly string[], maybeUsers?: readonly string[]): Promise<{ failedIds: string[] }> {
  const [pace, groupId, userIds] = isPaceArg(paceOrGroup)
    ? [paceOrGroup ?? unlimitedPace, groupOrUsers as string, maybeUsers ?? []]
    : [unlimitedPace, paceOrGroup, groupOrUsers as readonly string[]];
  await takeEach(pace, 'add_member', userIds);
  const r = await callService(s, 'group', '/api/group/invite/v2', { grid: groupId, members: userIds, memberTypes: userIds.map(() => -1), imei: s.deviceId, clientLang: 'vi' });
  return { failedIds: idsOf(r.errorMembers) };
}

/** Mời một người vào nhiều nhóm. zaloCode 0 là được. */
export async function inviteToGroups(s: ZaloSession, userId: string, groupIds: readonly string[]): Promise<{ groupId: string; zaloCode: number }[]>;
export async function inviteToGroups(s: ZaloSession, pace: Pace | undefined, userId: string, groupIds: readonly string[]): Promise<{ groupId: string; zaloCode: number }[]>;
export async function inviteToGroups(s: ZaloSession, paceOrUser: Pace | string | undefined, userOrGroups: string | readonly string[], maybeGroups?: readonly string[]): Promise<{ groupId: string; zaloCode: number }[]> {
  const [pace, userId, groupIds] = isPaceArg(paceOrUser)
    ? [paceOrUser ?? unlimitedPace, userOrGroups as string, maybeGroups ?? []]
    : [unlimitedPace, paceOrUser, userOrGroups as readonly string[]];
  await takeEach(pace, 'add_member', groupIds);
  const r = await getService(s, 'group', '/api/group/invite/multi', { grids: groupIds, member: userId, memberType: -1, srcInteraction: 2, clientLang: 'vi' });
  return Object.entries(recordOf(r.grid_message_map)).map(([groupId, v]) => ({ groupId, zaloCode: numberOf(recordOf(v).error_code) ?? -1 }));
}

/** Xem một nhóm mình chưa vào, qua link mời. */
export async function readGroupByLink(s: ZaloSession, link: string, memberPage?: number): Promise<ZaloGroup | undefined>;
export async function readGroupByLink(s: ZaloSession, pace: Pace | undefined, link: string, memberPage?: number): Promise<ZaloGroup | undefined>;
export async function readGroupByLink(s: ZaloSession, paceOrLink: Pace | string | undefined, linkOrPage?: string | number, maybePage?: number): Promise<ZaloGroup | undefined> {
  const [pace, link, memberPage] = isPaceArg(paceOrLink)
    ? [paceOrLink ?? unlimitedPace, (linkOrPage as string) ?? '', maybePage ?? 1]
    : [unlimitedPace, paceOrLink, typeof linkOrPage === 'number' ? linkOrPage : 1];
  await pace.take('find_group');
  return readGroup(await getService(s, 'group', '/api/group/link/ginfo', { link, avatar_size: 120, member_avatar_size: 120, mpage: memberPage }));
}

export async function joinGroupByLink(s: ZaloSession, link: string): Promise<void>;
export async function joinGroupByLink(s: ZaloSession, pace: Pace | undefined, link: string): Promise<void>;
export async function joinGroupByLink(s: ZaloSession, paceOrLink: Pace | string | undefined, maybeLink?: string): Promise<void> {
  const [pace, link] = isPaceArg(paceOrLink) ? [paceOrLink ?? unlimitedPace, maybeLink ?? ''] : [unlimitedPace, paceOrLink];
  await pace.take('join_group');
  await getService(s, 'group', '/api/group/link/join', { link, clientLang: 'vi' });
}

/** Nhận một lời mời vào nhóm trong hộp lời mời. */
export async function acceptGroupInvite(s: ZaloSession, groupId: string): Promise<void>;
export async function acceptGroupInvite(s: ZaloSession, pace: Pace | undefined, groupId: string): Promise<void>;
export async function acceptGroupInvite(s: ZaloSession, paceOrGroup: Pace | string | undefined, maybeGroup?: string): Promise<void> {
  const [pace, groupId] = isPaceArg(paceOrGroup) ? [paceOrGroup ?? unlimitedPace, maybeGroup ?? ''] : [unlimitedPace, paceOrGroup];
  await pace.take('join_group');
  await getService(s, 'group', '/api/group/inv-box/join', { grid: groupId, lang: 'vi' });
}
