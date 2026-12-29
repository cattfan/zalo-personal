// Các lệnh của zalo-personal và runCli(argv, io): không đụng process, nên test gọi thẳng trong bộ nhớ với máy Zalo giả.
// Bí mật (ZALO_SNAPSHOT_KEY, cookie, deviceId, mật khẩu proxy) không bao giờ ra stdout hay stderr: Output che lần cuối mọi dòng in.
import { mkdir, open, rm } from 'node:fs/promises';
import path from 'node:path';
import {
  checkPlatformSupport, generateSnapshotKey, isAuthError, listFriends, listGroupIds, readGroups, redactProxyUrl, sendText, validateProxyUrl,
  ZaloAccountClient, ZaloWebError,
  type AccountSnapshot, type BrowserFamily, type BrowserOs, type ListenerEvents, type PhoneStatus, type SnapshotStore, type TransportFactory, type ZaloGroup,
} from '@nextstudio/zalo-personal';
import { CliError, describeError, EXIT, usageError } from './errors.ts';
import {
  friendEvent, friendLine, groupEvent, groupLine, messageEvent, messageLine, reactionEvent, reactionLine, receiptEvent, receiptLine, typingEvent,
} from './events.ts';
import {
  ACCOUNT_OPTIONS, accountOf, DEFAULT_DIR, dirOf, flag, JSON_OPTION, oneOf, parseCommand, required, text, threadIdOf, timeOf,
  type Env, type OptionSpec, type OptionValues,
} from './options.ts';
import { clock, Output, plain, table, type CliWriter } from './output.ts';
import { hideSnapshot, keyStatus, listAccounts, loadSnapshot, openStore, proxySecrets, snapshotPath, SnapshotWriter } from './store.ts';
import { BIN, NAME, VERSION } from './version.ts';

export interface CliIo {
  stdout: CliWriter;
  stderr: CliWriter;
  /** Biến môi trường (ZALO_SNAPSHOT_KEY, ZALO_ACCOUNT_ID, ZALO_SNAPSHOT_DIR). Không khai: rỗng. */
  env?: Env;
  /** Thư mục để giải đường dẫn tương đối. Mặc định: thư mục của tiến trình. */
  cwd?: string;
  /** Cho send --text -. */
  stdin?: AsyncIterable<string | Uint8Array>;
  /** Dừng login, listen, sync (bin nối với SIGINT/SIGTERM). */
  signal?: AbortSignal;
  /** Đường ra mạng khác lõi BoringSSL, vd: máy Zalo giả trong test. */
  transportFactory?: TransportFactory;
  /** Đồng hồ, cho test. */
  now?: () => number;
}

interface Ctx {
  command: Command;
  values: OptionValues;
  out: Output;
  io: CliIo;
  env: Env;
  cwd: string;
  json: boolean;
  signal: AbortSignal | undefined;
  account: string;
  dir: string;
  now: () => number;
}

interface Command {
  name: string;
  summary: string;
  usage: string;
  options: OptionSpec;
  /** Dòng mô tả từng tham số riêng của lệnh, cho --help. */
  details: string[];
  examples: string[];
  /** Có dùng --account, --dir. */
  account: boolean;
  run(ctx: Ctx): Promise<number>;
}

const BROWSERS: readonly BrowserFamily[] = ['chrome', 'edge', 'firefox', 'safari'];
const OSES: readonly BrowserOs[] = ['windows', 'macos', 'linux'];
const GROUP_BATCH = 50;

// ---- Phiên đã lưu ----

function transport(ctx: Ctx): { transportFactory?: TransportFactory } {
  return ctx.io.transportFactory === undefined ? {} : { transportFactory: ctx.io.transportFactory };
}

/** Mở tài khoản từ phiên đã lưu, chạy việc, rồi đóng và chờ ghi xong mọi lần cookie xoay. */
async function withAccount<T>(
  ctx: Ctx,
  opts: { keepAlive: boolean; store?: SnapshotStore; /** false: bên gọi tự lưu (logout). */ persist?: boolean },
  run: (client: ZaloAccountClient) => Promise<T>,
): Promise<T> {
  const store = opts.store ?? openStore(ctx.dir, ctx.env, ctx.out);
  const snapshot = await loadSnapshot(store, ctx.dir, ctx.account, ctx.out);
  const writer = new SnapshotWriter(store, ctx.out);
  const client = await ZaloAccountClient.fromSnapshot(snapshot, {
    ...(opts.persist === false ? {} : { onSnapshotChange: writer.save }),
    ...(opts.keepAlive ? {} : { keepAliveIntervalMs: 0 }),
    ...transport(ctx),
  });
  try {
    return await run(client);
  } finally {
    await client.close().catch(() => undefined);
    await writer.flush();
  }
}

