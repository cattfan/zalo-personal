// Kịch bản chạy thử giao thức Zalo Web trên một tài khoản phụ hoặc với máy chủ giả lập:
//   pnpm spike                chạy thật, có người ngồi làm theo từng bước
//   pnpm spike --gia-lap      (hoặc --sim) chạy với máy chủ giả, để thử chính kịch bản này
// Chỉ nhắn cho người vừa nhắn tới trong lúc chạy, và nhóm thử do người chạy tạo sẵn. Không tìm số điện thoại, không gửi lời mời kết bạn hay lời mời vào nhóm. Không lưu cookie, nội dung tin hay mã người dùng: kết quả chỉ có hình dạng dữ liệu. Xong hay hỏng đều đăng xuất.
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import {
  CookieJar, createBrowserProfile, createBrowserTransport, detectRuntime, isRecord, listAliases, listArchived, listAutoReplies, listDirectBoard, listFriends, listGroupIds, listMuted, listPinned, listQuickMessages, loadSyncCrypto, loginWithQr, logout, markDelivered, markSeen, messageRef, newDeviceId, nodeTransport, openSession,
  react, readDirectMessage, readFriendship, readGroupCloudHistory, readGroupHistory, readGroupMessage, readGroups, readLabels, readProfiles, readSettings, recallMessage, searchStickers, sendFile, sendPhoto, sendSticker, sendText, sendTyping, syncFromPhone,
  uploadFile, uploadPhoto, ZaloHttp, ZaloListener, ZaloWebError,
  type BrowserFamily, type BrowserOs, type CloseKind, type DirectMessage, type GroupMessage, type Json, type PhoneStatus, type Thread, type ZaloReaction, type ZaloReceipt, type ZaloSession, type ZaloTyping,
} from '@nextstudio/zalo-personal';
import { ZaloWebSim } from './index.ts';
import { shapeOf } from './shape.ts';

function flagOf(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
}

const profile = createBrowserProfile({
  browser: (flagOf('--browser') as BrowserFamily | undefined) ?? 'chrome',
  ...(flagOf('--os') === undefined ? {} : { os: flagOf('--os') as BrowserOs }),
});
const proxyFlag = flagOf('--proxy');
const useNodeTransport = process.argv.includes('--node-transport');
const OUT = fileURLToPath(new URL('../../../.verify/zalo-spike/', import.meta.url));
const qrFiles: string[] = [];
const cleanQrs = (): void => {
  for (const f of qrFiles) rmSync(f, { force: true });
  qrFiles.length = 0;
};
// Ảnh PNG 1×1 để thử gửi ảnh.
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const sim = process.argv.includes('--gia-lap') || process.argv.includes('--sim') ? new ZaloWebSim() : undefined;
const wait = sim === undefined ? 180_000 : 1_000;
const rl = createInterface({ input: process.stdin, output: process.stdout });
const say = (s: string): void => { process.stdout.write(`${s}\n`); };
const result: Record<string, unknown> = {
  chay_luc: new Date().toISOString(),
  gia_lap: sim !== undefined,
  trinh_duyet: { ho_so: profile.id, os: profile.os, transport: sim !== undefined ? 'sim' : useNodeTransport ? 'node' : 'wreq-js', co_proxy: proxyFlag !== undefined },
};

/** Hỏi người ngồi máy; ở chế độ giả lập thì làm thay việc của họ. */
async function ask(text: string, act?: (s: ZaloWebSim) => void): Promise<string> {
  if (sim === undefined) return (await rl.question(`\n${text}\n> `)).trim().toLowerCase();
  say(`[giả lập] ${text}`);
  act?.(sim);
  return 'co';
}

async function attempt<T>(name: string, run: () => Promise<T>): Promise<T | undefined> {
  try {
    const v = await run();
    say(`  ✓ ${name}`);
    return v;
  } catch (e) {
    const code = e instanceof ZaloWebError ? e.message : 'lỗi khác';
    say(`  ✗ ${name}: ${code}`);
    result[`loi: ${name}`] = code;
    return undefined;
  }
}

