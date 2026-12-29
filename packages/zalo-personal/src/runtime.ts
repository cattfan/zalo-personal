// Chẩn đoán runtime và nền tảng. Thư viện chạy trên Node.js 20.19+, Bun và Deno; lõi BoringSSL (wreq-js) chỉ có bản dựng sẵn
// cho 9 cặp hệ điều hành/CPU. Không phụ thuộc gì thêm, không ném lỗi, không đưa đường dẫn máy hay thông báo lỗi thô vào kết quả.
import process from 'node:process';
import { tryLoadWreq } from './wreq.ts';
import { hasZstd } from './zstd.ts';

export type RuntimeName = 'node' | 'bun' | 'deno' | 'unknown';

export interface RuntimeCapabilities {
  /** zstd trong node:zlib (Node 22.15+ và 23.8+, Bun, Deno): cần để mở tin cũ lấy từ điện thoại (syncFromPhone). */
  zstd: boolean;
  /** WebSocket toàn cục (Node 22+, Bun, Deno): cần cho nodeTransport. createBrowserTransport có WebSocket riêng nên không cần. */
  globalWebSocket: boolean;
  /** Có Symbol.asyncDispose: dùng được `await using` với ZaloAccountClient, ZaloAccountPool và BrowserTransport. */
  asyncDispose: boolean;
}

export interface RuntimeInfo {
  runtime: RuntimeName;
  /** Phiên bản của chính runtime đó (Bun.version, Deno.version.deno, process.versions.node); rỗng khi không rõ. */
  version: string;
  platform: NodeJS.Platform;
  arch: string;
  capabilities: RuntimeCapabilities;
}

/** Các bản dựng sẵn của wreq-js (Rust + BoringSSL). */
export const NATIVE_TARGETS = [
  'darwin-x64', 'darwin-arm64',
  'linux-x64-gnu', 'linux-arm64-gnu', 'linux-x64-musl', 'linux-arm64-musl',
  'win32-x64-msvc', 'win32-arm64-msvc',
  'android-arm64',
] as const;
export type NativeTarget = (typeof NATIVE_TARGETS)[number];

export interface PlatformSupport {
  /** Hệ điều hành/CPU này có bản dựng sẵn của wreq-js. */
  supported: boolean;
  /** Đã nạp được lõi BoringSSL: createBrowserProfile và createBrowserTransport dùng được. */
  boringSslReady: boolean;
  /** Bản dựng sẵn ứng với máy này; không có khi không được hỗ trợ. */
  target?: NativeTarget;
  runtime: RuntimeInfo;
  /** Ghi chú cho người vận hành (tiếng Anh): điều gì không dùng được ở đây và nên làm gì. */
  notes: string[];
}

const MIN_NODE: readonly [number, number, number] = [20, 19, 0];

interface RuntimeGlobals {
  Bun?: { version?: unknown };
  Deno?: { version?: { deno?: unknown } };
  WebSocket?: unknown;
}

const text = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** Runtime đang chạy và những thứ nó có sẵn. Bun và Deno cũng khai process.versions.node nên được nhận trước Node. */
export function detectRuntime(): RuntimeInfo {
  const g = globalThis as RuntimeGlobals;
  const versions = (process.versions ?? {}) as Record<string, unknown>;
  const bun = text(g.Bun?.version) ?? text(versions.bun);
  const deno = text(g.Deno?.version?.deno) ?? text(versions.deno);
  const node = text(versions.node);
  const [runtime, version]: [RuntimeName, string] = bun !== undefined ? ['bun', bun]
    : deno !== undefined ? ['deno', deno]
      : node !== undefined ? ['node', node]
        : ['unknown', ''];
  return {
    runtime,
    version,
    platform: process.platform,
    arch: process.arch,
    capabilities: {
      zstd: hasZstd(),
      globalWebSocket: typeof g.WebSocket === 'function',
      asyncDispose: typeof (Symbol as { asyncDispose?: unknown }).asyncDispose === 'symbol',
    },
  };
}

