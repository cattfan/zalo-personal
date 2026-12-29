// Kho phiên mã hoá: đọc lại đúng bản đã ghi, từ chối sai khoá / tệp bị sửa / tệp của id khác, chặn id thoát thư mục, ghi nguyên tử và theo thứ tự.
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AccountSnapshot } from '../../src/accounts.ts';
import { ZaloWebError } from '../../src/errors.ts';
import * as lib from '../../src/index.ts';
import { createEncryptedFileStore, generateSnapshotKey } from '../../src/snapshot-store.ts';

const KEY = Buffer.from('6f1d3a9b0c4e5f7a8b2c1d0e9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f00', 'hex');
const COOKIE = 'zpsid-SECRET-cookie-value';

const snap = (id: string, extra: Partial<AccountSnapshot> = {}): AccountSnapshot => ({
  version: 1,
  id,
  profile: { id: 'chrome_149', family: 'chrome', os: 'windows', userAgent: 'UA', acceptLanguage: 'vi-VN', acceptEncoding: 'gzip', computerName: 'Web' } as AccountSnapshot['profile'],
  deviceId: 'device-1',
  cookies: [{ name: 'zpsid', value: COOKIE, domain: 'zalo.me', path: '/', secure: true, httpOnly: true, hostOnly: false, expiresAt: null }] as unknown as AccountSnapshot['cookies'],
  uid: '900000000000000001',
  ...extra,
});

let dir = '';
beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), 'zps-test-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try { await p; } catch (e) { return e instanceof ZaloWebError ? e.code : `not ZaloWebError: ${String(e)}`; }
  return 'resolved';
};
const thrownCode = (fn: () => unknown): string => {
  try { fn(); } catch (e) { return e instanceof ZaloWebError ? e.code : `not ZaloWebError: ${String(e)}`; }
  return 'returned';
};

