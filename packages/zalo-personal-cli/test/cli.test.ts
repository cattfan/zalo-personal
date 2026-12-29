// runCli chạy trong bộ nhớ: stdout/stderr là bộ đệm, thư mục phiên là thư mục tạm, mạng là máy Zalo giả (không ra Internet).
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { checkPlatformSupport, createEncryptedFileStore, generateSnapshotKey, type AccountSnapshot } from '@nextstudio/zalo-personal';
import { BIG, simHasZstd, ZaloWebSim } from '@nextstudio/zalo-personal-sim';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EXIT, runCli, VERSION, type CliIo } from '../src/index.ts';

const KHACH = '800000000000000009';
const NHOM = '700000000000000005';

class Sink {
  readonly chunks: string[] = [];
  write(s: string): boolean { this.chunks.push(s); return true; }
  get text(): string { return this.chunks.join(''); }
}

interface Run { code: number; stdout: string; stderr: string }

let root: string;
let key: string;
let sim: ZaloWebSim;
const snapshots = (): string => path.join(root, '.zalo-snapshots');

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'zalo-personal-cli-'));
  key = generateSnapshotKey();
  sim = new ZaloWebSim();
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Một lần chạy đang dở: đọc được stdout/stderr trong lúc chạy. */
function start(argv: string[], extra: Partial<CliIo> = {}): { done: Promise<Run>; stdout: Sink; stderr: Sink } {
  const stdout = new Sink();
  const stderr = new Sink();
  const io: CliIo = { stdout, stderr, cwd: root, env: { ZALO_SNAPSHOT_KEY: key }, transportFactory: () => sim.transport, ...extra };
  const done = runCli(argv, io).then((code) => ({ code, stdout: stdout.text, stderr: stderr.text }));
  return { done, stdout, stderr };
}
const cli = (argv: string[], extra: Partial<CliIo> = {}): Promise<Run> => start(argv, extra).done;

const exists = (file: string): Promise<boolean> => stat(file).then(() => true, () => false);
const loadSaved = (account = 'default', dir = snapshots()): Promise<AccountSnapshot | undefined> => createEncryptedFileStore({ dir, key }).load(account);
const lines = (s: string): string[] => s.split('\n').filter((l) => l !== '');

/** Mọi bí mật của phiên: khoá, deviceId, giá trị cookie đủ dài để không trùng chữ thường. */
async function secretsOf(account = 'default'): Promise<string[]> {
  const snap = await loadSaved(account);
  return [key, ...(snap === undefined ? [] : [snap.deviceId, ...snap.cookies.map((c) => c.value).filter((v) => v.length >= 8)])];
}
function expectClean(run: Pick<Run, 'stdout' | 'stderr'>, secrets: string[]): void {
  for (const s of secrets) {
    expect(run.stdout).not.toContain(s);
    expect(run.stderr).not.toContain(s);
  }
}

async function loggedIn(argv: string[] = []): Promise<Run> {
  const r = await cli(['login', ...argv]);
  expect(r.code, r.stderr).toBe(EXIT.ok);
  return r;
}