/** Tệp ảnh QR: quyền 0o600, không đi theo symlink có sẵn, xoá ngay khi quét xong và khi lệnh kết thúc. */
class QrFile {
  readonly path: string;
  #chain: Promise<void> = Promise.resolve();
  #written = false;
  error: unknown;

  constructor(file: string) { this.path = file; }

  show(pngBase64: string, then: () => void, fail: () => void): void {
    this.#chain = this.#chain.then(async () => {
      await mkdir(path.dirname(this.path), { recursive: true, mode: 0o700 });
      await rm(this.path, { force: true });
      this.#written = true;
      const fh = await open(this.path, 'wx', 0o600);
      try { await fh.writeFile(Buffer.from(pngBase64, 'base64')); } finally { await fh.close(); }
      then();
    }).catch((e: unknown) => {
      this.error ??= e;
      fail();
    });
  }

  remove(): void { this.#chain = this.#chain.then(() => this.#unlink()); }

  async dispose(): Promise<void> {
    await this.#chain.catch(() => undefined);
    await this.#unlink();
  }

  async #unlink(): Promise<void> {
    if (!this.#written) return;
    this.#written = false;
    await rm(this.path, { force: true }).catch(() => undefined);
  }
}

/** Gộp tín hiệu dừng của người dùng với một tín hiệu riêng của lệnh. */
function linkedAbort(signal: AbortSignal | undefined): { controller: AbortController; dispose: () => void } {
  const controller = new AbortController();
  const onAbort = (): void => { controller.abort(); };
  if (signal?.aborted === true) controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  return { controller, dispose: () => { signal?.removeEventListener('abort', onAbort); } };
}

async function readStdin(ctx: Ctx): Promise<string> {
  const input = ctx.io.stdin;
  if (input === undefined) throw usageError('send', '--text - reads the message from stdin, but no stdin is attached.');
  const parts: Buffer[] = [];
  for await (const chunk of input) parts.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk));
  return Buffer.concat(parts).toString('utf8').replace(/\r?\n$/, '');
}

// ---- Lệnh ----

const keygen: Command = {
  name: 'keygen',
  summary: 'Print a new random ZALO_SNAPSHOT_KEY',
  usage: `${BIN} keygen [--json]`,
  options: { ...JSON_OPTION },
  details: [],
  examples: [`export ZALO_SNAPSHOT_KEY="$(${BIN} keygen)"`, `${BIN} keygen > /run/secrets/zalo_snapshot_key`],
  account: false,
  async run(ctx) {
    const key = generateSnapshotKey();
    if (ctx.json) ctx.out.json({ key });
    else ctx.out.line(key);
    return EXIT.ok;
  },
};

const doctor: Command = {
  name: 'doctor',
  summary: 'Check this machine: runtime, BoringSSL transport, zstd, snapshot key',
  usage: `${BIN} doctor [--dir <path>] [--json]`,
  options: { ...JSON_OPTION, dir: { type: 'string', short: 'd' } },
  details: [],
  examples: [`${BIN} doctor`, `${BIN} doctor --json | jq .boringSsl`],
  account: false,
  async run(ctx) {
    const support = checkPlatformSupport();
    const dir = dirOf(ctx.values, ctx.env, ctx.cwd);
    const key = keyStatus(ctx.env);
    const accounts = await listAccounts(dir);
    const notes = [...support.notes];
    if (key === 'missing') notes.push(`ZALO_SNAPSHOT_KEY is not set: create one with "${BIN} keygen" and export it before "${BIN} login".`);
    if (key === 'invalid') notes.push(`ZALO_SNAPSHOT_KEY is not a valid key (32 random bytes as base64 or hex): create a new one with "${BIN} keygen".`);
    if (accounts.length === 0) notes.push(`No saved sessions in ${dir}: run "${BIN} login" to add one.`);
    const ok = support.boringSslReady && key === 'ok';
    const { runtime } = support;
    const report = {
      ok,
      cli: { name: NAME, version: VERSION },
      runtime: { name: runtime.runtime, version: runtime.version, platform: runtime.platform, arch: runtime.arch },
      boringSsl: { supported: support.supported, ready: support.boringSslReady, target: support.target ?? null },
      capabilities: runtime.capabilities,
      snapshot: { dir, key, accounts },
      notes,
    };
    if (ctx.json) {
      ctx.out.json(report);
    } else {
      const yes = (b: boolean): string => (b ? 'yes' : 'no');
      const rows: [string, string][] = [
        ['Runtime', `${runtime.runtime} ${runtime.version} (${runtime.platform}-${runtime.arch})`],
        ['BoringSSL', support.boringSslReady ? `ready (${support.target ?? ''})` : support.supported ? `not loaded (${support.target ?? ''})` : 'no prebuilt binary for this machine'],
        ['zstd', `${yes(runtime.capabilities.zstd)}${runtime.capabilities.zstd ? '' : ' (sync needs it)'}`],
        ['WebSocket', yes(runtime.capabilities.globalWebSocket)],
        ['Snapshot key', key],
        ['Sessions', accounts.length === 0 ? `none in ${dir}` : `${accounts.join(', ')} (in ${dir})`],
      ];
      ctx.out.line(`${BIN} ${VERSION}`);
      for (const line of table(['', ''], rows).slice(1)) ctx.out.line(`  ${line}`);
      if (notes.length > 0) {
        ctx.out.line();
        ctx.out.line('Notes:');
        for (const n of notes) ctx.out.line(`  - ${n}`);
      }
      ctx.out.line();
      ctx.out.line(ok ? 'Ready.' : 'Not ready: see the notes above.');
    }
    return ok ? EXIT.ok : EXIT.failure;
  },
};