describe('generateSnapshotKey', () => {
  it('32 byte ngẫu nhiên, base64 44 ký tự, mỗi lần một khoá khác, dùng được ngay làm khoá', () => {
    const keys = Array.from({ length: 16 }, generateSnapshotKey);
    for (const k of keys) {
      expect(k).toMatch(/^[A-Za-z0-9+/]{43}=$/);
      expect(Buffer.from(k, 'base64')).toHaveLength(32);
      expect(() => createEncryptedFileStore({ dir, key: k })).not.toThrow();
    }
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('khoá', () => {
  it('Buffer, Uint8Array, hex 64 ký tự (hoa/thường, có khoảng trắng thừa) và base64 44 ký tự của cùng 32 byte mở được cùng một tệp', async () => {
    await createEncryptedFileStore({ dir, key: KEY }).save(snap('shop-1'));
    const forms = [new Uint8Array(KEY), KEY.toString('hex'), KEY.toString('hex').toUpperCase(), `  ${KEY.toString('hex')}\n`, KEY.toString('base64'), KEY.toString('base64url') + '='];
    for (const key of forms) expect(await createEncryptedFileStore({ dir, key }).load('shop-1')).toEqual(snap('shop-1'));
  });

  const bad: [string, unknown][] = [
    ['31 byte', Buffer.alloc(31, 7)],
    ['33 byte', Buffer.alloc(33, 7)],
    ['rỗng', ''],
    ['mật khẩu ngắn', 'hunter2'],
    ['32 ký tự ASCII (không phải hex/base64 của 32 byte)', 'a-password-that-is-32-chars-long'],
    ['hex 62 ký tự', KEY.toString('hex').slice(2)],
    ['hex có ký tự lạ', `zz${KEY.toString('hex').slice(2)}`],
    ['base64 của 31 byte', Buffer.alloc(31, 9).toString('base64')],
    ['toàn số 0', Buffer.alloc(32)],
    ['toàn 0xff (hex)', 'ff'.repeat(32)],
    ['số', 42],
    ['undefined', undefined],
  ];
  it.each(bad)('từ chối ngay khoá %s bằng bad_key, không nhắc lại khoá trong lỗi', (_name, key) => {
    let err: unknown;
    try { createEncryptedFileStore({ dir, key: key as string }); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(ZaloWebError);
    expect(err).toMatchObject({ code: 'bad_key', message: 'bad_key' });
  });

  it('chép khoá lúc tạo: bên gọi xoá Buffer của mình sau đó thì kho vẫn chạy; kho không lộ khoá ra thuộc tính nào', async () => {
    const mine = Buffer.from(KEY);
    const store = createEncryptedFileStore({ dir, key: mine });
    mine.fill(0);
    await store.save(snap('shop-1'));
    expect(await createEncryptedFileStore({ dir, key: KEY }).load('shop-1')).toEqual(snap('shop-1'));
    expect(Object.keys(store).sort()).toEqual(['list', 'load', 'remove', 'save']);
    expect(JSON.stringify(store)).toBe('{}');
  });

  it('thư mục rỗng hoặc thiếu: bad_input', () => {
    expect(thrownCode(() => createEncryptedFileStore({ dir: '', key: KEY }))).toBe('bad_input');
    expect(thrownCode(() => createEncryptedFileStore({ key: KEY } as never))).toBe('bad_input');
  });
});

describe('ghi và đọc', () => {
  it('đọc lại đúng bản đã ghi; tệp là ZPS1 | IV 12 B | thẻ 16 B | bản mã, không có chữ rõ nào của phiên', async () => {
    const store = createEncryptedFileStore({ dir, key: KEY });
    await store.save(snap('shop-1'));
    expect(await store.load('shop-1')).toEqual(snap('shop-1'));

    const raw = await readFile(path.join(dir, 'shop-1.snapshot'));
    expect(raw.subarray(0, 4).toString('ascii')).toBe('ZPS1');
    expect(raw.length).toBe(4 + 12 + 16 + Buffer.byteLength(JSON.stringify(snap('shop-1'))));
    for (const plain of [COOKIE, 'zpsid', '900000000000000001', 'device-1', 'shop-1']) expect(raw.includes(plain)).toBe(false);

    // Mỗi lần ghi một IV mới: cùng nội dung mà bản mã khác.
    await store.save(snap('shop-1'));
    const again = await readFile(path.join(dir, 'shop-1.snapshot'));
    expect(again.subarray(4, 16).equals(raw.subarray(4, 16))).toBe(false);
  });

  it('chưa có tệp hay chưa có thư mục: load trả undefined, list trả rỗng; save tự tạo thư mục', async () => {
    const nested = path.join(dir, 'a', 'b');
    const store = createEncryptedFileStore({ dir: nested, key: KEY });
    expect(await store.load('shop-1')).toBeUndefined();
    expect(await store.list()).toEqual([]);
    expect(await store.remove('shop-1')).toBe(false);
    await store.save(snap('shop-1'));
    expect(await store.list()).toEqual(['shop-1']);
  });

  it('ghi đè nguyên tử: bản sau thay bản trước, không để lại tệp tạm', async () => {
    const store = createEncryptedFileStore({ dir, key: KEY });
    await store.save(snap('shop-1', { uid: '1' }));
    await store.save(snap('shop-1', { uid: '2' }));
    expect((await store.load('shop-1'))?.uid).toBe('2');
    expect(await readdir(dir)).toEqual(['shop-1.snapshot']);
  });

  it('nhiều lần save cùng id không chờ nhau: bản gọi sau cùng thắng; load gọi ngay sau save thấy bản vừa ghi', async () => {
    const store = createEncryptedFileStore({ dir, key: KEY });
    const writes = Array.from({ length: 25 }, (_, i) => store.save(snap('shop-1', { uid: String(i) })));
    const read = store.load('shop-1');
    await Promise.all(writes);
    expect((await read)?.uid).toBe('24');
    expect((await store.load('shop-1'))?.uid).toBe('24');
    expect(await readdir(dir)).toEqual(['shop-1.snapshot']);
  });

  it('chụp snapshot lúc gọi save: đổi đối tượng sau đó không đổi bản đã ghi', async () => {
    const store = createEncryptedFileStore({ dir, key: KEY });
    const s = snap('shop-1', { uid: 'before' }) as { uid?: string } & AccountSnapshot;
    const pending = store.save(s);
    (s as { uid?: string }).uid = 'after';
    await pending;
    expect((await store.load('shop-1'))?.uid).toBe('before');
  });

  it('dùng được khi tách hàm khỏi kho (onSnapshotChange: store.save)', async () => {
    const { save, load, list, remove } = createEncryptedFileStore({ dir, key: KEY });
    await save(snap('shop-1'));
    expect(await load('shop-1')).toEqual(snap('shop-1'));
    expect(await list()).toEqual(['shop-1']);
    expect(await remove('shop-1')).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('quyền tệp 0o600, thư mục mới 0o700 (POSIX)', async () => {
    const nested = path.join(dir, 'store');
    await createEncryptedFileStore({ dir: nested, key: KEY }).save(snap('shop-1'));
    expect((await stat(path.join(nested, 'shop-1.snapshot'))).mode & 0o777).toBe(0o600);
    expect((await stat(nested)).mode & 0o777).toBe(0o700);
  });
});

describe('từ chối tệp không đáng tin', () => {
  it('sai khoá: snapshot_unreadable, lỗi không mang khoá hay nội dung phiên', async () => {
    await createEncryptedFileStore({ dir, key: KEY }).save(snap('shop-1'));
    const other = generateSnapshotKey();
    let err: unknown;
    try { await createEncryptedFileStore({ dir, key: other }).load('shop-1'); } catch (e) { err = e; }
    expect(err).toMatchObject({ code: 'snapshot_unreadable', message: 'snapshot_unreadable' });
    expect((err as { cause?: unknown }).cause).toBeUndefined();
    for (const secret of [other, KEY.toString('hex'), KEY.toString('base64'), COOKIE]) expect(String((err as Error).stack)).not.toContain(secret);
  });

  it('đổi bất kỳ byte nào (ZPS1, IV, thẻ, bản mã) hay cắt ngắn tệp: snapshot_unreadable', async () => {
    const store = createEncryptedFileStore({ dir, key: KEY });
    await store.save(snap('shop-1'));
    const file = path.join(dir, 'shop-1.snapshot');
    const good = await readFile(file);
    const spots = [0, 3, 4, 15, 16, 31, 32, Math.floor((32 + good.length) / 2), good.length - 1];
    for (const at of spots) {
      const bad = Buffer.from(good);
      bad[at] = (bad[at] ?? 0) ^ 0x01;
      await writeFile(file, bad);
      expect(await codeOf(store.load('shop-1')), `byte ${at}`).toBe('snapshot_unreadable');
    }
    for (const cut of [0, 3, 4, 31, 32, good.length - 1]) {
      await writeFile(file, good.subarray(0, cut));
      expect(await codeOf(store.load('shop-1')), `cut ${cut}`).toBe('snapshot_unreadable');
    }
    await writeFile(file, Buffer.concat([good, Buffer.from([0])]));
    expect(await codeOf(store.load('shop-1'))).toBe('snapshot_unreadable');
    await writeFile(file, good);
    expect(await store.load('shop-1')).toEqual(snap('shop-1'));
  });

  it('chép tệp của id này sang tên của id khác: snapshot_unreadable, không trả phiên của người khác', async () => {
    const store = createEncryptedFileStore({ dir, key: KEY });
    await store.save(snap('shop-1'));
    await writeFile(path.join(dir, 'shop-2.snapshot'), await readFile(path.join(dir, 'shop-1.snapshot')));
    expect(await codeOf(store.load('shop-2'))).toBe('snapshot_unreadable');
  });
});

describe('id', () => {
  const unsafe: unknown[] = ['', '.', '..', '../x', '..\\x', 'a/b', 'a\\b', '/etc/passwd', 'C:\\x', 'C:x', 'x\u0000y', '.hidden', 'a..b', 'CON', 'nul', 'Com1', 'lpt9.txt', 'a b', 'a:b', 'ä', 'a'.repeat(129), 42, null, undefined, {}];
  it.each(unsafe.map((id) => [JSON.stringify(id) ?? String(id), id]))('từ chối %s ở save, load và remove bằng bad_input, không tạo tệp nào', async (_name, id) => {
    const store = createEncryptedFileStore({ dir, key: KEY });
    expect(await codeOf(store.save(snap(id as string)))).toBe('bad_input');
    expect(await codeOf(store.load(id as string))).toBe('bad_input');
    expect(await codeOf(store.remove(id as string))).toBe('bad_input');
    expect(await readdir(dir)).toEqual([]);
    expect(await readdir(path.dirname(dir))).not.toContain('x.snapshot');
  });

  it.each(['shop-1', 'a', 'A9', '0', 'user@example.com', 'ch_1+2=3', 'a.b.c', 'x'.repeat(128), '550e8400-e29b-41d4-a716-446655440000'])('nhận id hợp lệ %s', async (id) => {
    const store = createEncryptedFileStore({ dir, key: KEY });
    await store.save(snap(id));
    expect(await store.load(id)).toEqual(snap(id));
  });

  it('save không có snapshot hợp lệ: bad_input', async () => {
    const store = createEncryptedFileStore({ dir, key: KEY });
    for (const s of [null, undefined, 'shop-1', [], {}]) expect(await codeOf(store.save(s as never))).toBe('bad_input');
  });
});

describe('list và remove', () => {
  it('list xếp theo chữ, bỏ qua tệp lạ, tệp tạm và tên không hợp lệ; remove báo đã xoá hay vốn không có', async () => {
    const store = createEncryptedFileStore({ dir, key: KEY });
    for (const id of ['shop-c', 'shop-a', 'shop-b']) await store.save(snap(id));
    for (const stray of ['notes.txt', '.shop-a.snapshot.0011.tmp', '..snapshot', '.hidden.snapshot', 'CON.snapshot', 'shop-d.snapshot.bak']) await writeFile(path.join(dir, stray), 'x').catch(() => undefined);
    expect(await store.list()).toEqual(['shop-a', 'shop-b', 'shop-c']);
    expect(await store.remove('shop-b')).toBe(true);
    expect(await store.remove('shop-b')).toBe(false);
    expect(await store.load('shop-b')).toBeUndefined();
    expect(await store.list()).toEqual(['shop-a', 'shop-c']);
  });

  it('remove gọi ngay sau save (không chờ) thì xoá sau khi ghi xong: tệp không sống lại', async () => {
    const store = createEncryptedFileStore({ dir, key: KEY });
    const saving = store.save(snap('shop-1'));
    const removing = store.remove('shop-1');
    await saving;
    expect(await removing).toBe(true);
    expect(await store.list()).toEqual([]);
  });

  it('một lần ghi hỏng (thư mục đích đang là một tệp) không làm kẹt hàng đợi của id đó', async () => {
    const target = path.join(dir, 'store');
    const store = createEncryptedFileStore({ dir: target, key: KEY });
    await writeFile(target, 'not a directory');
    const failing = store.save(snap('shop-1', { uid: 'lost' }));
    const after = store.save(snap('shop-1', { uid: 'ok' }));
    await expect(failing).rejects.toThrow();
    await expect(after).rejects.toThrow();
    await rm(target);
    await store.save(snap('shop-1', { uid: 'ok' }));
    expect((await store.load('shop-1'))?.uid).toBe('ok');
    const cyclic = snap('shop-2') as AccountSnapshot & { self?: unknown };
    cyclic.self = cyclic;
    await expect(store.save(cyclic)).rejects.toThrow();
    expect(await store.list()).toEqual(['shop-1']);
  });
});

it('index xuất kho phiên', () => {
  expect(lib.createEncryptedFileStore).toBe(createEncryptedFileStore);
  expect(lib.generateSnapshotKey).toBe(generateSnapshotKey);
});
