// packages/zalo-personal chạy với máy chủ giả: đăng nhập QR, mở phiên, nghe, gửi, tải tệp, đăng xuất.
import { CookieJar, loginWithQr, logout, openSession, readDirectMessage, readProfiles, sendFile, sendPhoto, sendText, uploadFile, uploadPhoto, ZaloHttp, type QrCode } from '@nextstudio/zalo-personal';
import { describe, expect, it, vi } from 'vitest';
import { KHACH, listening, setup, signedIn, UA } from './support.ts';

describe('đăng nhập bằng mã QR', () => {
  it('đưa mã ra, chờ quét, chờ xác nhận, rồi có tên tài khoản và cookie phiên', async () => {
    const { sim, http } = setup();
    sim.scan = ['wait'];
    sim.confirm = ['wait'];
    const onQr = vi.fn<(q: QrCode) => void>();
    const onScanned = vi.fn();
    await expect(loginWithQr(http, { onQr, onScanned })).resolves.toEqual({ name: 'Tiệm Thử' });
    expect(onQr.mock.calls.map(([q]) => [Buffer.from(q.png, 'base64').toString(), q.second])).toEqual([['png-1', false]]);
    expect(onScanned).toHaveBeenCalledWith({ name: 'Tiệm Thử', avatarUrl: 'https://s120-ava-talk.zadn.vn/a.jpg' });
    expect(http.jar.names().map((c) => [c.name, c.domain])).toContainEqual(['zpsid', 'zalo.me']);
  });

  it('Zalo đòi quét lần hai: đưa mã thứ hai và hỏi tiếp bằng mã đó', async () => {
    const { sim, http } = setup();
    sim.scan = ['second'];
    const onQr = vi.fn<(q: QrCode) => void>();
    await loginWithQr(http, { onQr });
    expect(onQr.mock.calls.map(([q]) => [Buffer.from(q.png, 'base64').toString(), q.second])).toEqual([['png-1', false], ['png-2', true]]);
    expect(sim.calls.filter((c) => c.path.endsWith('waiting-confirm')).map((c) => c.params.code)).toEqual(['qr-2']);
  });

  it.each([['declined', 'qr_declined'], ['expired', 'qr_expired']] as const)('điện thoại %s thì lỗi %s, không có phiên', async (step, code) => {
    const { sim, http } = setup();
    sim.confirm = [step];
    await expect(loginWithQr(http, { onQr: () => undefined })).rejects.toMatchObject({ code });
    expect(sim.loggedIn).toBe(false);
  });

  it('bấm huỷ thì dừng hỏi ngay', async () => {
    const { sim, http } = setup();
    sim.scan = Array.from({ length: 50 }, () => 'wait' as const);
    const stop = new AbortController();
    const p = loginWithQr(http, { onQr: () => stop.abort() }, stop.signal);
    await expect(p).rejects.toMatchObject({ code: 'aborted' });
    expect(sim.scan.length).toBeGreaterThan(47);
  });
});

describe('mở phiên', () => {
  it('đọc bản đang chạy của Zalo Web, ký tham số, giải mã khoá và địa chỉ dịch vụ', async () => {
    const { sim, session } = await signedIn();
    expect(session).toMatchObject({ uid: sim.uid, api: { type: 30, version: 701 }, pingMs: 20_000, phonebookVersion: 12, files: { chunkBytes: 65_536, maxFileBytes: 1_048_576, blockedExtensions: ['exe'] } });
    expect(session.services).toMatchObject({ chat: 'https://tt-chat2-wpa.chat.zalo.me', file: 'https://tt-files-wpa.chat.zalo.me', profile: 'https://tt-profile-wpa.chat.zalo.me' });
  });

  it('cookie đã lưu mở lại được phiên; cookie hỏng thì not_logged_in', async () => {
    const { sim, http, session } = await signedIn();
    const saved = JSON.parse(JSON.stringify(http.jar)) as ReturnType<CookieJar['toJSON']>;
    await expect(openSession(new ZaloHttp(new CookieJar(saved), UA, sim.transport), session.deviceId)).resolves.toMatchObject({ uid: sim.uid });
    await expect(openSession(new ZaloHttp(new CookieJar(), UA, sim.transport), session.deviceId)).rejects.toMatchObject({ code: 'not_logged_in', zaloCode: 102 });
  });

  it('đăng xuất thì cookie bị xoá và phiên hết dùng được', async () => {
    const { sim, http, session } = await signedIn();
    await logout(http);
    expect(http.jar.names().map((c) => c.name)).not.toContain('zpsid');
    expect(sim.loggedIn).toBe(false);
    await expect(sendText(session, { toId: KHACH, clientId: 1 }, 'a')).rejects.toMatchObject({ code: 'zalo_error', zaloCode: 102 });
  });
});

