// Hồ sơ trình duyệt (Chromium/Chrome, Edge, Firefox, Safari) khớp hoàn toàn giữa TLS/HTTP2, WebSocket và thứ tự HTTP headers.
// Mỗi tài khoản Zalo nên giữ cố định một hồ sơ + một mã thiết bị + một proxy trong suốt vòng đời phiên.
import { createHash, randomBytes } from 'node:crypto';
import type { BrowserAlias, BrowserProfile as WreqBrowserProfile, CustomTlsOptions, EmulationOS } from 'wreq-js';
import { newDeviceId } from './crypto.ts';
import { ZaloWebError } from './errors.ts';
import { loadWreq, tryLoadWreq } from './wreq.ts';

export type BrowserFamily = 'chrome' | 'edge' | 'firefox' | 'safari';
export type BrowserOs = 'windows' | 'macos' | 'linux';
export type RequestKind = 'api' | 'document' | 'script' | 'upload' | 'asset';

/** Hồ sơ trình duyệt cố định cho một tài khoản; tuần tự hoá JSON được để lưu cùng phiên. */
export interface BrowserProfile {
  /** Mã hồ sơ khớp với wreq-js (vd: chrome_149, edge_148, firefox_151, safari_26.4). */
  readonly id: WreqBrowserProfile;
  readonly family: BrowserFamily;
  readonly os: BrowserOs;
  readonly userAgent: string;
  readonly acceptLanguage: string;
  readonly acceptEncoding: string;
  /** Chỉ có trên Chromium (Chrome, Edge); Firefox và Safari không gửi Client Hints này. */
  readonly secChUa?: string;
  readonly secChUaMobile?: string;
  readonly secChUaPlatform?: string;
  /** Tên máy gửi trong tham số đăng nhập của Zalo Web. */
  readonly computerName: string;
}

export interface BrowserProfileOptions {
  /** Họ trình duyệt ('chrome' | 'edge' | 'firefox' | 'safari') hoặc mã phiên bản cụ thể ('chrome_149'). Mặc định: 'chrome' (Chromium mới nhất). */
  browser?: BrowserFamily | WreqBrowserProfile;
  /** Hệ điều hành giả lập. Mặc định: 'macos' cho Safari, 'windows' cho các trình duyệt khác. */
  os?: BrowserOs;
  acceptLanguage?: string;
  computerName?: string;
}

export interface RandomProfileOptions {
  /** Các họ trình duyệt được phép chọn. Mặc định: ưu tiên Chromium (Chrome, Edge) và Firefox trên desktop. */
  families?: readonly BrowserFamily[];
  /** Hệ điều hành cho phép. Mặc định: ['windows', 'macos']. */
  os?: readonly BrowserOs[];
  /** Lấy trong N phiên bản mới nhất của mỗi họ. Mặc định: 3. */
  latest?: number;
  /** Chuỗi hạt giống cố định (vd: mã shop/tài khoản) để cùng một tài khoản luôn nhận cùng một hồ sơ. */
  seed?: string;
  acceptLanguage?: string;
  computerName?: string;
}

/** Danh tính đầy đủ gắn với một tài khoản Zalo trên máy chủ đa tài khoản. */
export interface AccountIdentity {
  readonly profile: BrowserProfile;
  readonly deviceId: string;
  readonly proxy?: string;
}

const DEFAULT_ACCEPT_LANGUAGE: Record<BrowserFamily, string> = {
  chrome: 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
  edge: 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
  firefox: 'vi-VN,vi;q=0.8,en-US;q=0.5,en;q=0.3',
  safari: 'vi-VN,vi;q=0.9',
};

const FAMILY_OS: Record<BrowserFamily, readonly BrowserOs[]> = {
  chrome: ['windows', 'macos', 'linux'],
  edge: ['windows', 'macos', 'linux'],
  firefox: ['windows', 'macos', 'linux'],
  safari: ['macos'],
};

const CHROMIUM_FAMILIES: ReadonlySet<BrowserFamily> = new Set(['chrome', 'edge']);
const ALIASES: ReadonlySet<string> = new Set(['chrome', 'edge', 'firefox', 'safari']);