const login: Command = {
  name: 'login',
  summary: 'Log in by scanning a QR code; saves an encrypted session',
  usage: `${BIN} login [--account <id>] [--dir <path>] [--browser <name>] [--os <name>] [--proxy <url>] [--qr-out <file.png>] [--json]`,
  options: {
    ...ACCOUNT_OPTIONS, ...JSON_OPTION,
    browser: { type: 'string' }, os: { type: 'string' }, proxy: { type: 'string' }, 'qr-out': { type: 'string' },
  },
  details: [
    '--browser <name>     chrome, edge, firefox or safari (default: a recent desktop browser picked per account)',
    '--os <name>          windows, macos or linux (safari: macos only)',
    '--proxy <url>        http://, https://, socks5:// or socks5h:// proxy pinned to this account, with user:password@ if needed; "none" removes it',
    '--qr-out <file.png>  Where to write the QR image (default: <dir>/qr-<account>.png); deleted after the scan',
    '',
    'Logging in again keeps the saved browser profile, device and proxy unless --browser, --os or --proxy is given.',
  ],
  examples: [
    `${BIN} login`,
    `${BIN} login --account shop-1 --browser chrome --os windows --proxy socks5://10.0.0.1:1080`,
    `${BIN} login --qr-out ./qr.png   # then open qr.png and scan it with the Zalo app`,
  ],
  account: true,
  async run(ctx) {
    const { out, values, account } = ctx;
    const browser = oneOf('login', values, 'browser', BROWSERS);
    const os = oneOf('login', values, 'os', OSES);
    if (browser === 'safari' && os !== undefined && os !== 'macos') throw usageError('login', 'Safari profiles exist only with --os macos.');
    const proxyArg = text(values, 'proxy')?.trim();
    let proxy: string | null | undefined;
    if (proxyArg !== undefined) {
      out.secret(...proxySecrets(proxyArg));
      if (proxyArg.toLowerCase() === 'none') proxy = null;
      else {
        try { proxy = validateProxyUrl(proxyArg); } catch {
          throw usageError('login', '--proxy must be an http://, https://, socks5:// or socks5h:// URL with a host, or "none".');
        }
        out.secret(...proxySecrets(proxy));
      }
    }
    const store = openStore(ctx.dir, ctx.env, out);
    let existing: AccountSnapshot | undefined;
    try {
      existing = await store.load(account);
    } catch (e) {
      if (!(e instanceof ZaloWebError && e.code === 'snapshot_unreadable')) throw e;
      out.note(`warning: the saved session for "${account}" cannot be read with this ZALO_SNAPSHOT_KEY; this login replaces it.`);
    }
    if (existing !== undefined) hideSnapshot(out, existing);
    const reuse = existing !== undefined && browser === undefined && os === undefined ? existing : undefined;
    const pinned = proxy === null ? undefined : proxy ?? existing?.proxy;
    const qrOut = text(values, 'qr-out');
    const qr = new QrFile(qrOut === undefined || qrOut.trim() === '' ? path.join(ctx.dir, `qr-${account}.png`) : path.resolve(ctx.cwd, qrOut));

    const client = await ZaloAccountClient.create({
      id: account,
      keepAliveIntervalMs: 0,
      ...(reuse === undefined
        ? { ...(browser === undefined ? {} : { browser }), ...(os === undefined ? {} : { os }) }
        : { profile: reuse.profile, deviceId: reuse.deviceId }),
      ...(pinned === undefined ? {} : { proxy: pinned }),
      ...transport(ctx),
    });
    out.secret(client.deviceId);
    const abort = linkedAbort(ctx.signal);
    try {
      const who = await client.loginWithQr({
        onQr: (code) => {
          qr.show(code.png, () => {
            const until = clock(code.expiresAt);
            out.note(code.second
              ? `Zalo asked for a second scan: scan the new QR code in ${qr.path} (expires ${until}).`
              : `Scan the QR code in ${qr.path} with the Zalo app on your phone (expires ${until}).`);
          }, () => { abort.controller.abort(); });
        },
        onScanned: (seen) => {
          qr.remove();
          out.note(`Scanned${seen.name === '' ? '' : ` by ${plain(seen.name)}`}. Confirm the login on your phone.`);
        },
      }, abort.controller.signal).catch((e: unknown) => { throw qr.error ?? e; });
      const session = await client.openSession();
      const snapshot = client.exportSnapshot();
      hideSnapshot(out, snapshot);
      await store.save(snapshot);
      const file = snapshotPath(ctx.dir, account);
      const proxyShown = pinned === undefined ? null : redactProxyUrl(pinned);
      if (ctx.json) {
        out.json({ ok: true, account, uid: session.uid, name: who.name, browser: client.profile.id, os: client.profile.os, proxy: proxyShown, snapshot: file });
      } else {
        out.line(`Logged in as ${who.name === '' ? 'this account' : plain(who.name)} (uid ${session.uid}).`);
        out.line(`Session saved for account "${account}": ${file}`);
      }
      return EXIT.ok;
    } finally {
      abort.dispose();
      await qr.dispose();
      await client.close().catch(() => undefined);
    }
  },
};

