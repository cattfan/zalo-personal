import { decryptWithLoginKey, decryptWithSession, encryptLoginParams, encryptWithSession, signKey } from './crypto.ts';
import { ZaloWebError } from './errors.ts';
import { zaloUrl, type CallOptions, type ZaloHttp } from './http.ts';
import { idOf, isRecord, numberOf, parseJson, stringifyJson, textOf, type Json } from './json.ts';

/** Máy chủ đăng nhập và cài đặt: địa chỉ cố định, không nằm trong bảng dịch vụ của phiên. */
const WPA = 'https://wpa.chat.zalo.me';

export interface ApiVersion { type: number; version: number }
/** Dùng khi không đọc được bản đang chạy của Zalo Web. */
const FALLBACK: ApiVersion = { type: 30, version: 695 };

export interface FileLimits { chunkBytes: number; maxFileBytes: number; blockedExtensions: readonly string[] }

export interface OpenSessionOptions {
  /** Dùng sẵn phiên bản API đã cache (vd: ZaloAccountPool dùng chung giữa 100 tài khoản để không tải lại bundle qua proxy). */
  apiVersion?: ApiVersion;
  /** `viewerkey` lấy từ lần mở phiên trước (Zalo Web gửi trong getServerInfo trước phiên). */
  viewerKey?: string;
}

/** Phiên đã mở: khoá, địa chỉ dịch vụ và địa chỉ nghe Zalo cấp cho lần đăng nhập này. */
export interface ZaloSession {
  http: ZaloHttp;
  uid: string;
  deviceId: string;
  api: ApiVersion;
  secretKey: string;
  /** Host ưu tiên (đầu tiên) cho từng dịch vụ. */
  services: Readonly<Record<string, string>>;
  /** Toàn bộ danh sách host dự phòng mà Zalo cấp trong zpw_service_map_v3. */
  serviceUrls?: Readonly<Record<string, readonly string[]>>;
  socketUrls: readonly string[];
  pingMs: number;
  files: FileLimits;
  phonebookVersion: number;
  /** "Cloud của tôi": nơi nhận khi tải ảnh sản phẩm lên. */
  cloudId?: string;
  /** Khoá viewerkey trả về từ getLoginInfo, dùng lại cho lần mở phiên sau. */
  viewerKey?: string;
  /** Soi trả lời và khung đã giải mã; chỉ kịch bản chạy thử dùng. Có dữ liệu người dùng: không được ghi log. */
  inspect?: (path: string, data: unknown) => void;
}

/** Đọc bản đang chạy của Zalo Web từ trang của nó. Không đọc được thì dùng số dự phòng. */
export async function detectApiVersion(http: ZaloHttp): Promise<ApiVersion & { detected: boolean }> {
  try {
    const html = (await http.text('https://chat.zalo.me/', { kind: 'document' })).text;
    const bundle = /__ZaBUNDLENAME__\s*=\s*['"](\w+)['"]/.exec(html)?.[1] ?? 'WEB';
    const scripts = [...html.matchAll(/<script[^>]+src=["']([^"']+\.js)["']/g)]
      .map((m) => new URL(m[1] ?? '', 'https://chat.zalo.me/').href)
      .filter((u) => new URL(u).hostname.startsWith('zalo-chat-static.'));
    const config = (u: string): boolean => /\/default-embed-render\.[0-9a-f]+\.js$/.test(u);
    for (const url of [...scripts.filter(config), ...scripts.filter((u) => !config(u))].slice(0, 6)) {
      const js = await http.text(url, { kind: 'script' }).then((r) => r.text, () => '');
      const version = Number(/\bapiVersion:(\d+)/.exec(js)?.[1]);
      const t = /\bapiType:(?:"embed"===__ZaBUNDLENAME__\?(\d+):(\d+)|(\d+))/.exec(js);
      const type = Number(t?.[3] ?? (bundle.toLowerCase() === 'embed' ? t?.[1] : t?.[2]));
      if (version > 0 && type > 0) return { type, version, detected: true };
    }
  } catch {
    // Không có bản mới thì dùng số dự phòng ở dưới; lần gọi đăng nhập sẽ báo nếu Zalo không nhận.
  }
  return { ...FALLBACK, detected: false };
}

export function withApi(api: ApiVersion, raw: string, params: Record<string, string | number> = {}): string {
  const url = zaloUrl(raw);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  url.searchParams.set('zpw_ver', String(api.version));
  url.searchParams.set('zpw_type', String(api.type));
  return url.href;
}

async function serverInfo(http: ZaloHttp, deviceId: string, api: ApiVersion, extra: Record<string, string | number>): Promise<Json> {
  const computerName = http.profile?.computerName ?? 'Web';
  const params: Record<string, string | number> = { imei: deviceId, type: api.type, client_version: api.version, computer_name: computerName, sp_mtn: -1, bkt: -1, ...extra };
  params.signkey = signKey('getserverinfo', params);
  const url = zaloUrl(`${WPA}/api/login/getServerInfo`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  const body = await http.json(url.href);
  if (!isRecord(body) || !isRecord(body.data)) throw new ZaloWebError('bad_response');
  return body.data;
}

// "setttings" là chữ Zalo đang trả về; giữ cả chữ đúng phòng khi họ sửa.
const featuresOf = (info: Json): Json => {
  const s = isRecord(info.setttings) ? info.setttings : isRecord(info.settings) ? info.settings : {};
  return isRecord(s.features) ? s.features : {};
};

const listOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '') : []);