const tried = async (name: string, run: () => Promise<unknown>): Promise<boolean> => (await attempt(name, async () => { await run(); return true; })) === true;

let lastClientId = 0;
const nextClientId = (): number => (lastClientId = Math.max(lastClientId + 1, Date.now()));

/** Hình dạng của mọi trả lời và khung đã giải mã: chỗ để đối chiếu các phần phải đoán. Giữ bản đầy nhất của mỗi loại. */
const shapes: Record<string, unknown> = {};
function inspect(at: string, data: unknown): void {
  const keep = (name: string, v: unknown): void => {
    const shape = shapeOf(v);
    if (JSON.stringify(shape).length > JSON.stringify(shapes[name] ?? null).length) shapes[name] = shape;
  };
  // Khung 601, 602 gộp nhiều loại việc trong một danh sách: ghi riêng từng loại.
  const list = isRecord(data) ? data.controls ?? data.actions : undefined;
  if (!Array.isArray(list)) { keep(at, data); return; }
  for (const item of list as unknown[]) {
    const c = isRecord(item) && isRecord(item.content) ? item.content : item;
    if (isRecord(c)) keep(`${at} ${String(shapeOf(c.act_type, 'act_type'))}/${String(shapeOf(c.act, 'act'))}`, item);
  }
}

class Inbox {
  readonly all: { m: DirectMessage; raw: Json; at: number }[] = [];
  readonly group: { m: GroupMessage; raw: Json; at: number }[] = [];
  readonly reactions: ZaloReaction[] = [];
  readonly receipts: ZaloReceipt[] = [];
  readonly typing: ZaloTyping[] = [];
  readonly frames = new Map<string, number>();
  readonly closed: { kind: CloseKind; code: number }[] = [];
  readonly bad: string[] = [];
  ready = false;
  readonly listener: ZaloListener;

  constructor(s: ZaloSession) {
    this.listener = new ZaloListener(s, {
      onReady: () => { this.ready = true; },
      onMessages: (list) => { for (const raw of list) { const m = readDirectMessage(raw); if (m !== undefined) this.all.push({ m, raw, at: Date.now() }); else this.bad.push('tin thiếu mã'); } },
      onGroupMessages: (list) => { for (const raw of list) { const m = readGroupMessage(raw); if (m !== undefined) this.group.push({ m, raw, at: Date.now() }); else this.bad.push('tin nhóm thiếu mã'); } },
      onReactions: (r) => { this.reactions.push(...r); },
      onReceipts: (r) => { this.receipts.push(...r); },
      onTyping: (t) => { this.typing.push(...t); },
      onFrame: (f) => { const k = `${f.cmd}/${f.sub}`; this.frames.set(k, (this.frames.get(k) ?? 0) + 1); },
      onBadFrame: (code, cmd) => { this.bad.push(`${cmd}: ${code}`); },
      onClosed: (kind, code) => { this.closed.push({ kind, code }); },
    });
    this.listener.start();
  }

  async until<T>(find: () => T | undefined, ms = wait): Promise<T | undefined> {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
      const v = find();
      if (v !== undefined) return v;
    }
    return undefined;
  }
}

const yes = (answer: string): boolean => ['co', 'có'].includes(answer);

/** Các lệnh chỉ đọc: chỉ ghi số lượng. */
async function readAll(steps: [string, () => Promise<unknown>][]): Promise<Json> {
  const out: Json = {};
  for (const [name, run] of steps) {
    const v = await attempt(`đọc ${name}`, run);
    out[name] = v === undefined ? false : Array.isArray(v) ? v.length : true;
    // Người dùng thật không mở mười màn trong một giây.
    if (sim === undefined) await new Promise((r) => setTimeout(r, 1_000));
  }
  return out;
}

