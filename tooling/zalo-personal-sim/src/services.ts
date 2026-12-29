// Bảng lệnh của các dịch vụ Zalo Web giả: dịch vụ nào, gọi kiểu gì, trả về dạng gì.
// Viết độc lập với packages/zalo-personal: gọi sai dịch vụ hay sai kiểu thì máy giả từ chối, như Zalo.
import type { Json } from '@nextstudio/zalo-personal';
import { denoised } from './phone.ts';

/** form: POST, tham số trong thân. query: GET, tham số trong địa chỉ. bare: GET không tham số. query-post: POST không thân. upload: POST nhiều phần, tham số trong địa chỉ. */
export type Verb = 'form' | 'query' | 'bare' | 'query-post' | 'upload';

/** Việc bảng lệnh nhờ máy giả làm: phát sự kiện qua đường nghe. */
export interface Backend {
  readonly uid: string;
  /** Ghi một tin của chính tài khoản và phát tin vọng. */
  sent(params: Json, content: unknown, msgType?: string): Json;
  push(cmd: number, data: unknown): void;
  uploaded(params: Json, kind: 'photo' | 'file'): Json;
}
export interface Route { service: string; verb: Verb; reply(params: Json, sim: Backend): unknown }

/** Số nguyên lớn viết trần trong JSON, như Zalo có lúc làm. */
/** JSON.rawJSON có từ V8 11.4 (Node 21+); Node 20 thì máy giả đánh dấu số rồi toJson bỏ ngoặc kép, để vẫn gửi số lớn đúng như Zalo. */
const rawJSON = (JSON as { rawJSON?: (text: string) => unknown }).rawJSON;
class BigDigits {
  readonly digits: string;
  constructor(digits: string) { this.digits = digits; }
  toJSON(): string { return this.digits; }
}
export const bigNumber = (digits: string): unknown => (typeof rawJSON === 'function' ? rawJSON(digits) : new BigDigits(digits));
const MARK = '\u0000big\u0000';
/** JSON.stringify của máy giả: số từ bigNumber ra dạng số trên mọi runtime. */
export function toJson(value: unknown): string {
  if (typeof rawJSON === 'function') return JSON.stringify(value);
  const text = JSON.stringify(value, function (this: Record<string, unknown>, key: string, v: unknown): unknown {
    const original = this[key];
    return original instanceof BigDigits ? `${MARK}${original.digits}` : v;
  });
  return text.replace(/"\\u0000big\\u0000(\d+)"/g, '$1');
}

