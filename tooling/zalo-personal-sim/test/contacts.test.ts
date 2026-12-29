// Danh bạ, hồ sơ, tài khoản đang nối.
import {
  acceptFriendRequest, blockUser, cancelFriendRequest, changeAvatar, decryptGlobalIds, deleteAvatars, encryptGlobalIds, keepAlive, listAliases, listAvatars, listCloseFriends, listDevices, listFriends, listIncomingFriends, listOnlineFriends,
  listSentRequests, listSharedGroups, readAvatars, readBusiness, readFriendContexts, readFriendship, readFullAvatar, readLastOnline, readMiniProfiles, readOwnProfile, readSettings, rejectFriendRequest, removeAlias, removeFriend, reuseAvatar,
  setAlias, setFeedBlocked, setInBackground, setLanguage, setOnline, unblockUser, updateBio, updateOwnProfile, updateSetting,
} from '@nextstudio/zalo-personal';
import { describe, expect, it } from 'vitest';
import { BIG } from '../src/index.ts';
import { checkCalls, KHACH, NHOM, signedIn } from './support.ts';

const avatarUrl = 'https://s120-ava-talk.zadn.vn/k.jpg';
const khachA = { id: KHACH, name: 'Khách A', avatarUrl };

describe('bạn bè', () => checkCalls([
  ['danh bạ', (s) => listFriends(s), 'profile', '/api/social/friend/getfriends', { page: 1, count: 20_000, incInvalid: 1 }, [khachA, { id: BIG, name: 'Khách B', avatarUrl }]],
  ['bạn thân', (s) => listCloseFriends(s), 'profile', '/api/social/friend/getclosedfriends', {}, [khachA]],
  ['đang online', (s) => listOnlineFriends(s), 'profile', '/api/social/friend/onlines', {}, [{ id: KHACH, status: 'Đang rảnh' }, { id: '5' }]],
  ['tên gợi nhớ', (s) => listAliases(s), 'alias', '/api/alias/list', { page: 1, count: 100 }, [{ id: KHACH, alias: 'Cô Ba' }]],
  ['đặt tên gợi nhớ', (s) => setAlias(s, KHACH, 'Cô Ba'), 'alias', '/api/alias/update', { friendId: KHACH, alias: 'Cô Ba' }],
  ['bỏ tên gợi nhớ', (s) => removeAlias(s, KHACH), 'alias', '/api/alias/remove', { friendId: KHACH }],
  ['lời mời tới và gợi ý', (s) => listIncomingFriends(s), 'friend', '/api/friend/recommendsv2/list', {}, [
    { id: '11', name: 'Người mời', avatarUrl, kind: 'request', seen: false, message: 'Kết bạn nhé', at: 7 }, { id: '12', name: 'Người gợi ý', avatarUrl, kind: 'suggestion', seen: true, at: 8 },
  ]],
  ['lời mời đã gửi', (s) => listSentRequests(s), 'friend', '/api/friend/requested/list', {}, [{ id: '13', name: 'Người chờ', message: 'Chào', at: 6 }]],
  ['quan hệ với một người', (s) => readFriendship(s, KHACH), 'friend', '/api/friend/reqstatus', { fid: KHACH }, { friend: false, sent: true, received: false }],
  ['nhận lời mời', (s) => acceptFriendRequest(s, KHACH), 'friend', '/api/friend/accept', { fid: KHACH, language: 'vi' }],
  ['từ chối lời mời', (s) => rejectFriendRequest(s, KHACH), 'friend', '/api/friend/reject', { fid: KHACH }],
  ['rút lời mời', (s) => cancelFriendRequest(s, KHACH), 'friend', '/api/friend/undo', { fid: KHACH }],
  ['xoá bạn', (s) => removeFriend(s, KHACH), 'friend', '/api/friend/remove', { fid: KHACH }],
  ['chặn', (s) => blockUser(s, KHACH), 'friend', '/api/friend/block', { fid: KHACH }],
  ['bỏ chặn', (s) => unblockUser(s, KHACH), 'friend', '/api/friend/unblock', { fid: KHACH }],
  ['chặn xem nhật ký', (s) => setFeedBlocked(s, KHACH, true), 'friend', '/api/friend/feed/block', { fid: KHACH, isBlockFeed: 1 }],
  ['nhóm chung', (s) => listSharedGroups(s, [KHACH]), 'friend', '/api/friend/group/related', { friend_ids: JSON.stringify([KHACH]) }, [{ id: KHACH, groupIds: [NHOM] }]],
  ['vai trò của bạn bè', (s) => readFriendContexts(s, [KHACH]), 'friend', '/api/friend/context/multiget', { fids: [KHACH] }, [{ id: KHACH, purpose: 'work', roles: ['customer'] }]],
]));