const send: Command = {
  name: 'send',
  summary: 'Send a text message to a person or a group',
  usage: `${BIN} send --to <id> --text <message> [--group] [--account <id>] [--dir <path>] [--json]`,
  options: { ...ACCOUNT_OPTIONS, ...JSON_OPTION, to: { type: 'string' }, text: { type: 'string' }, group: { type: 'boolean' } },
  details: [
    '--to <id>            Zalo user id, or group id with --group (ids come from "friends", "groups" and "listen")',
    '--text <message>     The message; "-" reads it from stdin',
    '--group              --to is a group',
  ],
  examples: [
    `${BIN} send --to 800000000000000009 --text "Hello from the CLI"`,
    `echo "Order #42 is ready" | ${BIN} send --to 700000000000000005 --group --text -`,
  ],
  account: true,
  async run(ctx) {
    const to = threadIdOf('send', ctx.values, 'to');
    let message = required('send', ctx.values, 'text', 'message');
    // Kiểm khoá trước khi chờ stdin: thiếu khoá thì báo ngay, không treo chờ người gõ.
    const store = openStore(ctx.dir, ctx.env, ctx.out);
    if (message === '-') {
      message = await readStdin(ctx);
      if (message.trim() === '') throw usageError('send', 'The message read from stdin is empty.');
    }
    const group = flag(ctx.values, 'group');
    const sent = await withAccount(ctx, { keepAlive: false, store }, async (client) => {
      const session = await client.openSession();
      const clientId = ctx.now();
      return { clientId, ...(await sendText(session, { toId: to, group, clientId }, message)) };
    });
    if (ctx.json) ctx.out.json({ ok: true, account: ctx.account, to, group, msgId: sent.msgId ?? null, clientId: sent.clientId });
    else ctx.out.line(`Sent to ${group ? 'group ' : ''}${to}${sent.msgId === undefined ? '.' : ` (message ${sent.msgId}).`}`);
    return EXIT.ok;
  },
};

const byName = (a: { name: string }, b: { name: string }): number => a.name.localeCompare(b.name, 'vi');

const friends: Command = {
  name: 'friends',
  summary: 'List friends',
  usage: `${BIN} friends [--account <id>] [--dir <path>] [--json]`,
  options: { ...ACCOUNT_OPTIONS, ...JSON_OPTION },
  details: [],
  examples: [`${BIN} friends`, `${BIN} friends --json | jq -r '.[] | "\\(.id) \\(.name)"'`],
  account: true,
  async run(ctx) {
    const list = await withAccount(ctx, { keepAlive: false }, async (client) => listFriends(await client.openSession()));
    const rows = list.map((f) => ({ id: f.id, name: f.name, ...(f.avatarUrl === undefined ? {} : { avatarUrl: f.avatarUrl }) })).sort(byName);
    if (ctx.json) ctx.out.json(rows);
    else if (rows.length === 0) ctx.out.line('No friends.');
    else for (const line of table(['ID', 'NAME'], rows.map((f) => [f.id, f.name]))) ctx.out.line(line);
    return EXIT.ok;
  },
};