/** Bản dựng sẵn của wreq-js cho một cặp hệ điều hành/CPU (libc chỉ có nghĩa trên Linux, mặc định glibc); undefined khi không có. */
export function nativeTargetFor(platform: string, arch: string, libc?: 'gnu' | 'musl'): NativeTarget | undefined {
  if (platform === 'android') return arch === 'arm64' ? 'android-arm64' : undefined;
  if (platform === 'darwin') return arch === 'x64' ? 'darwin-x64' : arch === 'arm64' ? 'darwin-arm64' : undefined;
  if (platform === 'win32') return arch === 'x64' ? 'win32-x64-msvc' : arch === 'arm64' ? 'win32-arm64-msvc' : undefined;
  if (platform === 'linux' && (arch === 'x64' || arch === 'arm64')) return `linux-${arch}-${libc ?? 'gnu'}`;
  return undefined;
}

/** Cùng cách wreq-js chọn gói nhị phân: biến LIBC hoặc npm_config_libc, rồi tới glibc trong process.report. */
function detectLibc(): 'gnu' | 'musl' | undefined {
  if (process.platform !== 'linux') return undefined;
  try {
    const env = text(process.env.LIBC) ?? text(process.env.npm_config_libc);
    if (env !== undefined) return env.toLowerCase().includes('musl') ? 'musl' : 'gnu';
    const report = process.report?.getReport?.() as { header?: { glibcVersionRuntime?: unknown } } | undefined;
    return report?.header?.glibcVersionRuntime === undefined ? 'musl' : 'gnu';
  } catch {
    return 'gnu';
  }
}

function olderThan(version: string, min: readonly [number, number, number]): boolean {
  const parts = version.split('.').map((x) => Number.parseInt(x, 10));
  for (let i = 0; i < min.length; i++) {
    const have = parts[i] ?? 0;
    const need = min[i] ?? 0;
    if (Number.isNaN(have)) return false;
    if (have !== need) return have < need;
  }
  return false;
}

/** Nạp thử lõi BoringSSL và gọi một hàm của nó; lỗi nào cũng chỉ thành false. */
function probeBoringSsl(): boolean {
  const wreq = tryLoadWreq();
  if (wreq === undefined) return false;
  try {
    return wreq.getProfiles().length > 0;
  } catch {
    return false;
  }
}

/**
 * Máy này có chạy được lõi BoringSSL (createBrowserTransport) không, và runtime thiếu gì.
 * Không ném lỗi; gọi lúc khởi động để báo sớm thay vì hỏng giữa chừng.
 */
export function checkPlatformSupport(): PlatformSupport {
  const runtime = detectRuntime();
  const libc = detectLibc();
  const target = nativeTargetFor(runtime.platform, runtime.arch, libc);
  const notes: string[] = [];
  let boringSslReady = false;
  if (target === undefined) {
    notes.push(`No prebuilt wreq-js BoringSSL binary for ${runtime.platform}-${runtime.arch}${libc === undefined ? '' : `-${libc}`}. createBrowserTransport is unavailable here; pass nodeTransport or your own ZaloTransport.`);
  } else {
    boringSslReady = probeBoringSsl();
    if (!boringSslReady) {
      notes.push(`The wreq-js binary for ${target} did not load. Reinstall without --no-optional or --omit=optional so @wreq-js/binding-${target} is present${runtime.runtime === 'deno' ? ', and allow native addons in Deno (--allow-ffi)' : ''}.`);
    }
  }
  if (runtime.runtime === 'node' && olderThan(runtime.version, MIN_NODE)) notes.push(`Node.js ${runtime.version} is older than the supported 20.19.0.`);
  if (runtime.runtime === 'unknown') notes.push('Unrecognised JavaScript runtime: Node.js 20.19+, Bun and Deno are the supported ones.');
  if (!runtime.capabilities.zstd) notes.push('node:zlib has no zstd (added in Node.js 22.15 and 23.8): syncFromPhone fails with unsupported_runtime here.');
  if (!runtime.capabilities.globalWebSocket) notes.push('No global WebSocket (Node.js 20): nodeTransport cannot open the listener; createBrowserTransport brings its own.');
  if (!runtime.capabilities.asyncDispose) notes.push('Symbol.asyncDispose is missing: call close() instead of `await using`.');
  return { supported: target !== undefined, boringSslReady, ...(target === undefined ? {} : { target }), runtime, notes };
}