describe('help, version, keygen, doctor', () => {
  it('--help lists every command on stdout and exits 0', async () => {
    const r = await cli(['--help']);
    expect(r.code).toBe(EXIT.ok);
    expect(r.stderr).toBe('');
    expect(r.stdout).toContain('Usage: zalo-personal <command> [options]');
    for (const c of ['doctor', 'keygen', 'login', 'send', 'friends', 'groups', 'listen', 'sync', 'logout']) expect(r.stdout).toContain(`  ${c}`);
    expect(r.stdout).toContain('ZALO_SNAPSHOT_KEY');
  });

  it('shows help for one command with "help <command>" and "<command> --help"', async () => {
    const a = await cli(['help', 'send']);
    const b = await cli(['send', '--help']);
    expect(a.code).toBe(EXIT.ok);
    expect(b.code).toBe(EXIT.ok);
    expect(a.stdout).toBe(b.stdout);
    expect(a.stdout).toContain('Usage: zalo-personal send --to <id> --text <message>');
    expect(a.stdout).toContain('--group');
  });

  it('with no arguments prints the usage on stderr and exits 2', async () => {
    const r = await cli([]);
    expect(r.code).toBe(EXIT.usage);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('Usage: zalo-personal <command>');
  });

  it('--version prints the package version', async () => {
    const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { version: string; name: string; bin: Record<string, string> };
    expect(VERSION).toBe(pkg.version);
    expect(pkg.bin['zalo-personal']).toBe('./dist/src/cli.js');
    for (const flag of ['--version', '-v', 'version']) {
      const r = await cli([flag]);
      expect(r).toEqual({ code: EXIT.ok, stdout: `${pkg.version}\n`, stderr: '' });
    }
    const bin = await readFile(new URL('../src/cli.ts', import.meta.url), 'utf8');
    expect(bin.split(/\r?\n/)[0]).toBe('#!/usr/bin/env node');
  });

  it('keygen prints a fresh 32-byte base64 key that the encrypted store accepts', async () => {
    const a = await cli(['keygen'], { env: {} });
    const b = await cli(['keygen', '--json'], { env: {} });
    expect(a.code).toBe(EXIT.ok);
    const k = a.stdout.trim();
    expect(a.stdout).toBe(`${k}\n`);
    expect(k).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    expect(Buffer.from(k, 'base64')).toHaveLength(32);
    expect(() => createEncryptedFileStore({ dir: root, key: k })).not.toThrow();
    const other = (JSON.parse(b.stdout) as { key: string }).key;
    expect(Buffer.from(other, 'base64')).toHaveLength(32);
    expect(other).not.toBe(k);
  });

  it('doctor --json reports runtime, BoringSSL, zstd, WebSocket, key and sessions', async () => {
    const support = checkPlatformSupport();
    const r = await cli(['doctor', '--json']);
    const report = JSON.parse(r.stdout) as Record<string, any>;
    expect(report).toMatchObject({
      ok: support.boringSslReady,
      cli: { name: '@nextstudio/zalo-personal-cli', version: VERSION },
      runtime: { name: 'node', version: process.versions.node, platform: process.platform, arch: process.arch },
      boringSsl: { supported: support.supported, ready: support.boringSslReady, target: support.target ?? null },
      capabilities: { zstd: support.runtime.capabilities.zstd, globalWebSocket: support.runtime.capabilities.globalWebSocket },
      snapshot: { dir: snapshots(), key: 'ok', accounts: [] },
    });
    expect(Array.isArray(report.notes)).toBe(true);
    expect(report.notes.join('\n')).toContain('zalo-personal login');
    expect(r.code).toBe(support.boringSslReady ? EXIT.ok : EXIT.failure);
    expectClean(r, [key]);

    const human = await cli(['doctor']);
    expect(human.stdout).toContain('BoringSSL');
    expect(human.stdout).toContain('Snapshot key  ok');
  });

  it('doctor flags a missing or malformed key without echoing it', async () => {
    const missing = JSON.parse((await cli(['doctor', '--json'], { env: {} })).stdout) as Record<string, any>;
    expect(missing.ok).toBe(false);
    expect(missing.snapshot.key).toBe('missing');
    expect(missing.notes.join('\n')).toContain('zalo-personal keygen');

    const bad = 'definitely-not-a-valid-snapshot-key';
    const r = await cli(['doctor', '--json'], { env: { ZALO_SNAPSHOT_KEY: bad } });
    expect(r.code).toBe(EXIT.failure);
    expect((JSON.parse(r.stdout) as Record<string, any>).snapshot.key).toBe('invalid');
    expectClean(r, [bad]);
  });
});

