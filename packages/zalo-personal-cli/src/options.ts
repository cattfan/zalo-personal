// Đọc tham số dòng lệnh bằng node:util parseArgs (không gói nào thêm) và các mặc định lấy từ biến môi trường.
import path from 'node:path';
import { parseArgs } from 'node:util';
import { usageError } from './errors.ts';

export type OptionSpec = Record<string, { type: 'string' | 'boolean'; short?: string }>;
export type OptionValues = Record<string, string | boolean | undefined>;

/** Có ở mọi lệnh. */
export const HELP_OPTION: OptionSpec = { help: { type: 'boolean', short: 'h' } };
/** Có ở mọi lệnh dùng phiên đã lưu. */
export const ACCOUNT_OPTIONS: OptionSpec = {
  account: { type: 'string', short: 'a' },
  dir: { type: 'string', short: 'd' },
};
export const JSON_OPTION: OptionSpec = { json: { type: 'boolean' } };

export const DEFAULT_ACCOUNT = 'default';
export const DEFAULT_DIR = '.zalo-snapshots';

/** Cùng luật với createEncryptedFileStore: tên tệp an toàn trên mọi hệ điều hành. */
const ACCOUNT_ID = /^[A-Za-z0-9_@+=-][A-Za-z0-9._@+=-]{0,127}$/;
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

interface NodeError { code?: unknown; message?: unknown }

/** Tham số của một lệnh. Sai tên, thiếu giá trị hay thừa chữ đều thành lỗi cú pháp kèm dòng Usage. */
export function parseCommand(command: string, args: readonly string[], spec: OptionSpec, positionals = 0): { values: OptionValues; positionals: string[] } {
  let parsed: { values: OptionValues; positionals: string[] };
  try {
    parsed = parseArgs({ args: [...args], options: { ...spec, ...HELP_OPTION }, strict: true, allowPositionals: true }) as { values: OptionValues; positionals: string[] };
  } catch (e) {
    const err = e as NodeError;
    const raw = typeof err.message === 'string' ? err.message : 'Invalid arguments.';
    // Bỏ phần gợi ý dài của Node về "--", giữ câu đầu.
    throw usageError(command, raw.split('. To specify')[0]?.replace(/\.?$/, '.') ?? raw);
  }
  if (parsed.values.help !== true && parsed.positionals.length > positionals) {
    throw usageError(command, `Unexpected argument "${parsed.positionals[positionals] ?? ''}".`);
  }
  return parsed;
}

export const text = (values: OptionValues, name: string): string | undefined => {
  const v = values[name];
  return typeof v === 'string' ? v : undefined;
};
export const flag = (values: OptionValues, name: string): boolean => values[name] === true;

export function required(command: string, values: OptionValues, name: string, placeholder: string): string {
  const v = text(values, name);
  if (v === undefined || v.trim() === '') throw usageError(command, `Missing --${name} <${placeholder}>.`);
  return v;
}

export function oneOf<T extends string>(command: string, values: OptionValues, name: string, allowed: readonly T[]): T | undefined {
  const v = text(values, name);
  if (v === undefined) return undefined;
  const lower = v.toLowerCase();
  if (!(allowed as readonly string[]).includes(lower)) throw usageError(command, `--${name} must be one of: ${allowed.join(', ')}.`);
  return lower as T;
}

export type Env = Readonly<Record<string, string | undefined>>;

const nonEmpty = (v: string | undefined): string | undefined => (v === undefined || v.trim() === '' ? undefined : v.trim());

export function accountOf(command: string, values: OptionValues, env: Env): string {
  const id = nonEmpty(text(values, 'account')) ?? nonEmpty(env.ZALO_ACCOUNT_ID) ?? DEFAULT_ACCOUNT;
  if (!ACCOUNT_ID.test(id) || id.includes('..') || WINDOWS_DEVICE.test(id)) {
    throw usageError(command, `Invalid account id "${id}": use up to 128 letters, digits and . _ @ + = - (not starting with a dot).`);
  }
  return id;
}

export function dirOf(values: OptionValues, env: Env, cwd: string): string {
  return path.resolve(cwd, nonEmpty(text(values, 'dir')) ?? nonEmpty(env.ZALO_SNAPSHOT_DIR) ?? DEFAULT_DIR);
}

/** Mã người hoặc nhóm của Zalo: chỉ chữ số. */
export function threadIdOf(command: string, values: OptionValues, name: string): string {
  const v = required(command, values, name, 'id').trim();
  if (!/^\d{1,32}$/.test(v)) throw usageError(command, `--${name} must be a numeric Zalo user or group id (see "friends" and "groups").`);
  return v;
}

/** Mốc thời gian: số mili giây, ngày ISO (2026-12-01, 2026-12-01T08:00:00Z) hoặc khoảng lùi 30m, 12h, 7d. */
export function timeOf(command: string, values: OptionValues, name: string, now: number): number | undefined {
  const v = nonEmpty(text(values, name));
  if (v === undefined) return undefined;
  if (/^\d+$/.test(v)) return Number(v);
  const rel = /^(\d+)([mhd])$/i.exec(v);
  if (rel !== null) {
    const unit = { m: 60_000, h: 3_600_000, d: 86_400_000 }[(rel[2] ?? 'd').toLowerCase() as 'm' | 'h' | 'd'];
    return Math.max(0, now - Number(rel[1]) * unit);
  }
  const t = Date.parse(v);
  if (Number.isNaN(t)) throw usageError(command, `--${name} must be a date (2026-12-01), a time in ms, or a duration back from now (30m, 12h, 7d).`);
  return t;
}
