// Việc trên tin đã có, và các loại tin ngoài chữ, ảnh, tệp.
import {
  deleteMessage, forwardText, isSafeUrl, markDelivered, markSeen, react, readDirectMessage, readGroupMessage, readLinkPreview, readQrCodes, recallMessage, sendContactCard, sendLink, sendSticker, sendTyping, sendVideo, sendVoice,
  type Json, type MessageRef, type ZaloReaction,
} from '@nextstudio/zalo-personal';
import { describe, expect, it, vi } from 'vitest';
import { BIG } from '../src/index.ts';
import { checkCalls, direct, group, KHACH, listening, NHOM, signedIn } from './support.ts';

const m: MessageRef = { msgId: BIG, cliMsgId: '9007199254740995', senderId: KHACH, type: 'webchat' };
const receipt = { cmi: m.cliMsgId, gmi: BIG, si: KHACH, mt: 'webchat', st: 0, at: 0, cmd: 0, ts: 0 };
const to = { ...direct, clientId: 7 };
const toGroup = { ...group, clientId: 7 };
const link = { href: 'https://riviu.vn', title: 'Riviu', description: 'Mô tả', source: 'riviu.vn', thumbUrl: 'https://photo.zdn.vn/l.jpg', media: { type: 0 } };
const video = { url: 'https://file.zdn.vn/v.mp4', thumbUrl: 'https://photo.zdn.vn/v.jpg', bytes: 900, width: 640, height: 360, durationMs: 5500 };

