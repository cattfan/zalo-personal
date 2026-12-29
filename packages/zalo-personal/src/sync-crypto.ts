// Mã hoá của phần lấy tin từ điện thoại. Zalo không công bố cách mã hoá này: Zalo Web tải một mô-đun WebAssembly về làm việc đó, và ta dùng đúng mô-đun ấy.
// Mô-đun chạy trong hộp kín: nó chỉ có bộ nhớ của chính nó và số ngẫu nhiên. Không có mạng, tệp, biến môi trường, process hay cookie, và chuỗi mã JavaScript nó đưa ra không bao giờ được chạy.
import { randomFillSync } from 'node:crypto';
import { ZaloWebError } from './errors.ts';
import type { ZaloHttp } from './http.ts';

export interface SyncKeys { publicKey: Uint8Array; privateKey: Uint8Array }
export interface SyncCrypto {
  /** true nếu mô-đun WASM từng dừng đột ngột (trap): không nên dùng lại thực thể này nữa, hãy dựng thực thể mới. */
  readonly trapped: boolean;
  newKeys(): SyncKeys;
  /** Mở phần đầu: ra khoá phiên để mở các phần sau, và có thể có sẵn dữ liệu. */
  openHeader(sealed: Uint8Array, identity: SyncKeys, ephemeralPrivate: Uint8Array): { plain: Uint8Array; session: Uint8Array };
  open(sealed: Uint8Array, session: Uint8Array): Uint8Array;
}
/** Vì sao mô-đun không chạy được, hoặc nó kêu gì; không có nội dung tin. Chỉ kịch bản chạy thử dùng. */
export type SyncNote = (text: string) => void;

const EXPORTS = {
  stack: '__wbindgen_add_to_stack_pointer',
  keys: 'zprotoEd25519GenerateKeyPair', keysPublic: 'zprotoed25519keypair_publicKey', keysPrivate: 'zprotoed25519keypair_privateKey', keysFree: '__wbg_zprotoed25519keypair_free',
  header: 'zprotoSync2DecryptMetadata', headerPlain: 'zprotosyncmetadatadecrypted_plaintext', headerSession: 'zprotosyncmetadatadecrypted_sessionRecord', headerFree: '__wbg_zprotosyncmetadatadecrypted_free',
  message: 'zprotoSync2DecryptMessage', messagePlain: 'zprotosyncmessagedecrypted_plaintext', messageFree: '__wbg_zprotosyncmessagedecrypted_free',
} as const;
/**
 * Hàm cấp phát và báo lỗi: tên chỉ là số thứ tự, và Zalo dựng lại mô-đun là số đổi (đã đổi ngày 2026-12-21), nên nhận ra bằng số tham số.
 * fail(lỗi), malloc(cỡ, canh lề), free(chỗ, cỡ, canh lề); realloc có bốn tham số và ta không dùng.
 */
const HELPERS = { fail: 1, malloc: 2, free: 3 } as const;
/** Phần đầu: chỗ trả lời, bốn cặp (chỗ, cỡ), rồi một hoặc hai cặp tuỳ chọn mà Zalo Web không gửi. */
const HEADER_ARGS = [11, 13];
type Exports = Record<keyof typeof EXPORTS | keyof typeof HELPERS, (...args: number[]) => number>;

/** Thứ duy nhất của bên ngoài mà mô-đun với tới: "đối tượng toàn cục" chỉ có crypto, và hàm trả về nó. */
const CRYPTO = Object.freeze({});
const SCOPE = Object.freeze({ crypto: CRYPTO });
const returnScope = (): typeof SCOPE => SCOPE;

// Kiểu của lib Node chưa khai WebAssembly; chỉ khai phần dùng tới.
interface WasmApi {
  Module: { new (bytes: Uint8Array): object; imports(m: object): { module: string; name: string; kind: string }[] };
  Instance: new (m: object, imports: object) => { exports: Record<string, unknown> };
  Memory: new (d: { initial: number }) => { readonly buffer: ArrayBuffer };
}
const WASM = (globalThis as unknown as { WebAssembly: WasmApi }).WebAssembly;