export const BIG = '9007199254740993';
const person = (id: unknown, name: string): Json => ({ id, dName: name, zaloName: name, avatar: 'https://s120-ava-talk.zadn.vn/p.jpg', avatar_25: '', accountStatus: 0, type: 0 });
const user = (userId: unknown, name: string): Json => ({ userId, username: '', displayName: name, zaloName: name, avatar: 'https://s120-ava-talk.zadn.vn/k.jpg', gender: 0, dob: 0, sdob: '01/02/1990', status: 'Chào bạn', phoneNumber: '84900000000', isFr: 1, isBlocked: 0 });
const found = (uid: unknown, name: string): Json => ({ uid, zalo_name: name, display_name: name, avatar: 'https://s240-ava-talk.zadn.vn/f.jpg', gender: 1, dob: 0, sdob: '01/02/1990', status: '', globalId: 'g' });
const group = (id: unknown): Json => ({
  groupId: id, name: 'Nhóm thử', desc: 'Mô tả', type: 1, creatorId: '900000000000000001', version: '3', avt: 'https://s120-ava-grp-talk.zadn.vn/g.jpg', fullAvt: '', memberIds: [], adminIds: ['800000000000000009'],
  currentMems: [person('800000000000000009', 'Khách A')], hasMoreMember: 0, subType: 1, totalMember: 3, maxMember: 1000, createdTime: 1, visibility: 0, globalId: 'G',
  setting: { blockName: 1, signAdminMsg: 0, addMemberOnly: 0, setTopicOnly: 0, enableMsgHistory: 1, joinAppr: 1, lockCreatePost: 0, lockCreatePoll: 0, lockSendMsg: 0, lockViewMember: 0, bannFeature: 0, dirtyMedia: 0, banDuration: 0 },
});
const invite = (id: unknown): Json => ({ groupInfo: group(id), inviterInfo: person('800000000000000009', 'Khách A'), grCreatorInfo: person('1', 'Chủ'), expiredTs: '1800000000000', type: 1 });
const parse = (v: unknown): Json => JSON.parse(v as string) as Json;
const note = (id: string, p: Json): Json => ({ id, type: 0, color: p.color, emoji: p.emoji, startTime: p.startTime, duration: -1, params: p.params, creatorId: '900000000000000001', editorId: '900000000000000001', createTime: 10, editTime: 20, repeat: p.repeat });
const options = (voted: readonly unknown[] = []): Json[] => [1, 2].map((n) => ({ option_id: n, content: `Lựa chọn ${n}`, votes: voted.includes(n) ? 1 : 0, voted: voted.includes(n), voters: voted.includes(n) ? ['900000000000000001'] : [] }));
const poll = (id: unknown, question: string, closed = false): Json => ({
  poll_id: id, creator: '900000000000000001', question, options: options([1]), joined: true, closed, allow_multi_choices: true, allow_add_new_option: true, is_anonymous: false, poll_type: 0, created_time: 1, updated_time: 1, expired_time: 0, is_hide_vote_preview: false, num_vote: 1,
});
const userReminder = (o: Json, id: string): Json => ({ reminderId: id, creatorUid: '900000000000000001', toUid: o.toUid, emoji: o.emoji, color: o.color, createTime: 1, repeat: o.repeat, startTime: o.startTime, editTime: 0, endTime: 0, params: { ...(o.params as Json), setTitle: true }, type: 0 });
const groupReminder = (id: string): Json => ({ id, groupId: '700000000000000005', creatorId: '900000000000000001', editorId: '', emoji: '⏰', color: -1, editTime: 0, eventType: 0, responseMem: { rejectMember: 1, myResp: 0, acceptMember: 2 }, params: { title: 'Họp' }, type: 0, duration: -1, repeat: 2, startTime: 99, createTime: 1 });
const label = { id: 1, text: 'Khách quen', textKey: 'LABEL_1', conversations: ['800000000000000009', 'g700000000000000005'], color: '#ff0000', offset: 2, emoji: '', createTime: 5 };
const quick = (id: number, p: Json): Json => ({ id, keyword: p.keyword, type: p.type, createdTime: 1, lastModified: 1, message: { ...(p.message as Json), params: null }, media: p.media ?? null });
const autoReply = (id: number, p: Json): Json => ({ id, weight: 0, enable: p.enable, modifiedTime: 1, startTime: p.startTime, endTime: p.endTime, content: p.content, scope: p.scope, uids: p.uids, ownerId: 1, recurrence: p.recurrence, createdTime: 1 });
const catalog = (id: string, name: unknown): Json => ({ id, name, version: 1, ownerId: '900000000000000001', isDefault: false, path: '', catalogPhoto: null, totalProduct: 4, created_time: 1 });
const product = (id: unknown, p: Json): Json => ({ product_id: id, product_name: p.product_name, price: p.price, description: p.description, path: '', currency_unit: p.currency_unit, product_photos: p.product_photos, create_time: p.create_time, catalog_id: p.catalog_id, owner_id: '900000000000000001' });
const account = (id: unknown, p: Json): Json => ({ id: 'x', account_id: id, bin: p.bin, bank_number: p.bank_number, holder_name: p.holder_name, default: true, is_default: true, created_at: 1, updated_at: 1 });
const sticker = (id: unknown): Json => ({ id, cateId: 10, type: 7, text: 'chào', uri: '', stickerUrl: 'https://zalo-api.zadn.vn/s.png', stickerSpriteUrl: '', stickerWebpUrl: null, totalFrames: 1 });
const stickerRefs = [{ type: 7, cate_id: 10, sticker_id: 21 }];
const gifs = { data_list: [{ id: 'gif1', original: { url: 'https://media.giphy.com/o.gif', width: 200, height: 100 }, normal: {}, hd: {}, preview: { url: 'https://media.giphy.com/p.gif', width: 20, height: 10 } }], has_more: 1 };
const versions = { version_ls_catalog: 2, version_catalog: 2 };

/** Tin cũ của nhóm, trả về dạng chuỗi JSON trong JSON. */
const oldGroupMessage = (idTo: unknown): string => `{"msgId":${BIG},"cliMsgId":"5","uidFrom":"800000000000000009","idTo":"${String(idTo)}","ts":"9","msgType":"webchat","dName":"Khách A","content":"tin cũ"}`;