describe('việc trên một tin', () => {
  it.each([['1-1', direct, '/api/message/reaction', { toid: KHACH }], ['nhóm', group, '/api/group/reaction', { grid: NHOM }]] as const)('thả cảm xúc ở %s: mã đi dạng số mà không bị làm tròn, sự kiện vọng về đúng tin', async (_n, where, path, params) => {
    const { sim, session } = await signedIn();
    const got: ZaloReaction[] = [];
    await listening(session, { onReactions: (r) => { got.push(...r); } });
    await expect(react(session, where, m, 'heart')).resolves.toEqual({ msgIds: [BIG] });
    const call = sim.calls.at(-1);
    expect(call).toMatchObject({ service: 'reaction', path, params });
    expect(((call?.params.react_list as Json[])[0] ?? {}).message).toBe(`{"rMsg":[{"gMsgID":${BIG},"cMsgID":${m.cliMsgId},"msgType":1}],"rIcon":"/-heart","rType":5,"source":6}`);
    await vi.waitFor(() => expect(got).toMatchObject([{ threadId: where.toId, fromMe: true, icon: '/-heart', targets: [{ msgId: BIG }] }]));
    await react(session, where, m, null);
    await vi.waitFor(() => expect(got[1]).toMatchObject({ icon: '', type: -1 }));
  });

  it('thu hồi: Zalo báo lại bằng tin chat.undo, ở 1-1 và ở nhóm', async () => {
    const { sim, session } = await signedIn();
    const inGroup: Json[] = [];
    const { got } = await listening(session, { onGroupMessages: (x) => { inGroup.push(...x); } });
    await recallMessage(session, direct, m);
    expect(sim.calls.at(-1)).toMatchObject({ service: 'chat', path: '/api/message/undo', params: { toid: KHACH, msgId: BIG, cliMsgIdUndo: m.cliMsgId } });
    await recallMessage(session, group, m);
    expect(sim.calls.at(-1)).toMatchObject({ service: 'group', path: '/api/group/undomsg', params: { grid: NHOM, msgId: BIG, visibility: 0 } });
    await vi.waitFor(() => expect([readDirectMessage(got[0] ?? {})?.recalls, readGroupMessage(inGroup[0] ?? {})?.recalls]).toEqual([BIG, BIG]));
  });

  it('xoá cho mọi người chỉ có trong nhóm và với tin của người khác', async () => {
    const { sim, session } = await signedIn();
    const before = sim.calls.length;
    await expect(deleteMessage(session, direct, m, true)).rejects.toMatchObject({ code: 'bad_input' });
    await expect(deleteMessage(session, group, { ...m, senderId: session.uid }, true)).rejects.toMatchObject({ code: 'bad_input' });
    await expect(markSeen(session, direct, [])).rejects.toMatchObject({ code: 'bad_input' });
    await expect(markDelivered(session, direct, Array.from({ length: 51 }, () => m))).rejects.toMatchObject({ code: 'bad_input' });
    expect(sim.calls).toHaveLength(before);
  });

  const msgs = [{ cliMsgId: m.cliMsgId, globalMsgId: BIG, ownerId: KHACH, destId: KHACH }];
  checkCalls([
    ['xoá ở phía mình', (s) => deleteMessage(s, direct, m), 'chat', '/api/message/delete', { toid: KHACH, onlyMe: 1, msgs }],
    ['xoá tin người khác cho cả nhóm', (s) => deleteMessage(s, group, m, true), 'group', '/api/group/deletemsg', { grid: NHOM, onlyMe: 0, msgs: [{ ...msgs[0], destId: NHOM }] }],
    ['đã nhận, 1-1', (s) => markDelivered(s, direct, [m]), 'chat', '/api/message/deliveredv2', { msgInfos: JSON.stringify({ seen: 0, data: [{ cmi: receipt.cmi, gmi: BIG, si: KHACH, di: '0', mt: 'webchat', st: 0, at: 0, cmd: 0, ts: 0 }] }) }],
    ['đã nhận, nhóm', (s) => markDelivered(s, group, [m], true), 'group', '/api/group/deliveredv2', { msgInfos: JSON.stringify({ seen: 1, data: [{ cmi: receipt.cmi, gmi: BIG, si: KHACH, di: NHOM, mt: 'webchat', st: 0, at: 0, cmd: 0, ts: 0 }], grid: NHOM }) }],
    ['đã xem, 1-1', (s) => markSeen(s, direct, [m]), 'chat', '/api/message/seenv2', { msgInfos: JSON.stringify({ data: [{ cmi: receipt.cmi, gmi: BIG, si: KHACH, di: '0', mt: 'webchat', st: 0, at: 0, cmd: 0, ts: 0 }], senderId: KHACH }) }],
    ['đã xem, nhóm', (s) => markSeen(s, group, [m]), 'group', '/api/group/seenv2', { msgInfos: JSON.stringify({ data: [{ cmi: receipt.cmi, gmi: BIG, si: KHACH, di: NHOM, mt: 'webchat', st: 0, at: 0, cmd: 0, ts: 0 }], grid: NHOM }) }],
    ['đang gõ, người', (s) => sendTyping(s, direct), 'chat', '/api/message/typing', { toid: KHACH, destType: 3 }],
    ['đang gõ, trang', (s) => sendTyping(s, { ...direct, page: true }), 'chat', '/api/message/typing', { destType: 5 }],
    ['đang gõ, nhóm', (s) => sendTyping(s, group), 'group', '/api/group/typing', { grid: NHOM }],
  ]);
});

