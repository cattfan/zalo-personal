// Lấy tin cũ từ điện thoại: hỏi, chờ đồng ý, tải từng phần, mở, đổi mã, giao từng hội thoại. Mô-đun mã hoá ở đây là bản giả (src/wasm.ts).
import { instantiateSyncCrypto, loadSyncCrypto, readDirectMessage, readGroupMessage, syncFromPhone, type Json, type PhoneConversation, type PhoneStatus, type PhoneSyncOptions } from '@nextstudio/zalo-personal';
import { describe, expect, it, vi } from 'vitest';
import { zstdDecompressSync } from 'node:zlib';
import { fakeSyncModule, noised, pack, simHasZstd, zstdStored, type PhoneThread, type ZaloWebSim } from '../src/index.ts';
import { KHACH, listening, NHOM, signedIn } from './support.ts';

const T = 1_760_000_000_000;
const OWN = '900000000000000001';
const one = (id: string, at = T, text = 'chào shop'): PhoneThread => ({ id, messages: [{ id: String(at), cid: `${at}1`, from: id, at, text }] });

async function start(threads: PhoneThread[], opts: Partial<PhoneSyncOptions> = {}, tune?: (sim: ZaloWebSim) => void) {
  const { sim, http, session } = await signedIn();
  sim.phone.threads = threads;
  tune?.(sim);
  const { l } = await listening(session);
  const got: { c: PhoneConversation; m: Json[] }[] = [];
  const status: PhoneStatus[] = [];
  const crypto = await loadSyncCrypto(http);
  const run = () => syncFromPhone(session, l, crypto, { from: 0, deviceName: 'Riviu', onMessages: (c, m) => { got.push({ c, m }); }, onStatus: (x) => { status.push(x); }, ...opts });
  return { sim, l, got, status, run };
}
const reasons = (sim: ZaloWebSim): unknown[] => sim.phone.disposed.map((d) => d.reason);

describe.skipIf(!simHasZstd)('khung zstd thô của điện thoại giả', () => {
  it.each([0, 1, 1000, 128 * 1024 - 1, 128 * 1024, 128 * 1024 + 1, 300_000])('%d byte: zstd thật mở ra đúng dữ liệu', (n) => {
    const data = Buffer.from(Array.from({ length: n }, (_, i) => (i * 31 + 7) & 0xff));
    expect(zstdDecompressSync(zstdStored(data)).equals(data)).toBe(true);
  });
});