const groups: Command = {
  name: 'groups',
  summary: 'List groups',
  usage: `${BIN} groups [--account <id>] [--dir <path>] [--json]`,
  options: { ...ACCOUNT_OPTIONS, ...JSON_OPTION },
  details: [],
  examples: [`${BIN} groups`, `${BIN} groups --json | jq '.[] | select(.role != "member")'`],
  account: true,
  async run(ctx) {
    const { uid, list } = await withAccount(ctx, { keepAlive: false }, async (client) => {
      const session = await client.openSession();
      const ids = await listGroupIds(session);
      const found: ZaloGroup[] = [];
      for (let i = 0; i < ids.length; i += GROUP_BATCH) found.push(...await readGroups(session, ids.slice(i, i + GROUP_BATCH)));
      return { uid: session.uid, list: found };
    });
    const rows = list.map((g) => ({
      id: g.id, name: g.name, description: g.description, community: g.community, totalMembers: g.totalMembers,
      role: g.ownerId === uid ? 'owner' : g.deputyIds.includes(uid) ? 'deputy' : 'member',
      ownerId: g.ownerId ?? null, ...(g.avatarUrl === undefined ? {} : { avatarUrl: g.avatarUrl }),
    })).sort(byName);
    if (ctx.json) ctx.out.json(rows);
    else if (rows.length === 0) ctx.out.line('No groups.');
    else for (const line of table(['ID', 'MEMBERS', 'ROLE', 'NAME'], rows.map((g) => [g.id, String(g.totalMembers), g.role, g.name]))) ctx.out.line(line);
    return EXIT.ok;
  },
};

/** In sự kiện: NDJSON lên stdout, hoặc dòng chữ cho người đọc (việc của đường nghe lên stderr). */
function eventPrinter(ctx: Ctx, ndjson: boolean) {
  let closed = false;
  return {
    get closed(): boolean { return closed; },
    close(): void { closed = true; },
    emit<E extends { type: string; account: string }>(event: E, human?: () => string, toStderr = false): void {
      if (closed) return;
      if (ndjson) {
        const { type, account, ...rest } = event;
        ctx.out.event({ type, account, ...rest, ts: ctx.now() });
      } else if (human !== undefined) {
        if (toStderr) ctx.out.note(human());
        else ctx.out.line(human());
      }
    },
  };
}

function closedError(kind: string, code: number): CliError {
  if (kind === 'duplicate') {
    return new CliError('listener_closed', 'Zalo Web was opened for this account somewhere else, so this listener was disconnected.', EXIT.failure, {
      hint: 'Close the other Zalo Web session, then run the command again.',
    });
  }
  return new CliError('listener_closed', `The realtime connection closed (${kind}, code ${code}) and will not reconnect.`, EXIT.failure);
}

const listen: Command = {
  name: 'listen',
  summary: 'Stream realtime events; one JSON object per line with --ndjson',
  usage: `${BIN} listen [--account <id>] [--dir <path>] [--ndjson]`,
  options: { ...ACCOUNT_OPTIONS, ...JSON_OPTION, ndjson: { type: 'boolean' } },
  details: [
    '--ndjson             One JSON object per line on stdout (--json does the same)',
    '',
    'Event types: ready, message, reaction, receipt, typing, group_event, friend_event, reconnecting, reconnected, error, closed, expired.',
    'Every event has "type", "account" and "ts" (ms). Reconnects by itself; stops on Ctrl+C (exit 0) or when the session expires (exit 4).',
  ],
  examples: [
    `${BIN} listen`,
    `${BIN} listen --ndjson | jq -c 'select(.type == "message") | {threadId, text}'`,
    `${BIN} listen --ndjson | python3 my_bot.py`,
  ],
  account: true,
  async run(ctx) {
    const ndjson = flag(ctx.values, 'ndjson') || ctx.json;
    const { account } = ctx;
    return withAccount(ctx, { keepAlive: true }, async (client) => {
      const session = await client.openSession();
      const uid = session.uid;
      const p = eventPrinter(ctx, ndjson);
      let stop!: (error?: unknown) => void;
      const stopped = new Promise<unknown>((resolve) => { stop = (error) => { if (!p.closed) { p.close(); resolve(error); } }; });
      let lastError: unknown;
      const events: ListenerEvents = {
        onReady: () => { p.emit({ type: 'ready', account, uid }, () => `Listening as "${account}" (uid ${uid}). Press Ctrl+C to stop.`, true); },
        onMessages: (list) => {
          for (const m of list) { const e = messageEvent(account, uid, m, false); if (e !== undefined) p.emit(e, () => messageLine(e)); }
        },
        onGroupMessages: (list) => {
          for (const m of list) { const e = messageEvent(account, uid, m, true); if (e !== undefined) p.emit(e, () => messageLine(e)); }
        },
        onReactions: (list) => { for (const r of list) p.emit(reactionEvent(account, r), () => reactionLine(r)); },
        onReceipts: (list) => { for (const r of list) p.emit(receiptEvent(account, r), () => receiptLine(r)); },
        onTyping: (list) => { for (const t of list) p.emit(typingEvent(account, t)); },
        onGroupEvents: (list) => { for (const g of list) p.emit(groupEvent(account, g), () => groupLine(g)); },
        onFriendEvents: (list) => { for (const f of list) p.emit(friendEvent(account, f), () => friendLine(f)); },
        onSocketError: (e) => { p.emit({ type: 'error', account, source: 'socket', code: e.code }, () => `connection error: ${e.code}`, true); },
        onCallbackError: (e) => { ctx.out.note(`warning: ${describeError(e, account).message}`); },
        onClosed: (kind, code) => {
          const state = client.reconnector?.state;
          const reconnecting = state === 'reconnecting';
          p.emit({ type: 'closed', account, kind, code, reconnecting }, () => `Connection closed (${kind}, code ${code})${reconnecting ? '; reconnecting.' : '.'}`, true);
          if (state === 'closed') stop(closedError(kind, code));
        },
      };
      const rec = await client.listen(events, {
        onReconnecting: (i) => {
          p.emit({ type: 'reconnecting', account, attempt: i.attempt, delayMs: i.delayMs, kind: i.kind, code: i.code },
            () => `Reconnecting in ${(i.delayMs / 1000).toFixed(1)} s (attempt ${i.attempt}).`, true);
        },
        onReconnected: (i) => { p.emit({ type: 'reconnected', account, attempt: i.attempt }, () => 'Reconnected.', true); },
        onRefreshError: (e) => {
          lastError = e;
          queueMicrotask(() => { if (client.reconnector?.state === 'closed') stop(e); });
        },
        onSessionExpired: (e) => {
          p.emit({ type: 'expired', account, code: e instanceof ZaloWebError ? e.code : 'expired' });
          stop(e);
        },
      });
      if (rec.state === 'closed' || rec.state === 'expired') stop(lastError ?? closedError('lost', 1006));
      const onAbort = (): void => {
        p.emit({ type: 'closed', account, kind: 'manual', code: 1000, reconnecting: false }, () => 'Stopped.', true);
        stop();
      };
      if (ctx.signal?.aborted === true) onAbort();
      ctx.signal?.addEventListener('abort', onAbort, { once: true });
      try {
        const error = await stopped;
        if (error !== undefined) throw error;
        return EXIT.ok;
      } finally {
        ctx.signal?.removeEventListener('abort', onAbort);
        rec.stop();
      }
    });
  },
};

