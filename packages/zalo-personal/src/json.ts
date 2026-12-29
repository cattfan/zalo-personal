import { randomBytes } from 'node:crypto';
import { ZaloWebError } from './errors.ts';

export type Json = Record<string, unknown>;

export const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

type Reviver = (key: string, value: unknown, context?: { source?: string }) => unknown;

/** Reviver của JSON.parse có nhận văn bản gốc của từng giá trị không (V8 11.4+: Node 21+, Bun, Deno). Node 20 thì không. */
const SOURCE_TEXT = ((): boolean => {
  let seen = false;
  const probe: Reviver = (_k, v, ctx) => { seen = ctx?.source === '1'; return v; };
  try { JSON.parse('1', probe as Parameters<typeof JSON.parse>[1]); } catch { /* không có */ }
  return seen;
})();

const isDigit = (c: number): boolean => c >= 0x30 && c <= 0x39;
/** Ký tự có thể nằm trong một số JSON: chữ số . e E + - */
const isNumberChar = (c: number): boolean => isDigit(c) || c === 0x2e || c === 0x65 || c === 0x45 || c === 0x2b || c === 0x2d;

/** Bọc số nguyên vượt 2^53 nằm ngoài chuỗi trong dấu nháy, để JSON.parse giữ nguyên chữ số trên runtime không có văn bản gốc trong reviver. */
export function quoteUnsafeIntegers(text: string): string {
  let out = '';
  let last = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 0x22) {
      // Bỏ qua cả chuỗi, kể cả \" và \\ ở trong.
      for (i++; i < text.length && text.charCodeAt(i) !== 0x22; i++) if (text.charCodeAt(i) === 0x5c) i++;
      continue;
    }
    if (c !== 0x2d && !isDigit(c)) continue;
    let end = i + 1;
    while (end < text.length && isNumberChar(text.charCodeAt(end))) end++;
    const token = text.slice(i, end);
    if (/^-?\d+$/.test(token) && !Number.isSafeInteger(Number(token))) {
      out += `${text.slice(last, i)}"${token}"`;
      last = end;
    }
    i = end - 1;
  }
  return last === 0 ? text : out + text.slice(last);
}

/** Mã tin và mã người của Zalo có thể vượt 2^53: số nguyên lớn giữ dạng chuỗi, không làm tròn. */
export function parseJson(text: string): unknown {
  if (!SOURCE_TEXT) return JSON.parse(quoteUnsafeIntegers(text));
  const keep: Reviver = (_k, v, ctx) => (typeof v === 'number' && !Number.isSafeInteger(v) && ctx?.source !== undefined && /^-?\d+$/.test(ctx.source) ? ctx.source : v);
  return JSON.parse(text, keep as Parameters<typeof JSON.parse>[1]);
}

/** Mã dạng chuỗi từ số hoặc chuỗi; rỗng, "0" và kiểu khác là không có. */
export function idOf(v: unknown): string | undefined {
  const s = typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : typeof v === 'string' ? v.trim() : '';
  return s === '' || s === '0' ? undefined : s;
}

export const textOf = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
export const numberOf = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};

export const recordOf = (v: unknown): Json => (isRecord(v) ? v : {});
export const recordsOf = (v: unknown): Json[] => (Array.isArray(v) ? v.filter(isRecord) : []);
export const idsOf = (v: unknown): string[] => (Array.isArray(v) ? v.map(idOf).filter((x) => x !== undefined) : []);
export const textsOf = (v: unknown): string[] => (Array.isArray(v) ? v.map(textOf).filter((x) => x !== undefined) : []);
/** Zalo lẫn lộn true, 1 và "1". */
export const flagOf = (v: unknown): boolean => v === true || v === 1 || v === '1';

/** Chuỗi JSON nằm trong JSON: nhiều trường của Zalo như vậy. Đã là dữ liệu thì giữ nguyên, hỏng thì undefined. */
export function unpack(v: unknown): unknown {
  if (typeof v !== 'string') return v;
  try { return parseJson(v); } catch { return undefined; }
}

type MayMiss<V> = unknown extends V ? false : undefined extends V ? true : false;
type Defined<T> = { [K in keyof T as MayMiss<T[K]> extends true ? never : K]: T[K] } & { [K in keyof T as MayMiss<T[K]> extends true ? K : never]?: Exclude<T[K], undefined> };
/** Bỏ trường undefined, để gán được vào trường tuỳ chọn khi bật exactOptionalPropertyTypes. */
export const defined = <T extends object>(o: T): Defined<T> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Defined<T>;

/** JSON.rawJSON có từ V8 11.4 (Node 21+, Bun, Deno); Node 20 thì không. */
const rawJSON = (JSON as { rawJSON?: (text: string) => unknown }).rawJSON;

/** Mã số chờ ghi thẳng ra JSON trên runtime không có JSON.rawJSON. Lỡ đi qua JSON.stringify thường thì vẫn đúng chữ số, ở dạng chuỗi. */
class RawInteger {
  readonly digits: string;
  constructor(digits: string) { this.digits = digits; }
  toJSON(): string { return this.digits; }
}

/** Ghi mã ra JSON ở dạng số mà không làm tròn: vài lệnh của Zalo đòi số chứ không nhận chuỗi. Gói lại bằng stringifyJson. */
export function numericId(id: string): unknown {
  if (!/^\d+$/.test(id)) throw new ZaloWebError('bad_input');
  return typeof rawJSON === 'function' ? rawJSON(id) : new RawInteger(id);
}

/** JSON.stringify giữ mã từ numericId ở dạng số trên mọi runtime. Node 20: thay mã bằng dấu ngẫu nhiên rồi bỏ ngoặc kép quanh dấu đó. */
export function stringifyJson(value: unknown): string {
  if (typeof rawJSON === 'function') return JSON.stringify(value);
  const mark = randomBytes(8).toString('hex');
  let marked = false;
  const text = JSON.stringify(value, function (this: Record<string, unknown>, key: string, v: unknown): unknown {
    const original = this[key];
    if (!(original instanceof RawInteger)) return v;
    marked = true;
    return `${mark}${original.digits}`;
  });
  return marked ? text.replace(new RegExp(`"${mark}(\\d+)"`, 'g'), '$1') : text;
}