/** Các việc trên tin, làm như nhau ở 1-1 và trong nhóm. incoming: tin vừa nhận từ tài khoản thử kia. */
async function converse(s: ZaloSession, box: Inbox, to: Thread, incoming: Json, peer: string): Promise<Json> {
  const where = to.group === true ? 'nhóm' : '1-1';
  const ref = messageRef(s.uid, incoming);
  if (ref === undefined) {
    say(`  ✗ tin vừa nhận thiếu mã cần cho trích dẫn, cảm xúc: bỏ qua phần này, ${where}`);
    result[`loi: mã tin, ${where}`] = 'thiếu mã';
    return { dung_duoc_ma_tin: false };
  }
  const out: Json = {};
  const step = async (name: string, run: () => Promise<unknown>): Promise<void> => { out[name] = await tried(`${name}, ${where}`, run); };
  const mine = (): { m: GroupMessage | DirectMessage; raw: Json }[] => (to.group === true ? box.group.filter((x) => x.m.groupId === to.toId) : box.all.filter((x) => x.m.peerId === to.toId));

  await step('đã nhận', () => markDelivered(s, to, [ref]));
  await step('đã xem', () => markSeen(s, to, [ref]));
  await step('đang gõ', () => sendTyping(s, to));
  await step('trích dẫn', () => sendText(s, { ...to, clientId: nextClientId() }, 'Riviu chạy thử: trả lời kèm trích dẫn', { quote: ref }));
  await step('cảm xúc', () => react(s, to, ref, 'heart'));
  if (to.group === true) await step('nhắc tên', () => sendText(s, { ...to, clientId: nextClientId() }, '@bạn Riviu chạy thử: nhắc tên', { mentions: [{ userId: peer, pos: 0, len: 4 }] }));
  const sticker = (await attempt(`tìm sticker, ${where}`, () => searchStickers(s, 'chào')))?.[0];
  if (sticker !== undefined) await step('sticker', () => sendSticker(s, { ...to, clientId: nextClientId() }, sticker));

  const clientId = nextClientId();
  await step('tin sẽ thu hồi', () => sendText(s, { ...to, clientId }, 'Riviu chạy thử: tin này sẽ bị thu hồi'));
  const echo = await box.until(() => mine().find((x) => x.m.fromMe && x.m.cliMsgId === String(clientId)), 20_000);
  out.tin_vong_mang_client_id = echo !== undefined;
  const own = echo && messageRef(s.uid, echo.raw);
  if (own !== undefined) {
    await step('thu hồi', () => recallMessage(s, to, own));
    out.bao_lai_thu_hoi = (await box.until(() => mine().find((x) => x.m.recalls === own.msgId), 10_000)) !== undefined;
  }
  out.nguoi_chay_thay_du = yes(await ask(`Trên tài khoản kia (${where}): có thấy tin trích dẫn, trái tim ở tin của họ, sticker${to.group === true ? ', lời nhắc tên' : ''}, và một tin đã thu hồi không? Gõ "co" nếu đủ.`));

  const [r0, c0, t0] = [box.reactions.length, box.receipts.length, box.typing.length];
  await ask(`Trên tài khoản kia (${where}): thả tim vào một tin của tài khoản đang thử, rồi gõ vài chữ mà KHÔNG gửi. Xong thì bấm Enter.`, (x) => {
    const target = mine().find((y) => y.m.fromMe)?.m.msgId ?? '0';
    x.push(612, { reacts: [], reactGroups: [], [to.group === true ? 'reactGroups' : 'reacts']: [{ uidFrom: peer, idTo: to.group === true ? to.toId : '0', ts: '1', content: `{"rMsg":[{"gMsgID":${target},"cMsgID":1,"msgType":1}],"rIcon":"/-heart","rType":5}` }] });
    if (to.group === true) x.push(522, { delivereds: [], groupSeens: [{ msgId: target, groupId: to.toId, seenUids: [peer] }] });
    else x.push(502, { delivereds: [], seens: [{ idTo: peer, msgId: target, realMsgId: '0' }] });
    x.push(602, { actions: [{ act_type: 'typing', act: to.group === true ? 'gtyping' : 'typing', data: `${to.group === true ? `"gid":"${to.toId}",` : ''}"uid":"${peer}","ts":"1","isPC":0` }] });
  });
  const here = (x: { threadId: string; group: boolean }): boolean => x.threadId === to.toId && x.group === (to.group === true);
  await box.until(() => (box.reactions.length > r0 && box.receipts.length > c0 && box.typing.length > t0 ? true : undefined), sim === undefined ? 10_000 : 500);
  const sentIds = new Set(mine().filter((x) => x.m.fromMe).map((x) => x.m.msgId));
  out.cam_xuc_toi = { so: box.reactions.length - r0, dung_hoi_thoai: box.reactions.slice(r0).some(here), trung_ma_tin: box.reactions.slice(r0).some((r) => r.targets.some((t) => sentIds.has(t.msgId))) };
  // Kể từ đầu: người kia có thể đã đọc trước khi tới bước này.
  const seen = box.receipts.filter((r) => r.kind === 'seen');
  out.da_xem_toi = { so: seen.length, dung_hoi_thoai: seen.some(here), trung_ma_tin: seen.some((r) => sentIds.has(r.msgId)) };
  out.dang_go_toi = { so: box.typing.length - t0, dung_hoi_thoai: box.typing.slice(t0).some(here) };
  return out;
}