describe('nghe', () => {
  it('nhận tin khách, tin vọng của mình và tin thu hồi; mã quá 2^53 không bị làm tròn', async () => {
    const { sim, session } = await signedIn();
    const { got } = await listening(session);
    sim.receive({ msgId: '1', uidFrom: KHACH, content: 'Còn phòng không?' }, { msgId: '2', cliMsgId: '55', uidFrom: '0', idTo: KHACH, content: 'Dạ còn' });
    sim.pushRaw(501, 0, { encrypt: 0, data: `{"data":{"msgs":[{"msgId":"3","uidFrom":${KHACH},"idTo":0,"ts":"5","msgType":"chat.undo","content":{"deleteMsg":1,"globalMsgId":9007199254740993}}]}}` });
    await vi.waitFor(() => expect(got).toHaveLength(3));
    expect(got.map(readDirectMessage)).toMatchObject([
      { msgId: '1', peerId: KHACH, fromMe: false, content: 'Còn phòng không?', senderName: 'Khách A' },
      { msgId: '2', cliMsgId: '55', peerId: KHACH, fromMe: true },
      { msgId: '3', peerId: KHACH, fromMe: false, recalls: '9007199254740993' },
    ]);
  });

  it('khung nén, khung mã hoá có nén và không nén đều đọc được', async () => {
    const { sim, session } = await signedIn();
    const { got } = await listening(session);
    for (const kind of [1, 2, 3] as const) sim.push(501, { msgs: [{ msgId: String(kind), uidFrom: KHACH, ts: '1' }] }, 0, kind);
    await vi.waitFor(() => expect(got.map((m) => m.msgId)).toEqual(['1', '2', '3']));
  });

  it('khung hỏng và khung nở quá cỡ bị bỏ, tin sau vẫn tới', async () => {
    const { sim, session } = await signedIn();
    const { got, bad } = await listening(session);
    sim.pushRaw(501, 0, { encrypt: 2, data: Buffer.alloc(80).toString('base64') });
    sim.pushRaw(501, 0, { encrypt: 1, data: sim.encode('0'.repeat(9 * 1024 * 1024), 1) });
    sim.receive({ msgId: '9', uidFrom: KHACH, content: 'a' });
    await vi.waitFor(() => expect(got).toHaveLength(1));
    expect(bad).toEqual(['bad_frame', 'frame_too_large']);
  });

  it('Zalo Web mở ở nơi khác thì báo duplicate, rớt mạng thì lost, tự đóng thì manual', async () => {
    const { sim, session } = await signedIn();
    const a = await listening(session);
    const b = await listening(session);
    await vi.waitFor(() => expect(a.closed).toEqual([['duplicate', 3000]]));
    sim.drop(1006);
    await vi.waitFor(() => expect(b.closed).toEqual([['lost', 1006]]));
    const c = await listening(session);
    c.l.stop();
    await vi.waitFor(() => expect(c.closed).toEqual([['manual', 1000]]));
  });

  it('lấy tin cũ từng trang từ một mốc; mỗi lúc một lệnh; đường nghe đóng thì lệnh đang chờ hỏng', async () => {
    const { sim, session } = await signedIn();
    sim.history = Array.from({ length: 25 }, (_, i) => ({ msgId: String(100 - i), uidFrom: KHACH, ts: '1' }));
    const { l, got } = await listening(session);
    const first = l.oldMessages(null);
    await expect(l.oldMessages(null)).rejects.toMatchObject({ code: 'busy' });
    const page = await first;
    expect(page).toHaveLength(20);
    expect((await l.oldMessages(page.at(-1)?.msgId as string)).map((m) => m.msgId)).toEqual(['80', '79', '78', '77', '76']);
    expect(got).toEqual([]);
    const waiting = l.oldMessages(null);
    sim.drop(1006);
    await expect(waiting).rejects.toMatchObject({ code: 'closed' });
  });
});

