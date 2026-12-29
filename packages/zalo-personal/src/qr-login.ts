import { ZaloWebError } from './errors.ts';
import type { ZaloHttp } from './http.ts';
import { isRecord, numberOf, textOf, type Json } from './json.ts';

const CONTINUE = 'https://chat.zalo.me/';
const PAGE = `https://id.zalo.me/account?continue=${encodeURIComponent(CONTINUE)}`;
const QR_LIFETIME_MS = 100_000;
const MAX_QR_ROUNDS = 3;

export interface QrCode { /** Ảnh PNG, base64. Ai quét được ảnh này là đăng nhập được: không ghi log, không lưu. */ png: string; /** Lần quét thứ hai do Zalo đòi. */ second: boolean; expiresAt: number }
export interface QrAccount { name: string; avatarUrl?: string }
export interface QrLoginEvents { onQr(qr: QrCode): void; onScanned?(account: QrAccount): void }

interface Answer { code: number; data: Json }

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted === true) return Promise.reject(new ZaloWebError('aborted'));
  return new Promise((resolve, reject) => {
    const onAbort = (): void => { clearTimeout(timer); reject(new ZaloWebError('aborted')); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function post(http: ZaloHttp, path: string, form: Record<string, string>, opts: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<Answer> {
  const body = await http.json(`https://id.zalo.me/account${path}`, { method: 'POST', body: new URLSearchParams({ ...form, continue: CONTINUE }), headers: { referer: PAGE, origin: 'https://id.zalo.me' }, ...opts });
  if (!isRecord(body)) throw new ZaloWebError('bad_response');
  return { code: numberOf(body.error_code) ?? -1, data: isRecord(body.data) ? body.data : {} };
}

/** Hỏi chờ: Zalo giữ máy rồi trả mã 8 hoặc 502, 504 khi chưa có gì; hỏi lại tới hạn chót. */
async function wait(http: ZaloHttp, path: string, form: Record<string, string>, until: number, signal?: AbortSignal): Promise<Answer> {
  for (;;) {
    if (signal?.aborted === true) throw new ZaloWebError('aborted');
    const left = until - Date.now();
    if (left <= 0) throw new ZaloWebError('qr_expired');
    let pause = 250;
    try {
      const a = await post(http, path, form, { ...(signal && { signal }), timeoutMs: left });
      if (a.code !== 8) return a;
    } catch (e) {
      if (!(e instanceof ZaloWebError)) throw e;
      if (e.code === 'timeout') throw new ZaloWebError('qr_expired');
      if (e.httpStatus !== 502 && e.httpStatus !== 504) throw e;
      pause = 1000;
    }
    await sleepAbortable(pause, signal);
  }
}

/**
 * Đăng nhập bằng mã QR. Xong thì cookie của phiên nằm trong http.jar.
 * Lỗi: qr_expired (lấy mã mới), qr_declined (bấm từ chối trên điện thoại), aborted, not_logged_in.
 */
export async function loginWithQr(http: ZaloHttp, events: QrLoginEvents, signal?: AbortSignal): Promise<QrAccount> {
  const opts = signal === undefined ? {} : { signal };
  const page = await http.text(PAGE, { ...opts, kind: 'document' });
  const v = /https:\/\/stc-zlogin\.zdn\.vn\/main-([\d.]+)\.js/.exec(page.text)?.[1];
  if (v === undefined) throw new ZaloWebError('bad_response', { httpStatus: page.status });
  await post(http, '/logininfo', { v }, opts);

  const made = await post(http, '/authen/qr/generate', { v, cliGenQR: '0' }, opts);
  let code = textOf(made.data.code);
  let image = textOf(made.data.image);
  let scanned: Json | undefined;
  for (let round = 0; round < MAX_QR_ROUNDS; round++) {
    const second = round > 0;
    if (code === undefined || image === undefined) throw new ZaloWebError('zalo_error', { zaloCode: made.code });
    const until = Date.now() + QR_LIFETIME_MS;
    events.onQr({ png: image.replace(/^data:image\/png;base64,/, ''), second, expiresAt: until });
    const a = await wait(http, '/authen/qr/waiting-scan', { v, code }, until, signal);
    const status = numberOf(a.data.status);
    if (a.code !== 0 || status === 5) throw new ZaloWebError('zalo_error', { zaloCode: a.code });
    if (status !== 4) {
      scanned = a.data;
      break;
    }
    code = textOf(a.data.code);
    image = textOf(a.data.image);
  }
  if (scanned === undefined || code === undefined) throw new ZaloWebError('bad_response');
  const seen = accountOf(scanned.display_name, scanned.avatar);
  events.onScanned?.(seen);

  const ok = await wait(http, '/authen/qr/waiting-confirm', { v, code }, Date.now() + QR_LIFETIME_MS, signal);
  if (ok.code === -13) throw new ZaloWebError('qr_declined');
  if (ok.code === -14) throw new ZaloWebError('qr_expired');
  if (ok.code !== 0) throw new ZaloWebError('zalo_error', { zaloCode: ok.code });

  await http.text(textOf(ok.data.url) ?? `https://id.zalo.me/account/checksession?continue=${encodeURIComponent('https://chat.zalo.me/index.html')}`, { ...opts, kind: 'document', headers: { referer: PAGE } });
  const who = await http.json('https://jr.chat.zalo.me/jr/userinfo', opts);
  const data = isRecord(who) && isRecord(who.data) ? who.data : {};
  if (data.logged !== true) throw new ZaloWebError('not_logged_in');
  const info = isRecord(data.info) ? data.info : {};
  return textOf(info.name) === undefined ? seen : accountOf(info.name, info.avatar);
}

function accountOf(name: unknown, avatar: unknown): QrAccount {
  const avatarUrl = textOf(avatar);
  return { name: textOf(name) ?? '', ...(avatarUrl === undefined ? {} : { avatarUrl }) };
}
