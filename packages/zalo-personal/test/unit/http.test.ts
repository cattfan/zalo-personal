import { describe, expect, it, vi } from 'vitest';
import { CookieJar } from '../../src/cookies.ts';
import { classifyTransportError, isAuthError, isProxyError, isRateLimitedError, isRetryableError, ZaloWebError } from '../../src/errors.ts';
import { ZaloHttp, zaloUrl } from '../../src/http.ts';
import { parseJson } from '../../src/json.ts';
import { createBrowserProfile } from '../../src/profile.ts';

const at = (u: string): URL => new URL(u);

describe('cookie', () => {
  it('đúng tên miền, đường dẫn, cờ secure, hostOnly, hạn dùng; cookie của nơi khác không vào', () => {
    const jar = new CookieJar();
    jar.accept('id.zalo.me', 'a=1; Path=/; Secure', 0);
    jar.accept('id.zalo.me', 'b=2; Domain=.zalo.me; Path=/; Expires=Wed, 18 Mar 2099 10:00:00 GMT', 0);
    jar.accept('id.zalo.me', 'c=3; Domain=zalo.me; Path=/jr', 0);
    jar.accept('id.zalo.me', 'd=4; Domain=chat.zalo.me', 0);
    jar.accept('id.zalo.me', 'e=5; Domain=me', 0);
    jar.accept('evil.vn', 'f=6', 0);
    jar.accept('id.zalo.me', 'g=7; Max-Age=60', 0);
    expect(jar.header(at('https://id.zalo.me/jr/x'), 1)).toBe('c=3; a=1; b=2; g=7');
    // Cờ Secure không được gửi qua http://
    expect(jar.header(at('http://id.zalo.me/'), 1)).toBe('b=2; g=7');
    expect(jar.header(at('https://chat.zalo.me/'), 1)).toBe('b=2');
    expect(jar.header(at('https://notzalo.me/'), 1)).toBe('');
    expect(jar.header(at('https://id.zalo.me/jrx'), 61_000)).toBe('a=1; b=2');
    // toJSON tự lọc cookie đã hết hạn
    expect(jar.toJSON(61_000).map((c) => c.name)).toEqual(['a', 'b', 'c']);
  });

  it('revision chỉ tăng khi có gì đổi thật; gọi onChange; phân biệt hostOnly; clear() xoá sạch', () => {
    const changes: number[] = [];
    const jar = new CookieJar([], (rev) => { changes.push(rev); });
    jar.accept('zalo.me', 'a=1', 0);
    jar.accept('zalo.me', 'a=1', 0);
    expect(jar.revision).toBe(1);
    jar.accept('zalo.me', 'a=2', 0);
    jar.accept('zalo.me', 'a=; Max-Age=0', 5);
    jar.accept('zalo.me', 'a=; Max-Age=0', 5);
    expect([jar.revision, jar.toJSON()]).toEqual([3, []]);
    expect(changes).toEqual([1, 2, 3]);

    // hostOnly vs domain cookie cùng tên được phân biệt
    jar.accept('id.zalo.me', 'k=host', 0);
    jar.accept('id.zalo.me', 'k=dom; Domain=id.zalo.me', 0);
    expect(jar.toJSON(0)).toHaveLength(2);
    jar.clear();
    expect(jar.toJSON(0)).toEqual([]);
  });
});

