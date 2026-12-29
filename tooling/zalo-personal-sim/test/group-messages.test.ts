// Tin nhóm: nhận, tin vọng, thu hồi, tin cũ, gửi; và các khung không phải tin nhắn.
import {
  messageRef, readGroupCloudHistory, readGroupHistory, readGroupMessage, sendFile, sendGif, sendPhoto, sendText, uploadFile, uploadPhoto, uploadThumb,
  type Json, type ZaloFriendEvent, type ZaloGroupEvent, type ZaloReaction, type ZaloReceipt, type ZaloTyping,
} from '@nextstudio/zalo-personal';
import { describe, expect, it, vi } from 'vitest';
import { BIG } from '../src/index.ts';
import { direct, group, KHACH, listening, NHOM, signedIn } from './support.ts';

async function inGroup() {
  const { sim, session } = await signedIn();
  const got: Json[] = [];
  const l = await listening(session, { onGroupMessages: (m) => { got.push(...m); } });
  return { sim, session, got, ...{ l: l.l, direct: l.got, bad: l.bad } };
}

describe('nhận tin nhóm', () => {
  it('tin của người khác, tin vọng, tin thu hồi; mã quá 2^53 không bị làm tròn; không lẫn vào tin 1-1', async () => {
    const { sim, got, direct: mine } = await inGroup();
    sim.receiveGroup({ msgId: '1', cliMsgId: '4', uidFrom: KHACH, content: '@Shop còn phòng?', mentions: [{ uid: '-1', pos: 0, len: 5, type: 1 }] }, { msgId: '2', cliMsgId: '55', uidFrom: '0', content: 'Dạ còn' });
    sim.pushRaw(521, 0, { encrypt: 0, data: `{"data":{"groupMsgs":[{"msgId":${BIG},"uidFrom":${KHACH},"idTo":${NHOM},"ts":5,"msgType":"chat.undo","content":{"deleteMsg":1,"globalMsgId":9007199254740995}}]}}` });
    await vi.waitFor(() => expect(got).toHaveLength(3));
    expect(got.map(readGroupMessage)).toMatchObject([
      { msgId: '1', groupId: NHOM, senderId: KHACH, fromMe: false, senderName: 'Khách A', mentions: [{ userId: 'all', pos: 0, len: 5 }] },
      { msgId: '2', cliMsgId: '55', groupId: NHOM, fromMe: true, content: 'Dạ còn' },
      { msgId: BIG, groupId: NHOM, senderId: KHACH, recalls: '9007199254740995' },
    ]);
    expect(readGroupMessage(got[1] ?? {})).not.toHaveProperty('senderId');
    expect(mine).toEqual([]);
  });

  it('thiếu mã, thiếu giờ hay thiếu người gửi thì không đoán', () => {
    const m = { msgId: '1', uidFrom: KHACH, idTo: NHOM, ts: '1' };
    expect(readGroupMessage(m)).toBeDefined();
    for (const key of ['msgId', 'uidFrom', 'idTo', 'ts']) expect(readGroupMessage({ ...m, [key]: undefined })).toBeUndefined();
  });

  it('không khai onGroupMessages thì khung nhóm bị bỏ qua, không báo khung hỏng', async () => {
    const { sim, session } = await signedIn();
    const { got, bad } = await listening(session);
    sim.receiveGroup({ msgId: '1', uidFrom: KHACH, content: 'a' });
    sim.receive({ msgId: '2', uidFrom: KHACH, content: 'b' });
    await vi.waitFor(() => expect(got).toHaveLength(1));
    expect(bad).toEqual([]);
  });

  it('tin nhóm cũ và tin 1-1 cũ xin cùng lúc được, không lẫn nhau', async () => {
    const { sim, l } = await inGroup();
    sim.history = [{ msgId: '1' }];
    sim.groupHistory = Array.from({ length: 25 }, (_, i) => ({ msgId: String(100 - i), uidFrom: KHACH, idTo: NHOM, ts: '1' }));
    const [old, oldGroup] = await Promise.all([l.oldMessages(null), l.oldGroupMessages(null)]);
    expect([old.length, oldGroup.length]).toEqual([1, 20]);
    expect((await l.oldGroupMessages('81')).map((m) => m.msgId)).toEqual(['80', '79', '78', '77', '76']);
    const [first, second] = [l.oldGroupMessages(null), l.oldGroupMessages(null)];
    sim.drop(1006);
    await Promise.all([expect(first).rejects.toMatchObject({ code: 'closed' }), expect(second).rejects.toMatchObject({ code: 'busy' })]);
  });

  it('lịch sử một nhóm: trả lời là chuỗi JSON vẫn đọc được (qua group_cloud_message)', async () => {
    const { sim, session } = await signedIn();
    const h = await readGroupHistory(session, NHOM, 20);
    expect(sim.calls.at(-1)).toMatchObject({ service: 'group_cloud_message', path: '/api/cm/getrecentv2', params: { groupId: NHOM, globalMsgId: '0', count: 20, src: 1 } });
    expect([h.more, h.messages.map(readGroupMessage)]).toMatchObject([true, [{ msgId: BIG, groupId: NHOM, content: 'tin cũ' }]]);
  });

  it('lịch sử trên máy chủ: đọc tiếp đúng kho, dừng khi trang rỗng vì bị lọc', async () => {
    const { sim, session } = await signedIn();
    const a = await readGroupCloudHistory(session, NHOM);
    expect(sim.calls.at(-1)).toMatchObject({ service: 'group_cloud_message', path: '/api/cm/getrecentv2', params: { groupId: NHOM, globalMsgId: '0', src: 1 } });
    expect(a).toMatchObject({ messages: [{ msgId: BIG }], next: { before: BIG, old: true } });
    const b = await readGroupCloudHistory(session, NHOM, a.next);
    expect(sim.calls.at(-1)).toMatchObject({ path: '/api/cm/getoldv2', params: { globalMsgId: BIG, src: 3 } });
    expect(b).toEqual({ messages: [] });
  });
});