describe('hồ sơ', () => checkCalls([
  ['hồ sơ gọn', (s) => readMiniProfiles(s, [KHACH]), 'profile', '/api/social/friend/getminiprofiles', { friend_ids: [KHACH], srcReq: 5 }, [{ id: KHACH, name: 'Khách A' }]],
  ['ảnh đại diện nhiều người', (s) => readAvatars(s, [KHACH]), 'profile', '/api/social/profile/avatar-url', { friend_ids: [KHACH] }, [{ id: KHACH, url: 'https://s240-ava-talk.zadn.vn/a.jpg' }]],
  ['ảnh cỡ đầy đủ', (s) => readFullAvatar(s, KHACH), 'profile', '/api/social/profile/avatar', { fid: KHACH }, 'https://ava-talk.zadn.vn/full.jpg'],
  ['lần online cuối', (s) => readLastOnline(s, KHACH), 'profile', '/api/social/profile/lastOnline', { uid: KHACH, conv_type: 1 }, { at: 1_766_000_000_000 }],
  ['thông tin kinh doanh', (s) => readBusiness(s, KHACH), 'profile', '/api/social/friend/get-bizacc', { fid: KHACH }, { category: 7, description: 'Bán cà phê', address: 'Đà Lạt' }],
  ['mã dùng chung → mã người', (s) => decryptGlobalIds(s, ['g1']), 'profile', '/api/gid/decrypt', { globalUids: '["g1"]' }, [{ from: 'g1', to: BIG }]],
  ['mã người → mã dùng chung', (s) => encryptGlobalIds(s, [KHACH]), 'profile', '/api/gid/encrypt', { noiseUids: JSON.stringify([KHACH]) }, [{ from: KHACH, to: 'gid' }]],
]));

describe('tài khoản đang nối', () => {
  const image = { bytes: Buffer.from('anh'), width: 300, height: 200 };
  checkCalls([
    ['hồ sơ của mình', (s) => readOwnProfile(s), 'profile', '/api/social/profile/me-v2', {}, { id: '900000000000000001', name: 'Tiệm Thử', avatarUrl, bio: 'Chào bạn', gender: 'male', birthday: '01/02/1990' }],
    ['sửa hồ sơ', (s) => updateOwnProfile(s, { name: 'Tiệm Mới', birthday: '1990-02-01', gender: 'female', business: { category: 7, address: 'Đà Lạt' } }), 'profile', '/api/social/profile/update',
      { profile: '{"name":"Tiệm Mới","dob":"1990-02-01","gender":1}', biz: '{"cate":7,"addr":"Đà Lạt"}' }],
    ['dòng giới thiệu', (s) => updateBio(s, 'Mở cửa 8 giờ'), 'profile', '/api/social/profile/status', { status: 'Mở cửa 8 giờ' }],
    ['ngôn ngữ', (s) => setLanguage(s, 'VI'), 'profile', '/api/social/profile/updatelang', { language: 'VI' }],
    ['ảnh từng dùng', (s) => listAvatars(s), 'profile', '/api/social/avatar-list', { page: 1, count: 50, albumId: '0' }, { avatars: [{ photoId: BIG, url: 'https://ava-talk.zadn.vn/o.jpg' }], more: false }],
    ['dùng lại ảnh cũ', (s) => reuseAvatar(s, '5'), 'profile', '/api/social/reuse-avatar', { photoId: '5', isPostSocial: 0 }],
    ['xoá ảnh cũ', (s) => deleteAvatars(s, ['5']), 'profile', '/api/social/del-avatars', { delPhotos: '[{"photoId":"5"}]' }, { deletedIds: ['5'] }],
    ['đọc cài đặt', (s) => readSettings(s), 'wpa', '/api/setting/me', {}, { view_birthday: 2, show_online_status: 1, display_seen_status: 1, receive_message: 1, accept_stranger_call: 4, archived_chat_status: 1, quick_message_status: 0 }],
    ['ghi cài đặt: tên khi ghi khác tên khi đọc', (s) => updateSetting(s, 'quick_message_status', 1), 'wpa', '/api/setting/update', { quickMessageStatus: 1 }],
    ['báo đang mở', (s) => setOnline(s, true), 'profile', '/api/social/profile/ping', { status: 1 }],
    ['báo đã đóng', (s) => setOnline(s, false), 'profile', '/api/social/profile/deactive', { status: 0 }],
    ['xuống nền', (s) => setInBackground(s), 'profile', '/api/social/profile/changefgtobg', {}],
    ['giữ phiên', (s) => keepAlive(s), 'chat', '/keepalive', {}],
    ['thiết bị: không đọc khoá và chữ ký', (s) => listDevices(s), 'aext', '/api/devices/linked', {}, [{ id: 'may-1', lastActiveAt: 1_766_000_000_000, companions: 2 }]],
  ]);

  it('đổi ảnh đại diện', async () => {
    const { sim, session } = await signedIn();
    await changeAvatar(session, image);
    expect(sim.calls.at(-1)).toMatchObject({ service: 'file', path: '/api/profile/upavatar', params: { avatarSize: 120, metaData: '{"origin":{"width":300,"height":200},"processed":{"width":300,"height":200,"size":3}}' } });
    expect(sim.calls.at(-1)?.params.clientId).toMatch(/^900000000000000001\d\d:\d\d \d\d\/\d\d\/\d{4}$/);
    expect(sim.uploads.at(-1)).toMatchObject({ field: 'fileContent', type: 'image/jpeg' });
  });

  it('ngày sinh sai dạng, người giấu giờ online, người không kinh doanh', async () => {
    const { sim, session } = await signedIn();
    await expect(updateOwnProfile(session, { name: 'a', birthday: '1/2/1990', gender: 'male' })).rejects.toMatchObject({ code: 'bad_input' });
    sim.replies.set('/api/social/profile/lastOnline', { settings: { show_online_status: false }, lastOnline: 5 });
    await expect(readLastOnline(session, KHACH)).resolves.toEqual({});
    sim.replies.set('/api/social/friend/get-bizacc', { pkgId: 0 });
    await expect(readBusiness(session, KHACH)).resolves.toBeUndefined();
  });
});