// Gói tin của điện thoại nén zstd: runtime không có zstd (Node trước 22.15) được thử ở phone-sync-no-zstd.test.ts.
describe.skipIf(!simHasZstd)('lấy tin cũ từ điện thoại', () => {
  it('giao tin 1-1 và nhóm ở cùng dạng với tin đang tới, hội thoại mới nhất trước', async () => {
    const photo = JSON.stringify({ href: 'https://photo.zdn.vn/a.jpg', thumb: '', params: '{"width":10}' });
    const meta = pack([2, pack([1, noised(OWN)], [2, 0], [3, 5])], [2, pack([1, '-1'], [2, 6], [3, 4])], [4, pack([2, noised(KHACH)], [5, 41n], [6, 31n], [7, 'giá sao shop'])], [6, 5]);
    const { sim, got, status, run } = await start([
      { id: KHACH, messages: [
        { id: '9007199254740993', cid: '11', from: KHACH, at: T, text: 'còn phòng không 🙂' },
        { id: '32', cid: '12', from: OWN, at: T + 1, text: 'dạ còn ạ' },
        { id: '33', cid: '13', from: KHACH, at: T + 2, type: 32, text: photo },
        { cid: '14', from: KHACH, at: T + 3, text: 'tin không có mã chung' },
      ] },
      { id: NHOM, group: true, messages: [{ id: '51', cid: '21', from: KHACH, at: T + 9, text: '@Shop @All ơi', meta }] },
    ]);
    const r = await run();

    expect(r).toEqual({ conversations: 2, messages: 5, unsent: 0, unresolved: 0, failed: [] });
    expect(status).toEqual(['active', 'waiting_confirm', 'confirmed', 'active', 'waiting_confirm', 'confirmed']);
    expect(got.map((g) => g.c)).toEqual([{ threadId: NHOM, group: true, lastAt: T + 9 }, { threadId: KHACH, group: false, lastAt: T + 3 }]);
    expect(got[1]?.m.map(readDirectMessage)).toEqual([
      { msgId: '9007199254740993', cliMsgId: '11', peerId: KHACH, fromMe: false, sentAt: T, type: 'webchat', content: 'còn phòng không 🙂' },
      { msgId: '32', cliMsgId: '12', peerId: KHACH, fromMe: true, sentAt: T + 1, type: 'webchat', content: 'dạ còn ạ' },
      { msgId: '33', cliMsgId: '13', peerId: KHACH, fromMe: false, sentAt: T + 2, type: 'chat.photo', content: { href: 'https://photo.zdn.vn/a.jpg', thumb: '', params: '{"width":10}' } },
      { msgId: 'cli:14', cliMsgId: '14', peerId: KHACH, fromMe: false, sentAt: T + 3, type: 'webchat', content: 'tin không có mã chung' },
    ]);
    expect(got[0]?.m.map(readGroupMessage)).toEqual([{
      msgId: '51', cliMsgId: '21', groupId: NHOM, senderId: KHACH, fromMe: false, sentAt: T + 9, type: 'webchat', content: '@Shop @All ơi',
      mentions: [{ userId: OWN, pos: 0, len: 5 }, { userId: 'all', pos: 6, len: 4 }], quote: { msgId: '31', senderId: KHACH, text: 'giá sao shop' },
    }]);

    // Lượt đầu hỏi danh sách, lượt sau hỏi tin; mỗi lượt một khoá riêng, chung một khoá định danh.
    const [a, b] = sim.phone.requests;
    expect(a).toMatchObject({ syncType: 0, toDevice: 0, deviceName: 'Riviu', ver: 1, ussidx: 0, req: { type: 'conversation', priority: 0, batchSize: 2000, queries: [{ partition: '', from: 0 }] } });
    expect(b).toMatchObject({ ussidx: 1, req: { type: 'message', priority: 2, queries: [{ partition: `group/${noised(NHOM)}`, to: T + 9 }, { partition: `oneone/${noised(KHACH)}`, to: T + 3 }] } });
    expect([a?.ek, a?.ik].map((k) => Buffer.from(k as string, 'base64').length)).toEqual([32, 32]);
    expect(b?.ik).toBe(a?.ik);
    expect(b?.ek).not.toBe(a?.ek);
    expect(b?.syncId).not.toBe(a?.syncId);
    await vi.waitFor(() => expect(reasons(sim)).toEqual([1, 1]));
  });

  it('hội thoại không được chọn thì không bao giờ hỏi tin của nó', async () => {
    const { sim, got, run } = await start([one('801'), one('802', T + 1), one('803', T + 2)], { pick: (list) => list.filter((c) => c.threadId !== '802') });
    expect(await run()).toMatchObject({ conversations: 2, messages: 2 });
    expect(got.map((g) => g.c.threadId)).toEqual(['803', '801']);
    expect(JSON.stringify(sim.phone.requests.slice(1))).not.toContain(noised('802'));
  });

  it('không chọn hội thoại nào thì chỉ hỏi danh sách', async () => {
    const { sim, run } = await start([one('801')], { pick: () => [] });
    expect(await run()).toMatchObject({ conversations: 0, messages: 0, failed: [] });
    expect(sim.phone.requests).toHaveLength(1);
  });

  it('hơn 30 hội thoại thì chia lượt, chỉ lấy từ mốc đã cho', async () => {
    const { sim, got, run } = await start([...Array.from({ length: 65 }, (_, i) => one(String(810 + i), T + i)), one('700', T - 5)], { from: T });
    expect(await run()).toMatchObject({ conversations: 65, messages: 65, failed: [] });
    expect(sim.phone.requests.map((r) => (r.req as { queries: unknown[] }).queries.length)).toEqual([1, 30, 30, 5]);
    expect(sim.phone.requests.every((r) => (r.req as { queries: { from: number }[] }).queries.every((q) => q.from === T))).toBe(true);
    expect(got[0]?.c.threadId).toBe('874');
  });

  it('hội thoại dài hàng nghìn tin vẫn đủ và đúng thứ tự', async () => {
    const messages = Array.from({ length: 5_000 }, (_, i) => ({ id: String(i + 1), cid: String(i + 1), from: KHACH, at: T + i, text: `tin số ${i} ${'dài '.repeat(20)}` }));
    const { got, run } = await start([{ id: KHACH, messages: messages.toReversed().toSorted((a, b) => (a.at % 7) - (b.at % 7) || a.at - b.at).concat({ id: '9999', cid: '9999', from: KHACH, at: T + 5_000, text: 'cuối' }) }]);
    expect(await run()).toMatchObject({ messages: 5_001 });
    expect(got[0]?.m.map((m) => m.ts)).toEqual(Array.from({ length: 5_001 }, (_, i) => T + i));
  });

  it('bỏ tin gửi hỏng, đang gửi; đếm người và hội thoại không đổi được mã', async () => {
    const { got, run } = await start([
      { id: NHOM, group: true, messages: [{ id: '1', cid: '1', from: 'LOST-A', at: T, text: 'người lạ' }, { id: '2', cid: '2', from: OWN, at: T + 1, status: 1, text: 'gửi hỏng' }, { id: '3', cid: '3', from: OWN, at: T + 2, status: 2, text: 'đang gửi' }] },
      { id: 'LOST-B', messages: [{ id: '4', cid: '4', from: 'LOST-B', at: T, text: 'mất mã' }] },
    ]);
    expect(await run()).toEqual({ conversations: 1, messages: 1, unsent: 2, unresolved: 2, failed: [] });
    // Tin vẫn còn, ghi rõ là người chưa biết mã thật.
    expect(got[0]?.m.map(readGroupMessage)).toMatchObject([{ senderId: 'gid:LOST-A', fromMe: false, content: 'người lạ' }]);
  });

  it('1-1 mà không đổi được mã người gửi thì vẫn biết ai nói: chỉ có hai người', async () => {
    const { got, run } = await start([{ id: KHACH, messages: [{ id: '1', cid: '1', from: KHACH, at: T, text: 'khách' }, { id: '2', cid: '2', from: 'LOST-ME', at: T + 1, text: 'mình' }] }]);
    expect(await run()).toMatchObject({ messages: 2, unresolved: 1 });
    expect(got[0]?.m.map((m) => readDirectMessage(m)?.fromMe)).toEqual([false, true]);
  });

  it('một hội thoại hỏng không làm mất hội thoại khác', async () => {
    const { got, run } = await start([one('801'), one('802', T + 1), one('803', T + 2)], {}, (sim) => { sim.phone.broken.add('801'); sim.phone.garbled.add('803'); });
    expect(await run()).toMatchObject({ conversations: 3, messages: 1, failed: [{ threadId: '801', code: 'phone_7' }, { threadId: '803', code: 'sync_bad_data' }] });
    expect(got.map((g) => g.c.threadId)).toEqual(['802']);
  });

  it.each([[6, 'phone_rejected'], [7, 'phone_cancelled'], [8, 'phone_busy'], [9, 'phone_low_storage'], [10, 'phone_logged_out']])('điện thoại báo %i thì dừng ngay', async (code, error) => {
    const { sim, got, run } = await start([one('801')], {}, (x) => { x.phone.status = [1, code]; });
    await expect(run()).rejects.toMatchObject({ code: error });
    await vi.waitFor(() => expect(reasons(sim)).toEqual([2]));
    expect(got).toEqual([]);
  });

  it.each<[string, number[], boolean, string]>([['im lặng', [], false, 'phone_offline'], ['hỏi mà không ai bấm', [3], false, 'phone_not_confirmed'], ['đồng ý rồi không gửi', [3, 4], true, 'phone_stalled']])('%s', async (_n, status, stall, error) => {
    const { sim, run } = await start([one('801')], { confirmMs: 40, stallMs: 40 }, (x) => { x.phone.status = status; x.phone.stall = stall; });
    await expect(run()).rejects.toMatchObject({ code: error });
    await vi.waitFor(() => expect(reasons(sim)).toEqual([2]));
  });

  it('ứng dụng đang ở nền thì nhờ Zalo đánh thức một lần', async () => {
    const { sim, status, run } = await start([one('801')], {}, (x) => { x.phone.status = [2, 2]; });
    expect(await run()).toMatchObject({ messages: 1 });
    expect(sim.phone.woken).toBe(1);
    expect(status.slice(0, 3)).toEqual(['idle', 'idle', 'active']);
  });

  it('Zalo từ chối lệnh xin', async () => {
    const { run } = await start([one('801')], {}, (x) => { x.phone.refuse = 12; });
    await expect(run()).rejects.toMatchObject({ code: 'sync_refused', zaloCode: 12 });
  });

  it('người dùng bấm thôi, hoặc đường nghe bị đóng giữa chừng', async () => {
    const stop = new AbortController();
    const a = await start([one('801')], { signal: stop.signal, onStatus: (x) => { if (x === 'waiting_confirm') stop.abort(); } }, (x) => { x.phone.status = [1, 3]; });
    await expect(a.run()).rejects.toMatchObject({ code: 'aborted' });
    await vi.waitFor(() => expect(reasons(a.sim)).toEqual([0]));
    const b = await start([one('801')], { onStatus: () => { b.sim.drop(3000); } }, (x) => { x.phone.status = [1, 3]; });
    await expect(b.run()).rejects.toMatchObject({ code: 'closed' });
  });

  it('lỗi khi lưu một lượt thì dừng, không nuốt', async () => {
    const { run } = await start([one('801')], { onMessages: () => Promise.reject(new Error('DB hỏng')) });
    await expect(run()).rejects.toThrow('DB hỏng');
  });
});