function familyOf(profileId: string): BrowserFamily {
  if (profileId.startsWith('chrome_')) return 'chrome';
  if (profileId.startsWith('edge_')) return 'edge';
  if (profileId.startsWith('firefox_') && !profileId.includes('android') && !profileId.includes('private')) return 'firefox';
  if (profileId.startsWith('safari_') && !profileId.includes('ios') && !profileId.includes('ipad')) return 'safari';
  throw new ZaloWebError('bad_input');
}

function resolveDesktopProfile(browser: BrowserFamily | WreqBrowserProfile): WreqBrowserProfile {
  const { resolveProfile } = loadWreq();
  try {
    return ALIASES.has(browser) ? resolveProfile(browser as BrowserAlias) : resolveProfile(browser);
  } catch {
    throw new ZaloWebError('bad_input');
  }
}

/** Tạo hồ sơ trình duyệt nhất quán tuyệt đối giữa TLS (wreq-js) và HTTP headers. Mặc định: Chrome mới nhất trên Windows. */
export function createBrowserProfile(opts: BrowserProfileOptions = {}): BrowserProfile {
  const id = resolveDesktopProfile(opts.browser ?? 'chrome');
  const family = familyOf(id);
  const os: BrowserOs = opts.os ?? (family === 'safari' ? 'macos' : 'windows');
  if (!FAMILY_OS[family].includes(os)) throw new ZaloWebError('bad_input');

  const headers = loadWreq().getEmulationHeaders(id, os as EmulationOS);
  const userAgent = headers.get('user-agent');
  if (userAgent === null || userAgent === '') throw new ZaloWebError('bad_input');
  const acceptEncoding = headers.get('accept-encoding') ?? (family === 'safari' ? 'gzip, deflate, br' : 'gzip, deflate, br, zstd');
  const secChUa = CHROMIUM_FAMILIES.has(family) ? headers.get('sec-ch-ua') ?? undefined : undefined;
  const secChUaMobile = CHROMIUM_FAMILIES.has(family) ? headers.get('sec-ch-ua-mobile') ?? '?0' : undefined;
  const secChUaPlatform = CHROMIUM_FAMILIES.has(family) ? headers.get('sec-ch-ua-platform') ?? undefined : undefined;

  return {
    id,
    family,
    os,
    userAgent,
    acceptLanguage: opts.acceptLanguage ?? DEFAULT_ACCEPT_LANGUAGE[family],
    acceptEncoding,
    ...(secChUa === undefined ? {} : { secChUa }),
    ...(secChUaMobile === undefined ? {} : { secChUaMobile }),
    ...(secChUaPlatform === undefined ? {} : { secChUaPlatform }),
    computerName: opts.computerName ?? 'Web',
  };
}

/** Hồ sơ Chromium mặc định (Chrome mới nhất trên Windows). Máy không nạp được wreq-js: đọc bất kỳ trường nào cũng ném unsupported_platform, còn import thì vẫn được. */
export const DEFAULT_CHROME_PROFILE: BrowserProfile = tryLoadWreq() === undefined ? unavailableProfile() : createBrowserProfile({ browser: 'chrome', os: 'windows' });

function unavailableProfile(): BrowserProfile {
  const fail = (): never => { throw new ZaloWebError('unsupported_platform'); };
  return new Proxy({} as BrowserProfile, { get: fail, has: fail, ownKeys: fail, getOwnPropertyDescriptor: fail, set: fail, defineProperty: fail, deleteProperty: fail });
}

/** Tên thiết bị hiển thị khi đồng bộ điện thoại khớp với hồ sơ trình duyệt (vd: "Chrome - Windows"). */
export function defaultDeviceName(profile: BrowserProfile): string {
  const browserLabel: Record<BrowserFamily, string> = { chrome: 'Chrome', edge: 'Edge', firefox: 'Firefox', safari: 'Safari' };
  const osLabel: Record<BrowserOs, string> = { windows: 'Windows', macos: 'macOS', linux: 'Linux' };
  return `${browserLabel[profile.family]} - ${osLabel[profile.os]}`;
}

