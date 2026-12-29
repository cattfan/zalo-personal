// Lệnh chạm người lạ hay đưa người vào nhóm: không ép trần cứng (gọi trực tiếp không cần pace), hoặc truyền Pace tùy chọn.
import {
  acceptGroupInvite, addGroupMembers, createGroup, createPace, findUserByPhone, findUserByUsername, findUsersByPhone, inviteToGroups, joinGroupByLink, readGroupByLink, sendFriendRequest, unlimitedPace, ZaloWebError,
  type Json, type Pace, type PaceKind, type ZaloSession,
} from '@nextstudio/zalo-personal';
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { BIG, type ZaloWebSim } from '../src/index.ts';
import { KHACH, NHOM, signedIn } from './support.ts';

const LINK = 'https://zalo.me/g/abc';
type Row = [name: string, run: (s: ZaloSession, pace: Pace) => Promise<unknown>, taken: PaceKind[], service: string, path: string, params: Json, result?: unknown];
const rows: Row[] = [
  ['tìm theo số điện thoại', (s, p) => findUserByPhone(s, p, '0900 000 001'), ['find_user'], 'friend', '/api/friend/profile/get', { phone: '84900000001', reqSrc: 40 }, { id: '14', name: 'Người lạ', avatarUrl: 'https://s240-ava-talk.zadn.vn/f.jpg' }],
  ['tìm theo tên riêng', (s, p) => findUserByUsername(s, p, 'tiem.thu'), ['find_user'], 'friend', '/api/friend/search/by-user-name', { user_name: 'tiem.thu' }, { id: '15', name: 'Tên riêng', avatarUrl: 'https://s240-ava-talk.zadn.vn/f.jpg' }],
  ['tìm nhiều số: mỗi số một lượt', (s, p) => findUsersByPhone(s, p, ['0900000001', '+84900000002']), ['find_user', 'find_user'], 'friend', '/api/friend/profile/multiget', { phones: ['84900000001', '84900000002'] },
    [{ id: BIG, name: 'Người lạ', avatarUrl: 'https://s240-ava-talk.zadn.vn/f.jpg', phone: '84900000001' }]],
  ['gửi lời mời kết bạn', (s, p) => sendFriendRequest(s, p, KHACH, 'Chào bạn'), ['friend_request'], 'friend', '/api/friend/sendreq', { toid: KHACH, msg: 'Chào bạn', reqsrc: 30, srcParams: JSON.stringify({ uidTo: KHACH }) }],
  ['tạo nhóm: mỗi người một lượt', (s, p) => createGroup(s, p, 'Nhóm mới', [KHACH, '5']), ['add_member', 'add_member'], 'group', '/api/group/create/v2', { gname: 'Nhóm mới', nameChanged: 1, members: [KHACH, '5'], membersTypes: [-1, -1] }, { groupId: BIG, addedIds: [KHACH], failedIds: ['5'] }],
  ['thêm người vào nhóm', (s, p) => addGroupMembers(s, p, NHOM, [KHACH, '16']), ['add_member', 'add_member'], 'group', '/api/group/invite/v2', { grid: NHOM, members: [KHACH, '16'], memberTypes: [-1, -1] }, { failedIds: ['16'] }],
  ['mời một người vào nhiều nhóm', (s, p) => inviteToGroups(s, p, KHACH, [NHOM]), ['add_member'], 'group', '/api/group/invite/multi', { grids: [NHOM], member: KHACH, memberType: -1 }, [{ groupId: NHOM, zaloCode: 178 }]],
  ['vào nhóm bằng link', (s, p) => joinGroupByLink(s, p, LINK), ['join_group'], 'group', '/api/group/link/join', { link: LINK }],
  ['nhận lời mời vào nhóm', (s, p) => acceptGroupInvite(s, p, NHOM), ['join_group'], 'group', '/api/group/inv-box/join', { grid: NHOM }],
];

describe('trần tốc độ', () => {
  it.each(rows)('%s', async (_name, run, taken, service, path, params, result) => {
    const { sim, session } = await signedIn();
    const before = sim.calls.length;
    const kinds: PaceKind[] = [];
    const value = await run(session, { take: (kind) => { expect(sim.calls).toHaveLength(before); kinds.push(kind); return Promise.resolve(); } });
    expect(kinds).toEqual(taken);
    expect(sim.calls).toHaveLength(before + 1);
    expect(sim.calls.at(-1)).toMatchObject({ service, path, params });
    expect(value).toStrictEqual(result);
  });

  it('xem nhóm qua link', async () => {
    const { sim, session } = await signedIn();
    const kinds: PaceKind[] = [];
    const g = await readGroupByLink(session, { take: (k) => { kinds.push(k); return Promise.resolve(); } }, LINK);
    expect(kinds).toEqual(['find_group']);
    expect(sim.calls.at(-1)).toMatchObject({ service: 'group', path: '/api/group/link/ginfo', params: { link: LINK, mpage: 1 } });
    expect(g).toMatchObject({ id: '700000000000000006', name: 'Nhóm thử', totalMembers: 3, memberIds: [KHACH] });
  });

  const all: [string, Row[1]][] = [...rows.map((r): [string, Row[1]] => [r[0], r[1]]), ['xem nhóm qua link', (s, p) => readGroupByLink(s, p, LINK)]];
  it.each(all)('%s: hết lượt thì không có gì tới Zalo, lỗi của trần đi thẳng ra ngoài', async (_name, run) => {
    const { sim, session } = await signedIn();
    const before = sim.calls.length;
    const full = new Error('hết lượt');
    await expect(run(session, { take: () => Promise.reject(full) })).rejects.toBe(full);
    expect(sim.calls).toHaveLength(before);
  });

  it('hết lượt giữa chừng thì cả danh sách dừng', async () => {
    const { sim, session } = await signedIn();
    const before = sim.calls.length;
    let left = 1;
    const pace: Pace = { take: () => (left-- > 0 ? Promise.resolve() : Promise.reject(new Error('hết lượt'))) };
    await expect(addGroupMembers(session, pace, NHOM, [KHACH, '5', '6'])).rejects.toThrow('hết lượt');
    expect(sim.calls).toHaveLength(before);
  });
});

