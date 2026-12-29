// Phiên đã lưu: kho mã hoá AES-256-GCM của thư viện (createEncryptedFileStore), khoá lấy từ ZALO_SNAPSHOT_KEY.
// Khoá được kiểm trước mọi lời gọi mạng, và không bao giờ được in ra.
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { createEncryptedFileStore, ZaloWebError, type AccountSnapshot, type SnapshotStore } from '@nextstudio/zalo-personal';
import { CliError, EXIT } from './errors.ts';
import type { Env } from './options.ts';
import type { Output } from './output.ts';
import { BIN } from './version.ts';

const EXT = '.snapshot';
export const snapshotPath = (dir: string, account: string): string => path.join(dir, `${account}${EXT}`);

export type KeyStatus = 'ok' | 'missing' | 'invalid';

export function keyStatus(env: Env): KeyStatus {
  const key = env.ZALO_SNAPSHOT_KEY;
  if (key === undefined || key.trim() === '') return 'missing';
  try {
    createEncryptedFileStore({ dir: '.', key });
    return 'ok';
  } catch {
    return 'invalid';
  }
}

/** Kho của thư mục. Thiếu khoá hay khoá sai dạng: lỗi cấu hình, không đụng tới đĩa hay mạng. */
export function openStore(dir: string, env: Env, out: Output): SnapshotStore {
  const key = env.ZALO_SNAPSHOT_KEY;
  if (key === undefined || key.trim() === '') {
    throw new CliError('missing_key', 'ZALO_SNAPSHOT_KEY is not set.', EXIT.config, {
      hint: `Create one with "${BIN} keygen", keep it in your secret manager and export it: it encrypts the saved Zalo sessions.`,
    });
  }
  out.secret(key);
  try {
    return createEncryptedFileStore({ dir, key });
  } catch (e) {
    if (e instanceof ZaloWebError && e.code === 'bad_key') {
      throw new CliError('bad_key', 'ZALO_SNAPSHOT_KEY is not a valid key.', EXIT.config, {
        hint: `It must be 32 random bytes as 44-character base64 or 64-character hex. Create one with "${BIN} keygen".`,
      });
    }
    throw e;
  }
}

/** Phiên đã lưu của tài khoản. Chưa có, hoặc không mở được bằng khoá này: lỗi cấu hình có gợi ý. */
export async function loadSnapshot(store: SnapshotStore, dir: string, account: string, out: Output): Promise<AccountSnapshot> {
  const login = `${BIN} login${account === 'default' ? '' : ` --account ${account}`}`;
  let snapshot: AccountSnapshot | undefined;
  try {
    snapshot = await store.load(account);
  } catch (e) {
    if (e instanceof ZaloWebError && e.code === 'snapshot_unreadable') {
      throw new CliError('snapshot_unreadable', `The saved session for account "${account}" could not be decrypted.`, EXIT.config, {
        hint: `Use the ZALO_SNAPSHOT_KEY that was set at login, or replace the session: ${login}`,
      });
    }
    throw e;
  }
  if (snapshot === undefined) {
    throw new CliError('no_session', `No saved session for account "${account}" in ${dir}.`, EXIT.config, { hint: `Log in first: ${login}` });
  }
  hideSnapshot(out, snapshot);
  return snapshot;
}

/** Những gì trong phiên không được in: deviceId, giá trị cookie, mật khẩu proxy. */
export function hideSnapshot(out: Output, snapshot: AccountSnapshot): void {
  out.secret(snapshot.deviceId, ...snapshot.cookies.map((c) => c.value), ...proxySecrets(snapshot.proxy));
}

export function proxySecrets(proxy: string | undefined): string[] {
  if (proxy === undefined) return [];
  try {
    const u = new URL(proxy);
    return [u.password, decodeURIComponent(u.password), u.username === '' || u.password === '' ? '' : `${u.username}:${u.password}`].filter((s) => s !== '');
  } catch {
    return [proxy];
  }
}

/**
 * Ghi lại phiên mỗi khi cookie xoay (onSnapshotChange), và chờ được mọi lần ghi trước khi thoát:
 * ZaloAccountClient.close() gọi lần ghi cuối mà không chờ.
 */
export class SnapshotWriter {
  readonly #store: SnapshotStore;
  readonly #out: Output;
  readonly #pending = new Set<Promise<void>>();
  #failed = false;

  constructor(store: SnapshotStore, out: Output) {
    this.#store = store;
    this.#out = out;
  }

  readonly save = (snapshot: AccountSnapshot): Promise<void> => {
    hideSnapshot(this.#out, snapshot);
    const p = this.#store.save(snapshot).catch(() => { this.#failed = true; });
    this.#pending.add(p);
    void p.finally(() => { this.#pending.delete(p); });
    return p;
  };

  async flush(): Promise<void> {
    while (this.#pending.size > 0) await Promise.all([...this.#pending]);
    if (this.#failed) {
      this.#failed = false;
      this.#out.note('warning: the refreshed session could not be saved; the next command may need a new login.');
    }
  }
}

/** Các tài khoản có tệp phiên trong thư mục, không cần khoá. */
export async function listAccounts(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).filter((n) => n.endsWith(EXT) && !n.startsWith('.')).map((n) => n.slice(0, -EXT.length)).sort();
  } catch {
    return [];
  }
}