describe('các loại tin', () => {
  const sent = { msgId: '7000000000001' };
  const info = (params: Json | undefined): unknown => JSON.parse(params?.msgInfo as string);

  checkCalls([
    ['sticker, 1-1', (s) => sendSticker(s, to, { id: 21, categoryId: 10, type: 7 }), 'chat', '/api/message/sticker', { toid: KHACH, stickerId: 21, cateId: 10, type: 7, clientId: 7, zsource: 101 }, sent],
    ['sticker, nhóm', (s) => sendSticker(s, toGroup, { id: 21, categoryId: 10, type: 7 }), 'group', '/api/group/sticker', { grid: NHOM, stickerId: 21 }, sent],
    ['xem trước link', (s) => readLinkPreview(s, 'https://riviu.vn'), 'file', '/api/message/parselink', { link: 'https://riviu.vn', version: 1 },
      { href: 'https://riviu.vn', title: 'Trang thử', description: 'Mô tả', source: 'riviu.vn', thumbUrl: 'https://photo.zdn.vn/l.jpg', media: { type: 0, count: 0, mediaTitle: '', artist: '', streamUrl: '', stream_icon: '' } }],
    ['kiểm link', (s) => isSafeUrl(s, 'https://riviu.vn'), 'file', '/api/message/scanurl', { url: 'https://riviu.vn' }, true],
    ['link, 1-1: thêm địa chỉ vào chữ', (s) => sendLink(s, to, link, 'Xem nhé'), 'chat', '/api/message/link', { toId: KHACH, msg: 'Xem nhé https://riviu.vn', href: 'https://riviu.vn', media: '{"type":0}', type: 2, clientId: 7 }, sent],
    ['link, nhóm: chữ đã có địa chỉ', (s) => sendLink(s, toGroup, link, 'https://riviu.vn nhé'), 'group', '/api/group/sendlink', { grid: NHOM, msg: 'https://riviu.vn nhé' }, sent],
    ['chuyển tiếp, 1-1', (s) => forwardText(s, to, 'Giá 500'), 'file', '/api/message/mforward', { toIds: [{ clientId: '7', toUid: KHACH, ttl: 0 }], totalIds: 1, msgInfo: '{"message":"Giá 500"}', decorLog: 'null' }, sent],
    ['chuyển tiếp có tin gốc, nhóm', (s) => forwardText(s, toGroup, 'Giá 500', { msgId: BIG, sentAt: 5, sourceType: 1, level: 1 }), 'file', '/api/group/mforward', {
      grids: [{ clientId: '7', grid: NHOM, ttl: 0 }], decorLog: JSON.stringify({ fw: { pmsg: { st: 1, ts: 5, id: BIG }, rmsg: { st: 1, ts: 5, id: BIG }, fwLvl: 1 } }),
      msgInfo: JSON.stringify({ message: 'Giá 500', reference: JSON.stringify({ type: 3, data: JSON.stringify({ id: BIG, ts: 5, logSrcType: 1, fwLvl: 1 }) }) }),
    }, sent],
    ['mã QR cho danh thiếp', (s) => readQrCodes(s, [KHACH]), 'friend', '/api/friend/mget-qr', { fids: [KHACH] }, [{ id: KHACH, url: 'https://qr-talk.zdn.vn/q.jpg' }]],
  ]);

  it.each([['1-1', to, '/api/message/forward', { toId: KHACH }], ['nhóm', toGroup, '/api/group/forward', { grid: NHOM, visibility: 0 }]] as const)('tin thoại, video, danh thiếp ở %s', async (_n, where, path, params) => {
    const { sim, session } = await signedIn();
    await expect(sendVoice(session, where, { url: 'https://file.zdn.vn/v.m4a', bytes: 5 })).resolves.toEqual(sent);
    expect(sim.calls.at(-1)).toMatchObject({ service: 'file', path, params: { ...params, msgType: 3, clientId: '7', zsource: -1 } });
    expect(info(sim.calls.at(-1)?.params)).toEqual({ voiceUrl: 'https://file.zdn.vn/v.m4a', m4aUrl: 'https://file.zdn.vn/v.m4a', fileSize: 5 });
    await sendVideo(session, where, video, 'Phòng');
    expect(sim.calls.at(-1)).toMatchObject({ path, params: { ...params, msgType: 5, zsource: 704 } });
    expect(info(sim.calls.at(-1)?.params)).toMatchObject({ videoUrl: video.url, duration: 5500, fileSize: 900, title: 'Phòng', properties: { type: 1003 } });
    await sendContactCard(session, where, { userId: KHACH, qrUrl: 'https://qr-talk.zdn.vn/q.jpg' });
    expect(sim.calls.at(-1)).toMatchObject({ path, params: { ...params, msgType: 6 } });
    expect(info(sim.calls.at(-1)?.params)).toEqual({ contactUid: KHACH, qrCodeUrl: 'https://qr-talk.zdn.vn/q.jpg' });
  });

  it('chuyển tiếp bị Zalo từ chối trong danh sách fail thì là lỗi, không phải đã gửi', async () => {
    const { sim, session } = await signedIn();
    sim.replies.set('/api/message/mforward', { success: [], fail: [{ clientId: '7', error_code: '-32' }] });
    await expect(forwardText(session, to, 'a')).rejects.toMatchObject({ code: 'zalo_error', zaloCode: -32 });
    await expect(forwardText(session, to, '')).rejects.toMatchObject({ code: 'bad_input' });
  });
});
