// Đọc cấu hình từ biến môi trường (cùng tên với examples/mcp-claude-desktop.json) và đối số dòng lệnh.
// Câu lỗi không bao giờ nhắc lại giá trị của khoá hay proxy.

export interface CliArgs {
  readOnly: boolean;
  help: boolean;
  version: boolean;
  unknown: string[];
}

export interface McpConfig {
  accountId: string;
  snapshotDir: string | undefined;
  /** Bí mật: không ghi log, không trả về. */
  snapshotKey: string | undefined;
  /** Có thể chứa mật khẩu proxy: chỉ hiện bản đã che. */
  proxy: string | undefined;
  readOnly: boolean;
  maxBuffer: number;
  /** Lý do không mở được tài khoản (câu an toàn). */
  errors: string[];
  /** Điều chỉnh không chặn việc chạy (đối số lạ, ZALO_MAX_BUFFER sai…). */
  warnings: string[];
}

export type Env = Readonly<Record<string, string | undefined>>;

export const DEFAULT_ACCOUNT_ID = 'default';
export const DEFAULT_MAX_BUFFER = 200;
export const MAX_BUFFER_LIMIT = 10_000;
/** Cùng luật đặt tên với kho snapshot mã hoá: không thoát được khỏi thư mục. */
const ACCOUNT_ID = /^[A-Za-z0-9_@+=-][A-Za-z0-9._@+=-]{0,127}$/;
const FALSE_WORDS = new Set(['0', 'false', 'no', 'off']);

export function parseArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = { readOnly: false, help: false, version: false, unknown: [] };
  for (const arg of argv) {
    if (arg === '--read-only' || arg === '--readonly') args.readOnly = true;
    else if (arg === '-h' || arg === '--help') args.help = true;
    else if (arg === '-v' || arg === '--version') args.version = true;
    else args.unknown.push(arg.length > 40 ? `${arg.slice(0, 40)}…` : arg);
  }
  return args;
}

/** Cờ bật/tắt: rỗng là không đặt; '0', 'false', 'no', 'off' là tắt; mọi giá trị khác là bật (lỡ gõ sai thì vẫn an toàn). */
function flagOf(value: string | undefined): boolean | undefined {
  const v = value?.trim().toLowerCase();
  if (v === undefined || v === '') return undefined;
  return !FALSE_WORDS.has(v);
}

const textOf = (value: string | undefined): string | undefined => {
  const v = value?.trim();
  return v === undefined || v === '' ? undefined : v;
};

export function loadConfig(env: Env = {}, argv: readonly string[] = []): McpConfig {
  const args = parseArgs(argv);
  const errors: string[] = [];
  const warnings: string[] = args.unknown.map((a) => `Ignoring unknown argument "${a.replace(/[^\x20-\x7E]/g, '?')}".`);

  const accountId = textOf(env.ZALO_ACCOUNT_ID) ?? DEFAULT_ACCOUNT_ID;
  if (!ACCOUNT_ID.test(accountId) || accountId.includes('..')) {
    errors.push('ZALO_ACCOUNT_ID may only use letters, digits and . _ @ + = - (at most 128 characters, not starting with a dot).');
  }
  const snapshotDir = textOf(env.ZALO_SNAPSHOT_DIR);
  if (snapshotDir === undefined) errors.push('ZALO_SNAPSHOT_DIR is not set: point it at the folder that holds the encrypted session snapshots.');
  const snapshotKey = textOf(env.ZALO_SNAPSHOT_KEY);
  if (snapshotKey === undefined) errors.push('ZALO_SNAPSHOT_KEY is not set: use the 32-byte key (base64 or hex) the snapshots were saved with.');

  let maxBuffer = DEFAULT_MAX_BUFFER;
  const rawMax = textOf(env.ZALO_MAX_BUFFER);
  if (rawMax !== undefined) {
    const n = /^\d+$/.test(rawMax) ? Number(rawMax) : Number.NaN;
    if (Number.isSafeInteger(n) && n <= MAX_BUFFER_LIMIT) maxBuffer = n;
    else warnings.push(`ZALO_MAX_BUFFER must be a whole number from 0 to ${MAX_BUFFER_LIMIT}; using ${DEFAULT_MAX_BUFFER}.`);
  }

  return {
    accountId,
    snapshotDir,
    snapshotKey,
    proxy: textOf(env.ZALO_PROXY),
    readOnly: args.readOnly || flagOf(env.ZALO_READ_ONLY) === true,
    maxBuffer,
    errors,
    warnings,
  };
}