async function tryGroup(s: ZaloSession, box: Inbox, peer: string): Promise<unknown> {
  const from = box.group.length;
  const answer = await ask('Tạo sẵn một nhóm Zalo chỉ gồm các tài khoản thử của bạn. Từ tài khoản KIA nhắn một câu vào nhóm đó rồi gõ "co" (gõ "khong" để bỏ qua phần nhóm).', (x) => x.receiveGroup({ msgId: '21', cliMsgId: '5', uidFrom: peer, content: 'alo nhóm' }));
  if (!yes(answer)) return 'bỏ qua';
  // Chỉ nhận tin của tài khoản thử kia: tài khoản này có thể đang ở nhóm của người khác.
  const hello = await box.until(() => box.group.slice(from).find((x) => x.m.senderId === peer));
  if (hello === undefined) return 'không thấy tin nhóm nào từ tài khoản kia';
  const id = hello.m.groupId;
  const info = (await attempt('đọc thông tin nhóm', () => readGroups(s, [id])))?.[0];
  if (info === undefined) return 'không đọc được thông tin nhóm';
  if (!yes(await ask(`Nhóm vừa nhắn là "${info.name}", ${info.totalMembers} người. Đúng là nhóm thử, không có ai khác? Gõ "co" thì kịch bản mới nhắn vào nhóm.`))) return 'bỏ qua';

  const out = await converse(s, box, { toId: id, group: true }, hello.raw, peer);
  if (sim !== undefined) sim.groupHistory = box.group.map((x) => x.raw).reverse();
  const report = (list: readonly Json[] | undefined): unknown => {
    const read = (list ?? []).map(readGroupMessage).filter((m) => m !== undefined);
    return list === undefined ? null : { so: list.length, doc_duoc: read.length, moi_truoc: (read[0]?.sentAt ?? 0) >= (read.at(-1)?.sentAt ?? 0), co_tin_vua_nhan: read.some((m) => m.msgId === hello.m.msgId) };
  };
  return {
    ...out, so_thanh_vien: { tong: info.totalMembers, doc_duoc: info.memberIds.length },
    tin_cu_qua_duong_nghe: report(await attempt('tin nhóm cũ qua đường nghe', () => box.listener.oldGroupMessages(null))),
    lich_su_nhom: report((await attempt('lịch sử nhóm', () => readGroupHistory(s, id, 20)))?.messages),
    lich_su_may_chu: report((await attempt('lịch sử nhóm trên máy chủ', () => readGroupCloudHistory(s, id)))?.messages),
  };
}