/** Dựng mô-đun. Phần nối này là bản viết lại của mã wasm-bindgen sinh ra trong Zalo Web, chỉ giữ thứ việc lấy tin cần. */
export function instantiateSyncCrypto(bytes: Uint8Array, note?: SyncNote): SyncCrypto {
  const changed = (why: string): ZaloWebError => { note?.(why); return new ZaloWebError('sync_module_changed'); };

  // Bảng đối tượng JS mà mô-đun gọi bằng số. 132 ô đầu là cố định.
  const heap: unknown[] = [...new Array<undefined>(129), null, true, false];
  let nextFree = heap.length;
  const get = (i: number): unknown => heap[i];
  const put = (v: unknown): number => {
    if (nextFree === heap.length) heap.push(heap.length + 1);
    const i = nextFree;
    nextFree = heap[i] as number;
    heap[i] = v;
    return i;
  };
  const take = (i: number): unknown => {
    const v = heap[i];
    if (i >= 132) { heap[i] = nextFree; nextFree = i; }
    return v;
  };

  const bytesAt = (ptr: number, len: number): Uint8Array => new Uint8Array(memory.buffer, ptr >>> 0, len >>> 0);
  const textAt = (ptr: number, len: number): string => Buffer.from(bytesAt(ptr, len)).toString('utf8');
  const lend = (data: Uint8Array): [number, number] => {
    const ptr = wasm.malloc(data.length, 1) >>> 0;
    bytesAt(ptr, data.length).set(data);
    return [ptr, data.length];
  };
  const guard = (run: () => number): number => {
    try { return run(); } catch (e) { wasm.fail(put(e)); return 0; }
  };
  const refuse = (what: string) => (): number => guard(() => { note?.(`mô-đun đòi ${what}`); throw new Error('refused'); });
  const random = (i: number): void => { const a = get(i); if (a instanceof Uint8Array) randomFillSync(a); };
  const nothing = (): number => put(undefined);

  // wasm-bindgen gắn sau tên mỗi hàm một chuỗi băm của chữ ký; mấy hàm "new", "set" trùng tên nên phải phân biệt bằng chuỗi đó.
  type Import = (...args: number[]) => number | boolean | undefined;
  const as = (run: (...args: number[]) => void): Import => (...args) => { run(...args); return undefined; };
  const imports: Record<string, Import> = {
    __wbg_new_405e22f390576ce2: () => put(Object.create(null)),
    __wbg_new_78feb108b6472713: () => put([]),
    __wbg_new_8a6f238a6ece86ea: () => put(new Error()),
    __wbg_new_a12002a7f91c75be: (a = 0) => put(new Uint8Array(get(a) as ArrayBuffer)),
    __wbg_set_3f1d0b984ed272ed: as((a = 0, b = 0, c = 0) => { const [o, k, v] = [get(a), take(b), take(c)]; if (typeof o === 'object' && o !== null) Reflect.set(o, String(k), v); }),
    __wbg_set_65595bdd868b3009: as((a = 0, b = 0, c = 0) => { (get(a) as Uint8Array).set(get(b) as Uint8Array, c >>> 0); }),
    // Gọi hàm: chỉ hàm trả về SCOPE là chạy được, vì mô-đun không cầm được hàm nào khác.
    __wbg_call_672a4d21634d4a24: (a = 0) => (get(a) === returnScope ? put(SCOPE) : refuse('gọi một hàm lạ')()),
    __wbg_call_7cccdd69e0791ae2: refuse('gọi một hàm có tham số'),
    __wbg_apply: refuse('gọi một hàm có danh sách tham số'),
    __wbg_newnoargs: (p = 0, n = 0) => (textAt(p, n) === 'return this' ? put(returnScope) : refuse('chạy mã JavaScript')()),
    __wbg_require: refuse('nạp một thư viện của Node'),
    __wbg_buffer: (a = 0) => put((get(a) as { buffer: unknown }).buffer),
    __wbg_crypto: (a = 0) => put(get(a) === SCOPE ? CRYPTO : undefined),
    __wbg_msCrypto: nothing, __wbg_node: nothing, __wbg_process: nothing, __wbg_versions: nothing,
    __wbg_getRandomValues: as((_a, b = 0) => { random(b); }),
    __wbg_randomFillSync: as((_a, b = 0) => { random(b); take(b); }),
    __wbg_error: as((p = 0, n = 0) => { note?.(textAt(p, n).slice(0, 500)); wasm.free(p, n, 1); }),
    __wbg_newwithbyteoffsetandlength: (a = 0, b = 0, c = 0) => put(new Uint8Array(get(a) as ArrayBuffer, b >>> 0, c >>> 0)),
    __wbg_newwithlength: (n = 0) => put(new Uint8Array(n >>> 0)),
    __wbg_subarray: (a = 0, b = 0, c = 0) => put((get(a) as Uint8Array).subarray(b >>> 0, c >>> 0)),
    __wbg_push: (a = 0, b = 0) => (get(a) as unknown[]).push(get(b)),
    __wbg_stack: as((ret = 0) => { new DataView(memory.buffer).setInt32(ret, 1, true); new DataView(memory.buffer).setInt32(ret + 4, 0, true); }),
    __wbg_static_accessor_GLOBAL: () => 0,
    __wbg_static_accessor_GLOBAL_THIS: () => put(SCOPE),
    __wbg_static_accessor_SELF: () => 0,
    __wbg_static_accessor_WINDOW: () => 0,
    __wbindgen_is_function: (a = 0) => typeof get(a) === 'function',
    __wbindgen_is_object: (a = 0) => typeof get(a) === 'object' && get(a) !== null,
    __wbindgen_is_string: (a = 0) => typeof get(a) === 'string',
    __wbindgen_is_undefined: (a = 0) => get(a) === undefined,
    __wbindgen_memory: () => put(memory),
    __wbindgen_number_new: (n = 0) => put(n),
    __wbindgen_object_clone_ref: (a = 0) => put(get(a)),
    __wbindgen_object_drop_ref: as((a = 0) => { take(a); }),
    __wbindgen_error_new: (p = 0, n = 0) => put(new Error(textAt(p, n))),
    __wbindgen_string_new: (p = 0, n = 0) => put(textAt(p, n)),
    __wbindgen_throw: (p = 0, n = 0) => { note?.(textAt(p, n).slice(0, 500)); throw new Error('wasm'); },
  };

  // Chuẩn hoá tên import kiểu mới của wasm-bindgen (vd: __wbg_new_with_length_..., __wbg___wbindgen_throw_...) nhưng vẫn khóa chặt danh sách cho phép,
  // và giữ so khớp hash chính xác cho các tên đa nghĩa (new/set/call).
  const normalizedImports = new Map<string, Import>();
  const normalizeName = (s: string): string => s.replace(/_[0-9a-f]{16}$/, '').replace(/^__wbg_(?=_*wbindgen)/, '').replace(/_/g, '').toLowerCase();
  const EXACT_ONLY = new Set(['new', 'set', 'call']);
  for (const [k, fn] of Object.entries(imports)) {
    const stripped = k.replace(/_[0-9a-f]{16}$/, '');
    const stem = stripped.replace(/^__wbg_/, '');
    if (!EXACT_ONLY.has(stem)) normalizedImports.set(normalizeName(k), fn);
  }

  let module: object;
  try { module = new WASM.Module(bytes); } catch { throw changed('không phải WebAssembly'); }
  const wanted: Record<string, Record<string, Import>> = {};
  for (const { module: from, name, kind } of WASM.Module.imports(module)) {
    const stripped = name.replace(/_[0-9a-f]{16}$/, '');
    const exactOnly = EXACT_ONLY.has(stripped.replace(/^__wbg_/, ''));
    const known = kind !== 'function'
      ? undefined
      : Object.hasOwn(imports, name)
        ? imports[name]
        : exactOnly
          ? undefined
          : (imports[stripped] ?? normalizedImports.get(normalizeName(name)));
    if (known === undefined) throw changed(`mô-đun cần ${from}.${name}`);
    (wanted[from] ??= {})[name] = known;
  }
  const raw = new WASM.Instance(module, wanted).exports;
  if (!(raw.memory instanceof WASM.Memory)) throw changed('mô-đun không đưa ra bộ nhớ');
  const memory = raw.memory;
  const numbered = Object.entries(raw).flatMap(([name, f]) => (/^__wbindgen_export_\d+$/.test(name) && typeof f === 'function' ? [f] : []));
  const wasm = Object.fromEntries([
    ...Object.entries(EXPORTS).map(([k, name]) => {
      const f = raw[name];
      if (typeof f !== 'function') throw changed(`mô-đun thiếu ${name}`);
      return [k, f] as const;
    }),
    ...Object.entries(HELPERS).map(([k, args]) => {
      const found = numbered.filter((f) => f.length === args);
      if (found.length !== 1) throw changed(`mô-đun có ${found.length} hàm ${k}`);
      return [k, found[0]] as const;
    }),
  ]) as Exports;
  if (!HEADER_ARGS.includes(wasm.header.length)) throw changed(`phần đầu nhận ${wasm.header.length} tham số`);

  let trapped = false;
  /** Gọi một hàm trả về "con trỏ hoặc lỗi" qua vùng trả lời trên ngăn xếp, đọc kết quả rồi trả bộ nhớ. */
  const run = <T>(call: (ret: number) => void, read: (ptr: number) => T, free: (ptr: number, own: number) => number): T => {
    if (trapped) {
      note?.('mô-đun đã dừng đột ngột trước đó');
      throw new ZaloWebError('sync_decrypt');
    }
    const ret = wasm.stack(-16);
    let ptr: number;
    let trap = false;
    try {
      try { call(ret); } catch (e) {
        trapped = true;
        trap = true;
        note?.(`mô-đun dừng đột ngột: ${e instanceof Error ? e.message : ''}`);
        throw new ZaloWebError('sync_decrypt');
      }
      const view = new DataView(memory.buffer);
      if (view.getInt32(ret + 8, true) !== 0) {
        const thrown = take(view.getInt32(ret + 4, true));
        note?.(`mô-đun báo lỗi: ${(typeof thrown === 'string' ? thrown : thrown instanceof Error ? thrown.message : JSON.stringify(thrown) ?? '').slice(0, 500)}`);
        throw new ZaloWebError('sync_decrypt');
      }
      ptr = view.getInt32(ret, true) >>> 0;
    } finally {
      if (!trap) wasm.stack(16);
    }
    try { return read(ptr); } finally { free(ptr, 0); }
  };
  // Bản sao: mảng gốc có thể nằm trong bộ nhớ của mô-đun và bị ghi đè ở lần gọi sau.
  const result = (handle: number): Uint8Array => {
    const v = take(handle);
    if (!(v instanceof Uint8Array)) throw new ZaloWebError('sync_decrypt');
    return v.slice();
  };

  return {
    get trapped() { return trapped; },
    newKeys: () => run((r) => { wasm.keys(r); }, (p) => ({ publicKey: result(wasm.keysPublic(p)), privateKey: result(wasm.keysPrivate(p)) }), wasm.keysFree),
    openHeader: (sealed, id, priv) => run((r) => { wasm.header(r, ...lend(sealed), ...lend(id.publicKey), ...lend(id.privateKey), ...lend(priv), 0, 0, 0, 0); },
      (p) => ({ plain: result(wasm.headerPlain(p)), session: result(wasm.headerSession(p)) }), wasm.headerFree),
    open: (sealed, session) => run((r) => { wasm.message(r, ...lend(sealed), ...lend(session)); }, (p) => result(wasm.messagePlain(p)), wasm.messageFree),
  };
}