describe('login', () => {
  it('writes the QR as a private PNG, saves an encrypted snapshot and deletes the QR on exit', async () => {
    sim.scan = ['wait', 'wait', 'wait'];
    const qr = path.join(snapshots(), 'qr-default.png');
    const run = start(['login']);
    await vi.waitFor(() => expect(run.stderr.text).toContain('Scan the QR code'), { timeout: 3000 });
    expect(await readFile(qr, 'utf8')).toBe('png-1');
    if (process.platform !== 'win32') expect((await stat(qr)).mode & 0o777).toBe(0o600);
    expect(run.stderr.text).toContain(qr);

    const r = await run.done;
    expect(r.code, r.stderr).toBe(EXIT.ok);
    expect(r.stdout).toContain('Logged in as Tiệm Thử (uid 900000000000000001)');
    expect(r.stderr).toContain('Scanned by Tiệm Thử');
    expect(await exists(qr)).toBe(false);

    const saved = await loadSaved();
    expect(saved).toMatchObject({ version: 1, id: 'default', uid: sim.uid });
    expect(saved?.cookies.some((c) => c.name === 'zpsid')).toBe(true);
    // Trên đĩa chỉ có bản mã: không thấy cookie hay deviceId dạng chữ.
    const raw = await readFile(path.join(snapshots(), 'default.snapshot'));
    expect(raw.subarray(0, 4).toString()).toBe('ZPS1');
    expect(raw.includes(Buffer.from(saved?.deviceId ?? 'x'))).toBe(false);
    expect(await readdir(snapshots())).toEqual(['default.snapshot']);
    expectClean(r, await secretsOf());
  });

  it('honours --qr-out, --browser, --os and --proxy, and never prints the proxy password', async () => {
    sim.scan = ['second'];
    const qr = path.join(root, 'out', 'code.png');
    const proxy = 'socks5://shopuser:SuperSecretPass42@10.0.0.1:1080';
    const r = await cli(['login', '--json', '--qr-out', 'out/code.png', '--browser', 'firefox', '--os', 'linux', '--proxy', proxy]);
    expect(r.code, r.stderr).toBe(EXIT.ok);
    const result = JSON.parse(r.stdout) as Record<string, unknown>;
    expect(result).toMatchObject({ ok: true, account: 'default', uid: sim.uid, name: 'Tiệm Thử', os: 'linux', proxy: 'socks5://***:***@10.0.0.1:1080' });
    expect(String(result.browser)).toMatch(/^firefox_/);
    expect(r.stderr).toContain('second scan');
    expect(r.stderr).toContain(qr);
    expect(await exists(qr)).toBe(false);
    expect((await loadSaved())?.proxy).toBe(proxy);
    expectClean(r, ['SuperSecretPass42', 'shopuser:SuperSecretPass42', ...(await secretsOf())]);
  });

  it('logging in again keeps the device identity', async () => {
    await loggedIn();
    const first = await loadSaved();
    await loggedIn();
    const second = await loadSaved();
    expect(second?.deviceId).toBe(first?.deviceId);
    expect(second?.profile).toEqual(first?.profile);
  });

  it('fails before any network call when ZALO_SNAPSHOT_KEY is missing', async () => {
    const r = await cli(['login'], { env: {} });
    expect(r.code).toBe(EXIT.config);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('ZALO_SNAPSHOT_KEY is not set');
    expect(r.stderr).toContain('zalo-personal keygen');
    expect(sim.calls).toHaveLength(0);
    expect(await exists(snapshots())).toBe(false);
  });

  it('rejects a malformed key without echoing it', async () => {
    const bad = 'short-but-secret-key-value';
    const r = await cli(['login'], { env: { ZALO_SNAPSHOT_KEY: bad } });
    expect(r.code).toBe(EXIT.config);
    expect(r.stderr).toContain('not a valid key');
    expectClean(r, [bad]);
    expect(sim.calls).toHaveLength(0);
  });

  it('Ctrl+C while waiting for the scan exits 130, deletes the QR and saves nothing', async () => {
    sim.scan = Array.from({ length: 40 }, () => 'wait' as const);
    const stop = new AbortController();
    const qr = path.join(snapshots(), 'qr-default.png');
    const run = start(['login'], { signal: stop.signal });
    await vi.waitFor(async () => expect(await exists(qr)).toBe(true), { timeout: 3000 });
    stop.abort();
    const r = await run.done;
    expect(r.code).toBe(EXIT.interrupted);
    expect(r.stderr).toContain('Cancelled.');
    expect(await exists(qr)).toBe(false);
    expect(await loadSaved()).toBeUndefined();
  });

  it('a login declined on the phone exits 1 and leaves no QR or snapshot', async () => {
    sim.confirm = ['declined'];
    const r = await cli(['login']);
    expect(r.code).toBe(EXIT.failure);
    expect(r.stderr).toContain('declined on the phone');
    expect(await exists(path.join(snapshots(), 'qr-default.png'))).toBe(false);
    expect(await loadSaved()).toBeUndefined();
  });

  it('reads the account id and directory from ZALO_ACCOUNT_ID and ZALO_SNAPSHOT_DIR', async () => {
    const env = { ZALO_SNAPSHOT_KEY: key, ZALO_ACCOUNT_ID: 'shop-1', ZALO_SNAPSHOT_DIR: 'snaps' };
    const r = await cli(['login', '--json'], { env });
    expect(r.code, r.stderr).toBe(EXIT.ok);
    expect(JSON.parse(r.stdout)).toMatchObject({ account: 'shop-1', snapshot: path.join(root, 'snaps', 'shop-1.snapshot') });
    expect(await loadSaved('shop-1', path.join(root, 'snaps'))).toMatchObject({ id: 'shop-1' });
    const friends = await cli(['friends', '--json'], { env });
    expect(friends.code, friends.stderr).toBe(EXIT.ok);
  });
});