describe('đường ra mạng', () => {
  it.each(['https://id.zalo.me/', 'https://jr.zaloapp.com/setsid', 'https://transfersync.zaloapp.com/b', 'https://s120-ava-talk.zadn.vn/a.jpg', 'https://stc-zlogin.zdn.vn/main.js', 'https://file-stal-15.dlfl.vn/f.pdf', 'https://do1.dlfl.me/f.pdf', 'https://v1.dlmd.me/v.mp4', 'https://media-ten.z-cdn.me/m.jpg'])('cho phép tên miền chính thức của Zalo: %s', (u) => {
    expect(zaloUrl(u).href).toBe(u);
  });

  it.each(['http://id.zalo.me/', 'https://zalo.me.evil.vn/', 'https://evilzalo.me/', 'https://evilzaloapp.com/', 'https://id.zalo.me:8443/', 'https://a@id.zalo.me/', 'https://127.0.0.1/', 'file:///etc/passwd'])('không đi tới %s', (u) => {
    expect(() => zaloUrl(u)).toThrow(expect.objectContaining({ code: 'blocked_host' }));
  });

  it('blocked_host chỉ ghi scheme+host, không bao giờ lộ đường dẫn, query hay mật khẩu', () => {
    let err: unknown;
    try { zaloUrl('https://user:secretpass@evil.vn:8443/private/path?imei=dev-123&zpsid=tok'); } catch (e) { err = e; }
    expect(err).toMatchObject({ code: 'blocked_host', blockedOrigin: 'https://evil.vn:8443' });
    const msg = (err as Error).message;
    for (const secret of ['user', 'secretpass', 'private', 'imei', 'dev-123', 'zpsid', 'tok']) expect(msg).not.toContain(secret);
  });

  it('chuyển hướng ra ngoài Zalo thì dừng, không gửi cookie đi', async () => {
    const jar = new CookieJar();
    jar.accept('id.zalo.me', 'a=1; Domain=zalo.me');
    const fetch = vi.fn(() => Promise.resolve(new Response(null, { status: 302, headers: { location: 'https://evil.vn/x' } })));
    const http = new ZaloHttp(jar, 'UA', { fetch, openSocket: () => { throw new Error('không dùng'); } });
    await expect(http.text('https://id.zalo.me/')).rejects.toMatchObject({ code: 'blocked_host' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('chuyển hướng 302 thành GET bỏ thân, nhưng 307/308 phải giữ nguyên POST và thân', async () => {
    const jar = new CookieJar();
    const seen302: unknown[] = [];
    const http302 = new ZaloHttp(jar, 'UA', {
      fetch: (url, init) => {
        seen302.push([url, init.method, init.body === undefined, new Headers(init.headers).get('cookie')]);
        return Promise.resolve(seen302.length === 1 ? new Response(null, { status: 302, headers: { location: '/b', 'set-cookie': 'x=1; Path=/' } }) : new Response('ok'));
      },
      openSocket: () => { throw new Error('không dùng'); },
    });
    await expect(http302.text('https://id.zalo.me/a', { method: 'POST', body: new URLSearchParams({ q: '1' }) })).resolves.toMatchObject({ text: 'ok' });
    expect(seen302).toEqual([['https://id.zalo.me/a', 'POST', false, null], ['https://id.zalo.me/b', 'GET', true, 'x=1']]);

    for (const status of [307, 308] as const) {
      const seen: unknown[] = [];
      const httpKeep = new ZaloHttp(new CookieJar(), 'UA', {
        fetch: (url, init) => {
          seen.push([url, init.method, init.body instanceof URLSearchParams ? init.body.toString() : null]);
          return Promise.resolve(seen.length === 1 ? new Response(null, { status, headers: { location: '/keep' } }) : new Response('ok'));
        },
        openSocket: () => { throw new Error('không dùng'); },
      });
      await expect(httpKeep.text('https://id.zalo.me/a', { method: 'POST', body: new URLSearchParams({ q: '1' }) })).resolves.toMatchObject({ text: 'ok' });
      expect(seen).toEqual([['https://id.zalo.me/a', 'POST', 'q=1'], ['https://id.zalo.me/keep', 'POST', 'q=1']]);
    }
  });
});

it('số nguyên quá 2^53 giữ dạng chuỗi, số khác giữ nguyên', () => {
  expect(parseJson('{"a":9007199254740993,"b":12,"c":1.5,"d":"9007199254740993","e":-9007199254740993}')).toEqual({ a: '9007199254740993', b: 12, c: 1.5, d: '9007199254740993', e: '-9007199254740993' });
});

it('ZaloHttp dùng BrowserProfile: document mở đầu không có referer (sec-fetch-site: none), CORS redirect đổi origin thành null, replaceTransport đóng bản cũ', async () => {
  const seen: Record<string, string>[] = [];
  const close1 = vi.fn();
  const close2 = vi.fn();
  const transport = {
    fetch: (_url: string, init: RequestInit): Promise<Response> => {
      seen.push(Object.fromEntries(new Headers(init.headers).entries()));
      return Promise.resolve(seen.length === 1
        ? new Response(null, { status: 302, headers: { location: 'https://chat.zalo.me/index.html' } })
        : new Response('ok'));
    },
    openSocket: () => { throw new Error('không dùng'); },
    close: close1,
  };
  const chrome = createBrowserProfile({ browser: 'chrome', os: 'windows' });
  const http = new ZaloHttp(new CookieJar(), chrome, transport);

  // Lần mở trang đầu: không gửi referer, sec-fetch-site = none
  await http.text('https://id.zalo.me/account', { kind: 'document' });
  expect(seen[0]?.['sec-ch-ua']).toBe(chrome.secChUa);
  expect(seen[0]?.referer).toBeUndefined();
  expect(seen[0]?.['sec-fetch-site']).toBe('none');
  expect(seen[0]?.['sec-fetch-mode']).toBe('navigate');
  expect(seen[1]?.['sec-fetch-site']).toBe('same-site');
  expect(http.socketHeaders('zpsid=1')['user-agent']).toBe(chrome.userAgent);

  // CORS redirect khác origin → Origin: null
  const corsSeen: Record<string, string>[] = [];
  await http.replaceTransport({
    fetch: (_u, init) => {
      corsSeen.push(Object.fromEntries(new Headers(init.headers).entries()));
      return Promise.resolve(corsSeen.length === 1
        ? new Response(null, { status: 302, headers: { location: 'https://id.zalo.me/next' } })
        : new Response('ok'));
    },
    openSocket: () => { throw new Error('không dùng'); },
    close: close2,
  });
  expect(close1).toHaveBeenCalledTimes(1);
  await http.text('https://wpa.chat.zalo.me/api/x', { kind: 'api' });
  expect(corsSeen[0]?.origin).toBe('https://chat.zalo.me');
  expect(corsSeen[1]?.origin).toBe('null');
  await http.close();
  expect(close2).toHaveBeenCalledTimes(1);
});

it('phân loại lỗi giới hạn Zalo (221/429/rate_limited), lỗi phiên (102/not_logged_in/401/403), lỗi proxy và lỗi tạm thời', () => {
  expect(isRateLimitedError(new ZaloWebError('zalo_error', { zaloCode: 221 }))).toBe(true);
  expect(isRateLimitedError(new ZaloWebError('http_status', { httpStatus: 429 }))).toBe(true);
  expect(isRateLimitedError(new ZaloWebError('rate_limited'))).toBe(true);
  expect(isRateLimitedError(new ZaloWebError('zalo_error', { zaloCode: 216 }))).toBe(false);

  expect(isAuthError(new ZaloWebError('not_logged_in'))).toBe(true);
  expect(isAuthError(new ZaloWebError('zalo_error', { zaloCode: 102 }))).toBe(true);
  expect(isAuthError(new ZaloWebError('http_status', { httpStatus: 401 }))).toBe(true);
  expect(isAuthError(new ZaloWebError('http_status', { httpStatus: 403 }))).toBe(true);
  expect(isAuthError(new ZaloWebError('network'))).toBe(false);

  expect(isProxyError(new ZaloWebError('bad_proxy'))).toBe(true);
  expect(isProxyError(new ZaloWebError('proxy_failed'))).toBe(true);
  expect(isProxyError(new ZaloWebError('proxy_auth'))).toBe(true);
  expect(isProxyError(new ZaloWebError('network'))).toBe(false);

  expect(classifyTransportError(new Error('HTTP 407 Proxy Authentication Required at http://user:pass@1.2.3.4'))).toMatchObject({ code: 'proxy_auth', transportCause: 'proxy_auth' });
  expect(classifyTransportError(new Error('ProxyConnect failed'))).toMatchObject({ code: 'proxy_failed', transportCause: 'proxy_connect' });
  expect(classifyTransportError(new Error('DNS ENOTFOUND'))).toMatchObject({ code: 'network', transportCause: 'dns' });
  expect(classifyTransportError(new Error('TLS handshake failed'))).toMatchObject({ code: 'network', transportCause: 'tls' });

  expect(isRetryableError(new ZaloWebError('network'))).toBe(true);
  expect(isRetryableError(new ZaloWebError('proxy_failed'))).toBe(true);
  expect(isRetryableError(new ZaloWebError('proxy_auth'))).toBe(false);
  expect(isRetryableError(new ZaloWebError('http_status', { httpStatus: 503 }))).toBe(true);
  expect(isRetryableError(new ZaloWebError('bad_input'))).toBe(false);
});
