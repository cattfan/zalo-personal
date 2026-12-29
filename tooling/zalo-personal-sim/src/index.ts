// Máy chủ Zalo Web giả chạy trong bộ nhớ: đưa vào ZaloHttp qua ZaloTransport, không mở cổng mạng.
// Dùng để kiểm thử toàn bộ giao thức và kịch bản chạy thử cục bộ.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import type { Json, ZaloTransport } from '@nextstudio/zalo-personal';
import { SimPhone } from './phone.ts';
import { bigNumber, ROUTES, toJson, type Backend, type Verb } from './services.ts';
import { fakeSyncModule } from './wasm.ts';

export { noised, pack, SimPhone, simHasZstd, zstdStored, type PhoneMessage, type PhoneThread } from './phone.ts';
export { BIG } from './services.ts';
export { fakeSyncModule } from './wasm.ts';

const ZERO_IV = Buffer.alloc(16);
const enc = (key: Buffer, text: string): string => {
  const c = createCipheriv(key.length === 16 ? 'aes-128-cbc' : 'aes-256-cbc', key, ZERO_IV);
  return Buffer.concat([c.update(text, 'utf8'), c.final()]).toString('base64');
};
const dec = (key: Buffer, data: string): string => {
  const d = createDecipheriv(key.length === 16 ? 'aes-128-cbc' : 'aes-256-cbc', key, ZERO_IV);
  return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
};
const md5 = (s: string): string => createHash('md5').update(s).digest('hex');

/** service, verb: chỉ có ở lời gọi dịch vụ của phiên. */
export interface SimCall { host: string; path: string; params: Json; cookie: string; service?: string; verb?: Verb }
type FrameKind = 1 | 2 | 3;

const SERVICES = [...new Set(Object.values(ROUTES).map((r) => r.service))].filter((n) => n !== 'wpa');
const HOST_NAMES: Record<string, string> = { chat: 'tt-chat2', file: 'tt-files' };
const hostOf = (service: string): string => (service === 'wpa' ? 'wpa.chat.zalo.me' : `${HOST_NAMES[service] ?? `tt-${service.replaceAll('_', '-')}`}-wpa.chat.zalo.me`);
/** Lệnh xin dữ liệu cũ → tên danh sách trong trả lời. */
const OLD: Record<number, string> = { 510: 'msgs', 511: 'groupMsgs', 610: 'reacts', 611: 'reactGroups' };

export class ZaloWebSim implements Backend {
  readonly uid = '900000000000000001';
  readonly calls: SimCall[] = [];
  readonly uploads: { params: Json; bytes: Buffer; field: string; type: string }[] = [];
  /** Kịch bản của mã QR: mỗi lần hỏi lấy một mục; hết thì coi như đã xong. */
  scan: ('wait' | 'second' | 'failed')[] = [];
  confirm: ('wait' | 'declined' | 'expired')[] = [];
  history: Json[] = [];
  groupHistory: Json[] = [];
  oldReactions: Json[] = [];
  /** Điện thoại của tài khoản, cho lệnh đồng bộ tin nhắn. */
  readonly phone = new SimPhone();
  /** Mô-đun mã hoá mà trang Zalo Web giả đưa ra; undefined: trang không còn mô-đun nào. */
  syncModule: Buffer | undefined = fakeSyncModule();
  /** Lỗi cho lần gọi kế tiếp tới đường dẫn: mã lỗi Zalo, hoặc 'network' là gửi đi rồi mất trả lời. */
  readonly faults = new Map<string, number | 'network'>();
  /** Trả lời thay cho lần gọi kế tiếp tới đường dẫn, để thử dữ liệu thiếu hoặc lạ. */
  readonly replies = new Map<string, unknown>();
  /** file_done tới trước khi lời gọi tải lên trả về. */
  fileDoneEarly = false;
  loggedIn = false;
  #secret = randomBytes(16);
  #cipherKey = randomBytes(16);
  #session = '';
  #nextMsg = 7_000_000_000_001n;
  #socket: SimSocket | undefined;