function desktopProfilesFor(family: BrowserFamily, latest: number): WreqBrowserProfile[] {
  const prefix = `${family}_`;
  const all = loadWreq().getProfiles().filter((p) => {
    if (!p.startsWith(prefix)) return false;
    if (p.includes('android') || p.includes('private') || p.includes('ios') || p.includes('ipad')) return false;
    return true;
  });
  return all.slice(-Math.max(1, latest));
}

function nextUint32(seed: string | undefined, step: number): number {
  if (seed === undefined) return randomBytes(4).readUInt32BE(0);
  return createHash('sha256').update(`${seed}:${step}`).digest().readUInt32BE(0);
}

/** Chọn một hồ sơ desktop hiện đại (Chrome / Edge / Firefox / Safari). Truyền seed để cố định theo tài khoản. */
export function randomBrowserProfile(opts: RandomProfileOptions = {}): BrowserProfile {
  const families = opts.families ?? ['chrome', 'chrome', 'edge', 'firefox'];
  const allowedOs = opts.os ?? ['windows', 'macos'];
  const latest = opts.latest ?? 3;
  const candidates: { browser: WreqBrowserProfile; os: BrowserOs }[] = [];

  for (const family of families) {
    const validOs = allowedOs.filter((o) => FAMILY_OS[family].includes(o));
    if (validOs.length === 0) continue;
    for (const browser of desktopProfilesFor(family, latest)) {
      for (const os of validOs) candidates.push({ browser, os });
    }
  }
  if (candidates.length === 0) throw new ZaloWebError('bad_input');
  const picked = candidates[nextUint32(opts.seed, 0) % candidates.length];
  if (picked === undefined) throw new ZaloWebError('bad_input');
  return createBrowserProfile({
    browser: picked.browser,
    os: picked.os,
    ...(opts.acceptLanguage === undefined ? {} : { acceptLanguage: opts.acceptLanguage }),
    ...(opts.computerName === undefined ? {} : { computerName: opts.computerName }),
  });
}

/** Tạo bộ danh tính đầy đủ cho một tài khoản Zalo (hồ sơ trình duyệt + deviceId gắn với UA + proxy cố định nếu có). */
export function createAccountIdentity(opts: { profile?: BrowserProfile; browser?: BrowserFamily | WreqBrowserProfile; os?: BrowserOs; seed?: string; proxy?: string } = {}): AccountIdentity {
  const profile = opts.profile ?? (opts.browser !== undefined || opts.os !== undefined
    ? createBrowserProfile({ ...(opts.browser === undefined ? {} : { browser: opts.browser }), ...(opts.os === undefined ? {} : { os: opts.os }) })
    : randomBrowserProfile({ ...(opts.seed === undefined ? {} : { seed: opts.seed }) }));
  return {
    profile,
    deviceId: newDeviceId(profile.userAgent),
    ...(opts.proxy === undefined ? {} : { proxy: opts.proxy }),
  };
}

/**
 * Cấu hình TLS (BoringSSL qua wreq-js) riêng cho WebSocket upgrade (ALPN HTTP/1.1) khớp từng họ trình duyệt
 * mà KHÔNG kích hoạt bộ header điều hướng HTML của preset `browser` trong wreq-js.
 */