const R = (service: string, verb: Verb, reply: Route['reply'] = () => ''): Route => ({ service, verb, reply });
const text = (p: Json, s: Backend): Json => s.sent(p, p.message);
const forwarded = (p: Json, s: Backend): Json => s.sent(p, { params: p.msgInfo }, ({ 3: 'chat.voice', 5: 'chat.video.msg', 6: 'chat.recommended' } as Record<number, string>)[p.msgType as number]);
const multiForward = (p: Json, s: Backend): Json => {
  const to = ((p.toIds ?? p.grids) as Json[])[0] ?? {};
  return { success: [{ clientId: to.clientId, ...s.sent({ clientId: to.clientId, toid: to.toUid, grid: to.grid }, parse(p.msgInfo).message) }], fail: [] };
};
const reacted = (inGroup: boolean) => (p: Json, s: Backend): Json => {
  const item = ((p.react_list as Json[])[0] ?? {});
  s.push(612, { reacts: [], reactGroups: [], [inGroup ? 'reactGroups' : 'reacts']: [{ actionId: '1', msgId: BIG, cliMsgId: '1', msgType: 'chat.reaction', uidFrom: '0', idTo: p.toid ?? p.grid, content: item.message, ts: '3', ttl: 0 }] });
  return { msgIds: `[${BIG}]` };
};
const recalled = (p: Json, s: Backend): Json => { s.sent({ ...p, clientId: p.clientId }, { deleteMsg: 1, globalMsgId: bigNumber(String(p.msgId)), cliMsgId: bigNumber(String(p.cliMsgIdUndo)), srcId: 0, destId: 0 }, 'chat.undo'); return { status: 0 }; };
const done = (): Json => ({ status: 0 });
const marks = (): Json => ({ data: '{"updateId":1}', status: 0 });
const byId = (ids: unknown, make: (id: string) => unknown): Json => Object.fromEntries((ids as string[]).map((id) => [id, make(id)]));