/** Lấy tin cũ từ điện thoại: chỉ đếm và ghi hình dạng, không giữ nội dung. */
async function tryPhone(s: ZaloSession, box: Inbox, http: ZaloHttp): Promise<unknown> {
  const notes: string[] = [];
  const module = await attempt('tải mô-đun mở tin của Zalo Web', () => loadSyncCrypto(http, (x) => { notes.push(x); }));
  if (module === undefined) return { mo_dun: notes };
  if (!detectRuntime().capabilities.zstd) {
    say('  ⏭ bỏ qua lấy tin cũ từ điện thoại (runtime thiếu zstd; cần Node 22.15+, Bun hoặc Deno)');
    return { mo_dun: notes, bo_qua: 'no_zstd' };
  }
  if (!yes(await ask('Lấy thử tin cũ từ điện thoại: mở sẵn Zalo trên ĐIỆN THOẠI của tài khoản đang thử, gõ "co" rồi bấm đồng ý khi điện thoại hỏi. Kịch bản chỉ đếm tin, không lưu nội dung.', (x) => {
    x.phone.threads = [{ id: '800000000000000009', messages: [{ id: '3', cid: '3', from: '800000000000000009', at: Date.now() - 40 * 86_400_000, text: 'tin cũ' }, { id: '4', cid: '4', from: x.uid, at: Date.now() - 86_400_000, text: 'dạ' }] }];
  }))) return 'bỏ qua';
  const status: PhoneStatus[] = [];
  const kinds: Record<string, unknown> = {};
  const seen = { cua_minh: 0, cua_nguoi_khac: 0, khong_doc_duoc: 0, trung: 0, trung_voi_duong_nghe: 0 };
  const ids = new Set<string>();
  const live = new Set([...box.all, ...box.group].map((x) => x.m.msgId));
  const started = Date.now();
  let oldest = Date.now();
  const r = await attempt('lấy tin cũ từ điện thoại', () => syncFromPhone(s, box.listener, module, {
    from: 0, deviceName: 'Riviu chạy thử', confirmMs: sim === undefined ? 180_000 : 1_000, onStatus: (x) => { status.push(x); },
    onMessages: (c, list) => {
      for (const raw of list) {
        const m = c.group ? readGroupMessage(raw) : readDirectMessage(raw);
        if (m === undefined) { seen.khong_doc_duoc++; continue; }
        if (ids.has(m.msgId)) seen.trung++;
        if (live.has(m.msgId)) seen.trung_voi_duong_nghe++;
        ids.add(m.msgId);
        seen[m.fromMe ? 'cua_minh' : 'cua_nguoi_khac']++;
        oldest = Math.min(oldest, m.sentAt);
        kinds[`${c.group ? 'nhóm: ' : ''}${m.type}`] ??= shapeOf(raw);
      }
    },
  }));
  return {
    trang_thai: status, mo_dun: notes, giay: Math.round((Date.now() - started) / 1000), ...seen,
    // Câu hỏi chính: điện thoại có chịu gửi tin cũ hơn 14 ngày (mức mặc định của Zalo Web) không.
    cu_nhat_ngay: ids.size === 0 ? null : Math.round((Date.now() - oldest) / 86_400_000), loai_tin: kinds,
    ...(r && { hoi_thoai: r.conversations, tin: r.messages, chua_gui_duoc: r.unsent, khong_doi_duoc_ma: r.unresolved, phan_hong: r.failed.map((f) => f.code) }),
  };
}