const MAX_MODULE = 16 * 1024 * 1024;

/** Tải tệp .wasm của Zalo Web dưới dạng bytes (để ZaloAccountPool cache dùng chung giữa nhiều tài khoản). */
export async function loadSyncCryptoBytes(http: ZaloHttp, note?: SyncNote): Promise<Uint8Array> {
  const find = async (url: string, name: RegExp, what: string, kind: 'document' | 'script'): Promise<string> => {
    const r = await http.text(url, { kind });
    const found = r.status < 400 ? name.exec(r.text)?.[0] : undefined;
    if (found !== undefined) return new URL(found, 'https://chat.zalo.me/').href;
    note?.(`không thấy ${what} (HTTP ${r.status})`);
    throw new ZaloWebError('sync_module_changed');
  };
  const worker = await find('https://chat.zalo.me/', /sync-v2-worker\.[0-9a-f]+\.js/, 'mã đồng bộ ở trang chính', 'document');
  const wasm = await find(worker, /libs\/libzproto_wasm_bg\.[0-9a-f]+\.wasm/, 'tệp .wasm trong mã đồng bộ', 'script');
  return http.bytes(wasm, MAX_MODULE, { kind: 'asset', timeoutMs: 60_000 });
}

/** Tải và dựng mô-đun từ Zalo Web: trang chính → mã của phần đồng bộ → tệp .wasm. */
export async function loadSyncCrypto(http: ZaloHttp, note?: SyncNote): Promise<SyncCrypto> {
  return instantiateSyncCrypto(await loadSyncCryptoBytes(http, note), note);
}