export const ROUTES: Record<string, Route> = {
  // Tin
  '/api/message/sms': R('chat', 'form', text),
  '/api/message/quote': R('chat', 'form', text),
  '/api/group/sendmsg': R('group', 'form', text),
  '/api/group/mention': R('group', 'form', text),
  '/api/group/quote': R('group', 'form', text),
  '/api/message/sticker': R('chat', 'form', (p, s) => s.sent(p, { id: p.stickerId, catId: p.cateId, type: p.type }, 'chat.sticker')),
  '/api/group/sticker': R('group', 'form', (p, s) => s.sent(p, { id: p.stickerId, catId: p.cateId, type: p.type }, 'chat.sticker')),
  '/api/message/link': R('chat', 'form', (p, s) => s.sent({ ...p, toid: p.toId }, { href: p.href, title: p.title }, 'chat.recommended')),
  '/api/group/sendlink': R('group', 'form', (p, s) => s.sent(p, { href: p.href, title: p.title }, 'chat.recommended')),
  '/api/message/photo_original/upload': R('file', 'upload', (p, s) => s.uploaded(p, 'photo')),
  '/api/group/photo_original/upload': R('file', 'upload', (p, s) => s.uploaded(p, 'photo')),
  '/api/message/asyncfile/upload': R('file', 'upload', (p, s) => s.uploaded(p, 'file')),
  '/api/group/asyncfile/upload': R('file', 'upload', (p, s) => s.uploaded(p, 'file')),
  '/api/message/photo_original/send': R('file', 'form', (p, s) => s.sent(p, { href: p.rawUrl }, 'chat.photo')),
  '/api/group/photo_original/send': R('file', 'form', (p, s) => s.sent(p, { href: p.rawUrl }, 'chat.photo')),
  '/api/message/asyncfile/msg': R('file', 'form', (p, s) => s.sent(p, { href: p.fileUrl }, 'share.file')),
  '/api/group/asyncfile/msg': R('file', 'form', (p, s) => s.sent(p, { href: p.fileUrl }, 'share.file')),
  '/api/message/upthumb': R('file', 'upload', () => ({ hdUrl: 'https://photo.zdn.vn/th.jpg', url: 'https://photo.zdn.vn/t.jpg', clientFileId: 1, fileId: 2 })),
  '/api/message/gif': R('file', 'upload', (p, s) => s.sent(p, { thumb: p.thumb }, 'chat.gif')),
  '/api/group/gif': R('file', 'upload', (p, s) => s.sent(p, { thumb: p.thumb }, 'chat.gif')),
  '/api/message/forward': R('file', 'form', (p, s) => forwarded({ ...p, toid: p.toId }, s)),
  '/api/group/forward': R('file', 'form', forwarded),
  '/api/message/mforward': R('file', 'form', multiForward),
  '/api/group/mforward': R('file', 'form', multiForward),
  '/api/message/parselink': R('file', 'query', (p) => ({ data: { thumb: 'https://photo.zdn.vn/l.jpg', title: 'Trang thử', desc: 'Mô tả', src: 'riviu.vn', href: p.link, media: { type: 0, count: 0, mediaTitle: '', artist: '', streamUrl: '', stream_icon: '' }, stream_icon: '' }, error_maps: {} })),
  '/api/message/scanurl': R('file', 'form', () => ({ isSafe: true })),
  '/api/message/reaction': R('reaction', 'form', reacted(false)),
  '/api/group/reaction': R('reaction', 'form', reacted(true)),
  '/api/message/undo': R('chat', 'form', recalled),
  '/api/group/undomsg': R('group', 'form', recalled),
  '/api/message/delete': R('chat', 'form', done),
  '/api/group/deletemsg': R('group', 'form', done),
  '/api/message/deliveredv2': R('chat', 'form'),
  '/api/group/deliveredv2': R('group', 'form', done),
  '/api/message/seenv2': R('chat', 'form', done),
  '/api/group/seenv2': R('group', 'form', done),
  '/api/message/typing': R('chat', 'form', done),
  '/api/group/typing': R('group', 'form', done),
  '/api/message/deleteconver': R('chat', 'form', done),
  '/api/group/deleteconver': R('group', 'form', done),
  // Người
  '/api/social/friend/getprofiles/v2': R('profile', 'form', (p) => ({ unchanged_profiles: {}, phonebook_version: 12, changed_profiles: Object.fromEntries((p.friend_pversion_map as string[]).map((v) => [v.replace(/_0$/, ''), user(v.replace(/_0$/, ''), 'Khách A')])) })),
  '/api/social/friend/getminiprofiles': R('profile', 'form', (p) => byId(p.friend_ids, (id) => ({ userId: id, zaloName: 'Khách A', avatar: '', globalId: 'g', type: 0, oaInfo: null }))),
  '/api/social/profile/avatar-url': R('profile', 'query', (p) => byId(p.friend_ids, () => ({ avatar: 'https://s240-ava-talk.zadn.vn/a.jpg' }))),
  '/api/social/profile/avatar': R('profile', 'query', () => ({ full_avatar: 'https://ava-talk.zadn.vn/full.jpg', bk_full_avatar: '' })),
  '/api/friend/mget-qr': R('friend', 'form', (p) => byId(p.fids, () => 'https://qr-talk.zdn.vn/q.jpg')),
  '/api/social/profile/lastOnline': R('profile', 'query', () => ({ settings: { show_online_status: true }, lastOnline: 1_766_000_000_000 })),
  '/api/social/friend/get-bizacc': R('profile', 'form', () => ({ biz: { desc: 'Bán cà phê', cate: 7, addr: 'Đà Lạt', website: '', email: null }, setting_start_page: null, pkgId: 1 })),
  '/api/gid/decrypt': R('profile', 'query', (p) => ({ data: byId(parse(p.globalUids), (id) => denoised(id) ?? bigNumber(BIG)) })),
  '/api/gid/encrypt': R('profile', 'query', (p) => ({ data: byId(parse(p.noiseUids), () => 'gid') })),
  '/api/social/friend/getfriends': R('profile', 'query', () => [user('800000000000000009', 'Khách A'), user(bigNumber(BIG), 'Khách B')]),
  '/api/social/friend/getclosedfriends': R('profile', 'query', () => [user('800000000000000009', 'Khách A')]),
  '/api/social/friend/onlines': R('profile', 'query', () => ({ predefine: [], ownerStatus: '', onlines: [{ userId: '800000000000000009', status: '{"status":"Đang rảnh"}' }, { userId: '5', status: '' }] })),
  '/api/alias/list': R('alias', 'query', () => ({ items: [{ userId: '800000000000000009', alias: 'Cô Ba' }], updateTime: '1' })),
  '/api/alias/update': R('alias', 'query'),
  '/api/alias/remove': R('alias', 'query'),
  '/api/friend/recommendsv2/list': R('friend', 'query', () => ({ expiredDuration: 1, collapseMsgListConfig: {}, recommItems: [
    { recommItemType: 1, dataInfo: { ...user('11', 'Người mời'), recommType: 2, recommSrc: 30, recommTime: 7, recommInfo: { suggestWay: 0, source: 0, message: 'Kết bạn nhé', customText: null }, isSeenFriendReq: false } },
    { recommItemType: 1, dataInfo: { ...user('12', 'Người gợi ý'), recommType: 1, recommSrc: 0, recommTime: 8, recommInfo: { message: '' }, isSeenFriendReq: true } },
  ] })),
  '/api/friend/requested/list': R('friend', 'query', () => ({ 13: { userId: '13', zaloName: 'Người chờ', displayName: 'Người chờ', avatar: '', globalId: '', fReqInfo: { message: 'Chào', src: 30, time: 6 } } })),
  '/api/friend/reqstatus': R('friend', 'query', () => ({ addFriendPrivacy: 0, isSeenFriendReq: false, is_friend: 0, is_requested: 0, is_requesting: 1 })),
  '/api/friend/accept': R('friend', 'form'),
  '/api/friend/reject': R('friend', 'form'),
  '/api/friend/undo': R('friend', 'form'),
  '/api/friend/remove': R('friend', 'form'),
  '/api/friend/block': R('friend', 'form'),
  '/api/friend/unblock': R('friend', 'form'),
  '/api/friend/feed/block': R('friend', 'form'),
  '/api/friend/group/related': R('friend', 'form', (p) => ({ groupRelateds: byId(parse(p.friend_ids), () => ['700000000000000005']) })),
  '/api/friend/context/multiget': R('friend', 'form', (p) => byId(p.fids, () => ({ purpose: 'work', role: ['customer'] }))),
  '/api/friendboard/list': R('friend_board', 'query', () => ({ data: ['x'], version: 4 })),
  // Người lạ
  '/api/friend/profile/get': R('friend', 'query', () => found('14', 'Người lạ')),
  '/api/friend/search/by-user-name': R('friend', 'query', () => found('15', 'Tên riêng')),
  '/api/friend/profile/multiget': R('friend', 'query', (p) => ({ [(p.phones as string[])[0] ?? '']: found(bigNumber(BIG), 'Người lạ') })),
  '/api/friend/sendreq': R('friend', 'form'),
  '/api/group/create/v2': R('group', 'query-post', (p) => ({ groupType: 1, sucessMembers: (p.members as string[]).slice(0, 1), groupId: bigNumber(BIG), errorMembers: (p.members as string[]).slice(1), error_data: {} })),
  '/api/group/invite/v2': R('group', 'form', () => ({ errorMembers: ['16'], error_data: { 178: ['16'] } })),
  '/api/group/invite/multi': R('group', 'query', (p) => ({ grid_message_map: byId(p.grids, () => ({ error_code: 178, error_message: '', data: null })) })),
  '/api/group/link/ginfo': R('group', 'query', () => group('700000000000000006')),
  '/api/group/link/join': R('group', 'query'),
  '/api/group/inv-box/join': R('group', 'query'),
  // Nhóm
  '/api/group/getlg/v4': R('group_poll', 'bare', () => ({ version: '1', gridVerMap: { '700000000000000005': '3' } })),
  '/api/group/getmg-v2': R('group', 'form', (p) => ({ removedsGroup: [], unchangedsGroup: [], gridInfoMap: byId(Object.keys(parse(p.gridVerMap)), (id) => ({ ...group(id), memVerList: ['900000000000000001_1', '800000000000000009_4', '5_0'], pendingApprove: { time: 1, uids: ['17'] } })) })),
  '/api/social/group/members': R('profile', 'query', (p) => ({ profiles: Object.fromEntries((p.friend_pversion_map as string[]).map((v) => [v.replace(/_0$/, ''), { displayName: 'Khách A', zaloName: 'A', avatar: '', id: v.replace(/_0$/, '') }])), unchangeds_profile: [] })),
  '/api/group/userctx/multiget': R('group', 'form', (p) => byId(p.grids, () => ({ purpose: '', role: [] }))),
  '/api/group/updateinfo': R('group', 'form', done),
  '/api/group/upavatar': R('file', 'upload'),
  '/api/group/setting/update': R('group', 'query'),
  '/api/group/upgrade/community': R('group', 'query'),
  '/api/group/change-owner': R('group', 'query', () => ({ time: 1 })),
  '/api/group/admins/add': R('group', 'query'),
  '/api/group/admins/remove': R('group', 'query'),
  '/api/group/kickout': R('group', 'form', () => ({ errorMembers: [] })),
  '/api/group/blockedmems/add': R('group', 'query'),
  '/api/group/blockedmems/remove': R('group', 'query'),
  '/api/group/blockedmems/list': R('group', 'query', () => ({ blocked_members: [person('18', 'Bị chặn')], has_more: 0 })),
  '/api/group/pending-mems/list': R('group', 'query', () => ({ time: 1, users: [{ uid: '17', dpn: 'Người xin vào', avatar: '', user_submit: null }] })),
  '/api/group/pending-mems/review': R('group', 'query', (p) => byId(p.members, () => 0)),
  '/api/group/link/detail': R('group', 'query', () => ({ enabled: 0 })),
  '/api/group/link/new': R('group', 'query', () => ({ link: 'https://zalo.me/g/abc', expiration_date: 1_800_000_000_000, enabled: 1 })),
  '/api/group/link/disable': R('group', 'query'),
  '/api/group/inv-box/list': R('group', 'query', () => ({ invitations: [invite('700000000000000007')], total: 1, hasMore: false })),
  '/api/group/inv-box/inv-info': R('group', 'query', (p) => invite(p.grId)),
  '/api/group/inv-box/mdel-inv': R('group', 'query', (p) => ({ delInvitaionIds: (parse(p.invitations) as unknown as Json[]).map((i) => i.grid), errMap: {} })),
  '/api/group/leave': R('group', 'form', () => ({ memberError: [] })),
  '/api/group/disperse': R('group', 'form'),
  '/api/group/history': R('group', 'query', (p) => `{"lastActionId":"1","lastActionIdOther":"1","more":1,"groupMsgs":[${oldGroupMessage(p.grid)}]}`),
  '/api/cm/getrecentv2': R('group_cloud_message', 'query', (p) => `{"error":0,"groupMsgs":[${oldGroupMessage(p.groupId)}],"lastMsgId":${BIG},"hasMore":1,"isOld":1,"isFiltered":0}`),
  '/api/cm/getoldv2': R('group_cloud_message', 'query', () => ({ error: 0, groupMsgs: [], lastMsgId: '3', hasMore: 1, isOld: 1, isFiltered: 1 })),
  // Bảng tin
  '/api/board/list': R('group_board', 'query', () => ({ items: [
    { boardType: 1, data: note('31', { params: '{"title":"Giờ mở cửa"}' }) }, { boardType: 2, data: note('32', { params: '{"title":"Tin ghim","senderUid":"5"}' }) }, { boardType: 3, data: poll(33, 'Đi đâu?') },
  ], count: 3 })),
  '/api/board/topic/createv2': R('group_board', 'form', (p) => note('34', p)),
  '/api/board/topic/updatev2': R('group_board', 'form', (p) => note(String(p.topicId), p)),
  '/api/board/topic/remove': R('group_board', 'form'),
  '/api/board/topic/getReminder': R('group_board', 'query', (p) => groupReminder(String(p.eventId))),
  '/api/board/topic/listResponseEvent': R('group_board', 'query', () => ({ rejectMember: ['5'], acceptMember: ['800000000000000009'] })),
  '/api/board/listReminder': R('group_board', 'query', () => toJson([groupReminder('41')])),
  '/api/board/oneone/list': R('group_board', 'query', () => toJson([userReminder({ toUid: '800000000000000009', emoji: '⏰', repeat: 0, startTime: 5, params: { title: 'Gọi lại' } }, '42')])),
  '/api/board/oneone/create': R('group_board', 'form', (p) => userReminder(parse(p.objectData), '43')),
  '/api/board/oneone/update': R('group_board', 'form', (p) => userReminder(parse(p.objectData), String(parse(p.objectData).reminderId))),
  '/api/board/oneone/remove': R('group_board', 'form', () => 1),
  '/api/poll/create': R('group', 'form', (p) => poll(33, String(p.question))),
  '/api/poll/detail': R('group', 'form', (p) => poll(p.poll_id, 'Đi đâu?', true)),
  '/api/poll/option/add': R('group', 'query', () => ({ options: options([1]) })),
  '/api/poll/vote': R('group', 'query', (p) => ({ options: options(p.option_ids as unknown[]) })),
  '/api/poll/end': R('group', 'form'),
  '/api/poll/share': R('group', 'form'),
  // Hội thoại
  '/api/pinconvers/list': R('conversation', 'query', () => ({ conversations: ['u800000000000000009', 'g700000000000000005'], version: 1 })),
  '/api/pinconvers/updatev2': R('conversation', 'form'),
  '/api/hiddenconvers/get-all': R('conversation', 'query', () => ({ pin: '81dc9bdb52d04dc20036dbd8313ed055', threads: [{ is_group: 1, thread_id: '700000000000000005' }] })),
  '/api/hiddenconvers/add-remove': R('conversation', 'form'),
  '/api/hiddenconvers/update-pin': R('conversation', 'query'),
  '/api/hiddenconvers/reset': R('conversation', 'query'),
  '/api/social/profile/getmute': R('profile', 'query', () => ({ chatEntries: [{ id: '800000000000000009', duration: 3600, startTime: 50, systemTime: 60, currentTime: 60, muteMode: 1 }], groupChatEntries: [{ id: '700000000000000005', duration: -1, startTime: 51 }] })),
  '/api/social/profile/setmute': R('profile', 'form'),
  '/api/archivedchat/list': R('label', 'query', () => ({ items: [{ id: '700000000000000005', type: 1 }], version: 1 })),
  '/api/archivedchat/update': R('label', 'form', () => ({ needResync: false, version: 2 })),
  '/api/conv/getUnreadMark': R('conversation', 'query', () => ({ data: `{"convsGroup":[{"id":${BIG},"cliMsgId":1,"fromUid":0,"ts":70}],"convsUser":[]}`, status: 0 })),
  '/api/conv/addUnreadMark': R('conversation', 'form', marks),
  '/api/conv/removeUnreadMark': R('conversation', 'form', marks),
  '/api/conv/autodelete/getConvers': R('conversation', 'query', () => ({ convers: [{ destId: '800000000000000009', isGroup: false, ttl: 86_400_000, createdAt: 1 }] })),
  '/api/conv/autodelete/updateConvers': R('conversation', 'form'),
  '/api/report/abuse-v2': R('profile', 'form', () => ({ reportId: '1' })),
  '/api/social/profile/reportabuse': R('profile', 'form', () => ({ reportId: '1' })),
  // Nhãn, tin nhanh, trả lời tự động
  '/api/convlabel/get': R('label', 'query', () => ({ labelData: toJson([label]), version: 8, lastUpdateTime: 1 })),
  '/api/convlabel/update': R('label', 'form', (p) => ({ labelData: p.labelData, version: Number(p.version) + 1, lastUpdateTime: 2 })),
  '/api/quickmessage/list': R('quick_message', 'query', () => ({ cursor: 0, version: 1, items: [quick(51, { keyword: 'gia', type: 0, message: { title: 'Bảng giá ạ' } })] })),
  '/api/quickmessage/create': R('quick_message', 'query', (p) => ({ item: quick(52, p), version: 2 })),
  '/api/quickmessage/update': R('quick_message', 'query', (p) => ({ item: quick(Number(p.itemId), p), version: 3 })),
  '/api/quickmessage/delete': R('quick_message', 'query', (p) => ({ itemIds: p.itemIds, version: 4 })),
  '/api/autoreply/list': R('auto_reply', 'query', () => ({ item: [autoReply(61, { enable: true, content: 'Shop nghỉ', startTime: 1, endTime: 2, scope: 1, uids: null })], version: 1 })),
  '/api/autoreply/create': R('auto_reply', 'form', (p) => ({ item: autoReply(62, p), version: 2 })),
  '/api/autoreply/update': R('auto_reply', 'form', (p) => ({ item: autoReply(Number(p.id), p), version: 3 })),
  '/api/autoreply/delete': R('auto_reply', 'form', (p) => ({ item: p.id, version: 4 })),
  // Danh mục, ngân hàng
  '/api/product/upload/photo': R('file', 'upload', () => ({ normalUrl: 'https://photo.zdn.vn/sp.jpg', photoId: bigNumber(BIG), finished: 1, hdUrl: 'https://photo.zdn.vn/sph.jpg', thumbUrl: 'https://photo.zdn.vn/spt.jpg', clientFileId: 1, chunkId: 1 })),
  '/api/prodcatalog/catalog/register': R('catalog', 'form'),
  '/api/prodcatalog/catalog/list': R('catalog', 'form', () => ({ items: [catalog('71', 'Mặc định')], version: 1, has_more: 0 })),
  '/api/prodcatalog/catalog/create': R('catalog', 'form', (p) => ({ item: catalog('72', p.catalog_name), ...versions })),
  '/api/prodcatalog/catalog/update': R('catalog', 'form', (p) => ({ item: catalog(String(p.catalog_id), p.catalog_name), ...versions })),
  '/api/prodcatalog/catalog/delete': R('catalog', 'form'),
  '/api/prodcatalog/product/list': R('catalog', 'form', (p) => ({ items: [product(bigNumber(BIG), { product_name: 'Cà phê', price: 25000, description: '', product_photos: ['https://photo.zdn.vn/1.jpg'], catalog_id: p.catalog_id, create_time: 3 })], version: 1, has_more: 1 })),
  '/api/prodcatalog/product/create': R('catalog', 'form', (p) => ({ item: product('81', p), ...versions })),
  '/api/prodcatalog/product/update': R('catalog', 'form', (p) => ({ item: product(p.product_id, p), ...versions })),
  '/api/prodcatalog/product/mdelete': R('catalog', 'form', (p) => ({ item: p.product_ids, ...versions })),
  '/api/transfer/conf': R('zimsg', 'query', () => ({ banks: [{ bin: 970436, logo: 'https://res-zalo.zadn.vn/vcb.png', name: 'Ngân hàng Ngoại thương', name_eng: '', short_name: 'Vietcombank', search_key_word: '' }] })),
  '/api/transfer/list': R('zimsg', 'query', () => ({ hasMore: false, total: 1, myBanks: [account(91, { bin: 970436, bank_number: '0011', holder_name: 'TIEM THU' })] })),
  '/api/transfer/create': R('zimsg', 'form', (p) => account(92, p)),
  '/api/transfer/update': R('zimsg', 'form', (p) => account(p.account_id, p)),
  '/api/transfer/delete': R('zimsg', 'form', () => ({ hasMore: false, total: 0, myBanks: [] })),
  '/api/transfer/card': R('zimsg', 'form', (p, s) => { s.sent({ clientId: p.cliMsgId, [p.destType === 1 ? 'grid' : 'toid']: p.destUid }, { params: '{}' }, 'chat.webcontent'); return ''; }),
  // Tài khoản
  '/api/social/profile/me-v2': R('profile', 'bare', (_p, s) => ({ profile: user(s.uid, 'Tiệm Thử') })),
  '/api/social/profile/update': R('profile', 'form'),
  '/api/social/profile/status': R('profile', 'form'),
  '/api/social/profile/updatelang': R('profile', 'query'),
  '/api/profile/upavatar': R('file', 'upload'),
  '/api/social/avatar-list': R('profile', 'query', () => ({ albumId: '1', nextPhotoId: '0', hasMore: 0, photos: [{ photoId: BIG, thumbnail: 'https://ava-talk.zadn.vn/t.jpg', url: 'https://ava-talk.zadn.vn/o.jpg', bkUrl: '' }] })),
  '/api/social/reuse-avatar': R('profile', 'query', () => null),
  '/api/social/del-avatars': R('profile', 'query', (p) => ({ delPhotoIds: (parse(p.delPhotos) as unknown as Json[]).map((x) => x.photoId), errMap: {} })),
  '/api/setting/me': R('wpa', 'query', () => ({ view_birthday: 2, show_online_status: true, display_seen_status: 1, receive_message: 1, accept_stranger_call: 4, archived_chat_status: 1, quick_message_status: 0, setting_2FA_status: 0 })),
  '/api/setting/update': R('wpa', 'query'),
  '/api/social/profile/ping': R('profile', 'query', () => ({ status: true })),
  '/api/social/profile/deactive': R('profile', 'query', () => ({ status: true })),
  '/api/social/profile/changefgtobg': R('profile', 'form', () => ({ status: true })),
  '/keepalive': R('chat', 'query', () => ({ config_vesion: 3 })),
  '/api/devices/linked': R('aext', 'query', () => ({ devices: [{ masterId: 'may-1', encIdentity: 'khoa-bi-mat', lastUpdateTs: 1_766_000_000_000, encSignature: 'chu-ky', companions: [{}, {}] }] })),
  // Sticker, GIF
  '/api/message/sticker/search': R('sticker', 'query', () => stickerRefs),
  '/api/message/sticker/suggest/stickers': R('sticker', 'query', () => ({ sugg_sticker: stickerRefs, sugg_guggy: null, sugg_gif: null })),
  '/api/message/sticker/suggest/keywords': R('sticker', 'query', () => ({ keywords: ['chào', 'cảm ơn'], expired_time: 1, word_search: 1 })),
  '/api/message/sticker/sticker_detail': R('sticker', 'query', (p) => sticker(p.sid)),
  '/api/message/sticker/category/list/v2': R('sticker', 'query', () => ({ dataUrl: 'https://res-zalo.zadn.vn/list.json', cs: 'abc', exCateIds: [9], data: [] })),
  '/api/message/sticker/category/detail': R('sticker', 'query', (p) => ({ id: p.cid, name: 'Mèo', desc: '', totalImage: 24, thumbUrl: 'https://res-zalo.zadn.vn/t.png', iconUrl: '' })),
  '/api/message/sticker/category/sticker_detail': R('sticker', 'query', () => [sticker(21), sticker(22)]),
  '/api/message/sticker/tenor/mapping': R('sticker', 'query', () => ({ tenor_sticker_map: { 555: { id: '555', cid: 10, eid: 21 } }, expired_time: 1 })),
  '/api/message/giphy/search': R('sticker', 'query', () => gifs),
  '/api/message/giphy/trending': R('sticker', 'query', () => gifs),
  '/api/message/giphy/cates': R('sticker', 'query', () => ({ data_list: [{ id: 1, name: 'Vui', enName: 'Fun', icon: 'https://res-zalo.zadn.vn/i.png', type: 1, keywords: ['cười'] }], has_more: 0 })),
  '/api/message/giphy/dicts': R('sticker', 'query', () => ({ data_list: [{ id: '1', enKeywords: ['hello'], viKeywords: ['xin chào'] }], has_more: 0 })),
};