it('không có tài khoản, hoặc không cho tìm (216) thì undefined; lỗi khác vẫn là lỗi', async () => {
  const { sim, session } = await signedIn();
  const pace: Pace = { take: () => Promise.resolve() };
  const lookups: [string, (sim: ZaloWebSim) => Promise<unknown>][] = [['/api/friend/profile/get', () => findUserByPhone(session, pace, '0900000001')], ['/api/friend/search/by-user-name', () => findUserByUsername(session, pace, 'a')]];
  for (const [path, run] of lookups) {
    sim.faults.set(path, 216);
    await expect(run(sim)).resolves.toBeUndefined();
    sim.faults.set(path, 221);
    await expect(run(sim)).rejects.toMatchObject({ code: 'zalo_error', zaloCode: 221 });
  }
});

it('lỗi không mang số điện thoại, địa chỉ, cookie, khoá hay mã máy', async () => {
  const { sim, session } = await signedIn();
  const pace: Pace = { take: () => Promise.resolve() };
  for (const fault of [221, 'network'] as const) {
    sim.faults.set('/api/friend/profile/get', fault);
    const e: unknown = await findUserByPhone(session, pace, '0900000001').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ZaloWebError);
    const text = inspect(e, { depth: 9, showHidden: true });
    for (const secret of ['84900000001', '900000001', 'params=', 'zpsid', session.secretKey, session.deviceId]) expect(text).not.toContain(secret);
  }
});

it('số điện thoại sai, danh sách rỗng, tên nhóm rỗng: dừng trước khi lấy lượt', async () => {
  const { sim, session } = await signedIn();
  const before = sim.calls.length;
  const pace: Pace = { take: () => Promise.reject(new Error('không được lấy lượt')) };
  for (const run of [() => findUserByPhone(session, pace, 'abc'), () => findUsersByPhone(session, pace, []), () => createGroup(session, pace, ' ', [KHACH]), () => addGroupMembers(session, pace, NHOM, []), () => findUserByUsername(session, pace, ' ')]) {
    await expect(run()).rejects.toMatchObject({ code: 'bad_input' });
  }
  expect(sim.calls).toHaveLength(before);
});

describe('không giới hạn mặc định và createPace tùy chọn', () => {
  it('gọi trực tiếp mọi hàm outreach không cần pace (không đặt trần phía thư viện)', async () => {
    const { session } = await signedIn();
    await expect(findUserByPhone(session, '0900 000 001')).resolves.toMatchObject({ id: '14' });
    await expect(findUserByUsername(session, 'tiem.thu')).resolves.toMatchObject({ id: '15' });
    await expect(findUsersByPhone(session, ['0900000001'])).resolves.toHaveLength(1);
    await expect(sendFriendRequest(session, KHACH, 'Chào bạn')).resolves.toBeUndefined();
    await expect(createGroup(session, 'Nhóm mở', [KHACH])).resolves.toMatchObject({ groupId: BIG });
    await expect(addGroupMembers(session, NHOM, [KHACH])).resolves.toEqual({ failedIds: ['16'] });
    await expect(inviteToGroups(session, KHACH, [NHOM])).resolves.toEqual([{ groupId: NHOM, zaloCode: 178 }]);
    await expect(readGroupByLink(session, LINK)).resolves.toMatchObject({ id: '700000000000000006' });
    await expect(joinGroupByLink(session, LINK)).resolves.toBeUndefined();
    await expect(acceptGroupInvite(session, NHOM)).resolves.toBeUndefined();
    await expect(findUserByPhone(session, unlimitedPace, '0900 000 001')).resolves.toMatchObject({ id: '14' });
  });

  it('createPace tùy chọn giới hạn theo cửa sổ trượt, an toàn song song, giữ quota nguyên tử theo lô, và chuẩn hoá 0084…', async () => {
    const { sim, session } = await signedIn();
    // 0084... phải ra 84..., không ra 84084...
    await findUserByPhone(session, '0084900000001');
    expect(sim.calls.at(-1)?.params.phone).toBe('84900000001');

    // Kiểm tra kiểm quota nguyên tử theo lô: còn 2 lượt mà hỏi 3 số thì từ chối ngay và KHÔNG đốt 2 lượt còn lại
    const pace = createPace({ limits: { find_user: { max: 2, windowMs: 60_000 } } });
    await expect(findUsersByPhone(session, pace, ['0900000001', '0900000002', '0900000003'])).rejects.toMatchObject({ code: 'rate_limited' });
    await findUserByPhone(session, pace, '0900000001');
    await findUserByPhone(session, pace, '0900000002');
    await expect(findUserByPhone(session, pace, '0900000003')).rejects.toMatchObject({ code: 'rate_limited' });

    // Kiểm tra tuần tự hóa khi gọi song song với minDelayMs
    const spaced = createPace({ minDelayMs: 35, maxDelayMs: 35 });
    const doneAt: number[] = [];
    const t0 = Date.now();
    await Promise.all([
      spaced.take('find_user').then(() => doneAt.push(Date.now() - t0)),
      spaced.take('find_user').then(() => doneAt.push(Date.now() - t0)),
      spaced.take('find_user').then(() => doneAt.push(Date.now() - t0)),
    ]);
    expect(doneAt[2]! - doneAt[0]!).toBeGreaterThanOrEqual(55);
  });
});