describe('gửi', () => {
  it('tin chữ mang clientId của mình, tin vọng trả lại đúng mã đó', async () => {
    const { sim, session } = await signedIn();
    const { got } = await listening(session);
    const sent = await sendText(session, { toId: KHACH, clientId: 1_766_800_000_123 }, 'Dạ còn ạ');
    await vi.waitFor(() => expect(got).toHaveLength(1));
    expect(readDirectMessage(got[0] ?? {})).toMatchObject({ msgId: sent.msgId, cliMsgId: '1766800000123', fromMe: true, peerId: KHACH });
    expect(sim.calls.at(-1)?.params).toMatchObject({ toid: KHACH, message: 'Dạ còn ạ', ttl: 0 });
  });

  it('Zalo từ chối thì có mã lỗi; mất trả lời thì là network, không đoán là chưa gửi', async () => {
    const { sim, session } = await signedIn();
    sim.faults.set('/api/message/sms', -216);
    await expect(sendText(session, { toId: KHACH, clientId: 1 }, 'a')).rejects.toMatchObject({ code: 'zalo_error', zaloCode: -216 });
    sim.faults.set('/api/message/sms', 'network');
    await expect(sendText(session, { toId: KHACH, clientId: 2 }, 'a')).rejects.toMatchObject({ code: 'network' });
  });

  it('ảnh lớn chia phần, gửi một tin kèm chú thích', async () => {
    const { sim, session } = await signedIn();
    const bytes = Buffer.alloc(150_000, 7);
    const photo = await uploadPhoto(session, { toId: KHACH, clientId: 5, name: 'a.jpg', bytes });
    await sendPhoto(session, { toId: KHACH, clientId: 6 }, photo, { width: 800, height: 600 }, 'Phòng đôi ạ');
    expect(sim.uploads.map((u) => [u.params.chunkId, u.params.totalChunk, u.bytes.length])).toEqual([[1, 3, 65_536], [2, 3, 65_536], [3, 3, 18_928]]);
    expect(Buffer.concat(sim.uploads.map((u) => u.bytes)).equals(bytes)).toBe(true);
    expect(sim.calls.at(-1)).toMatchObject({ path: '/api/message/photo_original/send', params: { photoId: '555', desc: 'Phòng đôi ạ', clientId: '6', width: 800 } });
  });

  it.each([true, false])('tệp chờ Zalo báo xong qua đường nghe (báo sớm: %s)', async (early) => {
    const { sim, session } = await signedIn();
    sim.fileDoneEarly = early;
    const { l } = await listening(session);
    const f = await uploadFile(session, l, { toId: KHACH, clientId: 8, name: 'Bảng giá.PDF', bytes: Buffer.from('xin chào') });
    await sendFile(session, { toId: KHACH, clientId: 9 }, f);
    expect(sim.calls.at(-1)).toMatchObject({ path: '/api/message/asyncfile/msg', params: { fileId: '777', fileUrl: 'https://file.zdn.vn/f.pdf', extention: 'pdf', totalSize: 9 } });
  });

  it('tệp rỗng, quá cỡ, loại bị cấm: dừng trước khi gọi Zalo', async () => {
    const { sim, session } = await signedIn();
    const send = (name: string, size: number) => uploadPhoto(session, { toId: KHACH, clientId: 1, name, bytes: Buffer.alloc(size) });
    await expect(send('a.jpg', 0)).rejects.toMatchObject({ code: 'empty_file' });
    await expect(send('a.jpg', 1_048_577)).rejects.toMatchObject({ code: 'file_too_large' });
    await expect(send('a.EXE', 5)).rejects.toMatchObject({ code: 'file_type_blocked' });
    expect(sim.uploads).toEqual([]);
  });

  it('hồ sơ khách chỉ lấy tên và ảnh', async () => {
    const { session } = await signedIn();
    await expect(readProfiles(session, [KHACH])).resolves.toEqual([{ id: KHACH, name: 'Khách A', avatarUrl: 'https://s120-ava-talk.zadn.vn/k.jpg' }]);
  });
});

it('không lỗi nào mang mã thiết bị, cookie hay khoá phiên', async () => {
  const { sim, http, session } = await signedIn();
  const seen: string[] = [];
  for (const fault of [-216, 'network'] as const) {
    sim.faults.set('/api/message/sms', fault);
    await sendText(session, { toId: KHACH, clientId: 1 }, 'a').catch((e: Error) => { seen.push(`${e.message} ${e.stack ?? ''} ${JSON.stringify(e)} ${String(e.cause)}`); });
  }
  expect(seen).toHaveLength(2);
  for (const secret of [session.deviceId, session.secretKey, ...http.jar.toJSON().map((c) => c.value).filter((v) => v.length > 4)]) expect(seen.join()).not.toContain(secret);
});
