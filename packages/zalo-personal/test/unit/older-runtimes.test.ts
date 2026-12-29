// Runtime cũ hơn (Node 20, Node 22 trước 22.15): thiếu zstd trong node:zlib, thiếu WebSocket toàn cục,
// reviver của JSON.parse không nhận văn bản gốc. Thư viện vẫn import được; chỗ nào cần thứ còn thiếu thì báo rõ, không ném ReferenceError.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:zlib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:zlib')>();
  return { ...actual, zstdDecompress: undefined, zstdDecompressSync: undefined, zstdCompress: undefined, zstdCompressSync: undefined };
});

const lib = await import('../../src/index.ts');
const { hasZstd, unzstd } = await import('../../src/zstd.ts');
const { quoteUnsafeIntegers } = await import('../../src/json.ts');

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('không có zstd trong node:zlib', () => {
  it('import không ném; hasZstd là false; giải nén báo unsupported_runtime', async () => {
    expect(hasZstd()).toBe(false);
    await expect(unzstd(Buffer.from([0x28, 0xb5, 0x2f, 0xfd]), 1024)).rejects.toMatchObject({ code: 'unsupported_runtime' });
  });

  it('detectRuntime và checkPlatformSupport báo thiếu zstd', () => {
    expect(lib.detectRuntime().capabilities.zstd).toBe(false);
    expect(lib.checkPlatformSupport().notes).toContain('node:zlib has no zstd (added in Node.js 22.15 and 23.8): syncFromPhone fails with unsupported_runtime here.');
  });
});

