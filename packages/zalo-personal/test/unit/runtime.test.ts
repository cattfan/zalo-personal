// Chẩn đoán runtime/nền tảng: nhận đúng runtime đang chạy, ánh xạ đủ 9 bản dựng sẵn của wreq-js, ghi chú đúng thứ còn thiếu.
import process from 'node:process';
import * as zlib from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as lib from '../../src/index.ts';
import { checkPlatformSupport, detectRuntime, NATIVE_TARGETS, nativeTargetFor, type NativeTarget } from '../../src/runtime.ts';

/** Đổi tạm một thuộc tính của process (platform, arch, versions) rồi trả lại như cũ. */
function override(key: 'platform' | 'arch' | 'versions', value: unknown): () => void {
  const original = Object.getOwnPropertyDescriptor(process, key);
  Object.defineProperty(process, key, { configurable: true, enumerable: true, writable: true, value });
  return () => {
    if (original === undefined) Reflect.deleteProperty(process, key);
    else Object.defineProperty(process, key, original);
  };
}

afterEach(() => { vi.unstubAllGlobals(); });

/** Bộ test chạy được cả bằng Bun và Deno (vitest trên runtime đó): vài ca chỉ đúng khi runtime thật là Node. */
const real = globalThis as { Bun?: { version: string }; Deno?: { version: { deno: string } } };
const onNode = real.Bun === undefined && real.Deno === undefined;

describe('detectRuntime', () => {
  it.runIf(onNode)('nhận ra Node đang chạy test với đúng phiên bản, hệ điều hành và CPU', () => {
    const r = detectRuntime();
    expect(r).toMatchObject({ runtime: 'node', version: process.versions.node, platform: process.platform, arch: process.arch });
  });

  it('khả năng khớp với những gì runtime thật sự có', () => {
    expect(detectRuntime().capabilities).toEqual({
      zstd: typeof (zlib as Partial<typeof zlib>).zstdDecompress === 'function',
      globalWebSocket: typeof (globalThis as { WebSocket?: unknown }).WebSocket === 'function',
      asyncDispose: typeof Symbol.asyncDispose === 'symbol',
    });
  });

  it.runIf(!onNode)('chạy thật bằng Bun hoặc Deno: nhận đúng tên và phiên bản, không nhầm với Node', () => {
    const r = detectRuntime();
    if (real.Bun !== undefined) expect(r).toMatchObject({ runtime: 'bun', version: real.Bun.version });
    else expect(r).toMatchObject({ runtime: 'deno', version: real.Deno?.version.deno });
    expect(r).toMatchObject({ platform: process.platform, arch: process.arch });
  });

  // Bun khai Bun là thuộc tính không sửa được, nên chỉ giả Bun/Deno khi đang chạy bằng Node.
  it.runIf(onNode)('Bun và Deno được nhận trước Node, dù cả hai cũng khai process.versions.node', () => {
    vi.stubGlobal('Bun', { version: '1.3.4' });
    expect(detectRuntime()).toMatchObject({ runtime: 'bun', version: '1.3.4' });
    vi.unstubAllGlobals();
    vi.stubGlobal('Deno', { version: { deno: '2.6.0' } });
    expect(detectRuntime()).toMatchObject({ runtime: 'deno', version: '2.6.0' });
  });

  it('không có WebSocket toàn cục thì globalWebSocket là false', () => {
    vi.stubGlobal('WebSocket', undefined);
    expect(detectRuntime().capabilities.globalWebSocket).toBe(false);
  });

  it.runIf(onNode)('runtime lạ (không Bun, không Deno, không process.versions.node): unknown, phiên bản rỗng', () => {
    const restore = override('versions', {});
    try {
      expect(detectRuntime()).toMatchObject({ runtime: 'unknown', version: '' });
      expect(checkPlatformSupport().notes.some((n) => n.startsWith('Unrecognised JavaScript runtime'))).toBe(true);
    } finally { restore(); }
  });
});

