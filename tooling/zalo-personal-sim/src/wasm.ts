// Mô-đun WebAssembly giả, cùng cửa vào ra với mô-đun của Zalo nhưng không mã hoá gì: "mở" một gói là trả lại chính gói đó. Đủ để thử phần nối trong packages/zalo-personal/src/sync-crypto.ts;
// cách mã hoá thật chỉ thử được với mô-đun thật (specs/019-zalo-personal, bước 0).
const leb = (n: number): number[] => { const out: number[] = []; let v = n >>> 0; do { out.push((v & 0x7f) | (v > 0x7f ? 0x80 : 0)); v >>>= 7; } while (v > 0); return out; };
const signed = (n: number): number[] => { const out: number[] = []; for (let v = n; ; ) { const b = v & 0x7f; v >>= 7; if ((v === 0 && (b & 0x40) === 0) || (v === -1 && (b & 0x40) !== 0)) { out.push(b); return out; } out.push(b | 0x80); } };
const list = (items: number[][]): number[] => [...leb(items.length), ...items.flat()];
const section = (id: number, body: number[]): number[] => [id, ...leb(body.length), ...body];
const name = (t: string): number[] => { const b = [...Buffer.from(t)]; return [...leb(b.length), ...b]; };
const type = (args: number, returns: number): number[] => [0x60, ...leb(args), ...new Array<number>(args).fill(0x7f), ...leb(returns), ...new Array<number>(returns).fill(0x7f)];

// Lệnh
const get = (i: number): number[] => [0x20, ...leb(i)];
const num = (n: number): number[] => [0x41, ...signed(n)];
const load = (i: number): number[] => [0x23, ...leb(i)];
const save = (i: number): number[] => [0x24, ...leb(i)];
const call = (i: number): number[] => [0x10, ...leb(i)];
const store = (at: number, value: number[]): number[] => [...get(0), ...value, 0x36, 0x02, ...leb(at)];
const DROP = 0x1a;

/** Số byte khoá riêng mà openHeader đòi: gửi nhầm khoá thì báo lỗi. */
const KEY = 32;
export interface FakeModule { /** Thêm một hàm mà mô-đun đòi, để thử mô-đun lạ. */ extraImport?: string; /** Bỏ một cửa ra. */ without?: string; /** Mã JavaScript mà newKeys đòi chạy. */ code?: string; /** Bản trước 2026-12-21: các hàm cấp phát mang số khác, phần đầu nhận 11 tham số. */ old?: boolean }