describe('commands on a saved session', () => {
  it('friends --json lists friends, sorted by name', async () => {
    await loggedIn();
    const r = await cli(['friends', '--json']);
    expect(r.code, r.stderr).toBe(EXIT.ok);
    expect(JSON.parse(r.stdout)).toEqual([
      { id: KHACH, name: 'Khách A', avatarUrl: 'https://s120-ava-talk.zadn.vn/k.jpg' },
      { id: BIG, name: 'Khách B', avatarUrl: 'https://s120-ava-talk.zadn.vn/k.jpg' },
    ]);
    expectClean(r, await secretsOf());

    const human = await cli(['friends']);
    expect(lines(human.stdout)).toEqual(['ID                  NAME', `${KHACH}  Khách A`, `${BIG}    Khách B`]);
  });

  it('groups --json lists groups with the account role', async () => {
    await loggedIn();
    const r = await cli(['groups', '--json']);
    expect(r.code, r.stderr).toBe(EXIT.ok);
    expect(JSON.parse(r.stdout)).toEqual([{
      id: NHOM, name: 'Nhóm thử', description: 'Mô tả', community: false, totalMembers: 3, role: 'owner', ownerId: sim.uid, avatarUrl: 'https://s120-ava-grp-talk.zadn.vn/g.jpg',
    }]);
    const human = await cli(['groups']);
    expect(lines(human.stdout)).toEqual(['ID                  MEMBERS  ROLE   NAME', `${NHOM}  3        owner  Nhóm thử`]);
  });

  it('send --json sends a direct text, a group text, and a message read from stdin', async () => {
    await loggedIn();
    const direct = await cli(['send', '--to', KHACH, '--text', 'Xin chào từ CLI', '--json'], { now: () => 1_767_000_000_000 });
    expect(direct.code, direct.stderr).toBe(EXIT.ok);
    expect(JSON.parse(direct.stdout)).toEqual({ ok: true, account: 'default', to: KHACH, group: false, msgId: expect.stringMatching(/^\d+$/), clientId: 1_767_000_000_000 });
    expect(sim.calls.at(-1)).toMatchObject({ path: '/api/message/sms', params: { message: 'Xin chào từ CLI', toid: KHACH, clientId: 1_767_000_000_000 } });

    const group = await cli(['send', '--to', NHOM, '--group', '--text', 'Chào cả nhóm', '--json']);
    expect(group.code, group.stderr).toBe(EXIT.ok);
    expect(JSON.parse(group.stdout)).toMatchObject({ ok: true, to: NHOM, group: true });
    expect(sim.calls.at(-1)).toMatchObject({ path: '/api/group/sendmsg', params: { message: 'Chào cả nhóm', grid: NHOM } });

    const piped = await cli(['send', '--to', KHACH, '--text', '-'], { stdin: Readable.from([Buffer.from('Đơn #42 đã sẵn sàng\n')]) });
    expect(piped.code, piped.stderr).toBe(EXIT.ok);
    expect(piped.stdout).toMatch(/^Sent to 800000000000000009 \(message \d+\)\.\n$/);
    expect(sim.calls.at(-1)).toMatchObject({ path: '/api/message/sms', params: { message: 'Đơn #42 đã sẵn sàng' } });
    expectClean(direct, await secretsOf());
  });

  it('logout --remove-snapshot signs out of Zalo and deletes the local snapshot', async () => {
    await loggedIn();
    const r = await cli(['logout', '--remove-snapshot', '--json']);
    expect(r.code, r.stderr).toBe(EXIT.ok);
    expect(JSON.parse(r.stdout)).toMatchObject({ ok: true, account: 'default', signedOut: true, snapshotRemoved: true });
    expect(sim.loggedIn).toBe(false);
    expect(await exists(path.join(snapshots(), 'default.snapshot'))).toBe(false);
    const after = await cli(['friends']);
    expect(after.code).toBe(EXIT.config);
    expect(after.stderr).toContain('No saved session for account "default"');
  });

  it('logout without --remove-snapshot keeps the identity; the next command asks for a new login (exit 4)', async () => {
    await loggedIn();
    const before = await loadSaved();
    const r = await cli(['logout']);
    expect(r.code, r.stderr).toBe(EXIT.ok);
    expect(r.stdout).toContain('Signed out of Zalo');
    const kept = await loadSaved();
    expect(kept?.deviceId).toBe(before?.deviceId);
    expect(kept?.cookies).toEqual([]);
    const send = await cli(['send', '--to', KHACH, '--text', 'alo']);
    expect(send.code).toBe(EXIT.auth);
    expect(send.stderr).toContain('expired or was signed out');
    expect(send.stderr).toContain('zalo-personal login');
  });

  it('logout keeps the saved session when Zalo cannot be reached, so it can be retried', async () => {
    await loggedIn();
    const before = await loadSaved();
    const offline: CliIo['transportFactory'] = () => ({
      fetch: (url, init) => (url.includes('/jr/logout-token') ? Promise.reject(new TypeError('fetch failed')) : sim.transport.fetch(url, init)),
      openSocket: (url, headers) => sim.transport.openSocket(url, headers),
    });
    const r = await cli(['logout'], { transportFactory: offline });
    expect(r.code).toBe(EXIT.failure);
    expect(r.stderr).toContain('Network error');
    expect(r.stderr).toContain('kept so you can retry');
    expect((await loadSaved())?.cookies).toEqual(before?.cookies);
    expect(sim.loggedIn).toBe(true);
  });

  it('a snapshot opened with another key fails with exit 3 and a hint', async () => {
    await loggedIn();
    const r = await cli(['friends'], { env: { ZALO_SNAPSHOT_KEY: generateSnapshotKey() } });
    expect(r.code).toBe(EXIT.config);
    expect(r.stderr).toContain('could not be decrypted');
  });

  it('listen --ndjson streams one JSON object per line and stops cleanly on abort', async () => {
    await loggedIn();
    const secrets = await secretsOf();
    const stop = new AbortController();
    const run = start(['listen', '--ndjson'], { signal: stop.signal });
    const events = (): Record<string, any>[] => lines(run.stdout.text).map((l) => JSON.parse(l) as Record<string, any>);
    await vi.waitFor(() => expect(events().map((e) => e.type)).toContain('ready'), { timeout: 3000 });

    sim.receive({ msgId: '9001', cliMsgId: '1', uidFrom: KHACH, content: 'Còn phòng không shop?' });
    sim.receiveGroup({ msgId: '9002', cliMsgId: '2', uidFrom: KHACH, content: 'Chào nhóm' });
    sim.push(612, { reacts: [{ uidFrom: KHACH, idTo: '0', ts: '1', content: JSON.stringify({ rMsg: [{ gMsgID: '9001', cMsgID: '1' }], rIcon: '/-heart', rType: 5 }) }] });
    await vi.waitFor(() => expect(events().filter((e) => e.type !== 'ready').length).toBeGreaterThanOrEqual(3), { timeout: 3000 });

    sim.drop(1006);
    await vi.waitFor(() => expect(events().filter((e) => e.type === 'ready')).toHaveLength(2), { timeout: 8000 });
    stop.abort();
    const r = await run.done;
    expect(r.code, r.stderr).toBe(EXIT.ok);

    const all = events();
    for (const e of all) {
      expect(e).toMatchObject({ type: expect.any(String), account: 'default', ts: expect.any(Number) });
      expect(Object.keys(e)[0]).toBe('type');
    }
    expect(all.find((e) => e.type === 'message' && !e.group)).toMatchObject({
      group: false, threadId: KHACH, msgId: '9001', senderId: KHACH, senderName: 'Khách A', fromMe: false, msgType: 'webchat', text: 'Còn phòng không shop?',
    });
    expect(all.find((e) => e.type === 'message' && e.group)).toMatchObject({ group: true, threadId: NHOM, msgId: '9002', senderId: KHACH, text: 'Chào nhóm' });
    expect(all.find((e) => e.type === 'reaction')).toMatchObject({ threadId: KHACH, icon: '/-heart', targets: [{ msgId: '9001', cliMsgId: '1' }] });
    expect(all.find((e) => e.type === 'closed' && e.reconnecting)).toMatchObject({ kind: 'lost', code: 1006 });
    expect(all.find((e) => e.type === 'reconnecting')).toMatchObject({ attempt: 1 });
    expect(all.at(-1)).toMatchObject({ type: 'closed', kind: 'manual', code: 1000, reconnecting: false });
    expectClean(r, secrets);
  }, 20_000);

  it('listen prints readable lines without --ndjson', async () => {
    await loggedIn();
    const stop = new AbortController();
    const run = start(['listen'], { signal: stop.signal });
    await vi.waitFor(() => expect(run.stderr.text).toContain('Listening as "default"'), { timeout: 3000 });
    sim.receive({ msgId: '9001', cliMsgId: '1', uidFrom: KHACH, content: 'alo \u001b[31mshop' });
    await vi.waitFor(() => expect(run.stdout.text).toContain('Khách A: alo'), { timeout: 3000 });
    stop.abort();
    const r = await run.done;
    expect(r.code).toBe(EXIT.ok);
    // Mã điều khiển terminal trong tin của người khác bị bỏ.
    expect(r.stdout).not.toContain('\u001b');
    expect(r.stdout).toMatch(new RegExp(`^\\d{2}:\\d{2}:\\d{2}  ${KHACH}  Khách A: alo  \\[31mshop\\n$`));
  });

  it('listen with an expired session exits 4', async () => {
    await loggedIn();
    sim.loggedIn = false;
    const r = await cli(['listen', '--ndjson'], { signal: new AbortController().signal });
    expect(r.code).toBe(EXIT.auth);
    expect(r.stderr).toContain('zalo-personal login');
  });

  it.skipIf(!simHasZstd)('sync --ndjson pulls history from the phone and ends with sync_done', async () => {
    await loggedIn();
    const at = 1_760_000_000_000;
    sim.phone.threads = [{ id: KHACH, messages: [{ id: '31', cid: '11', from: KHACH, at, text: 'tin cũ trên điện thoại' }] }];
    const r = await cli(['sync', '--ndjson', '--since', '0'], { signal: new AbortController().signal });
    expect(r.code, r.stderr).toBe(EXIT.ok);
    const events = lines(r.stdout).map((l) => JSON.parse(l) as Record<string, any>);
    expect(events.filter((e) => e.type === 'phone_status').map((e) => e.status)).toContain('confirmed');
    expect(events.find((e) => e.type === 'message')).toMatchObject({ group: false, threadId: KHACH, msgId: '31', sentAt: at, text: 'tin cũ trên điện thoại' });
    expect(events.at(-1)).toMatchObject({ type: 'sync_done', conversations: 1, messages: 1, failed: [] });
  }, 20_000);
});