async function main(http: ZaloHttp): Promise<void> {
  say('Chạy thử Zalo cá nhân. Hãy dùng một tài khoản Zalo PHỤ, không có tin riêng tư: Zalo có thể khoá tài khoản dùng cách nối này.');
  if (!yes(await ask('Tài khoản sắp quét là tài khoản phụ và bạn chấp nhận rủi ro trên? Gõ "co" để tiếp tục.'))) return;

  mkdirSync(OUT, { recursive: true });
  if (sim !== undefined) sim.scan = ['wait', 'second'];
  let scans = 0;
  const who = await loginWithQr(http, {
    onQr: (q) => {
      scans++;
      const qrFile = path.join(OUT, `qr-${scans}.png`);
      qrFiles.push(qrFile);
      writeFileSync(qrFile, Buffer.from(q.png, 'base64'));
      say(`\nMở Zalo trên điện thoại, quét mã trong ảnh vừa bật lên${q.second ? ' (Zalo đòi quét lần hai)' : ''}: ${qrFile}`);
      if (sim === undefined) spawn('cmd', ['/c', 'start', '', qrFile], { detached: true, stdio: 'ignore' }).unref();
    },
    onScanned: () => { cleanQrs(); say('Đã quét. Bấm đồng ý trên điện thoại.'); },
  });
  result.so_lan_quet = scans;
  say(`Đã đăng nhập: ${who.name}`);

  const device = newDeviceId(profile.userAgent);
  const s: ZaloSession = { ...await openSession(http, device), inspect };
  result.hinh_dang_tra_loi = shapes;
  result.phien = {
    ban_zalo_web: s.api, ping_ms: s.pingMs, tep: { ...s.files, blockedExtensions: s.files.blockedExtensions.length },
    may_chu_dich_vu: Object.fromEntries(Object.entries(s.services).map(([k, u]) => [k, new URL(u).hostname])),
    may_chu_nghe: s.socketUrls.map((u) => new URL(u).hostname),
    cookie: http.jar.names().map((c) => ({ ten: c.name, mien: c.domain, con_lai_gio: c.expiresAt === null ? null : Math.round((c.expiresAt - Date.now()) / 3_600_000) })),
  };

  const box = new Inbox(s);
  result.c11_websocket_cua_node = (await box.until(() => (box.ready ? true : undefined), 20_000)) === true;
  if (result.c11_websocket_cua_node !== true) { say('Không nối được đường nghe.'); return; }
  say('Đường nghe đã nối.');

  result.doc = await readAll([
    ['bạn bè', () => listFriends(s)], ['tên gợi nhớ', () => listAliases(s)], ['nhóm', () => listGroupIds(s)], ['nhãn', () => readLabels(s)], ['tin nhanh', () => listQuickMessages(s)], ['trả lời tự động', () => listAutoReplies(s)],
    ['cài đặt', () => readSettings(s)], ['đã ghim', () => listPinned(s)], ['đang tắt báo', () => listMuted(s)], ['đã lưu trữ', () => listArchived(s)],
  ]);

  await ask('Dùng một tài khoản Zalo KHÁC nhắn cho tài khoản này một câu bất kỳ, rồi bấm Enter.', (x) => x.receive({ msgId: '11', cliMsgId: '4', uidFrom: '800000000000000009', content: 'alo' }));
  const hello = await box.until(() => box.all.find((x) => !x.m.fromMe));
  if (hello === undefined) { say('Không thấy tin nào tới.'); result.nhan_tin = false; return; }
  const peer = hello.m.peerId;
  const name = (await attempt('đọc tên người nhắn', () => readProfiles(s, [peer])))?.[0]?.name ?? '(không đọc được tên)';
  if (!yes(await ask(`Người vừa nhắn là "${name}". Đúng là tài khoản thử của bạn? Gõ "co" thì kịch bản mới nhắn lại cho người này.`))) return;

  // Câu 2, 3: mã của tin vọng và thứ tự.
  const clientId = Date.now();
  const sent = await attempt('gửi chữ', () => sendText(s, { toId: peer, clientId }, 'Riviu chạy thử: tin chữ'));
  const answeredAt = Date.now();
  const echo = await box.until(() => box.all.find((x) => x.m.fromMe), 20_000);
  result.c2_tin_vong_mang_client_id = echo === undefined ? 'không có tin vọng' : echo.m.cliMsgId === String(clientId);
  result.c3 = echo === undefined ? null : { vong_toi_truoc_tra_loi: echo.at < answeredAt, trung_msg_id: echo.m.msgId === sent?.msgId };

  const photo = await attempt('tải ảnh lên', () => uploadPhoto(s, { toId: peer, clientId: Date.now(), name: 'thu.png', bytes: PIXEL }));
  if (photo !== undefined) await attempt('gửi ảnh kèm chú thích', () => sendPhoto(s, { toId: peer, clientId: Date.now() }, photo, { width: 1, height: 1 }, 'Riviu chạy thử: ảnh'));
  const file = await attempt('tải tệp lên', () => uploadFile(s, box.listener, { toId: peer, clientId: Date.now(), name: 'thu.txt', bytes: Buffer.from('Riviu chạy thử') }));
  if (file !== undefined) await attempt('gửi tệp', () => sendFile(s, { toId: peer, clientId: Date.now() }, file));

  result.doc_ve_nguoi_kia = await readAll([['quan hệ', () => readFriendship(s, peer)], ['bảng tin 1-1', () => listDirectBoard(s, peer)]]);
  result.viec_tren_tin_1_1 = await converse(s, box, { toId: peer }, hello.raw, peer);

  await ask('Từ tài khoản kia, gửi lần lượt: một ảnh, một sticker, một tệp, một vị trí, một tin thoại. Sau đó thu hồi câu đầu tiên. Xong thì bấm Enter.', (x) =>
    x.receive({ msgId: '12', uidFrom: peer, msgType: 'chat.photo', content: { href: 'https://photo.zdn.vn/x.jpg', params: '{"width":10}' } }, { msgId: '13', uidFrom: peer, msgType: 'chat.undo', content: { deleteMsg: 1, globalMsgId: 11 } }));
  await ask('Bây giờ trên ĐIỆN THOẠI của tài khoản đang thử, tự tay trả lời người kia một câu, rồi bấm Enter.', (x) => x.receive({ msgId: '14', cliMsgId: '99', uidFrom: '0', idTo: peer, content: 'từ điện thoại' }));
  await new Promise((r) => setTimeout(r, sim === undefined ? 5_000 : 50));

  // Câu 1: lệnh lấy tin cũ.
  const pages: DirectMessage[][] = [];
  if (sim !== undefined) sim.history = box.all.map((x) => x.raw).reverse();
  for (let last: string | null = null; pages.length < 5; ) {
    const page: Json[] | undefined = await attempt(`lấy tin cũ, trang ${pages.length + 1}`, () => box.listener.oldMessages(last));
    const list = (page ?? []).map(readDirectMessage).filter((m) => m !== undefined);
    if (list.length === 0) break;
    pages.push(list);
    // Zalo thật trả 510 theo thứ tự cũ trước; lấy mốc tin cũ nhất trong trang để đi lùi.
    const oldest = (list[0]?.sentAt ?? 0) <= (list.at(-1)?.sentAt ?? 0) ? list[0] : list.at(-1);
    const next = oldest?.msgId ?? null;
    if (next === last) break;
    last = next;
  }
  const seen = pages.flat();
  const first = pages[0] ?? [];
  result.c1_tin_cu = {
    co_trang: pages.map((p) => p.length), moi_truoc: (first[0]?.sentAt ?? 0) >= (first.at(-1)?.sentAt ?? 0), trung_giua_cac_trang: seen.length - new Set(seen.map((m) => m.msgId)).size,
    sau_nhat_gio: seen.length === 0 ? null : Math.round((Date.now() - Math.min(...seen.map((m) => m.sentAt))) / 3_600_000),
    co_tin_cua_minh: seen.some((m) => m.fromMe), co_thu_hoi: seen.some((m) => m.recalls !== undefined), so_nguoi: new Set(seen.map((m) => m.peerId)).size,
    co_tin_vua_nhan: seen.some((m) => m.msgId === hello.m.msgId),
  };

  result.nhom = await tryGroup(s, box, peer);
  result.tin_cu_tu_dien_thoai = await tryPhone(s, box, http);

  // Câu 5: đăng nhập lại bằng cùng cookie thì phiên cũ còn dùng được không.
  const again = await attempt('mở lại phiên bằng cookie cũ', () => openSession(http, device));
  const oldKey = await attempt('gửi bằng khoá cũ sau khi mở lại', () => sendText(s, { toId: peer, clientId: Date.now() }, 'Riviu chạy thử: khoá cũ'));
  result.c5 = { khoa_doi: again === undefined ? null : again.secretKey !== s.secretKey, khoa_cu_con_dung: oldKey !== undefined, duong_nghe_con: box.closed.length === 0 };

  // Câu 4, 7: bị Zalo Web nơi khác chiếm.
  await ask('Mở chat.zalo.me trong trình duyệt bằng chính tài khoản đang thử, đợi nó vào hẳn, rồi bấm Enter.', () => new Inbox(s));
  await box.until(() => box.closed[0], sim === undefined ? 30_000 : 500);
  const afterKick = await attempt('gửi sau khi bị chiếm đường nghe', () => sendText(s, { toId: peer, clientId: Date.now() }, 'Riviu chạy thử: sau khi bị chiếm'));
  result.c4 = { dong: box.closed, http_con_gui_duoc: afterKick !== undefined };
  result.c7_khung = Object.fromEntries([...box.frames].sort());
  result.khung_hong = box.bad;
  const types = new Map<string, unknown>();
  for (const { m, raw } of [...box.all, ...box.group]) types.set(`${'groupId' in m ? 'nhóm: ' : ''}${m.type}${m.fromMe ? ' (của mình)' : ''}${m.recalls === undefined ? '' : ' (thu hồi)'}`, shapeOf(raw));
  result.hinh_dang_tin = Object.fromEntries(types);
  result.chua_tra_loi_duoc = ['6: cookie sống bao lâu (cần giữ phiên nhiều ngày)', '8: khi nào phải quét lần hai (chỉ biết lần này)', '10: mã lỗi bị chặn, người lạ, quá tốc độ (không cố tình gây ra trên tài khoản thật)'];
  box.listener.stop();
}