describe('mô-đun mã hoá của Zalo chạy trong hộp kín', () => {
  it('mô-đun lạ thì từ chối và nói rõ vì sao', () => {
    const why: string[] = [];
    const build = (m: Buffer) => () => instantiateSyncCrypto(m, (x) => { why.push(x); });
    expect(build(fakeSyncModule({ extraImport: '__wbg_fetch_0123456789abcdef' }))).toThrow('sync_module_changed');
    expect(build(fakeSyncModule({ extraImport: '__wbg_set_0123456789abcdef' }))).toThrow('sync_module_changed');
    expect(build(fakeSyncModule({ without: 'zprotoSync2DecryptMessage' }))).toThrow('sync_module_changed');
    expect(build(fakeSyncModule({ without: '__wbindgen_export_3' }))).toThrow('sync_module_changed');
    expect(build(fakeSyncModule({ without: 'memory' }))).toThrow('sync_module_changed');
    expect(build(Buffer.from('<html>'))).toThrow('sync_module_changed');
    expect(why).toEqual(['mô-đun cần wbg.__wbg_fetch_0123456789abcdef', 'mô-đun cần wbg.__wbg_set_0123456789abcdef', 'mô-đun thiếu zprotoSync2DecryptMessage', 'mô-đun có 0 hàm free', 'mô-đun không đưa ra bộ nhớ', 'không phải WebAssembly']);
  });

  it('mã JavaScript mà mô-đun đưa ra không được chạy', () => {
    const why: string[] = [];
    const c = instantiateSyncCrypto(fakeSyncModule({ code: 'globalThis.pwned=1;return process' }), (x) => { why.push(x); });
    try { c.newKeys(); } catch { /* bản giả đi tiếp với kết quả rỗng: chỉ cần mã không chạy */ }
    expect(why[0]).toBe('mô-đun đòi chạy mã JavaScript');
    expect('pwned' in globalThis).toBe(false);
  });

  it.each([['từ 2026-12-21', false], ['trước đó', true]])('mô-đun bản %s: khoá ngẫu nhiên thật, gói hỏng thì báo lỗi', (_name, old) => {
    const why: string[] = [];
    const c = instantiateSyncCrypto(fakeSyncModule({ old }), (x) => { why.push(x); });
    const [a, b] = [c.newKeys(), c.newKeys()];
    expect(new Set([a.publicKey, a.privateKey, b.publicKey].map((k) => Buffer.from(k).toString('hex'))).size).toBe(3);
    expect(c.openHeader(Buffer.from('abc'), a, a.privateKey)).toEqual({ plain: new Uint8Array(Buffer.from('abc')), session: new Uint8Array(Buffer.from('abc')) });
    expect(() => c.openHeader(Buffer.from('abc'), a, new Uint8Array(3))).toThrow('sync_decrypt');
    expect(() => c.open(Buffer.from('abc'), new Uint8Array())).toThrow('sync_decrypt');
    expect(why).toEqual(['mô-đun báo lỗi: giai hong', 'mô-đun báo lỗi: giai hong']);
  });

  it('Zalo Web không còn mô-đun này thì báo rõ', async () => {
    const { sim, http } = await signedIn();
    sim.syncModule = undefined;
    const note = vi.fn();
    await expect(loadSyncCrypto(http, note)).rejects.toMatchObject({ code: 'sync_module_changed' });
    expect(note).toHaveBeenCalledWith('không thấy mã đồng bộ ở trang chính (HTTP 200)');
  });

  it.skipIf(!simHasZstd)('tự dùng khoá một lần transfer_after_login để điện thoại không hỏi xác nhận lần hai', async () => {
    const { sim, l, status, run } = await start([one('801')]);
    // Khoá cho bản PC (pc: 1) và khoá quá hạn đều bị bỏ qua
    sim.push(601, { controls: [{ content: { act_type: 'transfer_sync2', act: 'transfer_after_login', data: JSON.stringify({ temp_key: 'pc-key', pc: 1, ts: Date.now() }) } }] });
    sim.push(601, { controls: [{ content: { act_type: 'transfer_sync2', act: 'transfer_after_login', data: JSON.stringify({ temp_key: 'old-key', pc: 0, ts: Date.now() - 3_600_000 }) } }] });
    await vi.waitFor(() => expect(l.takeSyncTempKey()).toBeUndefined());

    // Khoá hợp lệ của Web (pc: 0): dùng đúng một lần cho lượt đầu (BypassConfirmed = 5), lượt sau về rỗng
    sim.push(601, { controls: [{ content: { act_type: 'transfer_sync2', act: 'transfer_after_login', data: JSON.stringify({ temp_key: 'one-time-web-key', pc: 0, ts: Date.now() }) } }] });
    await new Promise((r) => setTimeout(r, 15));
    expect(await run()).toMatchObject({ conversations: 1, messages: 1 });
    expect(sim.phone.requests[0]?.tempKey).toBe('one-time-web-key');
    expect(sim.phone.requests[1]?.tempKey).toBe('');
    expect(status.slice(0, 2)).toEqual(['active', 'confirmed']);
  });

  it.skipIf(!simHasZstd)('truyền tempKey: false sẽ không dùng khoá transfer_after_login', async () => {
    const { sim, run } = await start([one('801')], { tempKey: false });
    sim.push(601, { controls: [{ content: { act_type: 'transfer_sync2', act: 'transfer_after_login', data: JSON.stringify({ temp_key: 'skip-me', pc: 0, ts: Date.now() }) } }] });
    await new Promise((r) => setTimeout(r, 15));
    await run();
    expect(sim.phone.requests[0]?.tempKey).toBe('');
  });

  it('chấp nhận tên import chuẩn hoá mới của wasm-bindgen nhưng vẫn chặn import lạ và ghi nhận trapped', () => {
    const ok = instantiateSyncCrypto(fakeSyncModule({ extraImport: '__wbg_new_with_length_0123456789abcdef' }));
    expect(ok.trapped).toBe(false);
    const ok2 = instantiateSyncCrypto(fakeSyncModule({ extraImport: '__wbg___wbindgen_throw_0123456789abcdef' }));
    expect(ok2.trapped).toBe(false);
  });

  it.skipIf(!simHasZstd)('giữ nguyên nội dung chữ cho type=0 kèm attach phụ và ánh xạ đúng các mã loại di động (ảnh 3/4, sticker 10, video 19, tệp 22)', async () => {
    const metaChildZero = pack([1, pack([11, 0])]);
    const metaPhoto = pack([1, pack([6, 'https://photo-stal-1.zdn.vn/a.jpg'], [7, 'https://photo-stal-1.zdn.vn/t.jpg'], [11, 0])]);
    const metaSticker = pack([1, pack([9, 100], [10, 200], [11, 0])]);
    const metaVideo = pack([1, pack([6, 'https://video-stal-1.dlmd.me/v.mp4'], [7, 'https://photo-stal-1.zdn.vn/vt.jpg'])]);
    const metaFile = pack([1, pack([5, 'baogia.pdf'], [6, 'https://file-stal-1.dlfl.vn/baogia.pdf'])]);
    const { got, run } = await start([{
      id: '801',
      messages: [
        { id: '1', cid: '1', from: '801', at: 1000, type: 0, text: 'Xin chào shop!', meta: metaChildZero },
        { id: '2', cid: '2', from: '801', at: 2000, type: 3, text: '', meta: metaPhoto },
        { id: '3', cid: '3', from: '801', at: 3000, type: 10, text: '', meta: metaSticker },
        { id: '4', cid: '4', from: '801', at: 4000, type: 19, text: '', meta: metaVideo },
        { id: '5', cid: '5', from: '801', at: 5000, type: 22, text: '', meta: metaFile },
      ],
    }]);
    expect(await run()).toMatchObject({ conversations: 1, messages: 5 });
    const parsed = got.flatMap((g) => g.m.map((m) => readDirectMessage(m)!));
    expect(parsed.map((m) => [m.type, typeof m.content === 'string' ? m.content : Object.keys(m.content as Record<string, unknown>).sort().join(',')])).toEqual([
      ['webchat', 'Xin chào shop!'],
      ['chat.photo', 'childnumber,href,thumb'],
      ['chat.sticker', 'catId,childnumber,id'],
      ['chat.video.msg', 'href,thumb'],
      ['share.file', 'href,title'],
    ]);
  });

  it.skipIf(!simHasZstd)('báo tiến độ chi tiết qua onProgress ở cả hai chặng conversations và messages', async () => {
    const events: unknown[] = [];
    const { run } = await start([one('801'), one('802')], { onProgress: (p) => { events.push(p); } });
    expect(await run()).toMatchObject({ conversations: 2, messages: 2 });
    expect(events[0]).toEqual({ phase: 'conversations', conversationsDone: 0, conversationsTotal: 2, messagesSynced: 0, batchIndex: 0, totalBatches: 1 });
    expect(events[events.length - 1]).toEqual({ phase: 'messages', conversationsDone: 2, conversationsTotal: 2, messagesSynced: 2, batchIndex: 1, totalBatches: 1 });
  });
});
