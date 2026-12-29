// Kho phiên mã hoá AES-256-GCM trên đĩa, không cần gói nào thêm: mỗi tài khoản một tệp <id>.snapshot.
// Định dạng tệp: "ZPS1" (4 B) | IV (12 B) | thẻ xác thực GCM (16 B) | bản mã của JSON AccountSnapshot.
// Phần đầu "ZPS1" và id được ràng vào thẻ xác thực (AAD): sửa một byte, chép tệp sang id khác hay dùng sai khoá đều bị từ chối.
// Ghi vào tệp tạm 0o600, fsync rồi rename: tệp đích luôn là bản cũ trọn vẹn hoặc bản mới trọn vẹn, kể cả khi mất điện giữa chừng.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import type { AccountSnapshot } from './accounts.ts';
import { ZaloWebError } from './errors.ts';
import { isRecord } from './json.ts';

export interface EncryptedFileStoreOptions {
  /** Thư mục chứa các tệp; chưa có thì tạo với quyền 0o700. */
  dir: string;
  /** Khoá 32 byte ngẫu nhiên: Buffer/Uint8Array 32 byte, chuỗi hex 64 ký tự hoặc base64 44 ký tự (xem generateSnapshotKey). */
  key: Buffer | Uint8Array | string;
}

/** Nơi giữ AccountSnapshot giữa các lần chạy. Hàm nào cũng dùng được khi tách khỏi đối tượng (vd: onSnapshotChange: store.save). */
export interface SnapshotStore {
  /** Ghi đè bản của snapshot.id. Các lệnh trên cùng một id chạy lần lượt theo thứ tự gọi, nên bản gọi sau luôn thắng. */
  save(snapshot: AccountSnapshot): Promise<void>;
  /** undefined khi chưa có. Tệp bị sửa, sai khoá hoặc không phải của id này: ZaloWebError('snapshot_unreadable'). */
  load(id: string): Promise<AccountSnapshot | undefined>;
  /** true khi đã xoá, false khi vốn không có. */
  remove(id: string): Promise<boolean>;
  /** Các id đang có, xếp theo thứ tự chữ. */
  list(): Promise<string[]>;
}

const MAGIC = Buffer.from('ZPS1', 'ascii');
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = MAGIC.length + IV_BYTES + TAG_BYTES;
const KEY_BYTES = 32;
const EXT = '.snapshot';
/** Chỉ chữ, số và . _ @ + = -, không mở đầu bằng dấu chấm: không thể thoát khỏi thư mục, không đụng tệp tạm hay tệp ẩn. */
const ID = /^[A-Za-z0-9_@+=-][A-Za-z0-9._@+=-]{0,127}$/;
/** Tên thiết bị của Windows, kể cả khi có đuôi (NUL.snapshot vẫn là thiết bị NUL). */
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

function isValidId(id: unknown): id is string {
  return typeof id === 'string' && ID.test(id) && !id.includes('..') && !WINDOWS_DEVICE.test(id);
}

/** Chặn id có thể thoát khỏi thư mục (.., /, \\, NUL, rỗng) hoặc trùng tên đặc biệt; sai thì bad_input. */
function checkId(id: unknown): string {
  if (!isValidId(id)) throw new ZaloWebError('bad_input');
  return id;
}

/** Khoá 32 byte từ Buffer/Uint8Array, hex 64 ký tự hoặc base64 44 ký tự. Sai độ dài, sai dạng hay cả 32 byte như nhau: bad_key, không nhắc lại khoá. */
function parseKey(key: unknown): Buffer {
  let raw: Buffer | undefined;
  if (typeof key === 'string') {
    const s = key.trim();
    if (/^[0-9a-fA-F]{64}$/.test(s)) raw = Buffer.from(s, 'hex');
    else if (/^[A-Za-z0-9+/_-]{43}=$/.test(s)) raw = Buffer.from(s, 'base64');
  } else if (key instanceof Uint8Array) {
    raw = Buffer.from(key);
  }
  if (raw === undefined || raw.length !== KEY_BYTES || raw.every((b) => b === raw[0])) {
    raw?.fill(0);
    throw new ZaloWebError('bad_key');
  }
  return raw;
}

const aadOf = (id: string): Buffer => Buffer.concat([MAGIC, Buffer.from(id, 'utf8')]);
const errno = (e: unknown): string | undefined => (isRecord(e) && typeof e.code === 'string' ? e.code : undefined);