const PHONE_NOTES: Partial<Record<PhoneStatus, string>> = {
  active: 'The phone is online.',
  idle: 'The Zalo app is in the background on the phone; asked Zalo to wake it.',
  waiting_confirm: 'Approve the sync request on your phone.',
  confirmed: 'Approved on the phone; downloading.',
};

/** Đường nghe đã sẵn sàng (để gửi lệnh đồng bộ), hoặc lỗi khi nó dừng hẳn. */
function waitReady(client: ZaloAccountClient, signal: AbortSignal | undefined): { events: ListenerEvents; ready: Promise<void>; fail: (e: unknown) => void } {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const ready = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
  const onAbort = (): void => { reject(new ZaloWebError('aborted')); };
  if (signal?.aborted === true) onAbort();
  signal?.addEventListener('abort', onAbort, { once: true });
  void ready.then(() => undefined, () => undefined).finally(() => { signal?.removeEventListener('abort', onAbort); });
  return {
    ready,
    fail: reject,
    events: {
      onReady: () => { resolve(); },
      onMessages: () => undefined,
      onClosed: (kind, code) => { if (client.reconnector?.state === 'closed') reject(closedError(kind, code)); },
    },
  };
}

const sync: Command = {
  name: 'sync',
  summary: 'Pull older messages from the phone (needs approval on the phone)',
  usage: `${BIN} sync [--since <when>] [--account <id>] [--dir <path>] [--ndjson]`,
  options: { ...ACCOUNT_OPTIONS, ...JSON_OPTION, ndjson: { type: 'boolean' }, since: { type: 'string' } },
  details: [
    '--since <when>       Only messages after this: 2026-12-01, a time in ms, or 30m, 12h, 7d back from now (default: all)',
    '--ndjson             One JSON object per line: phone_status, message (same shape as listen), then sync_done',
    '',
    'The Zalo app on the phone must be online; it asks the owner to approve. Needs zstd (Node.js 22.15+, Bun or Deno).',
  ],
  examples: [`${BIN} sync --since 7d`, `${BIN} sync --ndjson > history.ndjson`],
  account: true,
  async run(ctx) {
    const from = timeOf('sync', ctx.values, 'since', ctx.now()) ?? 0;
    const ndjson = flag(ctx.values, 'ndjson') || ctx.json;
    const { account } = ctx;
    return withAccount(ctx, { keepAlive: true }, async (client) => {
      const session = await client.openSession();
      const uid = session.uid;
      const p = eventPrinter(ctx, ndjson);
      const wait = waitReady(client, ctx.signal);
      await client.listen(wait.events, { maxAttempts: 3, onSessionExpired: (e) => { wait.fail(e); } });
      await wait.ready;
      const result = await client.syncFromPhone({
        from,
        ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
        onStatus: (status) => {
          const note = PHONE_NOTES[status];
          p.emit({ type: 'phone_status', account, status }, () => note ?? `Phone: ${status}.`, true);
        },
        onMessages: (conversation, list) => {
          for (const m of list) {
            const e = messageEvent(account, uid, m, conversation.group);
            if (e !== undefined) p.emit(e, () => messageLine(e));
          }
        },
      });
      p.emit({ type: 'sync_done', account, ...result }, () => {
        const extra = [result.unsent > 0 ? `${result.unsent} unsent` : '', result.unresolved > 0 ? `${result.unresolved} unresolved` : '', result.failed.length > 0 ? `${result.failed.length} parts failed` : '']
          .filter((s) => s !== '');
        return `Synced ${result.messages} messages from ${result.conversations} conversations${extra.length > 0 ? ` (${extra.join(', ')})` : ''}.`;
      }, true);
      p.close();
      return EXIT.ok;
    });
  },
};

