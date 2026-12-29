// Quản trị nhóm, bảng tin và nhắc hẹn.
import {
  addPollOptions, changeGroupAvatar, changeGroupOwner, closePoll, createNote, createPoll, createReminder, deleteGroupInvites, disableGroupLink, disperseGroup, editNote, editReminder, enableGroupLink, leaveGroup, listBoard, listDirectBoard,
  listGroupBlocked, listGroupIds, listGroupInvites, listPendingMembers, listReminders, readGroupContexts, readGroupInvite, readGroupLink, readGroupMembers, readGroups, readPoll, readReminder, readReminderResponses, removeGroupMembers,
  removeReminder, renameGroup, reviewPendingMembers, setGroupBlocked, setGroupDeputies, sharePoll, updateGroupSettings, upgradeToCommunity, votePoll,
} from '@nextstudio/zalo-personal';
import { describe, expect, it } from 'vitest';
import { checkCalls, direct, group, KHACH, NHOM, signedIn } from './support.ts';

const OWN = '900000000000000001';
const settings = { blockName: true, signAdminMsg: false, setTopicOnly: false, enableMsgHistory: true, joinAppr: true, lockCreatePost: false, lockCreatePoll: false, lockSendMsg: false, lockViewMember: false };
const info = { name: 'Nhóm thử', description: 'Mô tả', community: false, ownerId: OWN, deputyIds: [KHACH], totalMembers: 3, avatarUrl: 'https://s120-ava-grp-talk.zadn.vn/g.jpg', settings };
const invite = (id: string) => ({ group: { ...info, id, memberIds: [KHACH], pendingIds: [] }, inviter: { id: KHACH, name: 'Khách A', avatarUrl: 'https://s120-ava-talk.zadn.vn/p.jpg' }, expiresAt: 1_800_000_000_000 });