export function wsTlsOptionsFor(profile: BrowserProfile): CustomTlsOptions {
  if (profile.family === 'firefox') {
    return {
      alpnProtocols: ['HTTP1'],
      minTlsVersion: '1.2',
      maxTlsVersion: '1.3',
      greaseEnabled: false,
      permuteExtensions: false,
      enableOcspStapling: true,
      enableSignedCertTimestamps: true,
      certificateCompressionAlgorithms: ['zlib', 'brotli', 'zstd'],
      curvesList: 'X25519MLKEM768:X25519:P-256:P-384:P-521',
      cipherList: [
        'TLS_AES_128_GCM_SHA256',
        'TLS_CHACHA20_POLY1305_SHA256',
        'TLS_AES_256_GCM_SHA384',
        'TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256',
        'TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256',
        'TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256',
        'TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256',
        'TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384',
        'TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384',
        'TLS_ECDHE_ECDSA_WITH_AES_256_CBC_SHA',
        'TLS_ECDHE_ECDSA_WITH_AES_128_CBC_SHA',
        'TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA',
        'TLS_ECDHE_RSA_WITH_AES_256_CBC_SHA',
        'TLS_RSA_WITH_AES_128_GCM_SHA256',
        'TLS_RSA_WITH_AES_256_GCM_SHA384',
        'TLS_RSA_WITH_AES_128_CBC_SHA',
        'TLS_RSA_WITH_AES_256_CBC_SHA',
      ].join(':'),
      sigalgsList: 'ecdsa_secp256r1_sha256:ecdsa_secp384r1_sha384:ecdsa_secp521r1_sha512:rsa_pss_rsae_sha256:rsa_pss_rsae_sha384:rsa_pss_rsae_sha512:rsa_pkcs1_sha256:rsa_pkcs1_sha384:rsa_pkcs1_sha512',
    };
  }
  if (profile.family === 'safari') {
    return {
      alpnProtocols: ['HTTP1'],
      minTlsVersion: '1.2',
      maxTlsVersion: '1.3',
      greaseEnabled: true,
      permuteExtensions: false,
      enableOcspStapling: true,
      enableSignedCertTimestamps: true,
      certificateCompressionAlgorithms: ['zlib'],
      curvesList: 'X25519:P-256:P-384:P-521',
      cipherList: [
        'TLS_AES_128_GCM_SHA256',
        'TLS_AES_256_GCM_SHA384',
        'TLS_CHACHA20_POLY1305_SHA256',
        'TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384',
        'TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256',
        'TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256',
        'TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384',
        'TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256',
        'TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256',
        'TLS_ECDHE_ECDSA_WITH_AES_256_CBC_SHA',
        'TLS_ECDHE_ECDSA_WITH_AES_128_CBC_SHA',
        'TLS_ECDHE_RSA_WITH_AES_256_CBC_SHA',
        'TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA',
      ].join(':'),
      sigalgsList: 'ecdsa_secp256r1_sha256:rsa_pss_rsae_sha256:rsa_pkcs1_sha256:ecdsa_secp384r1_sha384:rsa_pss_rsae_sha384:rsa_pkcs1_sha384:rsa_pss_rsae_sha512:rsa_pkcs1_sha512',
    };
  }
  // Chrome & Edge (Chromium BoringSSL)
  return {
    alpnProtocols: ['HTTP1'],
    minTlsVersion: '1.2',
    maxTlsVersion: '1.3',
    greaseEnabled: true,
    permuteExtensions: true,
    enableOcspStapling: true,
    enableSignedCertTimestamps: true,
    certificateCompressionAlgorithms: ['brotli'],
    curvesList: 'X25519MLKEM768:X25519:P-256:P-384',
    cipherList: [
      'TLS_AES_128_GCM_SHA256',
      'TLS_AES_256_GCM_SHA384',
      'TLS_CHACHA20_POLY1305_SHA256',
      'TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256',
      'TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256',
      'TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384',
      'TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384',
      'TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256',
      'TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256',
      'TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA',
      'TLS_ECDHE_RSA_WITH_AES_256_CBC_SHA',
      'TLS_RSA_WITH_AES_128_GCM_SHA256',
      'TLS_RSA_WITH_AES_256_GCM_SHA384',
      'TLS_RSA_WITH_AES_128_CBC_SHA',
      'TLS_RSA_WITH_AES_256_CBC_SHA',
    ].join(':'),
    sigalgsList: 'ecdsa_secp256r1_sha256:rsa_pss_rsae_sha256:rsa_pkcs1_sha256:ecdsa_secp384r1_sha384:rsa_pss_rsae_sha384:rsa_pkcs1_sha384:rsa_pss_rsae_sha512:rsa_pkcs1_sha512',
  };
}

