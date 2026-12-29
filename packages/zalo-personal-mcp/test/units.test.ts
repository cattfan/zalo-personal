// Các mảnh không cần máy giả: tách dòng, kiểm đối số, bộ đệm vòng, cấu hình, làm sạch lỗi.
import { readFile } from 'node:fs/promises';
import { ZaloWebError } from '@nextstudio/zalo-personal';
import { describe, expect, it } from 'vitest';
import { describeError, foldName, LineSplitter, loadConfig, MessageBuffer, parseArgs, PACKAGE_NAME, SERVER_VERSION, ToolError, validate, type JsonSchema } from '../src/index.ts';

describe('LineSplitter', () => {
  it('splits newline-delimited frames across chunks, accepts CRLF and multi-byte UTF-8 split between buffers', () => {
    const s = new LineSplitter(1_000);
    expect(s.push('{"a":1}\n{"b"')).toEqual({ lines: ['{"a":1}'], oversized: 0 });
    expect(s.push(':2}\r\n\n')).toEqual({ lines: ['{"b":2}', ''], oversized: 0 });
    const bytes = Buffer.from('"Đà Lạt"\n', 'utf8');
    expect(s.push(bytes.subarray(0, 2)).lines).toEqual([]);
    expect(s.push(bytes.subarray(2)).lines).toEqual(['"Đà Lạt"']);
    expect(s.push('tail-without-newline').lines).toEqual([]);
    expect(s.end()).toEqual(['tail-without-newline']);
  });

  it('drops an oversized line whole, in one chunk or many, then keeps going', () => {
    const s = new LineSplitter(10);
    expect(s.push('0123456789ABC\nok\n')).toEqual({ lines: ['ok'], oversized: 1 });
    expect(s.push('0123456789')).toEqual({ lines: [], oversized: 0 });
    expect(s.push('more')).toEqual({ lines: [], oversized: 1 });
    expect(s.push('still the same line\nnext\n')).toEqual({ lines: ['next'], oversized: 0 });
    expect(s.push('0123456789XYZ')).toEqual({ lines: [], oversized: 1 });
    expect(s.end()).toEqual([]);
  });
});

describe('validate', () => {
  const schema: JsonSchema = {
    type: 'object',
    properties: {
      id: { type: 'string', pattern: '^[0-9]+$' },
      n: { type: 'integer', minimum: 1, maximum: 5 },
      tags: { type: 'array', items: { type: 'string', maxLength: 3 }, maxItems: 2, uniqueItems: true },
      kind: { type: 'string', enum: ['a', 'b'] },
      on: { type: 'boolean' },
    },
    required: ['id'],
    additionalProperties: false,
  };

  it('accepts valid input', () => {
    expect(validate(schema, { id: '12', n: 3, tags: ['x', 'yz'], kind: 'a', on: false })).toEqual([]);
  });

  it('reports each problem with its path and never echoes the value', () => {
    expect(validate(schema, { id: 'x1', n: 2.5, tags: ['long', 'long', 'z'], kind: 'c', on: 'yes', secret: 's3cr3t' })).toEqual([
      'arguments.id has an invalid format',
      'arguments.n must be an integer',
      'arguments.tags must have at most 2 items',
      'arguments.tags must not repeat items',
      'arguments.tags[0] must have at most 3 characters',
      'arguments.tags[1] must have at most 3 characters',
      'arguments.kind must be one of: a, b',
      'arguments.on must be true or false',
      'arguments.secret is not allowed',
    ]);
    expect(validate(schema, {})).toEqual(['arguments.id is required']);
    expect(validate(schema, [])).toEqual(['arguments must be an object']);
    expect(validate(schema, JSON.parse('{"id":"1","__proto__":{"x":1}}'))).toEqual(['arguments.__proto__ is not allowed']);
    expect(validate({ type: 'string', minLength: 2 }, '😀')).toEqual(['arguments must have at least 2 character(s)']);
  });
});