describe('nhóm', () => {
  checkCalls([
    ['các nhóm đang ở', (s) => listGroupIds(s), 'group_poll', '/api/group/getlg/v4', {}, [NHOM]],
    ['thông tin nhóm; thành viên lấy từ memVerList khi memberIds rỗng', (s) => readGroups(s, [NHOM]), 'group', '/api/group/getmg-v2', { gridVerMap: `{"${NHOM}":0}` }, [{ ...info, id: NHOM, memberIds: [OWN, KHACH, '5'], pendingIds: ['17'] }]],
    ['tên thành viên', (s) => readGroupMembers(s, [KHACH]), 'profile', '/api/social/group/members', { friend_pversion_map: [`${KHACH}_0`] }, [{ id: KHACH, name: 'Khách A' }]],
    ['vai trò của nhóm', (s) => readGroupContexts(s, [NHOM]), 'group', '/api/group/userctx/multiget', { grids: [NHOM] }, [{ id: NHOM, roles: [] }]],
    ['đổi tên', (s) => renameGroup(s, NHOM, 'Tên mới'), 'group', '/api/group/updateinfo', { grid: NHOM, gname: 'Tên mới' }],
    ['cài đặt', (s) => updateGroupSettings(s, NHOM, { ...settings, lockSendMsg: true }), 'group', '/api/group/setting/update', { grid: NHOM, blockName: 1, joinAppr: 1, lockSendMsg: 1, signAdminMsg: 0, blocked_members: [] }],
    ['lên cộng đồng', (s) => upgradeToCommunity(s, NHOM), 'group', '/api/group/upgrade/community', { grId: NHOM }],
    ['đổi trưởng nhóm', (s) => changeGroupOwner(s, NHOM, KHACH), 'group', '/api/group/change-owner', { grid: NHOM, newAdminId: KHACH }],
    ['thêm phó nhóm', (s) => setGroupDeputies(s, NHOM, [KHACH], true), 'group', '/api/group/admins/add', { grid: NHOM, members: [KHACH] }],
    ['bỏ phó nhóm', (s) => setGroupDeputies(s, NHOM, [KHACH], false), 'group', '/api/group/admins/remove', { grid: NHOM, members: [KHACH] }],
    ['mời ra khỏi nhóm', (s) => removeGroupMembers(s, NHOM, [KHACH]), 'group', '/api/group/kickout', { grid: NHOM, members: [KHACH] }, { failedIds: [] }],
    ['chặn khỏi nhóm', (s) => setGroupBlocked(s, NHOM, [KHACH], true), 'group', '/api/group/blockedmems/add', { grid: NHOM, members: [KHACH] }],
    ['bỏ chặn khỏi nhóm', (s) => setGroupBlocked(s, NHOM, [KHACH], false), 'group', '/api/group/blockedmems/remove', { grid: NHOM, members: [KHACH] }],
    ['người bị chặn', (s) => listGroupBlocked(s, NHOM), 'group', '/api/group/blockedmems/list', { grid: NHOM, page: 1, count: 50 }, { members: [{ id: '18', name: 'Bị chặn', avatarUrl: 'https://s120-ava-talk.zadn.vn/p.jpg' }], more: false }],
    ['người chờ duyệt', (s) => listPendingMembers(s, NHOM), 'group', '/api/group/pending-mems/list', { grid: NHOM }, [{ id: '17', name: 'Người xin vào' }]],
    ['duyệt', (s) => reviewPendingMembers(s, NHOM, ['17'], true), 'group', '/api/group/pending-mems/review', { grid: NHOM, members: ['17'], isApprove: 1 }, [{ id: '17', result: 0 }]],
    ['link đang tắt', (s) => readGroupLink(s, NHOM), 'group', '/api/group/link/detail', { grid: NHOM }, { enabled: false }],
    ['bật link', (s) => enableGroupLink(s, NHOM), 'group', '/api/group/link/new', { grid: NHOM }, { enabled: true, link: 'https://zalo.me/g/abc', expiresAt: 1_800_000_000_000 }],
    ['tắt link', (s) => disableGroupLink(s, NHOM), 'group', '/api/group/link/disable', { grid: NHOM }],
    ['lời mời vào nhóm', (s) => listGroupInvites(s), 'group', '/api/group/inv-box/list', { page: 0, invPerPage: 12, lastGroupId: null }, { invites: [invite('700000000000000007')], more: false }],
    ['xem một lời mời', (s) => readGroupInvite(s, NHOM), 'group', '/api/group/inv-box/inv-info', { grId: NHOM }, invite(NHOM)],
    ['bỏ lời mời', (s) => deleteGroupInvites(s, [NHOM], true), 'group', '/api/group/inv-box/mdel-inv', { invitations: `[{"grid":"${NHOM}"}]`, block: 1 }, { deletedIds: [NHOM] }],
    ['rời nhóm lặng lẽ', (s) => leaveGroup(s, NHOM, true), 'group', '/api/group/leave', { grids: [NHOM], silent: 1 }],
    ['giải tán', (s) => disperseGroup(s, NHOM), 'group', '/api/group/disperse', { grid: NHOM }],
  ]);

  it('đổi ảnh nhóm; tên rỗng, ảnh rỗng thì dừng trước khi gọi Zalo', async () => {
    const { sim, session } = await signedIn();
    await changeGroupAvatar(session, NHOM, { bytes: Buffer.from('anh'), width: 30, height: 20 });
    expect(sim.calls.at(-1)).toMatchObject({ service: 'file', path: '/api/group/upavatar', params: { grid: NHOM, originWidth: 30, originHeight: 20 } });
    expect(sim.uploads.at(-1)).toMatchObject({ field: 'fileContent', type: 'image/jpeg' });
    const before = sim.calls.length;
    await expect(renameGroup(session, NHOM, ' ')).rejects.toMatchObject({ code: 'bad_input' });
    await expect(changeGroupAvatar(session, NHOM, { bytes: Buffer.alloc(0), width: 1, height: 1 })).rejects.toMatchObject({ code: 'empty_file' });
    expect(sim.calls).toHaveLength(before);
  });
});

const option = (n: number, voted: boolean) => ({ id: String(n), content: `Lựa chọn ${n}`, votes: voted ? 1 : 0, voted, voterIds: voted ? [OWN] : [] });
const poll = { id: '33', question: 'Đi đâu?', options: [option(1, true), option(2, false)], closed: false, multiple: true, anonymous: false, creatorId: OWN, totalVotes: 1 };
const note = (id: string, title: string) => ({ id, title, creatorId: OWN, createdAt: 10, editedAt: 20 });
describe('bảng tin', () => checkCalls([
  ['danh sách', (s) => listBoard(s, NHOM), 'group_board', '/api/board/list', { group_id: NHOM, page: 1, count: 20 }, { items: [{ kind: 'note', note: note('31', 'Giờ mở cửa') }, { kind: 'pinned_message', id: '32', title: 'Tin ghim' }, { kind: 'poll', poll }], total: 3 }],
  ['bảng tin 1-1', (s) => listDirectBoard(s, KHACH), 'friend_board', '/api/friendboard/list', { conversationId: KHACH }, { items: ['x'], version: 4 }],
  ['tạo ghi chú', (s) => createNote(s, NHOM, 'Giá mới', true), 'group_board', '/api/board/topic/createv2', { grid: NHOM, type: 0, params: '{"title":"Giá mới"}', pinAct: 1, src: 1 }, note('34', 'Giá mới')],
  ['sửa ghi chú', (s) => editNote(s, NHOM, '34', 'Giá cũ'), 'group_board', '/api/board/topic/updatev2', { grid: NHOM, topicId: '34', params: '{"title":"Giá cũ"}', pinAct: 2 }, note('34', 'Giá cũ')],
  ['tạo bình chọn', (s) => createPoll(s, NHOM, { question: 'Đi đâu?', options: ['A', 'B'], multiple: true }), 'group', '/api/poll/create', { group_id: NHOM, question: 'Đi đâu?', options: ['A', 'B'], expired_time: 0, allow_multi_choices: true, is_anonymous: false }, poll],
  ['xem bình chọn', (s) => readPoll(s, '33'), 'group', '/api/poll/detail', { poll_id: 33 }, { ...poll, closed: true }],
  ['thêm lựa chọn', (s) => addPollOptions(s, '33', [{ content: 'C', vote: true }], ['1']), 'group', '/api/poll/option/add', { poll_id: 33, new_options: '[{"voted":true,"content":"C"}]', voted_option_ids: [1] }, [option(1, true), option(2, false)]],
  ['bỏ phiếu', (s) => votePoll(s, '33', ['2']), 'group', '/api/poll/vote', { poll_id: 33, option_ids: [2] }, [option(1, false), option(2, true)]],
  ['khoá bình chọn', (s) => closePoll(s, '33'), 'group', '/api/poll/end', { poll_id: 33 }],
  ['gửi lại bình chọn', (s) => sharePoll(s, '33'), 'group', '/api/poll/share', { poll_id: 33 }],
]));