/** Mở phiên từ cookie đã có. not_logged_in: cookie hết hạn, phải quét mã lại. */
export async function openSession(http: ZaloHttp, deviceId: string, opts: OpenSessionOptions = {}): Promise<ZaloSession> {
  const api: ApiVersion = opts.apiVersion ?? (({ detected: _detected, ...rest }) => rest)(await detectApiVersion(http));
  // Zalo Web hỏi cấu hình dự phòng trước khi có phiên; hỏng thì vẫn đăng nhập được.
  const preExtra: Record<string, string | number> = opts.viewerKey !== undefined && opts.viewerKey !== '' ? { viewerKey: opts.viewerKey } : {};
  const beforeInfo = await serverInfo(http, deviceId, api, preExtra).catch((): Json => ({}));
  const before = featuresOf(beforeInfo);
  const dr = isRecord(before.dr_config) ? before.dr_config : {};

  const now = Date.now();
  const computerName = http.profile?.computerName ?? 'Web';
  const enc = encryptLoginParams({ apiType: api.type, deviceId, now }, { computer_name: computerName, imei: deviceId, language: 'vi', ts: now });
  const params: Record<string, string | number> = { ...enc.params, type: api.type, client_version: api.version };
  params.signkey = signKey('getlogininfo', params);
  const outer = await http.json(withApi(api, `${WPA}/api/login/getLoginInfo`, { ...params, nretry: 0 }));
  if (!isRecord(outer) || typeof outer.data !== 'string') throw new ZaloWebError('not_logged_in', codeOf(outer));
  const inner = parseJson(decryptWithLoginKey(enc.key, outer.data));
  const login = isRecord(inner) && isRecord(inner.data) ? inner.data : {};
  const uid = idOf(login.uid);
  const secretKey = textOf(login.zpw_enk);
  const socketUrls = listOf(login.zpw_ws);
  if (uid === undefined || secretKey === undefined || socketUrls.length === 0) throw new ZaloWebError('not_logged_in', codeOf(inner));

  // Lần gọi getServerInfo sau đăng nhập lấy đầy đủ giới hạn tệp/socket; nếu lỗi vẫn có thể lùi về thông tin trước phiên.
  const info = await serverInfo(http, deviceId, api, { sp_mtn: numberOf(dr.supportMaintenance) ?? -1, bkt: numberOf(dr.bucketId) ?? -1, floatMenuPos: 'null' })
    .catch(() => beforeInfo);
  const features = featuresOf(info);
  const share = isRecord(features.sharefile) ? features.sharefile : {};
  const socket = isRecord(features.socket) ? features.socket : {};
  const cloudId = idOf(login.send2me_id);
  const viewerKey = textOf(login.viewerkey) ?? textOf(login.viewerKey);
  const services: Record<string, string> = {};
  const serviceUrls: Record<string, string[]> = {};
  for (const [name, urls] of Object.entries(isRecord(login.zpw_service_map_v3) ? login.zpw_service_map_v3 : {})) {
    const clean = listOf(urls).map((u) => zaloUrl(u).href.replace(/\/$/, ''));
    if (clean[0] !== undefined) {
      services[name] = clean[0];
      serviceUrls[name] = clean;
    }
  }
  return {
    http, uid, deviceId, api, secretKey, services, serviceUrls,
    socketUrls: socketUrls.map((u) => zaloUrl(u).href),
    pingMs: Math.min(Math.max(numberOf(socket.ping_interval) ?? 180_000, 10_000), 300_000),
    files: {
      chunkBytes: Math.max(numberOf(share.chunk_size_file) ?? 3_145_728, 65_536),
      maxFileBytes: (numberOf(share.max_size_share_file_v3) ?? 100) * 1024 * 1024,
      blockedExtensions: listOf(share.restricted_ext_file).map((e) => e.toLowerCase()),
    },
    phonebookVersion: (isRecord(info.extra_ver) ? numberOf(info.extra_ver.phonebook) : undefined) ?? 0,
    ...(cloudId === undefined ? {} : { cloudId }),
    ...(viewerKey === undefined || viewerKey === '' ? {} : { viewerKey }),
  };
}