const MULTI_PART_TLDS = new Set(['com.vn', 'net.vn', 'org.vn', 'gov.vn', 'edu.vn', 'co.uk', 'com.au', 'co.jp']);

function registrableSite(hostname: string): string {
  const parts = hostname.toLowerCase().split('.');
  if (parts.length <= 2) return hostname.toLowerCase();
  const last2 = parts.slice(-2).join('.');
  if (MULTI_PART_TLDS.has(last2) && parts.length >= 3) return parts.slice(-3).join('.');
  return last2;
}

/** Tính Sec-Fetch-Site từ nguồn (origin/referer) tới URL đích. */
function fetchSiteOf(target: URL, source?: string): 'none' | 'same-origin' | 'same-site' | 'cross-site' {
  if (source === undefined || source === '' || source === 'null') return source === 'null' ? 'cross-site' : 'none';
  let from: URL;
  try { from = new URL(source); } catch { return 'none'; }
  if (from.origin === target.origin) return 'same-origin';
  return from.protocol === target.protocol && registrableSite(from.hostname) === registrableSite(target.hostname) ? 'same-site' : 'cross-site';
}

export interface RequestHeaderContext {
  kind: RequestKind;
  referer?: string;
  origin?: string;
  contentType?: string;
  cookie?: string;
  extra?: Record<string, string>;
}