const logout: Command = {
  name: 'logout',
  summary: 'Sign the session out of Zalo',
  usage: `${BIN} logout [--account <id>] [--dir <path>] [--remove-snapshot] [--json]`,
  options: { ...ACCOUNT_OPTIONS, ...JSON_OPTION, 'remove-snapshot': { type: 'boolean' } },
  details: [
    '--remove-snapshot    Also delete the local snapshot file. Without it, the browser profile, device and proxy stay for the next login.',
  ],
  examples: [`${BIN} logout`, `${BIN} logout --account shop-1 --remove-snapshot`],
  account: true,
  async run(ctx) {
    const remove = flag(ctx.values, 'remove-snapshot');
    const store = openStore(ctx.dir, ctx.env, ctx.out);
    let remoteError: unknown;
    // Không tự lưu khi cookie đổi: logout() xoá cookie kể cả khi Zalo không trả lời, mà khi đó phải giữ phiên cũ để còn thử lại.
    const after = await withAccount(ctx, { keepAlive: false, store, persist: false }, async (client) => {
      try { await client.logout(); } catch (e) { remoteError = e; }
      return client.exportSnapshot();
    });
    const alreadyOut = remoteError !== undefined && isAuthError(remoteError);
    const signedOut = remoteError === undefined || alreadyOut;
    const removed = remove ? await store.remove(ctx.account) : false;
    if (!remove && signedOut) await store.save(after);
    const file = snapshotPath(ctx.dir, ctx.account);
    if (!signedOut) {
      ctx.out.note(removed ? `The local session was removed anyway: ${file}` : `The saved session was kept so you can retry: ${file}`);
      throw remoteError;
    }
    if (ctx.json) {
      ctx.out.json({ ok: true, account: ctx.account, signedOut: true, alreadySignedOut: alreadyOut, snapshotRemoved: removed, snapshot: file });
    } else {
      ctx.out.line(alreadyOut ? `The session for "${ctx.account}" was already signed out.` : `Signed out of Zalo (account "${ctx.account}").`);
      ctx.out.line(removed ? `Removed ${file}` : remove ? `No snapshot to remove at ${file}` : `Kept the device identity in ${file} for the next login.`);
    }
    return EXIT.ok;
  },
};

const help: Command = {
  name: 'help',
  summary: 'Show help for a command',
  usage: `${BIN} help [command]`,
  options: {},
  details: [],
  examples: [`${BIN} help send`],
  account: false,
  async run() { return EXIT.ok; },
};

const COMMANDS: readonly Command[] = [doctor, keygen, login, send, friends, groups, listen, sync, logout, help];
const commandNamed = (name: string): Command | undefined => COMMANDS.find((c) => c.name === name);

// ---- Trợ giúp ----

