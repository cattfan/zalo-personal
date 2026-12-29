import { createHash } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBrowserTransport, redactProxyUrl, validateProxyUrl } from '../../src/browser-transport.ts';
import { ZaloWebError } from '../../src/errors.ts';
import { buildRequestHeaders, buildSocketHeaders, createBrowserProfile, type BrowserFamily, type BrowserOs } from '../../src/profile.ts';

interface Captured {
  ws?: boolean;
  url: string;
  method: string;
  headerOrder: string[];
  headers: Record<string, string>;
  body: Buffer;
}

const FORBIDDEN_WS_HEADERS = [
  'accept',
  'sec-fetch-mode',
  'sec-fetch-dest',
  'sec-fetch-site',
  'sec-fetch-user',
  'sec-ch-ua',
  'sec-ch-ua-mobile',
  'sec-ch-ua-platform',
  'upgrade-insecure-requests',
  'priority',
  'te',
];

describe('đường ra mạng wreq-js (TLS/HTTP2/WebSocket trình duyệt)', () => {
  const captured: Captured[] = [];
  let server: http.Server;
  let port = 0;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const headers: Record<string, string> = {};
        const headerOrder: string[] = [];
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
          const k = req.rawHeaders[i];
          const v = req.rawHeaders[i + 1];
          if (k !== undefined && v !== undefined) {
            const low = k.toLowerCase();
            headerOrder.push(low);
            headers[low] = v;
          }
        }
        captured.push({ url: req.url ?? '', method: req.method ?? '', headerOrder, headers, body: Buffer.concat(chunks) });
        if (req.url === '/redirect') {
          res.writeHead(302, { location: '/done', 'set-cookie': ['a=1; Path=/', 'b=2; Path=/'] });
          res.end();
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': ['s=ok; Path=/'] });
        res.end(JSON.stringify({ ok: true }));
      });
    });

    server.on('upgrade', (req, socket) => {
      const key = req.headers['sec-websocket-key'] ?? '';
      const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
      const headers: Record<string, string> = {};
      const headerOrder: string[] = [];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const k = req.rawHeaders[i];
        const v = req.rawHeaders[i + 1];
        if (k !== undefined && v !== undefined) {
          const low = k.toLowerCase();
          headerOrder.push(low);
          headers[low] = v;
        }
      }
      captured.push({ ws: true, url: req.url ?? '', method: 'UPGRADE', headerOrder, headers, body: Buffer.alloc(0) });
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n'
        + 'Upgrade: websocket\r\n'
        + 'Connection: Upgrade\r\n'
        + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );
      if (req.url === '/ws-stay') {
        socket.on('data', () => { socket.end(); });
        return;
      }
      socket.write(Buffer.from([0x82, 0x04, 1, 2, 3, 4]));
      socket.on('data', () => {
        socket.write(Buffer.from([0x88, 0x02, 0x03, 0xe8]));
        socket.end();
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('gửi đúng vị trí header Chrome trên API, URLSearchParams không bị đẩy Content-Type sau cookie, FormData không đứng index 0', async () => {
    const profile = createBrowserProfile({ browser: 'chrome', os: 'windows' });
    const transport = await createBrowserTransport({ profile });
    try {
      const apiHeaders = buildRequestHeaders(profile, new URL('https://wpa.chat.zalo.me/api/test'), {
        kind: 'api',
        origin: 'https://chat.zalo.me',
        referer: 'https://chat.zalo.me/',
        cookie: 'zpsid=1',
      });
      const r1 = await transport.fetch(`http://127.0.0.1:${port}/redirect`, { method: 'GET', redirect: 'manual', headers: apiHeaders });
      expect(r1.status).toBe(302);
      expect(r1.headers.get('location')).toBe('/done');
      expect(r1.headers.getSetCookie()).toEqual(['a=1; Path=/', 'b=2; Path=/']);
      await r1.body?.cancel();

      const first = captured.at(-1);
      expect(first?.headers['sec-ch-ua']).toBe(profile.secChUa);
      expect(first?.headers['sec-fetch-mode']).toBe('cors');
      expect(first?.headers['upgrade-insecure-requests']).toBeUndefined();

      // Lần gọi thứ hai không kèm cookie cũ từ transport, và content-type nằm trước user-agent/cookie
      const apiNoCookie = buildRequestHeaders(profile, new URL('https://wpa.chat.zalo.me/api/form'), {
        kind: 'api',
        origin: 'https://chat.zalo.me',
        referer: 'https://chat.zalo.me/',
      });
      const r2 = await transport.fetch(`http://127.0.0.1:${port}/form`, {
        method: 'POST',
        redirect: 'manual',
        headers: apiNoCookie,
        body: new URLSearchParams({ params: 'xyz' }),
      });
      expect(r2.status).toBe(200);
      expect(await r2.text()).toBe('{"ok":true}');
      const second = captured.at(-1);
      expect(second?.headers.cookie).toBeUndefined();
      expect(second?.body.toString('utf8')).toBe('params=xyz');
      expect(second?.headerOrder.indexOf('content-type')).toBeGreaterThan(0);
      expect(second?.headerOrder.indexOf('content-type')).toBeLessThan(second!.headerOrder.indexOf('user-agent'));

      // Upload FormData dùng boundary WebKit, không lộ undici, và content-type không đứng index 0
      const form = new FormData();
      form.append('chunkContent', new Blob([Buffer.from('payload-data')], { type: 'application/octet-stream' }), 'anh.jpg');
      const r3 = await transport.fetch(`http://127.0.0.1:${port}/upload`, {
        method: 'POST',
        redirect: 'manual',
        headers: apiHeaders,
        body: form,
      });
      expect(r3.status).toBe(200);
      await r3.text();
      const third = captured.at(-1);
      expect(third?.headers['content-type']).toMatch(/^multipart\/form-data; boundary=----WebKitFormBoundary/);
      expect(third?.headers['content-type']).not.toContain('undici');
      expect(third?.headerOrder.indexOf('content-type')).toBeGreaterThan(0);
      expect(third?.headerOrder.indexOf('content-type')).toBeLessThan(third!.headerOrder.indexOf('user-agent'));
      expect(third?.body.toString('utf8')).toContain('payload-data');

      // Thân request không hỗ trợ (Blob) phải báo lỗi rõ bad_input thay vì bỏ im lặng
      await expect(transport.fetch(`http://127.0.0.1:${port}/blob`, { method: 'POST', body: new Blob(['abc']) }))
        .rejects.toMatchObject({ code: 'bad_input' });
    } finally {
      await transport.close();
    }
  });

  it.each<[BrowserFamily, BrowserOs]>([
    ['chrome', 'windows'],
    ['edge', 'windows'],
    ['firefox', 'windows'],
    ['safari', 'macos'],
  ])('WebSocket upgrade (%s/%s) hoàn toàn SẠCH 10 header điều hướng HTML và nhận đúng khung nhị phân', async (browser, os) => {
    const profile = createBrowserProfile({ browser, os });
    const transport = await createBrowserTransport({ profile });
    try {
      const ws = transport.openSocket(`ws://127.0.0.1:${port}/ws-${browser}`, buildSocketHeaders(profile, 'zpsid=test123'));
      const log = await new Promise<unknown[]>((resolve) => {
        const events: unknown[] = [];
        ws.addEventListener('open', () => { events.push('open'); ws.send(Buffer.from([9, 8])); });
        ws.addEventListener('message', (e) => {
          events.push(e.data instanceof ArrayBuffer ? [...new Uint8Array(e.data)] : typeof e.data);
        });
        ws.addEventListener('close', (e) => { events.push(['close', e.code]); resolve(events); });
      });
      expect(log).toEqual(['open', [1, 2, 3, 4], ['close', 1000]]);
      const upgrade = captured.find((c) => c.ws === true && c.url === `/ws-${browser}`);
      expect(upgrade).toBeDefined();
      expect(upgrade?.headers.origin).toBe('https://chat.zalo.me');
      expect(upgrade?.headers.cookie).toBe('zpsid=test123');
      expect(upgrade?.headers['user-agent']).toBe(profile.userAgent);
      for (const forbidden of FORBIDDEN_WS_HEADERS) {
        expect(upgrade?.headers[forbidden], `${browser} WS không được mang header ${forbidden}`).toBeUndefined();
      }
    } finally {
      await transport.close();
    }
  });

  it('kiểm tra proxy URL, che mật khẩu proxy, transport.close() đóng cả WS đang mở và chặn gọi mới', async () => {
    expect(validateProxyUrl('socks5://u:secret@1.2.3.4:1080')).toBe('socks5://u:secret@1.2.3.4:1080');
    expect(validateProxyUrl('socks5h://1.2.3.4:1080')).toBe('socks5h://1.2.3.4:1080');
    expect(validateProxyUrl('http://1.2.3.4:8080')).toBe('http://1.2.3.4:8080/');
    expect(redactProxyUrl('http://alice:my-secret-pass@1.2.3.4:8080')).toBe('http://***:***@1.2.3.4:8080/');

    const bad = (() => {
      try { validateProxyUrl('ftp://alice:my-secret-pass@1.2.3.4:21'); } catch (e) { return e; }
      return undefined;
    })();
    expect(bad).toBeInstanceOf(ZaloWebError);
    expect((bad as ZaloWebError).code).toBe('bad_proxy');
    expect(String(bad)).not.toContain('my-secret-pass');

    const t = await createBrowserTransport({ browser: 'firefox', os: 'windows' });
    const ws = t.openSocket(`ws://127.0.0.1:${port}/ws-stay`, buildSocketHeaders(t.profile, ''));
    await new Promise<void>((res) => ws.addEventListener('open', () => res()));
    await t.close();
    await expect(t.fetch(`http://127.0.0.1:${port}/x`, {})).rejects.toMatchObject({ code: 'closed' });
    expect(() => t.openSocket(`ws://127.0.0.1:${port}/ws`, {})).toThrow('closed');

    // Lỗi kết nối proxy chết phải phân loại thành proxy_failed và KHÔNG lộ mật khẩu proxy
    const deadProxy = await createBrowserTransport({ browser: 'chrome', os: 'windows', proxy: 'http://secretUser:secretPass@127.0.0.1:1', connectTimeoutMs: 500 });
    expect(deadProxy.proxyRedacted).toBe('http://***:***@127.0.0.1:1/');
    try {
      const err = await deadProxy.fetch('https://chat.zalo.me/', { signal: AbortSignal.timeout(3_000) }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ZaloWebError);
      expect(['proxy_failed', 'network', 'timeout']).toContain((err as ZaloWebError).code);
      expect(String(err)).not.toContain('secretPass');
      expect(String(err)).not.toContain('secretUser');
    } finally {
      await deadProxy.close();
    }
  });
});