/** Sinh bộ header chuẩn đúng thứ tự thực tế theo từng họ trình duyệt (Chrome/Edge, Firefox, Safari) và loại request. */
export function buildRequestHeaders(profile: BrowserProfile, url: URL, ctx: RequestHeaderContext): Record<string, string> {
  const headers: Record<string, string> = {};
  const isChromium = CHROMIUM_FAMILIES.has(profile.family);
  const site = ctx.kind === 'document' && ctx.referer === undefined ? 'none' : fetchSiteOf(url, ctx.origin ?? ctx.referer);
  const mode = ctx.kind === 'document' ? 'navigate' : ctx.kind === 'script' ? 'no-cors' : 'cors';
  const dest = ctx.kind === 'document' ? 'document' : ctx.kind === 'script' ? 'script' : 'empty';
  const accept = ctx.kind === 'document'
    ? (isChromium
      ? 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7'
      : 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8')
    : ctx.kind === 'script' || ctx.kind === 'asset'
      ? '*/*'
      : 'application/json, text/plain, */*';

  if (profile.family === 'firefox') {
    headers['user-agent'] = profile.userAgent;
    headers.accept = accept;
    headers['accept-language'] = profile.acceptLanguage;
    headers['accept-encoding'] = profile.acceptEncoding;
    if (ctx.contentType !== undefined) headers['content-type'] = ctx.contentType;
    if (ctx.kind !== 'document' && ctx.origin !== undefined) headers.origin = ctx.origin;
    if (ctx.referer !== undefined) headers.referer = ctx.referer;
    if (ctx.kind === 'document') headers['upgrade-insecure-requests'] = '1';
    headers['sec-fetch-dest'] = dest;
    headers['sec-fetch-mode'] = mode;
    headers['sec-fetch-site'] = site;
    if (ctx.kind === 'document') headers['sec-fetch-user'] = '?1';
    if (ctx.cookie !== undefined && ctx.cookie !== '') headers.cookie = ctx.cookie;
    headers.priority = ctx.kind === 'document' ? 'u=0, i' : 'u=4';
    headers.te = 'trailers';
  } else if (profile.family === 'safari') {
    headers['sec-fetch-dest'] = dest;
    headers['user-agent'] = profile.userAgent;
    headers.accept = accept;
    if (ctx.contentType !== undefined) headers['content-type'] = ctx.contentType;
    if (ctx.kind !== 'document' && ctx.origin !== undefined) headers.origin = ctx.origin;
    if (ctx.referer !== undefined) headers.referer = ctx.referer;
    headers['sec-fetch-site'] = site;
    headers['sec-fetch-mode'] = mode;
    headers['accept-language'] = profile.acceptLanguage;
    headers.priority = ctx.kind === 'document' ? 'u=0, i' : 'u=3, i';
    headers['accept-encoding'] = profile.acceptEncoding;
    if (ctx.cookie !== undefined && ctx.cookie !== '') headers.cookie = ctx.cookie;
  } else {
    // Chrome & Edge (Chromium)
    if (profile.secChUa !== undefined) headers['sec-ch-ua'] = profile.secChUa;
    if (profile.secChUaMobile !== undefined) headers['sec-ch-ua-mobile'] = profile.secChUaMobile;
    if (profile.secChUaPlatform !== undefined) headers['sec-ch-ua-platform'] = profile.secChUaPlatform;
    if (ctx.kind === 'document') headers['upgrade-insecure-requests'] = '1';
    if (ctx.contentType !== undefined) headers['content-type'] = ctx.contentType;
    headers['user-agent'] = profile.userAgent;
    headers.accept = accept;
    if (ctx.kind !== 'document' && ctx.origin !== undefined) headers.origin = ctx.origin;
    headers['sec-fetch-site'] = site;
    headers['sec-fetch-mode'] = mode;
    if (ctx.kind === 'document') headers['sec-fetch-user'] = '?1';
    headers['sec-fetch-dest'] = dest;
    if (ctx.referer !== undefined) headers.referer = ctx.referer;
    headers['accept-encoding'] = profile.acceptEncoding;
    headers['accept-language'] = profile.acceptLanguage;
    if (ctx.cookie !== undefined && ctx.cookie !== '') headers.cookie = ctx.cookie;
    if (ctx.kind === 'api' || ctx.kind === 'upload') headers.priority = 'u=1, i';
    else if (ctx.kind === 'document') headers.priority = 'u=0, i';
  }

  if (ctx.extra !== undefined) {
    for (const [k, v] of Object.entries(ctx.extra)) headers[k.toLowerCase()] = v;
  }
  return headers;
}

/** Bộ header cho WebSocket upgrade khớp với trình duyệt thật (tuyệt đối không có header điều hướng HTML). */
export function buildSocketHeaders(profile: BrowserProfile, cookie: string): Record<string, string> {
  return {
    pragma: 'no-cache',
    'cache-control': 'no-cache',
    'user-agent': profile.userAgent,
    origin: 'https://chat.zalo.me',
    'accept-encoding': profile.acceptEncoding,
    'accept-language': profile.acceptLanguage,
    ...(cookie === '' ? {} : { cookie }),
  };
}

const WEBKIT_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

function makeBoundary(family: BrowserFamily): string {
  if (family === 'firefox') return `----geckoformboundary${randomBytes(16).toString('hex')}`;
  const bytes = randomBytes(16);
  let suffix = '';
  for (const b of bytes) suffix += WEBKIT_CHARS[b % WEBKIT_CHARS.length] ?? 'A';
  return `----WebKitFormBoundary${suffix}`;
}

const escapeDisposition = (s: string): string => s.replace(/\r/g, '%0D').replace(/\n/g, '%0A').replace(/"/g, '%22');

/** Tuần tự hoá FormData với boundary giống hệt Chrome/Safari hoặc Firefox (không để lộ boundary của undici/Node). */
export async function encodeFormData(profile: BrowserProfile, form: FormData): Promise<{ body: Buffer; contentType: string }> {
  const boundary = makeBoundary(profile.family);
  const parts: Buffer[] = [];
  for (const [name, value] of form.entries()) {
    const safeName = escapeDisposition(name);
    if (typeof value === 'string') {
      parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${safeName}"\r\n\r\n${value}\r\n`, 'utf8'));
    } else {
      const filename = escapeDisposition('name' in value && typeof value.name === 'string' && value.name !== '' ? value.name : 'blob');
      const type = value.type !== '' ? value.type : 'application/octet-stream';
      const bytes = Buffer.from(await value.arrayBuffer());
      parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${safeName}"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n`, 'utf8'));
      parts.push(bytes);
      parts.push(Buffer.from('\r\n', 'utf8'));
    }
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}