describe('gửi vào nhóm', () => {
  it('tin chữ, tin vọng mang đúng clientId', async () => {
    const { sim, session, got } = await inGroup();
    const sent = await sendText(session, { ...group, clientId: 1_766_800_000_123 }, 'Chào cả nhà');
    await vi.waitFor(() => expect(got).toHaveLength(1));
    expect(sim.calls.at(-1)).toMatchObject({ service: 'group', path: '/api/group/sendmsg', params: { grid: NHOM, message: 'Chào cả nhà', visibility: 0, ttl: 0 } });
    expect(sim.calls.at(-1)?.params).not.toHaveProperty('imei');
    expect(readGroupMessage(got[0] ?? {})).toMatchObject({ msgId: sent.msgId, cliMsgId: '1766800000123', fromMe: true, groupId: NHOM });
  });

  it('nhắc tên, định dạng, mức khẩn', async () => {
    const { sim, session, got } = await inGroup();
    await sendText(session, { ...group, clientId: 1 }, '@Lan @Tất cả nhớ nhé', { mentions: [{ userId: KHACH, pos: 0, len: 4 }, { userId: 'all', pos: 5, len: 7 }], styles: [{ start: 13, len: 7, style: 'bold' }], urgency: 'urgent' });
    expect(sim.calls.at(-1)).toMatchObject({ path: '/api/group/mention', params: {
      mentionInfo: JSON.stringify([{ pos: 0, uid: KHACH, len: 4, type: 0 }, { pos: 5, uid: '-1', len: 7, type: 1 }]), textProperties: '{"styles":[{"start":13,"len":7,"st":"b"}],"ver":0}', metaData: { urgency: 2 },
    } });
    await vi.waitFor(() => expect(readGroupMessage(got[0] ?? {})?.mentions).toEqual([{ userId: KHACH, pos: 0, len: 4 }, { userId: 'all', pos: 5, len: 7 }]));
  });

  it('nhắc tên sai chỗ, nhắc tên ở 1-1, tin rỗng: dừng trước khi gọi Zalo', async () => {
    const { sim, session } = await signedIn();
    const before = sim.calls.length;
    await expect(sendText(session, { ...group, clientId: 1 }, 'abc', { mentions: [{ userId: KHACH, pos: 1, len: 3 }] })).rejects.toMatchObject({ code: 'bad_input' });
    await expect(sendText(session, { ...direct, clientId: 1 }, 'abc', { mentions: [{ userId: KHACH, pos: 0, len: 3 }] })).rejects.toMatchObject({ code: 'bad_input' });
    await expect(sendText(session, { ...group, clientId: 1 }, '')).rejects.toMatchObject({ code: 'bad_input' });
    expect(sim.calls).toHaveLength(before);
  });

  it('trích dẫn ở 1-1: đủ mã của tin gốc, tin vọng có phần trích dẫn', async () => {
    const { sim, session } = await signedIn();
    const { got } = await listening(session);
    sim.receive({ msgId: BIG, cliMsgId: '77', uidFrom: KHACH, ts: '1766', content: 'Giá bao nhiêu?', ttl: 0 });
    await vi.waitFor(() => expect(got).toHaveLength(1));
    const quote = messageRef(session.uid, got[0] ?? {});
    if (quote === undefined) throw new Error('không dựng được trích dẫn');
    await sendText(session, { ...direct, clientId: 2 }, '500 nghìn ạ', { quote });
    expect(sim.calls.at(-1)).toMatchObject({ service: 'chat', path: '/api/message/quote', params: { toid: KHACH, qmsgOwner: KHACH, qmsgId: BIG, qmsgCliId: '77', qmsgType: 1, qmsgTs: '1766', qmsg: 'Giá bao nhiêu?', qmsgTTL: 0 } });
    expect(sim.calls.at(-1)?.params).not.toHaveProperty('qmsgAttach');
    await vi.waitFor(() => expect(got).toHaveLength(2));
    expect(got[1]).toMatchObject({ quote: { globalMsgId: BIG, msg: 'Giá bao nhiêu?' } });
  });

  it('trích dẫn ảnh và việc cần làm trong nhóm; tin của mình mang mã thật; bình chọn thì từ chối', async () => {
    const { sim, session } = await signedIn();
    const send = async (raw: Json): Promise<Json> => {
      const quote = messageRef(session.uid, { msgId: '1', cliMsgId: '2', uidFrom: '0', idTo: NHOM, ts: '3', ...raw });
      if (quote === undefined) throw new Error('không dựng được trích dẫn');
      await sendText(session, { ...group, clientId: 1 }, 'ạ', { quote });
      return sim.calls.at(-1)?.params ?? {};
    };
    const photo = await send({ msgType: 'chat.photo', content: { href: 'https://photo.zdn.vn/a.jpg', thumb: 'https://photo.zdn.vn/t.jpg', title: 'x' } });
    expect(photo).toMatchObject({ grid: NHOM, qmsgOwner: session.uid, qmsgType: 32, qmsg: '' });
    expect(JSON.parse(photo.qmsgAttach as string)).toMatchObject({ title: 'x', thumbUrl: 'https://photo.zdn.vn/t.jpg', oriUrl: 'https://photo.zdn.vn/a.jpg' });
    expect(await send({ msgType: 'chat.todo', content: { params: '{"item":{"content":"Mua hoa"}}' } })).toMatchObject({ qmsg: 'Mua hoa', qmsgType: 1 });
    await expect(send({ msgType: 'group.poll', content: {} })).rejects.toMatchObject({ code: 'bad_input' });
    expect(messageRef(session.uid, { msgId: '1', uidFrom: '5', ts: '3' })).toBeUndefined();
  });

  it('ảnh trong nhóm: tải lên đường của nhóm, gửi thành cụm', async () => {
    const { sim, session } = await signedIn();
    const photo = await uploadPhoto(session, { ...group, clientId: 1, name: 'a.jpg', bytes: Buffer.from('anh') });
    expect(sim.calls.at(-1)).toMatchObject({ service: 'file', path: '/api/group/photo_original/upload', params: { grid: NHOM, totalChunk: 1 } });
    await sendPhoto(session, { ...group, clientId: 2 }, photo, { width: 8, height: 6 }, '', { album: { id: '99', index: 1, total: 3 } });
    expect(sim.calls.at(-1)).toMatchObject({ path: '/api/group/photo_original/send', params: {
      grid: NHOM, oriUrl: 'https://photo.zdn.vn/n.jpg', groupLayoutId: '99', isGroupLayout: 1, idInGroup: 1, totalItemInGroup: 3, extMsgProp: '{"groupMediaMsg":{"groupLayoutId":"99"}}',
    } });
    expect(sim.calls.at(-1)?.params).not.toHaveProperty('normalUrl');
  });

  it('tệp trong nhóm', async () => {
    const { sim, session, l } = await inGroup();
    const f = await uploadFile(session, l, { ...group, clientId: 1, name: 'video.mp4', bytes: Buffer.from('phim') });
    await sendFile(session, { ...group, clientId: 2 }, f);
    expect(sim.calls.at(-1)).toMatchObject({ service: 'file', path: '/api/group/asyncfile/msg', params: { grid: NHOM, fileId: '777', extention: 'mp4' } });
  });

  it.each([['1-1', direct, '/api/message/gif', { toid: KHACH }], ['nhóm', group, '/api/group/gif', { grid: NHOM, visibility: 0 }]] as const)('GIF ở %s: ảnh nhỏ lên trước, tệp đi cùng lệnh gửi', async (_n, to, path, params) => {
    const { sim, session } = await signedIn();
    const bytes = Buffer.from('gif');
    const thumbUrl = await uploadThumb(session, bytes);
    expect([sim.calls.at(-1)?.path, sim.uploads.at(-1)]).toMatchObject(['/api/message/upthumb', { field: 'fileContent', type: 'image/png' }]);
    await sendGif(session, { ...to, clientId: 3 }, { name: 'a.gif', bytes, width: 20, height: 10, thumbUrl }, 'vui');
    expect(sim.calls.at(-1)).toMatchObject({ service: 'file', path, params: { ...params, clientId: '3', msg: 'vui', thumb: 'https://photo.zdn.vn/t.jpg', totalSize: 3, width: 20 } });
    expect(sim.uploads.at(-1)?.bytes.equals(bytes)).toBe(true);
  });
});