describe('nativeTargetFor', () => {
  const cases: [string, string, 'gnu' | 'musl' | undefined, NativeTarget][] = [
    ['darwin', 'x64', undefined, 'darwin-x64'],
    ['darwin', 'arm64', undefined, 'darwin-arm64'],
    ['linux', 'x64', 'gnu', 'linux-x64-gnu'],
    ['linux', 'arm64', 'gnu', 'linux-arm64-gnu'],
    ['linux', 'x64', 'musl', 'linux-x64-musl'],
    ['linux', 'arm64', 'musl', 'linux-arm64-musl'],
    ['linux', 'x64', undefined, 'linux-x64-gnu'],
    ['win32', 'x64', undefined, 'win32-x64-msvc'],
    ['win32', 'arm64', undefined, 'win32-arm64-msvc'],
    ['android', 'arm64', undefined, 'android-arm64'],
  ];
  it.each(cases)('%s %s %s → %s', (platform, arch, libc, target) => {
    expect(nativeTargetFor(platform, arch, libc)).toBe(target);
  });

  it.each([['win32', 'ia32'], ['darwin', 'ia32'], ['linux', 'riscv64'], ['linux', 'arm'], ['linux', 'ppc64'], ['linux', 's390x'], ['linux', 'loong64'], ['android', 'x64'], ['android', 'arm'], ['freebsd', 'x64'], ['openbsd', 'arm64'], ['sunos', 'x64'], ['aix', 'ppc64']])('%s %s: không có bản dựng sẵn', (platform, arch) => {
    expect(nativeTargetFor(platform, arch, 'gnu')).toBeUndefined();
  });

  it('mỗi bản dựng trong NATIVE_TARGETS đều tới được, không thừa không thiếu', () => {
    expect(NATIVE_TARGETS).toHaveLength(9);
    expect(new Set(cases.map((c) => c[3]))).toEqual(new Set(NATIVE_TARGETS));
  });
});

describe('checkPlatformSupport', () => {
  it('máy chạy test có bản dựng sẵn: nạp được BoringSSL, không có ghi chú nào về wreq-js', () => {
    const s = checkPlatformSupport();
    expect(s.supported).toBe(true);
    expect(s.boringSslReady).toBe(true);
    expect(NATIVE_TARGETS).toContain(s.target);
    expect(s.runtime).toEqual(detectRuntime());
    expect(s.notes.filter((n) => n.includes('wreq-js'))).toEqual([]);
    // Không ném và không đổi gì: gọi lại cho cùng kết quả.
    expect(checkPlatformSupport()).toEqual(s);
  });

  it.each([['freebsd', 'x64', 'freebsd-x64'], ['win32', 'ia32', 'win32-ia32']])('%s %s: supported false, không có target, chỉ cách dùng nodeTransport', (platform, arch, label) => {
    const restore = [override('platform', platform), override('arch', arch)];
    try {
      const s = checkPlatformSupport();
      expect(s).toMatchObject({ supported: false, boringSslReady: false });
      expect('target' in s).toBe(false);
      expect(s.notes[0]).toBe(`No prebuilt wreq-js BoringSSL binary for ${label}. createBrowserTransport is unavailable here; pass nodeTransport or your own ZaloTransport.`);
    } finally { for (const r of restore.reverse()) r(); }
  });

  it('linux riscv64: ghi chú có cả libc đã dò được', () => {
    const restore = [override('platform', 'linux'), override('arch', 'riscv64')];
    try {
      expect(checkPlatformSupport().notes[0]).toMatch(/^No prebuilt wreq-js BoringSSL binary for linux-riscv64-(gnu|musl)\./);
    } finally { for (const r of restore.reverse()) r(); }
  });

  it.runIf(onNode)('Node cũ hơn 20.19.0 thì có ghi chú; 20.19.0 trở lên thì không', () => {
    for (const [node, warned] of [['20.18.3', true], ['18.20.4', true], ['20.19.0', false], ['22.0.0', false], ['26.13.0', false]] as const) {
      const restore = override('versions', { ...process.versions, node });
      try {
        expect(checkPlatformSupport().notes.includes(`Node.js ${node} is older than the supported 20.19.0.`)).toBe(warned);
      } finally { restore(); }
    }
  });

  it('thiếu WebSocket toàn cục: ghi chú bảo nodeTransport không mở được đường nghe', () => {
    vi.stubGlobal('WebSocket', undefined);
    expect(checkPlatformSupport().notes).toContain('No global WebSocket (Node.js 20): nodeTransport cannot open the listener; createBrowserTransport brings its own.');
  });
});

it('index xuất đủ phần chẩn đoán runtime', () => {
  expect(lib.detectRuntime).toBe(detectRuntime);
  expect(lib.checkPlatformSupport).toBe(checkPlatformSupport);
  expect(lib.nativeTargetFor).toBe(nativeTargetFor);
  expect(lib.NATIVE_TARGETS).toBe(NATIVE_TARGETS);
});