export function mainHelp(): string {
  const names = COMMANDS.map((c) => [c.name === 'help' ? 'help [command]' : c.name, c.summary]);
  const pad = Math.max(...names.map(([n]) => (n ?? '').length)) + 2;
  return [
    `${BIN} ${VERSION}: Zalo personal accounts from the command line`,
    '',
    `Usage: ${BIN} <command> [options]`,
    '',
    'Commands:',
    ...names.map(([n, s]) => `  ${(n ?? '').padEnd(pad)}${s ?? ''}`),
    '',
    'Options for commands that use a saved session:',
    `  -a, --account <id>  Account id (env ZALO_ACCOUNT_ID, default "default")`,
    `  -d, --dir <path>    Snapshot directory (env ZALO_SNAPSHOT_DIR, default ./${DEFAULT_DIR})`,
    '      --json          Machine-readable output on stdout; errors as JSON on stderr',
    '  -h, --help          Help for a command',
    '  -v, --version       Print the version',
    '',
    'Environment:',
    '  ZALO_SNAPSHOT_KEY   32-byte key that encrypts saved sessions (create one with keygen). Never printed.',
    '',
    'Exit codes: 0 ok, 1 failed, 2 usage error, 3 missing key or session, 4 session expired (log in again), 130 interrupted.',
    '',
    'Start here:',
    `  ${BIN} doctor`,
    `  export ZALO_SNAPSHOT_KEY="$(${BIN} keygen)"`,
    `  ${BIN} login`,
    `  ${BIN} listen --ndjson`,
  ].join('\n');
}

function commandHelp(c: Command): string {
  const lines = [`${c.summary}.`, '', `Usage: ${c.usage}`];
  if (c.details.length > 0) lines.push('', ...c.details.map((d) => (d === '' ? '' : `  ${d}`)));
  if (c.account) {
    lines.push('', `  -a, --account <id>   Account id (env ZALO_ACCOUNT_ID, default "default")`, `  -d, --dir <path>     Snapshot directory (env ZALO_SNAPSHOT_DIR, default ./${DEFAULT_DIR})`);
  }
  if (c.examples.length > 0) lines.push('', 'Examples:', ...c.examples.map((e) => `  ${e}`));
  return lines.join('\n').replace(/\n{3,}/g, '\n\n');
}

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0] ?? 0;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const keep = row[j] ?? 0;
      row[j] = Math.min((row[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = keep;
    }
  }
  return row[b.length] ?? 0;
}

function unknownCommand(name: string): CliError {
  const near = COMMANDS.map((c) => ({ c, d: distance(name.toLowerCase(), c.name) })).sort((x, y) => x.d - y.d)[0];
  const guess = near !== undefined && near.d <= 2 ? `Did you mean "${near.c.name}"? ` : '';
  return new CliError('usage', `Unknown command "${name}".`, EXIT.usage, { hint: `${guess}Run "${BIN} --help" for the list of commands.` });
}

// ---- Điểm vào ----

/**
 * Chạy một lệnh với argv (không gồm node và tên tệp) và trả về mã thoát. Không gọi process.exit, không đọc process.env:
 * mọi thứ đi qua io, nên chạy được trong bộ nhớ, song song, với máy Zalo giả.
 */
export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  const out = new Output(io.stdout, io.stderr);
  const env = io.env ?? {};
  const wantsJson = argv.includes('--json');
  let account: string | undefined;
  try {
    const [first, ...rest] = argv;
    if (first === undefined) {
      out.note(mainHelp());
      return EXIT.usage;
    }
    if (first === '-h' || first === '--help') {
      out.line(mainHelp());
      return EXIT.ok;
    }
    if (first === '-v' || first === '-V' || first === '--version' || first === 'version') {
      out.line(VERSION);
      return EXIT.ok;
    }
    if (first === 'help') {
      const topic = rest.find((a) => !a.startsWith('-'));
      if (topic === undefined) { out.line(mainHelp()); return EXIT.ok; }
      const c = commandNamed(topic);
      if (c === undefined) throw unknownCommand(topic);
      out.line(commandHelp(c));
      return EXIT.ok;
    }
    if (first.startsWith('-')) throw usageError(undefined, `Put the command first: ${BIN} <command> [options] ("${first}" is not a command).`);
    const command = commandNamed(first);
    if (command === undefined) throw unknownCommand(first);
    const { values } = parseCommand(command.name, rest, command.options);
    if (flag(values, 'help')) {
      out.line(commandHelp(command));
      return EXIT.ok;
    }
    const cwd = io.cwd ?? path.resolve('.');
    if (command.account) account = accountOf(command.name, values, env);
    const ctx: Ctx = {
      command, values, out, io, env, cwd,
      json: flag(values, 'json'),
      signal: io.signal,
      account: account ?? 'default',
      dir: dirOf(values, env, cwd),
      now: io.now ?? Date.now,
    };
    return await command.run(ctx);
  } catch (e) {
    const r = describeError(e, account);
    if (wantsJson) {
      out.jsonError({ error: { code: r.code, message: r.message, ...(r.hint === undefined ? {} : { hint: r.hint }) }, exitCode: r.exitCode });
    } else {
      out.note(`${BIN}: ${r.message}`);
      const usageOf = e instanceof CliError && e.usageOf !== undefined ? commandNamed(e.usageOf) : undefined;
      if (usageOf !== undefined) out.note(`Usage: ${usageOf.usage}`);
      if (r.hint !== undefined) out.note(r.hint);
    }
    return r.exitCode;
  }
}