describe('MessageBuffer', () => {
  const dm = (n: number, extra: Record<string, unknown> = {}) => ({ msgId: String(1000 + n), cliMsgId: String(n), uidFrom: '5', idTo: '0', ts: String(1_766_000_000_000 + n), msgType: 'webchat', content: `m${n}`, ...extra });

  it('keeps the newest messages, skips duplicates and malformed ones, marks recalled messages', () => {
    const b = new MessageBuffer(3);
    expect(b.add([dm(1), dm(2), dm(2), { msgId: 'x' }], false)).toBe(2);
    b.add([dm(3), dm(4)], false);
    expect(b.list({ limit: 10 }).map((m) => m.text)).toEqual(['m2', 'm3', 'm4']);
    expect([b.size, b.received, b.dropped]).toEqual([3, 4, 1]);
    expect(b.find('1001')).toBeUndefined();
    b.add([dm(5, { msgType: 'chat.undo', content: { deleteMsg: 1, globalMsgId: 1004 } })], false);
    expect(b.find('1004')?.view.recalled).toBe(true);
    expect(b.list({ limit: 1 })).toMatchObject([{ msgId: '1005', recalls: '1004', attachment: { deleteMsg: 1 } }]);
    b.clear();
    expect(b.list()).toEqual([]);
  });

  it('separates 1-1 and group threads and truncates large attachments', () => {
    const b = new MessageBuffer(10);
    b.add([dm(1)], false);
    b.add([{ msgId: '2001', cliMsgId: '1', uidFrom: '5', idTo: '77', ts: '1766000000000', msgType: 'share.file', content: { href: 'x'.repeat(5_000) } }], true);
    expect(b.list({ peerId: '5' }).map((m) => m.kind)).toEqual(['direct']);
    expect(b.list({ groupId: '77' })).toMatchObject([{ kind: 'group', threadId: '77', senderId: '5', attachment: { truncated: true } }]);
    expect(b.list({ peerId: '77' })).toEqual([]);
    expect(new MessageBuffer(0).add([dm(1)], false)).toBe(0);
  });
});

describe('configuration', () => {
  it('reads the documented environment variables and flags', () => {
    const c = loadConfig({ ZALO_SNAPSHOT_DIR: ' /s ', ZALO_SNAPSHOT_KEY: 'k', ZALO_ACCOUNT_ID: 'personal-1', ZALO_PROXY: 'socks5://h:1', ZALO_MAX_BUFFER: '50' }, ['--read-only']);
    expect(c).toMatchObject({ snapshotDir: '/s', snapshotKey: 'k', accountId: 'personal-1', proxy: 'socks5://h:1', maxBuffer: 50, readOnly: true, errors: [], warnings: [] });
    expect(loadConfig({}).accountId).toBe('default');
    expect(loadConfig({}).maxBuffer).toBe(200);
    expect(loadConfig({}).errors).toHaveLength(2);
    expect(loadConfig({ ZALO_READ_ONLY: 'off' }).readOnly).toBe(false);
    expect(loadConfig({ ZALO_READ_ONLY: 'TRUE' }).readOnly).toBe(true);
    // Gõ sai cờ an toàn thì vẫn là chỉ đọc.
    expect(loadConfig({ ZALO_READ_ONLY: 'yes please' }).readOnly).toBe(true);
    expect(loadConfig({ ZALO_MAX_BUFFER: '99999' })).toMatchObject({ maxBuffer: 200, warnings: [expect.stringContaining('ZALO_MAX_BUFFER')] });
    expect(loadConfig({ ZALO_ACCOUNT_ID: '../x' }).errors[0]).toContain('ZALO_ACCOUNT_ID');
    expect(parseArgs(['-h', '--version', '--weird'])).toEqual({ readOnly: false, help: true, version: true, unknown: ['--weird'] });
  });

  it('never repeats the key or proxy in errors and warnings', () => {
    const c = loadConfig({ ZALO_SNAPSHOT_KEY: 'K3Y-VALUE', ZALO_PROXY: 'http://u:PW-VALUE@h:1', ZALO_MAX_BUFFER: 'PW-VALUE' });
    expect(JSON.stringify([c.errors, c.warnings])).not.toMatch(/K3Y-VALUE|PW-VALUE/);
  });
});

describe('errors and helpers', () => {
  it('keeps only safe fields of library errors and hides unknown errors', () => {
    expect(describeError(new ZaloWebError('zalo_error', { zaloCode: 102 }))).toEqual({ code: 'zalo_error', message: 'The saved Zalo session is no longer valid: log in again with a QR code to refresh the snapshot (Zalo code 102).' });
    expect(describeError(new ZaloWebError('network', { transportCause: 'refused' }))).toMatchObject({ code: 'network', message: expect.stringContaining('cause refused') });
    expect(describeError(new ToolError('read_only', 'nope'))).toEqual({ code: 'read_only', message: 'nope' });
    const leaky = describeError(new Error('connect failed http://user:pa55@proxy:8080/?token=abc'));
    expect(leaky.code).toBe('internal_error');
    expect(JSON.stringify(leaky)).not.toMatch(/pa55|token|proxy:8080/);
    expect(describeError(Object.assign(new Error('EACCES: /home/me/secret'), { code: 'EACCES' }))).toEqual({ code: 'fs_error', message: 'File system error (EACCES).' });
  });

  it('folds Vietnamese names for search', () => {
    expect(foldName('  Nguyễn   Văn Đức ')).toBe('nguyen van duc');
    expect(foldName('TUẤN')).toBe('tuan');
  });

  it('reports the version from package.json', async () => {
    const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { name: string; version: string };
    expect([pkg.name, pkg.version]).toEqual([PACKAGE_NAME, SERVER_VERSION]);
  });
});