export function fakeSyncModule(opts: FakeModule = {}): Buffer {
  const code = opts.code ?? 'return this';
  // Kiểu: 0 ()→i32, 1 (i32)→i32, 2 (i32,i32)→i32, 3 (i32,i32,i32)→i32, 4 (i32)→(), 5 (i32,i32)→(), 6 (i32×3)→(), 7 (i32×5)→(), 8 (i32×11)→(), 9 (i32×13)→(), 10 (i32×4)→i32
  const types = [type(0, 1), type(1, 1), type(2, 1), type(3, 1), type(1, 0), type(2, 0), type(3, 0), type(5, 0), type(11, 0), type(13, 0), type(4, 1)];
  const makeError = opts.old === true ? '__wbindgen_string_new' : '__wbindgen_error_new';
  const imports: [string, number][] = [
    ['__wbindgen_memory', 0], ['__wbg_buffer_609cc3eee51ed158', 1], ['__wbg_newwithbyteoffsetandlength_d97e637ebe145a9a', 3], ['__wbg_newwithlength_a381634e90c276d4', 1],
    ['__wbg_newnoargs_105ed471475aaf50', 2], ['__wbg_call_672a4d21634d4a24', 2], ['__wbg_crypto_574e78ad8b13b65f', 1], ['__wbg_getRandomValues_b8f5dbd5f3995a9e', 5], [makeError, 2], ['__wbindgen_object_drop_ref', 4],
    ...(opts.extraImport === undefined ? [] : [[opts.extraImport, 0] as [string, number]]),
  ];
  const at = (n: string): number => imports.findIndex(([x]) => x.startsWith(n));
  // Biến toàn cục: 0 chỗ cấp phát, 1 và 2 gói đang mở, 3 lỗi đã nhận.
  const view = [...call(at('__wbindgen_memory')), ...call(at('__wbg_buffer')), ...load(1), ...load(2), ...call(at('__wbg_newwithbyteoffset'))];
  const fresh = [...num(KEY), ...call(at('__wbg_newwithlength')), 0x22, 1, ...call(at('__wbindgen_memory')), DROP, DROP,
    ...num(16), ...num(code.length), ...call(at('__wbg_newnoargs')), ...num(0), ...call(at('__wbg_call_')), ...call(at('__wbg_crypto')), ...get(1), ...call(at('__wbg_getRandomValues')), ...get(1)];
  const fail = [...store(0, num(0)), ...store(4, [...num(64), ...num(9), ...call(at(makeError))]), ...store(8, num(1))];
  const ok = [...store(0, num(7)), ...store(4, num(0)), ...store(8, num(0))];
  const openWhen = (condition: number[]): number[] => [...get(1), ...save(1), ...get(2), ...save(2), ...condition, 0x04, 0x40, ...ok, 0x05, ...fail, 0x0b];
  const free: [number, number[]] = [6, []];
  const malloc: [number, number[]] = [2, [...load(0), ...load(0), ...get(0), 0x6a, ...save(0)]];
  // Như bản thật: gọi nhầm realloc với cỡ canh lề 0 thì mô-đun dừng đột ngột (lệnh unreachable).
  const realloc: [number, number[]] = [10, [...get(3), 0x45, 0x04, 0x40, 0x00, 0x0b, ...get(0)]];
  const [first, second, third] = opts.old === true ? [free, malloc, realloc] : [malloc, realloc, free];
  const functions: [string, number, number[], number?][] = [
    ['__wbindgen_add_to_stack_pointer', 1, num(1024)],
    ['__wbindgen_export_0', 4, [...get(0), ...save(3)]],
    ['__wbindgen_export_1', ...first],
    ['__wbindgen_export_2', ...second],
    ['__wbindgen_export_3', ...third],
    ['zprotoEd25519GenerateKeyPair', 4, ok],
    ['zprotoed25519keypair_publicKey', 1, fresh, 1],
    ['zprotoed25519keypair_privateKey', 1, fresh, 1],
    ['__wbg_zprotoed25519keypair_free', 5, []],
    ['zprotoSync2DecryptMetadata', opts.old === true ? 8 : 9, openWhen([...get(8), ...num(KEY), 0x46])],
    ['zprotosyncmetadatadecrypted_plaintext', 1, view],
    ['zprotosyncmetadatadecrypted_sessionRecord', 1, view],
    ['__wbg_zprotosyncmetadatadecrypted_free', 5, []],
    ['zprotoSync2DecryptMessage', 7, openWhen([...get(4), ...num(0), 0x47])],
    ['zprotosyncmessagedecrypted_plaintext', 1, view],
    ['__wbg_zprotosyncmessagedecrypted_free', 5, []],
  ];
  const body = (ops: number[], locals = 0): number[] => { const b = [...(locals === 0 ? [0] : [1, ...leb(locals), 0x7f]), ...ops, 0x0b]; return [...leb(b.length), ...b]; };
  const out = functions.map(([n], i): [string, number, number] => [n, 0, imports.length + i]);
  const exports = [...out, ['memory', 2, 0] as [string, number, number]].filter(([n]) => n !== opts.without);
  const data = (offset: number, text: string): number[] => [0, ...num(offset), 0x0b, ...name(text)];
  return Buffer.from([
    0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...section(1, list(types)),
    ...section(2, list(imports.map(([n, t]) => [...name('wbg'), ...name(n), 0, ...leb(t)]))),
    ...section(3, list(functions.map(([, t]) => leb(t)))),
    // 64 trang: đủ cho mọi bài thử, vì bản giả không bao giờ trả bộ nhớ.
    ...section(5, list([[0, ...leb(64)]])),
    ...section(6, list([4096, 0, 0, 0].map((v) => [0x7f, 1, ...num(v), 0x0b]))),
    ...section(7, list(exports.map(([n, kind, i]) => [...name(n), kind, ...leb(i)]))),
    ...section(10, list(functions.map(([, , ops, locals]) => body(ops, locals)))),
    ...section(11, list([data(16, code), data(64, 'giai hong')])),
  ]);
}