const transport = sim !== undefined
  ? sim.transport
  : useNodeTransport
    ? nodeTransport
    : await createBrowserTransport({ profile, ...(proxyFlag === undefined ? {} : { proxy: proxyFlag }) });
const http = new ZaloHttp(new CookieJar(), profile, transport);
let failed = false;
const finish = async (): Promise<void> => {
  cleanQrs();
  if (http.jar.names().some((c) => c.name === 'zpsid')) result.dang_xuat = (await attempt('đăng xuất', async () => { await logout(http); return true; })) === true;
  await http.close();
  mkdirSync(OUT, { recursive: true });
  const out = path.join(OUT, sim === undefined ? 'ket-qua.json' : 'ket-qua-gia-lap.json');
  writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
  say(`\nKết quả (chỉ hình dạng dữ liệu): ${out}`);
  if (result.dang_xuat === false) say('CHƯA đăng xuất được: vào Zalo trên điện thoại → Cài đặt → Tài khoản và bảo mật → Thiết bị đăng nhập, đăng xuất thiết bị vừa thêm.');
};
rl.on('SIGINT', () => { void finish().finally(() => process.exit(130)); });
try {
  await main(http);
} catch (e) {
  failed = true;
  result.dung_vi = e instanceof ZaloWebError ? e.message : e instanceof Error ? e.name : 'lỗi khác';
  say(`\nDừng: ${String(result.dung_vi)}`);
}
await finish();
// Với máy giả, mọi bước phải chạy được: có lỗi nào là kịch bản hỏng.
if (sim !== undefined && Object.keys(result).some((k) => k.startsWith('loi: '))) failed = true;
rl.close();
process.exit(failed ? 1 : 0);
