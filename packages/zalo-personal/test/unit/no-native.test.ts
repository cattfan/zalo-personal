// Máy không nạp được lõi BoringSSL (hệ điều hành/CPU không có bản dựng sẵn, hoặc cài thiếu gói nhị phân của wreq-js):
// thư viện vẫn import được và dùng được với transport khác; phần cần BoringSSL báo unsupported_platform, không lộ thông báo lỗi thô.
import { afterEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({
  raw: 'Failed to load native module for linux-riscv64-gnu. Tried: /home/someone/secret-project/node_modules/@wreq-js/binding',
  calls: 0,
}));
vi.mock('node:module', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:module')>();
  return {
    ...actual,
    createRequire: () => {
      fake.calls++;
      return () => { throw new Error(fake.raw); };
    },
  };
});

const lib = await import('../../src/index.ts');
const { loadWreq, tryLoadWreq } = await import('../../src/wreq.ts');

afterEach(() => { vi.unstubAllGlobals(); });

const caught = (fn: () => unknown): unknown => {
  try { fn(); } catch (e) { return e; }
  return undefined;
};
const expectUnsupported = (e: unknown): void => {
  expect(e).toBeInstanceOf(lib.ZaloWebError);
  expect(e).toMatchObject({ code: 'unsupported_platform', message: 'unsupported_platform' });
  expect((e as { cause?: unknown }).cause).toBeUndefined();
  expect(String((e as Error).stack)).not.toContain('secret-project');
  expect(lib.isUnsupportedError(e)).toBe(true);
};

describe('không nạp được wreq-js', () => {
  it('import thư viện không ném; chỉ thử nạp một lần rồi nhớ', () => {
    expect(typeof lib.createBrowserTransport).toBe('function');
    expect(tryLoadWreq()).toBeUndefined();
    expect(tryLoadWreq()).toBeUndefined();
    expect(fake.calls).toBe(1);
  });

  it('loadWreq, createBrowserProfile, randomBrowserProfile và DEFAULT_CHROME_PROFILE báo unsupported_platform', () => {
    expectUnsupported(caught(() => loadWreq()));
    expectUnsupported(caught(() => lib.createBrowserProfile()));
    expectUnsupported(caught(() => lib.createBrowserProfile({ browser: 'firefox', os: 'linux' })));
    expectUnsupported(caught(() => lib.randomBrowserProfile({ seed: 'shop-1' })));
    expectUnsupported(caught(() => lib.DEFAULT_CHROME_PROFILE.userAgent));
    expectUnsupported(caught(() => ({ ...lib.DEFAULT_CHROME_PROFILE })));
    expectUnsupported(caught(() => JSON.stringify(lib.DEFAULT_CHROME_PROFILE)));
  });

  it('createBrowserTransport từ chối bằng unsupported_platform', async () => {
    let err: unknown;
    try { await lib.createBrowserTransport({ proxy: 'socks5://user:pass@127.0.0.1:1080' }); } catch (e) { err = e; }
    expectUnsupported(err);
    expect(String((err as Error).stack)).not.toContain('pass@');
  });

  it('vẫn dùng được với transport khác: ZaloHttp và ZaloAccountClient có hồ sơ sẵn + transportFactory', async () => {
    const transport = { fetch: () => Promise.resolve(new Response('{"error_code":0,"n":9007199254740993}')), openSocket: () => { throw new Error('không dùng'); } };
    const http = new lib.ZaloHttp(new lib.CookieJar(), 'UA', transport);
    expect(await http.json('https://wpa.chat.zalo.me/api/x')).toEqual({ error_code: 0, n: '9007199254740993' });

    const profile = { id: 'chrome_149', family: 'chrome', os: 'windows', userAgent: 'Mozilla/5.0 UA', acceptLanguage: 'vi-VN', acceptEncoding: 'gzip', computerName: 'Web' } as const;
    const account = await lib.ZaloAccountClient.create({ id: 'shop-1', profile, transportFactory: () => transport });
    expect(account.exportSnapshot()).toMatchObject({ version: 1, id: 'shop-1', profile });
  });

  it('checkPlatformSupport: có bản dựng cho máy này nhưng không nạp được; ghi chú bảo cài lại gói nhị phân, không lộ lỗi thô', () => {
    const s = lib.checkPlatformSupport();
    expect(s).toMatchObject({ supported: true, boringSslReady: false });
    expect(lib.NATIVE_TARGETS).toContain(s.target);
    const reinstall = `The wreq-js binary for ${String(s.target)} did not load. Reinstall without --no-optional or --omit=optional so @wreq-js/binding-${String(s.target)} is present`;
    const real = globalThis as { Bun?: unknown; Deno?: unknown };
    // Chạy bằng Deno thật thì ghi chú có thêm phần --allow-ffi.
    expect(s.notes).toContain(real.Deno === undefined ? `${reinstall}.` : `${reinstall}, and allow native addons in Deno (--allow-ffi).`);
    expect(JSON.stringify(s)).not.toContain('secret-project');

    if (real.Bun !== undefined) return; // Bun được nhận trước Deno: giả Deno trên Bun không đổi gì.
    vi.stubGlobal('Deno', { version: { deno: '2.6.0' } });
    expect(lib.checkPlatformSupport().notes.some((n) => n.endsWith(', and allow native addons in Deno (--allow-ffi).'))).toBe(true);
  });
});