const codeOf = (v: unknown): { zaloCode?: number } => {
  const zaloCode = isRecord(v) ? numberOf(v.error_code) : undefined;
  return zaloCode === undefined ? {} : { zaloCode };
};

export interface ServiceOptions extends CallOptions {
  query?: Record<string, string | number>;
  /** Tham số nằm trong địa chỉ thay vì trong thân. */
  inQuery?: boolean;
  /** Trả lời không mã hoá. */
  plain?: boolean;
}

/** Gọi một dịch vụ của phiên: mã hoá tham số, giải mã trả lời, tách lỗi của Zalo. data là null thì gọi không tham số. */
export async function callService(s: ZaloSession, service: string, path: string, data: Json | null, opts: ServiceOptions = {}): Promise<Json> {
  const base = service === 'wpa' ? WPA : s.services[service];
  if (base === undefined) throw new ZaloWebError('no_service');
  const { query, inQuery = false, plain = false, ...call } = opts;
  const params: { params?: string } = data === null ? {} : { params: encryptWithSession(s.secretKey, stringifyJson(data)) };
  const url = withApi(s.api, `${base}${path}`, { ...query, ...(inQuery ? params : {}) });
  const body = await s.http.json(url, inQuery ? call : { method: 'POST', body: new URLSearchParams(params), ...call });
  if (!isRecord(body)) throw new ZaloWebError('bad_response');
  if (numberOf(body.error_code) !== 0) throw new ZaloWebError('zalo_error', codeOf(body));
  if (plain) return isRecord(body.data) ? body.data : { value: body.data };
  let inner: unknown;
  try {
    inner = typeof body.data === 'string' ? parseJson(decryptWithSession(s.secretKey, body.data)) : undefined;
  } catch {
    throw new ZaloWebError('bad_response');
  }
  if (!isRecord(inner)) throw new ZaloWebError('bad_response');
  if (numberOf(inner.error_code) !== 0) throw new ZaloWebError('zalo_error', codeOf(inner));
  s.inspect?.(path, inner.data);
  return isRecord(inner.data) ? inner.data : { value: inner.data };
}

/** Lệnh Zalo Web gọi bằng GET, tham số trong địa chỉ. */
export const getService = (s: ZaloSession, service: string, path: string, data: Json | null, opts: ServiceOptions = {}): Promise<Json> => callService(s, service, path, data, { inQuery: true, ...opts });

/** Đăng xuất phiên ở phía Zalo. Cookie sau đó không dùng được nữa. */
export async function logout(http: ZaloHttp): Promise<void> {
  const idHeaders = { origin: 'https://id.zalo.me', referer: 'https://id.zalo.me/' };
  const t = await http.json('https://id.zalo.me/jr/logout-token', { method: 'POST', body: new URLSearchParams({ continue: 'https://chat.zalo.me/' }), headers: idHeaders });
  const token = isRecord(t) && isRecord(t.data) ? textOf(t.data.token) : undefined;
  if (token === undefined) throw new ZaloWebError('zalo_error', codeOf(t));
  const page = await http.text('https://id.zalo.me/account/logout', { method: 'POST', body: new URLSearchParams({ token }), headers: idHeaders });
  const list = /listSetSidUrls\s*:\s*(\[[^\]]*\])/.exec(page.text)?.[1];
  if (page.status >= 400 || list === undefined) throw new ZaloWebError('bad_response', { httpStatus: page.status });
  let urls: string[];
  try { urls = listOf(JSON.parse(list)); } catch { throw new ZaloWebError('bad_response'); }
  // listSetSidUrls của VNG có thể chứa cả domain SSO đối tác ngoài Zalo; chỉ gọi các URL thuộc Zalo (nơi jar giữ cookie).
  const safeUrls: string[] = [];
  for (const u of urls) {
    try { safeUrls.push(zaloUrl(u).href); } catch { /* bỏ qua domain ngoài allowlist */ }
  }
  await Promise.all(safeUrls.map((u) => http.text(u, { headers: { referer: 'https://id.zalo.me/' } })));
}