const made = { title: 'Gọi lại', startTime: 500, repeat: 'daily' as const, emoji: '⏰' };
describe('nhắc hẹn', () => {
  checkCalls([
    ['tạo trong nhóm', (s) => createReminder(s, group, { title: 'Gọi lại', startTime: 500, repeat: 'daily' }), 'group_board', '/api/board/topic/createv2', { grid: NHOM, params: '{"title":"Gọi lại"}', startTime: 500, repeat: 1, pinAct: 0 }, { id: '34', ...made, creatorId: OWN }],
    ['sửa trong nhóm', (s) => editReminder(s, group, '34', made), 'group_board', '/api/board/topic/updatev2', { topicId: '34', startTime: 500, repeat: 1, pinAct: 2 }, { id: '34', ...made, creatorId: OWN }],
    ['sửa ở 1-1', (s) => editReminder(s, direct, '43', made), 'group_board', '/api/board/oneone/update', {}, { id: '43', ...made, creatorId: OWN }],
    ['xoá trong nhóm', (s) => removeReminder(s, group, '34'), 'group_board', '/api/board/topic/remove', { grid: NHOM, topicId: '34' }],
    ['xoá ở 1-1', (s) => removeReminder(s, direct, '43'), 'group_board', '/api/board/oneone/remove', { uid: KHACH, reminderId: '43' }],
    ['danh sách trong nhóm', (s) => listReminders(s, group), 'group_board', '/api/board/listReminder', { objectData: JSON.stringify({ group_id: NHOM, board_type: 1, page: 1, count: 20, last_id: 0, last_type: 0 }) }, [{ id: '41', title: 'Họp', startTime: 99, repeat: 'weekly', emoji: '⏰', creatorId: OWN, accepted: 2, rejected: 1 }]],
    ['danh sách ở 1-1', (s) => listReminders(s, direct), 'group_board', '/api/board/oneone/list', { objectData: JSON.stringify({ uid: KHACH, board_type: 1, page: 1, count: 20, last_id: 0, last_type: 0 }) }, [{ id: '42', title: 'Gọi lại', startTime: 5, repeat: 'none', emoji: '⏰', creatorId: OWN }]],
    ['xem một nhắc hẹn', (s) => readReminder(s, '41'), 'group_board', '/api/board/topic/getReminder', { eventId: '41' }, { id: '41', title: 'Họp', startTime: 99, repeat: 'weekly', emoji: '⏰', creatorId: OWN, accepted: 2, rejected: 1 }],
    ['ai nhận, ai từ chối', (s) => readReminderResponses(s, '41'), 'group_board', '/api/board/topic/listResponseEvent', { eventId: '41' }, { acceptedIds: [KHACH], rejectedIds: ['5'] }],
  ]);

  it('tạo ở 1-1: mọi thứ nằm trong objectData', async () => {
    const { sim, session } = await signedIn();
    await expect(createReminder(session, direct, { title: 'Gọi lại', startTime: 500 })).resolves.toMatchObject({ id: '43', title: 'Gọi lại', repeat: 'none' });
    expect(sim.calls.at(-1)).toMatchObject({ service: 'group_board', path: '/api/board/oneone/create' });
    expect(JSON.parse(sim.calls.at(-1)?.params.objectData as string)).toMatchObject({ toUid: KHACH, creatorUid: OWN, startTime: 500, params: { title: 'Gọi lại' }, emoji: '⏰' });
  });
});