describe('không có WebSocket toàn cục', () => {
  it('nodeTransport.openSocket báo unsupported_runtime thay vì ReferenceError', () => {
    vi.stubGlobal('WebSocket', undefined);
    let err: unknown;
    try { lib.nodeTransport.openSocket('wss://ws1-msg.chat.zalo.me/', {}); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(lib.ZaloWebError);
    expect(err).toMatchObject({ code: 'unsupported_runtime' });
    expect(lib.isUnsupportedError(err)).toBe(true);
    expect(lib.isRetryableError(err)).toBe(false);
  });

  it('ReconnectingListener dừng hẳn (closed), không nối lại mãi và không coi là hết phiên', () => {
    vi.stubGlobal('WebSocket', undefined);
    const session = {
      http: new lib.ZaloHttp(new lib.CookieJar(), 'UA', lib.nodeTransport),
      socketUrls: ['wss://ws1-msg.chat.zalo.me/', 'wss://ws2-msg.chat.zalo.me/'],
      api: { type: 30, version: 695 },
    } as unknown as import('../../src/session.ts').ZaloSession;
    const refreshErrors: unknown[] = [];
    const onReconnecting = vi.fn();
    const onSessionExpired = vi.fn();
    const rl = new lib.ReconnectingListener(session, { onMessages: () => undefined, onClosed: () => undefined }, { onRefreshError: (e) => { refreshErrors.push(e); }, onReconnecting, onSessionExpired });
    rl.start();
    expect(rl.state).toBe('closed');
    expect(refreshErrors).toHaveLength(1);
    expect(refreshErrors[0]).toMatchObject({ code: 'unsupported_runtime' });
    expect(onReconnecting).not.toHaveBeenCalled();
    expect(onSessionExpired).not.toHaveBeenCalled();
    rl.stop();
  });
});

describe('JSON.parse không đưa văn bản gốc cho reviver (Node 20)', () => {
  it('quoteUnsafeIntegers chỉ bọc số nguyên vượt 2^53 nằm ngoài chuỗi', () => {
    expect(quoteUnsafeIntegers('{"a":9007199254740993,"b":12,"c":1.5,"d":"9007199254740993","e":-9007199254740993}'))
      .toBe('{"a":"9007199254740993","b":12,"c":1.5,"d":"9007199254740993","e":"-9007199254740993"}');
    expect(quoteUnsafeIntegers('[9007199254740991,9007199254740992,-9007199254740991,-9007199254740992]'))
      .toBe('[9007199254740991,"9007199254740992",-9007199254740991,"-9007199254740992"]');
    expect(quoteUnsafeIntegers(String.raw`["\"12345678901234567890\"","a\\",12345678901234567890,"\\\"9007199254740993"]`))
      .toBe(String.raw`["\"12345678901234567890\"","a\\","12345678901234567890","\\\"9007199254740993"]`);
    // Số thực, số mũ: không phải mã, giữ nguyên như reviver.
    expect(quoteUnsafeIntegers('[1e400,12345678901234567890.5,-12345678901234567890e2,0,-0]')).toBe('[1e400,12345678901234567890.5,-12345678901234567890e2,0,-0]');
    const plain = '{"a":[1,2,{"b":"c"}],"t":true,"n":null}';
    expect(quoteUnsafeIntegers(plain)).toBe(plain);
  });

  it('cùng kết quả với cách dùng văn bản gốc trên mọi tài liệu sinh ngẫu nhiên', () => {
    let seed = 0x2f6b_1d35;
    const rnd = (n: number): number => { seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0; return seed % n; };
    const big = (): string => `${rnd(2) === 0 ? '-' : ''}${9_007_199_254_740_992n + BigInt(rnd(1_000_000_000))}${rnd(3) === 0 ? String(rnd(10)) : ''}`;
    const str = (): string => JSON.stringify(['', 'a"b', 'c\\', '12345678901234567890', '\\"9007199254740993', 'ừ 🙂', '\u0000', '{"x":9007199254740993}'][rnd(8)]);
    const value = (depth: number): string => {
      const pick = rnd(depth > 3 ? 6 : 8);
      if (pick === 0) return big();
      if (pick === 1) return String(rnd(1_000_000) - 500_000);
      if (pick === 2) return `${rnd(1000)}.${rnd(1000)}e${rnd(40) - 20}`;
      if (pick === 3) return str();
      if (pick === 4) return ['true', 'false', 'null'][rnd(3)] ?? 'null';
      if (pick === 5) return String(Number.MAX_SAFE_INTEGER - rnd(3));
      if (pick === 6) return `[${Array.from({ length: rnd(4) }, () => value(depth + 1)).join(', ')}]`;
      return `{${Array.from({ length: rnd(4) }, (_, i) => `"k${i}" : ${value(depth + 1)}`).join(',')}}`;
    };
    const withSource = (text: string): unknown => JSON.parse(text, ((_k: string, v: unknown, ctx?: { source?: string }) => (typeof v === 'number' && !Number.isSafeInteger(v) && ctx?.source !== undefined && /^-?\d+$/.test(ctx.source) ? ctx.source : v)) as Parameters<typeof JSON.parse>[1]);
    let probe = false;
    JSON.parse('1', ((_k: string, v: unknown, ctx?: { source?: string }) => { probe = ctx?.source === '1'; return v; }) as Parameters<typeof JSON.parse>[1]);
    for (let i = 0; i < 400; i++) {
      const text = value(0);
      const expected = probe ? withSource(text) : undefined;
      const got = JSON.parse(quoteUnsafeIntegers(text));
      if (probe) expect(got, text).toEqual(expected);
    }
  });

  it('không có JSON.rawJSON: numericId + stringifyJson vẫn ghi mã lớn ở dạng số, đúng như bản có rawJSON', async () => {
    const native = (JSON as { rawJSON?: (t: string) => unknown }).rawJSON;
    const value = (n: (id: string) => unknown) => ({ a: n('9007199254740993'), b: [n('12'), n('0')], c: 'x', d: '"9007199254740993"', e: { f: n('123456789012345678901234567890') } });
    const expected = '{"a":9007199254740993,"b":[12,0],"c":"x","d":"\\"9007199254740993\\"","e":{"f":123456789012345678901234567890}}';
    if (native !== undefined) {
      const modern = await import('../../src/json.ts');
      expect(modern.stringifyJson(value(modern.numericId))).toBe(expected);
    }
    Reflect.deleteProperty(JSON, 'rawJSON');
    try {
      vi.resetModules();
      const old = await import('../../src/json.ts');
      expect(old.stringifyJson(value(old.numericId))).toBe(expected);
      // Lỡ đi qua JSON.stringify thường: không mất chữ số, chỉ thành chuỗi.
      expect(JSON.stringify({ id: old.numericId('9007199254740993') })).toBe('{"id":"9007199254740993"}');
      expect(old.stringifyJson({ s: 'không có mã nào', n: 1 })).toBe('{"s":"không có mã nào","n":1}');
      expect(() => old.numericId('12a')).toThrow('bad_input');
      expect(() => old.numericId('')).toThrow('bad_input');
    } finally {
      if (native !== undefined) Object.defineProperty(JSON, 'rawJSON', { value: native, writable: true, configurable: true, enumerable: false });
    }
  });

  it('parseJson tự chuyển sang cách bọc số khi reviver không nhận văn bản gốc', async () => {
    const original = JSON.parse.bind(JSON);
    vi.spyOn(JSON, 'parse').mockImplementation(((text: string, reviver?: (this: unknown, k: string, v: unknown) => unknown) =>
      (reviver === undefined ? original(text) : original(text, function (this: unknown, k: string, v: unknown) { return reviver.call(this, k, v); }))) as typeof JSON.parse);
    vi.resetModules();
    const fresh = await import('../../src/json.ts');
    expect(fresh.parseJson('{"a":9007199254740993,"b":12,"c":1.5,"d":"x","e":-9007199254740993,"f":[9007199254740995]}'))
      .toEqual({ a: '9007199254740993', b: 12, c: 1.5, d: 'x', e: '-9007199254740993', f: ['9007199254740995'] });
  });
});