describe('usage errors', () => {
  it('an unknown command exits 2 and suggests the closest one', async () => {
    const r = await cli(['frends']);
    expect(r.code).toBe(EXIT.usage);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('Unknown command "frends"');
    expect(r.stderr).toContain('Did you mean "friends"?');
  });

  it('missing or bad flags exit 2 with the command usage on stderr', async () => {
    const noTo = await cli(['send', '--text', 'hi']);
    expect(noTo.code).toBe(EXIT.usage);
    expect(noTo.stderr).toContain('Missing --to <id>');
    expect(noTo.stderr).toContain('Usage: zalo-personal send --to <id> --text <message>');

    const noText = await cli(['send', '--to', KHACH]);
    expect(noText.code).toBe(EXIT.usage);
    expect(noText.stderr).toContain('Missing --text <message>');

    const notId = await cli(['send', '--to', 'Khách A', '--text', 'hi']);
    expect(notId.code).toBe(EXIT.usage);
    expect(notId.stderr).toContain('numeric Zalo user or group id');

    const unknown = await cli(['friends', '--bogus']);
    expect(unknown.code).toBe(EXIT.usage);
    expect(unknown.stderr).toContain("Unknown option '--bogus'");
    expect(unknown.stderr).toContain('Usage: zalo-personal friends');

    const browser = await cli(['login', '--browser', 'netscape']);
    expect(browser.code).toBe(EXIT.usage);
    expect(browser.stderr).toContain('--browser must be one of: chrome, edge, firefox, safari');

    const proxy = await cli(['login', '--proxy', 'ftp://u:p@host']);
    expect(proxy.code).toBe(EXIT.usage);
    expect(proxy.stderr).toContain('--proxy must be');

    const account = await cli(['friends', '--account', '../escape']);
    expect(account.code).toBe(EXIT.usage);
    expect(account.stderr).toContain('Invalid account id');

    const order = await cli(['--account', 'x', 'friends']);
    expect(order.code).toBe(EXIT.usage);
    expect(order.stderr).toContain('Put the command first');

    const since = await cli(['sync', '--since', 'yesterday-ish']);
    expect(since.code).toBe(EXIT.usage);
    expect(sim.calls).toHaveLength(0);
  });

  it('commands that need a session explain how to log in when there is none', async () => {
    const r = await cli(['send', '--to', KHACH, '--text', 'alo']);
    expect(r.code).toBe(EXIT.config);
    expect(r.stderr).toContain(`No saved session for account "default" in ${snapshots()}`);
    expect(r.stderr).toContain('Log in first: zalo-personal login');
  });

  it('--json turns errors into one JSON object on stderr', async () => {
    const r = await cli(['send', '--json', '--text', 'hi']);
    expect(r.code).toBe(EXIT.usage);
    expect(r.stdout).toBe('');
    expect(JSON.parse(r.stderr)).toEqual({ error: { code: 'usage', message: 'Missing --to <id>.', hint: 'Run "zalo-personal send --help" for usage.' }, exitCode: EXIT.usage });
  });

  it('a stray snapshot file that is not ours is reported, not trusted', async () => {
    await writeFile(path.join(root, 'junk.snapshot'), 'not a snapshot');
    await rm(snapshots(), { recursive: true, force: true });
    const r = await cli(['friends', '--dir', '.', '--account', 'junk']);
    expect(r.code).toBe(EXIT.config);
    expect(r.stderr).toContain('could not be decrypted');
  });
});
