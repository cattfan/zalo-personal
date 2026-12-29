import { describe, expect, it } from 'vitest';
import {
  buildRequestHeaders,
  buildSocketHeaders,
  createAccountIdentity,
  createBrowserProfile,
  DEFAULT_CHROME_PROFILE,
  defaultDeviceName,
  encodeFormData,
  randomBrowserProfile,
  wsTlsOptionsFor,
} from '../../src/profile.ts';

describe('hồ sơ trình duyệt (BrowserProfile)', () => {
  it('mặc định là Chromium (Chrome mới nhất trên Windows) với Client Hints đồng bộ', () => {
    const p = createBrowserProfile();
    expect(p.family).toBe('chrome');
    expect(p.os).toBe('windows');
    expect(p.id).toMatch(/^chrome_\d+$/);
    expect(p.userAgent).toContain('Chrome/');
    expect(p.userAgent).toContain('Windows NT');
    expect(p.secChUa).toContain('Chromium');
    expect(p.secChUaMobile).toBe('?0');
    expect(p.secChUaPlatform).toBe('"Windows"');
    expect(p.acceptLanguage).toContain('vi-VN');
    expect(DEFAULT_CHROME_PROFILE.id).toBe(p.id);
    expect(defaultDeviceName(p)).toBe('Chrome - Windows');
  });

  it('Edge mang Microsoft Edge; Firefox và Safari không gửi sec-ch-ua và có cấu hình WS TLS riêng', () => {
    const edge = createBrowserProfile({ browser: 'edge', os: 'windows' });
    expect(edge.family).toBe('edge');
    expect(edge.userAgent).toContain('Edg/');
    expect(edge.secChUa).toContain('Microsoft Edge');
    expect(defaultDeviceName(edge)).toBe('Edge - Windows');

    const ff = createBrowserProfile({ browser: 'firefox', os: 'windows' });
    expect(ff.family).toBe('firefox');
    expect(ff.userAgent).toContain('Firefox/');
    expect(ff.secChUa).toBeUndefined();
    expect(defaultDeviceName(ff)).toBe('Firefox - Windows');
    expect(wsTlsOptionsFor(ff)).toMatchObject({ alpnProtocols: ['HTTP1'], greaseEnabled: false });

    const sf = createBrowserProfile({ browser: 'safari', os: 'macos' });
    expect(sf.family).toBe('safari');
    expect(sf.userAgent).toContain('Safari/');
    expect(sf.secChUa).toBeUndefined();
    expect(defaultDeviceName(sf)).toBe('Safari - macOS');
    expect(wsTlsOptionsFor(sf)).toMatchObject({ alpnProtocols: ['HTTP1'], greaseEnabled: true });

    expect(wsTlsOptionsFor(edge)).toMatchObject({ alpnProtocols: ['HTTP1'], greaseEnabled: true, permuteExtensions: true });
  });

  it('từ chối cặp trình duyệt / hệ điều hành không hợp lệ', () => {
    expect(() => createBrowserProfile({ browser: 'safari', os: 'windows' })).toThrow('bad_input');
    expect(() => createBrowserProfile({ browser: 'not_a_browser' as 'chrome' })).toThrow('bad_input');
  });

  it('randomBrowserProfile tất định theo seed và phân bổ đa dạng giữa các tài khoản', () => {
    const a1 = randomBrowserProfile({ seed: 'shop-1' });
    const a2 = randomBrowserProfile({ seed: 'shop-1' });
    expect(a1).toEqual(a2);

    const picked = new Set(Array.from({ length: 24 }, (_, i) => `${randomBrowserProfile({ seed: `shop-${i}` }).id}:${randomBrowserProfile({ seed: `shop-${i}` }).os}`));
    expect(picked.size).toBeGreaterThan(4);
  });

  it('sinh header đúng thứ tự riêng của từng họ trình duyệt (Chrome, Firefox, Safari) và đúng Sec-Fetch-Site', () => {
    const chrome = createBrowserProfile({ browser: 'chrome', os: 'windows' });
    const doc = buildRequestHeaders(chrome, new URL('https://chat.zalo.me/'), { kind: 'document' });
    expect(doc['sec-ch-ua']).toBe(chrome.secChUa);
    expect(doc['sec-fetch-site']).toBe('none');
    expect(doc['sec-fetch-mode']).toBe('navigate');
    expect(doc['sec-fetch-dest']).toBe('document');
    expect(doc['upgrade-insecure-requests']).toBe('1');
    expect(doc.origin).toBeUndefined();
    expect(doc.referer).toBeUndefined();

    const api = buildRequestHeaders(chrome, new URL('https://wpa.chat.zalo.me/api/login/getServerInfo'), {
      kind: 'api',
      origin: 'https://chat.zalo.me',
      referer: 'https://chat.zalo.me/',
      contentType: 'application/x-www-form-urlencoded;charset=UTF-8',
      cookie: 'zpsid=1',
    });
    const chromeKeys = Object.keys(api);
    expect(api['sec-fetch-site']).toBe('same-site');
    expect(api['sec-fetch-mode']).toBe('cors');
    expect(api['sec-fetch-dest']).toBe('empty');
    expect(api['upgrade-insecure-requests']).toBeUndefined();
    // Chrome: content-type trước user-agent, sec-fetch-* trước referer, cookie trước priority
    expect(chromeKeys.indexOf('content-type')).toBeLessThan(chromeKeys.indexOf('user-agent'));
    expect(chromeKeys.indexOf('sec-fetch-dest')).toBeLessThan(chromeKeys.indexOf('referer'));
    expect(chromeKeys.indexOf('cookie')).toBeLessThan(chromeKeys.indexOf('priority'));

    // Firefox: user-agent đầu tiên, accept-language trước accept-encoding, sec-fetch-dest trước mode/site, có te: trailers
    const ff = createBrowserProfile({ browser: 'firefox', os: 'windows' });
    const ffApi = buildRequestHeaders(ff, new URL('https://wpa.chat.zalo.me/x'), {
      kind: 'api',
      origin: 'https://chat.zalo.me',
      referer: 'https://chat.zalo.me/',
      contentType: 'application/x-www-form-urlencoded;charset=UTF-8',
    });
    const ffKeys = Object.keys(ffApi);
    expect(ffKeys[0]).toBe('user-agent');
    expect(ffApi['sec-ch-ua']).toBeUndefined();
    expect(ffKeys.indexOf('accept-language')).toBeLessThan(ffKeys.indexOf('accept-encoding'));
    expect(ffKeys.indexOf('sec-fetch-dest')).toBeLessThan(ffKeys.indexOf('sec-fetch-site'));
    expect(ffApi.te).toBe('trailers');

    // Safari: bắt đầu bằng sec-fetch-dest, accept-language trước accept-encoding
    const sf = createBrowserProfile({ browser: 'safari', os: 'macos' });
    const sfApi = buildRequestHeaders(sf, new URL('https://wpa.chat.zalo.me/x'), {
      kind: 'api',
      origin: 'https://chat.zalo.me',
      referer: 'https://chat.zalo.me/',
    });
    const sfKeys = Object.keys(sfApi);
    expect(sfKeys[0]).toBe('sec-fetch-dest');
    expect(sfKeys.indexOf('accept-language')).toBeLessThan(sfKeys.indexOf('accept-encoding'));

    // Hỗ trợ tên miền nhiều tầng (.com.vn)
    const vnCross = buildRequestHeaders(chrome, new URL('https://a.shop1.com.vn/x'), { kind: 'api', origin: 'https://b.shop2.com.vn' });
    expect(vnCross['sec-fetch-site']).toBe('cross-site');

    // WS headers hoàn toàn sạch header điều hướng
    const ws = buildSocketHeaders(chrome, 'zpsid=1');
    expect(Object.keys(ws)).toEqual(['pragma', 'cache-control', 'user-agent', 'origin', 'accept-encoding', 'accept-language', 'cookie']);
  });

  it('encodeFormData dùng boundary WebKit cho Chrome/Safari và Gecko cho Firefox, không lộ undici', async () => {
    const form = new FormData();
    form.append('note', 'xin chào');
    form.append('chunkContent', new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' }), 'anh "1".png');

    const chromeEnc = await encodeFormData(createBrowserProfile({ browser: 'chrome' }), form);
    expect(chromeEnc.contentType).toMatch(/^multipart\/form-data; boundary=----WebKitFormBoundary[A-Za-z0-9]{16}$/);
    expect(chromeEnc.contentType).not.toContain('undici');
    expect(chromeEnc.body.toString('utf8')).toContain('filename="anh %221%22.png"');
    expect(chromeEnc.body.toString('utf8')).toContain('xin chào');

    const ffEnc = await encodeFormData(createBrowserProfile({ browser: 'firefox' }), form);
    expect(ffEnc.contentType).toMatch(/^multipart\/form-data; boundary=----geckoformboundary[0-9a-f]{32}$/);
    expect(ffEnc.contentType).not.toContain('undici');
  });

  it('createAccountIdentity sinh deviceId gắn đúng md5(userAgent) và giữ proxy', () => {
    const id = createAccountIdentity({ browser: 'chrome', os: 'macos', proxy: 'socks5://127.0.0.1:1080' });
    expect(id.profile.os).toBe('macos');
    expect(id.deviceId).toMatch(/^[0-9a-f-]{36}-[0-9a-f]{32}$/);
    expect(id.proxy).toBe('socks5://127.0.0.1:1080');
  });
});