/** Windows có thể giữ tệp đích một lúc (trình quét virus, tiến trình khác đang đọc): rename lại vài lần. */
async function replaceFile(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (e) {
      const code = errno(e);
      if (process.platform !== 'win32' || attempt >= 5 || (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')) throw e;
      await new Promise((r) => setTimeout(r, 20 * 2 ** attempt));
    }
  }
}

/** Ghi tên tệp mới xuống đĩa (POSIX). Windows không mở được thư mục để fsync; vài hệ tệp không cho: bỏ qua. */
async function syncDir(dir: string): Promise<void> {
  if (process.platform === 'win32') return;
  try {
    const fh = await open(dir, 'r');
    try { await fh.sync(); } finally { await fh.close(); }
  } catch { /* không bắt buộc */ }
}

async function writeAtomic(dir: string, target: string, data: Buffer): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.${path.basename(target)}.${randomBytes(8).toString('hex')}.tmp`);
  const fh = await open(tmp, 'wx', 0o600);
  let done = false;
  try {
    try {
      await fh.writeFile(data);
      await fh.sync();
    } finally {
      await fh.close();
    }
    await replaceFile(tmp, target);
    done = true;
  } finally {
    if (!done) await unlink(tmp).catch(() => undefined);
  }
  await syncDir(dir);
}

/**
 * Kho AccountSnapshot mã hoá AES-256-GCM trong một thư mục, mỗi id một tệp, ghi nguyên tử.
 * Khoá sai dạng thì ném bad_key ngay tại đây. Lỗi không bao giờ chứa khoá hay nội dung phiên.
 * Lưu ý: trên ổ không phân biệt hoa thường (Windows, macOS) hai id chỉ khác hoa thường dùng chung một tệp; đọc nhầm sẽ báo snapshot_unreadable chứ không trả phiên của id kia.
 */
export function createEncryptedFileStore(opts: EncryptedFileStoreOptions): SnapshotStore {
  if (!isRecord(opts) || typeof opts.dir !== 'string' || opts.dir === '') throw new ZaloWebError('bad_input');
  const key = parseKey(opts.key);
  const dir = path.resolve(opts.dir);
  const fileOf = (id: string): string => path.join(dir, `${id}${EXT}`);

  // Mọi lệnh trên cùng một id xếp hàng: save liên tiếp không ghi đè lộn thứ tự, load/remove thấy kết quả của save gọi trước nó.
  const queues = new Map<string, Promise<void>>();
  const serial = <T>(id: string, run: () => Promise<T>): Promise<T> => {
    const next = (queues.get(id) ?? Promise.resolve()).then(run);
    const settled = next.then(() => undefined, () => undefined);
    queues.set(id, settled);
    void settled.then(() => { if (queues.get(id) === settled) queues.delete(id); });
    return next;
  };

  const seal = (id: string, plain: Buffer): Buffer => {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
    cipher.setAAD(aadOf(id));
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body]);
  };

  const unseal = (id: string, sealed: Buffer): AccountSnapshot => {
    if (sealed.length <= HEADER_BYTES || !sealed.subarray(0, MAGIC.length).equals(MAGIC)) throw new ZaloWebError('snapshot_unreadable');
    let plain: Buffer;
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(MAGIC.length, MAGIC.length + IV_BYTES), { authTagLength: TAG_BYTES });
      decipher.setAAD(aadOf(id));
      decipher.setAuthTag(sealed.subarray(MAGIC.length + IV_BYTES, HEADER_BYTES));
      plain = Buffer.concat([decipher.update(sealed.subarray(HEADER_BYTES)), decipher.final()]);
    } catch {
      throw new ZaloWebError('snapshot_unreadable');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(plain.toString('utf8'));
    } catch {
      parsed = undefined;
    } finally {
      plain.fill(0);
    }
    if (!isRecord(parsed) || parsed.id !== id) throw new ZaloWebError('snapshot_unreadable');
    return parsed as unknown as AccountSnapshot;
  };

  return {
    async save(snapshot: AccountSnapshot): Promise<void> {
      if (!isRecord(snapshot)) throw new ZaloWebError('bad_input');
      const id = checkId(snapshot.id);
      // Chụp lại ngay lúc gọi: đối tượng có đổi sau đó thì bản ghi xuống vẫn là bản lúc này.
      const plain = Buffer.from(JSON.stringify(snapshot), 'utf8');
      await serial(id, async () => {
        try {
          await writeAtomic(dir, fileOf(id), seal(id, plain));
        } finally {
          plain.fill(0);
        }
      });
    },
    async load(id: string): Promise<AccountSnapshot | undefined> {
      const safe = checkId(id);
      return serial(safe, async () => {
        let sealed: Buffer;
        try {
          sealed = await readFile(fileOf(safe));
        } catch (e) {
          if (errno(e) === 'ENOENT') return undefined;
          throw e;
        }
        return unseal(safe, sealed);
      });
    },
    async remove(id: string): Promise<boolean> {
      const safe = checkId(id);
      return serial(safe, async () => {
        try {
          await unlink(fileOf(safe));
          return true;
        } catch (e) {
          if (errno(e) === 'ENOENT') return false;
          throw e;
        }
      });
    },
    async list(): Promise<string[]> {
      let names: string[];
      try {
        names = await readdir(dir);
      } catch (e) {
        if (errno(e) === 'ENOENT') return [];
        throw e;
      }
      return names.filter((n) => n.endsWith(EXT)).map((n) => n.slice(0, -EXT.length)).filter(isValidId).sort();
    },
  };
}

/** Khoá mới cho createEncryptedFileStore: 32 byte ngẫu nhiên, base64 (44 ký tự). Giữ trong kho bí mật, không ghi cạnh các tệp. */
export function generateSnapshotKey(): string {
  return randomBytes(KEY_BYTES).toString('base64');
}