  readonly transport: ZaloTransport = {
    fetch: (url, init) => this.#fetch(new URL(url), init),
    openSocket: (url, headers) => this.#open(new URL(url), headers) as unknown as WebSocket,
  };

  get connected(): boolean { return this.#socket?.readyState === 1; }

  // ---- HTTP ----
  async #fetch(url: URL, init: RequestInit): Promise<Response> {
    if (init.signal?.aborted === true) throw new DOMException('aborted', 'AbortError');
    const headers = new Headers(init.headers);
    const cookie = headers.get('cookie') ?? '';
    const form = init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : {};
    const path = url.pathname;
    const reply = (body: unknown, extra: [string, string][] = []): Response => new Response(typeof body === 'string' ? body : toJson(body), { headers: [['content-type', 'text/plain'], ...extra] });
    const idReply = (code: number, data: unknown): Response => reply({ error_code: code, error_message: '', data });
    const call = (params: Json): void => { this.calls.push({ host: url.hostname, path, params, cookie }); };

    if (url.hostname === 'id.zalo.me') {
      call(form);
      if (path === '/account' ) return reply('<script src="https://stc-zlogin.zdn.vn/main-2.44.10.js"></script>', [['set-cookie', 'zlogin_session=abc; Path=/; Secure; HttpOnly']]);
      if (path === '/account/logininfo') return idReply(0, {});
      if (path === '/account/authen/qr/generate') return idReply(0, { code: 'qr-1', token: 't', image: `data:image/png;base64,${Buffer.from('png-1').toString('base64')}` });
      if (path === '/account/authen/qr/waiting-scan') {
        const step = this.scan.shift();
        if (step === 'wait') return idReply(8, null);
        if (step === 'failed') return idReply(0, { status: 5 });
        if (step === 'second') return idReply(0, { status: 4, code: 'qr-2', token: 't2', image: `data:image/png;base64,${Buffer.from('png-2').toString('base64')}` });
        return idReply(0, { display_name: 'Tiệm Thử', avatar: 'https://s120-ava-talk.zadn.vn/a.jpg' });
      }
      if (path === '/account/authen/qr/waiting-confirm') {
        const step = this.confirm.shift();
        if (step === 'wait') return new Response('', { status: 504 });
        if (step === 'declined') return idReply(-13, null);
        if (step === 'expired') return idReply(-14, null);
        return idReply(0, {});
      }
      if (path === '/account/checksession') {
        this.#session = randomBytes(8).toString('hex');
        this.loggedIn = true;
        return new Response('', { status: 302, headers: [['location', 'https://jr.zaloapp.com/setsid?continue=https%3A%2F%2Fchat.zalo.me%2Findex.html'], ['set-cookie', `zpsid=${this.#session}; Domain=.zalo.me; Path=/; Secure; HttpOnly; Expires=Wed, 18 Mar 2099 10:00:00 GMT`]] });
      }
      if (path === '/jr/logout-token') return idReply(0, { token: 'bye' });
      if (path === '/account/logout') {
        this.loggedIn = false;
        return reply('<script>var x={listSetSidUrls: ["https://chat.zalo.me/setsid?a=1", "https://jr.zaloapp.com/setsid?a=1", "https://id.zing.vn/setsid?a=1"]}</script>');
      }
    }
    if (url.hostname === 'jr.zaloapp.com') {
      if (url.searchParams.has('continue')) {
        return new Response('', { status: 302, headers: [['location', 'https://chat.zalo.me/index.html'], ['set-cookie', `zpsid=${this.#session}; Domain=.zaloapp.com; Path=/; Secure; HttpOnly; Expires=Wed, 18 Mar 2099 10:00:00 GMT`]] });
      }
      return new Response('', { headers: [['set-cookie', 'zpsid=x; Domain=.zaloapp.com; Path=/; Max-Age=0']] });
    }
    const signedIn = this.loggedIn && cookie.includes(`zpsid=${this.#session}`);
    if (url.hostname === 'chat.zalo.me') {
      if (path === '/sync-v2-worker.0abc12.js') return reply('self.x="libs/libzproto_wasm_bg.0def34.wasm"');
      if (path === '/libs/libzproto_wasm_bg.0def34.wasm' && this.syncModule !== undefined) return new Response(new Uint8Array(this.syncModule));
      if (path === '/setsid') return new Response('', { headers: [['set-cookie', 'zpsid=x; Domain=.zalo.me; Path=/; Max-Age=0']] });
      return reply('<script>window.__ZaBUNDLENAME__="WEB"</script><script defer src="https://zalo-chat-static.zadn.vn/v1/default-embed-render.0abc.js"></script>' + (this.syncModule === undefined ? '' : '<script>w="sync-v2-worker.0abc12.js"</script>'), [['set-cookie', 'zpw_sek=s1; Path=/; Secure']]);
    }
    if (url.hostname === 'zalo-chat-static.zadn.vn') return reply('x={apiVersion:701,apiType:"embed"===__ZaBUNDLENAME__?31:30}');
    if (url.hostname === 'sync.zdn.vn' || url.hostname === 'transfersync.zaloapp.com') {
      const file = this.phone.download(path);
      return file === undefined ? new Response('', { status: 404 }) : new Response(new Uint8Array(file));
    }
    if (url.hostname === 'jr.chat.zalo.me') return idReply(0, { logged: signedIn, session_chat_valid: signedIn, info: { name: 'Tiệm Thử', avatar: '' } });
    if (url.hostname === 'wpa.chat.zalo.me' && path.startsWith('/api/login/')) {
      const q = Object.fromEntries(url.searchParams);
      call(q);
      const { signkey, zpw_ver: _v, zpw_type: _t, nretry: _n, ...signed } = q;
      const info = path.endsWith('getServerInfo');
      if (signkey !== md5(`zsecure${info ? 'getserverinfo' : 'getlogininfo'}${Object.keys(signed).sort().map((k) => signed[k]).join('')}`)) return idReply(-1, null);
      if (info) return idReply(0, { setttings: { features: { socket: { ping_interval: 20_000 }, sharefile: { chunk_size_file: 65_536, max_size_share_file_v3: 1, restricted_ext_file: ['exe'] } } }, extra_ver: { phonebook: 12 } });
      if (!signedIn) return idReply(102, null);
      const key = Buffer.from(loginKey(q.zcid ?? '', q.zcid_ext ?? ''), 'utf8');
      JSON.parse(dec(key, q.params ?? '')) as unknown;
      return idReply(0, enc(key, toJson({ error_code: 0, error_message: '', data: {
        uid: this.uid, zpw_enk: this.#secret.toString('base64'), zpw_ws: ['wss://ws1-msg.chat.zalo.me/', 'wss://ws2-msg.chat.zalo.me/'],
        send2me_id: '900000000000000002', zpw_service_map_v3: Object.fromEntries(SERVICES.map((n) => [n, [`https://${hostOf(n)}`]])),
      } })));
    }
    // Dịch vụ của phiên: tham số và trả lời đều mã hoá bằng khoá phiên.
    if (!signedIn) return idReply(102, null);
    const [inForm, inQuery] = [form.params, url.searchParams.get('params') ?? undefined];
    const verb: Verb = init.body instanceof FormData ? 'upload' : init.method === 'POST' ? (inQuery === undefined ? 'form' : 'query-post') : inQuery === undefined ? 'bare' : 'query';
    const sealed = inForm ?? inQuery;
    const params = sealed === undefined ? {} : JSON.parse(dec(this.#secret, sealed)) as Json;
    const route = ROUTES[path];
    this.calls.push({ host: url.hostname, path, params, cookie, verb, ...(route && { service: route.service }) });
    if (route === undefined || url.hostname !== hostOf(route.service) || verb !== route.verb) return idReply(-405, null);
    const fault = this.faults.get(path);
    this.faults.delete(path);
    if (typeof fault === 'number') return idReply(fault, null);
    if (init.body instanceof FormData) {
      for (const [field, part] of init.body) if (typeof part !== 'string') this.uploads.push({ params, bytes: Buffer.from(await part.arrayBuffer()), field, type: part.type });
    }
    const data = this.replies.has(path) ? this.replies.get(path) : route.reply(params, this);
    this.replies.delete(path);
    if (fault === 'network') throw new TypeError('fetch failed');
    return path === '/keepalive' ? idReply(0, data) : idReply(0, enc(this.#secret, toJson({ error_code: 0, error_message: '', data })));
  }

  sent(p: Json, content: unknown, msgType = 'webchat'): Json {
    const msgId = String(this.#nextMsg++);
    const quote = p.qmsgId === undefined ? {} : { quote: { ownerId: p.qmsgOwner, cliMsgId: p.qmsgCliId, globalMsgId: bigNumber(p.qmsgId as string), cliMsgType: p.qmsgType, ts: p.qmsgTs, msg: p.qmsg, attach: '', fromD: 'Khách A', ttl: 0 } };
    const echo = { msgId, cliMsgId: String(p.clientId), uidFrom: '0', msgType, content, ...quote };
    if (p.grid === undefined) this.receive({ ...echo, idTo: String(p.toid) });
    else this.receiveGroup({ ...echo, idTo: p.grid, ...(typeof p.mentionInfo === 'string' && { mentions: JSON.parse(p.mentionInfo) as unknown }) });
    return { msgId };
  }

  uploaded(p: Json, kind: 'photo' | 'file'): Json {
    const done = p.chunkId === p.totalChunk;
    if (kind === 'photo') return { finished: done, photoId: done ? '555' : '-1', normalUrl: 'https://photo.zdn.vn/n.jpg', hdUrl: 'https://photo.zdn.vn/h.jpg', thumbUrl: 'https://photo.zdn.vn/t.jpg' };
    const say = (): void => this.push(601, { controls: [{ content: { act_type: 'file_done', fileId: 777, data: { url: 'https://file.zdn.vn/f.pdf' } } }] });
    if (done && this.fileDoneEarly) say();
    else if (done) setTimeout(say, 5);
    return { finished: done, fileId: done ? 777 : -1 };
  }

  // ---- Đường nghe ----
  #open(url: URL, headers: Record<string, string>): SimSocket {
    const ws = new SimSocket((frame) => this.#frame(frame));
    this.calls.push({ host: url.hostname, path: url.pathname, params: Object.fromEntries(url.searchParams), cookie: headers.cookie ?? '' });
    const before = this.#socket;
    this.#socket = ws;
    queueMicrotask(() => {
      if (before?.readyState === 1) before.deliver(frameOf(3000, 0, {}));
      ws.open();
      ws.deliver(frameOf(1, 1, { key: this.#cipherKey.toString('base64') }));
    });
    return ws;
  }

  #frame(raw: Buffer): void {
    const cmd = raw.readUInt16LE(1);
    const data = JSON.parse(raw.toString('utf8', 4)) as Json;
    this.calls.push({ host: 'socket', path: String(cmd), params: data, cookie: '' });
    if (cmd >= 590 && cmd <= 592) {
      const reply = (body: Json): void => { this.pushRaw(cmd, 0, { error_code: 0, error_message: '', data: { ...body, reqId: data.reqId } }); };
      this.phone.handle(cmd, data.data as Json, (content) => { this.push(601, { controls: [{ content }] }); }, reply);
      return;
    }
    const name = OLD[cmd];
    if (name === undefined) return;
    const all = cmd === 510 ? this.history : cmd === 511 ? this.groupHistory : this.oldReactions;
    const from = all.findIndex((m) => m.msgId === data.lastId);
    this.push(cmd, { [name]: all.slice(from + 1, from + 1 + 20) }, 1);
  }

  /** Khách nhắn tới, hoặc tin vọng của chính tài khoản. */
  receive(...messages: Json[]): void {
    this.push(501, { msgs: messages.map((m) => ({ ts: String(Date.now()), idTo: '0', msgType: 'webchat', dName: 'Khách A', ...m })) });
  }

  /** Tin trong nhóm; idTo là nhóm. */
  receiveGroup(...messages: Json[]): void {
    this.push(521, { groupMsgs: messages.map((m) => ({ ts: String(Date.now()), idTo: '700000000000000005', msgType: 'webchat', dName: 'Khách A', ...m })) });
  }

  push(cmd: number, data: unknown, sub = 0, kind: FrameKind = 2): void {
    this.#socket?.deliver(frameOf(cmd, sub, { encrypt: kind, data: this.encode(toJson({ data }), kind) }));
  }

  /** Gửi nguyên một khung, để thử khung hỏng. */
  pushRaw(cmd: number, sub: number, body: unknown): void { this.#socket?.deliver(frameOf(cmd, sub, body)); }
  drop(code: number): void { this.#socket?.finish(code); }

  encode(text: string, kind: FrameKind): string {
    if (kind === 1) return deflateSync(text).toString('base64');
    const [iv, aad] = [randomBytes(16), randomBytes(16)];
    const c = createCipheriv('aes-128-gcm', this.#cipherKey, iv, { authTagLength: 16 });
    c.setAAD(aad);
    const body = Buffer.concat([c.update(kind === 2 ? deflateSync(text) : Buffer.from(text)), c.final()]);
    return encodeURIComponent(Buffer.concat([iv, aad, body, c.getAuthTag()]).toString('base64'));
  }
}

/** Khoá mà máy chủ suy lại từ zcid và zcid_ext. */
function loginKey(zcid: string, ext: string): string {
  const pick = (s: string, odd: number): string[] => [...s].filter((_, i) => i % 2 === odd);
  return pick(md5(ext).toUpperCase(), 0).slice(0, 8).join('') + pick(zcid, 0).slice(0, 12).join('') + pick(zcid, 1).reverse().slice(0, 12).join('');
}

function frameOf(cmd: number, sub: number, body: unknown): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt8(1, 0);
  head.writeUInt16LE(cmd, 1);
  head.writeUInt8(sub, 3);
  return Buffer.concat([head, Buffer.from(toJson(body), 'utf8')]);
}

/** CloseEvent chỉ là biến toàn cục từ Node 23: runtime cũ hơn dùng bản tối giản có code, reason, wasClean. */
const SimCloseEvent: typeof CloseEvent = (globalThis as { CloseEvent?: typeof CloseEvent }).CloseEvent ?? class extends Event {
  readonly code: number;
  readonly reason: string;
  readonly wasClean: boolean;
  constructor(type: string, init: CloseEventInit = {}) {
    super(type, init);
    this.code = init.code ?? 0;
    this.reason = init.reason ?? '';
    this.wasClean = init.wasClean ?? false;
  }
} as unknown as typeof CloseEvent;

/** Đủ phần của WebSocket mà ZaloListener dùng. */
class SimSocket extends EventTarget {
  binaryType = 'arraybuffer';
  readyState = 0;
  readonly #onFrame: (b: Buffer) => void;
  constructor(onFrame: (b: Buffer) => void) { super(); this.#onFrame = onFrame; }
  open(): void { this.readyState = 1; this.dispatchEvent(new Event('open')); }
  send(data: Buffer): void { const copy = Buffer.from(data); queueMicrotask(() => this.#onFrame(copy)); }
  deliver(b: Buffer): void {
    if (this.readyState !== 1) return;
    const data = new Uint8Array(b).buffer;
    this.dispatchEvent(new MessageEvent('message', { data }));
  }
  close(code = 1000): void { this.finish(code); }
  finish(code: number): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    queueMicrotask(() => this.dispatchEvent(new SimCloseEvent('close', { code })));
  }
}