describe('sự kiện khác', () => {
  it('cảm xúc mới và cũ, ở 1-1 và nhóm; gỡ cảm xúc thì icon rỗng', async () => {
    const { sim, session } = await signedIn();
    const got: ZaloReaction[] = [];
    const { l } = await listening(session, { onReactions: (r) => { got.push(...r); } });
    const raw = (uidFrom: string, idTo: string, icon: string): Json => ({ uidFrom, idTo, ts: '9', content: `{"rMsg":[{"gMsgID":${BIG},"cMsgID":"4","msgType":1}],"rIcon":"${icon}","rType":${icon === '' ? -1 : 5},"source":6}` });
    sim.push(612, { reacts: [raw(KHACH, '0', '/-heart'), { uidFrom: KHACH, content: 'hỏng' }], reactGroups: [raw('0', NHOM, '')] });
    await vi.waitFor(() => expect(got).toHaveLength(2));
    expect(got).toEqual([
      { threadId: KHACH, group: false, userId: KHACH, fromMe: false, targets: [{ msgId: BIG, cliMsgId: '4' }], icon: '/-heart', type: 5, at: 9 },
      { threadId: NHOM, group: true, fromMe: true, targets: [{ msgId: BIG, cliMsgId: '4' }], icon: '', type: -1, at: 9 },
    ]);
    sim.oldReactions = [raw(KHACH, NHOM, '/-strong')];
    await expect(l.oldReactions(true, null)).resolves.toMatchObject([{ threadId: NHOM, userId: KHACH, icon: '/-strong' }]);
    await expect(l.oldReactions(false, null)).resolves.toMatchObject([{ threadId: KHACH, group: false }]);
  });

  it('đã nhận, đã xem, đang gõ (kể cả định dạng Zalo thật gửi seenUids bên trong delivereds)', async () => {
    const { sim, session } = await signedIn();
    const receipts: ZaloReceipt[] = [];
    const typing: ZaloTyping[] = [];
    await listening(session, { onReceipts: (r) => { receipts.push(...r); }, onTyping: (t) => { typing.push(...t); } });
    sim.push(502, { delivereds: [
      { msgId: '1', seen: 0, deliveredUids: [KHACH], seenUids: [], realMsgId: '0', mSTs: 1 },
      { msgId: '4', seen: 1, deliveredUids: [KHACH], seenUids: [KHACH], realMsgId: '0', mSTs: 1 },
    ], seens: [{ idTo: KHACH, msgId: '2', realMsgId: '0' }] });
    sim.push(522, { delivereds: [{ msgId: '5', groupId: NHOM, seen: 1, deliveredUids: [KHACH], seenUids: [KHACH], realMsgId: '0' }], groupSeens: [{ msgId: '3', groupId: NHOM, seenUids: [KHACH, '5'] }] });
    sim.push(602, { actions: [{ act_type: 'typing', act: 'typing', data: `"uid":${BIG},"ts":"1","isPC":0` }, { act_type: 'typing', act: 'gtyping', data: `"gid":"${NHOM}","uid":"${KHACH}","ts":"1","isPC":0` }, { act_type: 'khác' }] });
    await vi.waitFor(() => expect(typing).toHaveLength(2));
    expect(receipts).toEqual([
      { kind: 'delivered', threadId: KHACH, group: false, msgId: '1', userIds: [KHACH] },
      { kind: 'delivered', threadId: KHACH, group: false, msgId: '4', userIds: [KHACH] },
      { kind: 'seen', threadId: KHACH, group: false, msgId: '4', userIds: [KHACH] },
      { kind: 'seen', threadId: KHACH, group: false, msgId: '2', userIds: [KHACH] },
      { kind: 'delivered', threadId: NHOM, group: true, msgId: '5', userIds: [KHACH] },
      { kind: 'seen', threadId: NHOM, group: true, msgId: '5', userIds: [KHACH] },
      { kind: 'seen', threadId: NHOM, group: true, msgId: '3', userIds: [KHACH, '5'] },
    ]);
    expect(typing).toEqual([{ threadId: BIG, group: false, userId: BIG }, { threadId: NHOM, group: true, userId: KHACH }]);
  });

  it('việc của nhóm và việc kết bạn; bỏ bản trùng Zalo gửi kèm', async () => {
    const { sim, session } = await signedIn();
    const groups: ZaloGroupEvent[] = [];
    const friends: ZaloFriendEvent[] = [];
    await listening(session, { onGroupEvents: (g) => { groups.push(...g); }, onFriendEvents: (f) => { friends.push(...f); } });
    const g = (act: string, data: unknown): Json => ({ content: { act_type: 'group', act, data } });
    const f = (act: string, data: unknown): Json => ({ content: { act_type: 'fr', act, data } });
    sim.push(601, { controls: [
      g('join', JSON.stringify({ groupId: NHOM, groupName: 'Nhóm thử', sourceId: '7', creatorId: '1', updateMembers: [{ id: KHACH, dName: 'Khách A' }], time: '8' })), g('join_reject', { groupId: NHOM }), g('join_request', { groupId: NHOM, uids: ['5'], totalPending: 1 }),
      g('remind_topic', { group_id: NHOM, creatorId: '1' }), g('update_board', { groupId: NHOM, creatorId: '1', groupTopic: { id: '31', params: '{}' } }), g('new_link', { groupId: NHOM, info: { group_link: 'https://zalo.me/g/x' } }),
      f('add', BIG), f('req', { fromUid: KHACH, toUid: session.uid }), f('req_v2', { fromUid: KHACH, toUid: session.uid, message: 'Chào' }), f('undo_req', { fromUid: session.uid, toUid: KHACH }), f('seen_fr_req', ['5', '6']), f('pin_unpin', { conversationId: KHACH, actorId: '1' }),
    ] });
    await vi.waitFor(() => expect(friends.length).toBeGreaterThan(0));
    expect(groups).toEqual([
      { act: 'join', groupId: NHOM, groupName: 'Nhóm thử', actorId: '7', members: [{ id: KHACH, name: 'Khách A' }], at: 8 }, { act: 'join_request', groupId: NHOM, members: [{ id: '5' }] }, { act: 'remind_topic', groupId: NHOM, actorId: '1', members: [] },
      { act: 'update_board', groupId: NHOM, actorId: '1', members: [], topicId: '31' }, { act: 'new_link', groupId: NHOM, members: [], link: 'https://zalo.me/g/x' },
    ]);
    expect(friends).toEqual([
      { act: 'add', userIds: [BIG] }, { act: 'req_v2', userIds: [KHACH], fromMe: false, message: 'Chào' }, { act: 'undo_req', userIds: [KHACH], fromMe: true }, { act: 'seen_fr_req', userIds: ['5', '6'] }, { act: 'pin_unpin', userIds: [KHACH] },
    ]);
  });
});
