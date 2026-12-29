// Máy chủ MCP chạy thật trên luồng trong bộ nhớ, nói chuyện với máy giả lập Zalo: không có mạng, không có tài khoản thật.
import { createEncryptedFileStore, createPace, ZaloAccountClient } from '@nextstudio/zalo-personal';
import { BIG } from '@nextstudio/zalo-personal-sim';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LATEST_PROTOCOL_VERSION, SERVER_VERSION, STATUS_URI, TOOLS } from '../src/index.ts';
import { callsTo, envFor, KHACH, loggedIn, McpHarness, NHOM, PROXY, tempStore, type Frame, type LoggedIn, type TempStore } from './support.ts';

const ALL_TOOLS = [
  'zalo_status', 'zalo_list_friends', 'zalo_list_groups', 'zalo_read_profiles', 'zalo_read_group_history', 'zalo_read_recent_messages',
  'zalo_find_user_by_phone', 'zalo_send_text', 'zalo_react', 'zalo_recall_message',
];
const WRITE_TOOLS = ['zalo_send_text', 'zalo_react', 'zalo_recall_message'];
const READ_TOOLS = ALL_TOOLS.filter((t) => !WRITE_TOOLS.includes(t));

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function harness(opts: ConstructorParameters<typeof McpHarness>[0] = {}): McpHarness {
  const h = new McpHarness(opts);
  cleanups.push(() => h.close());
  return h;
}

interface Live extends LoggedIn {
  h: McpHarness;
  store: TempStore;
}

/** Snapshot đã lưu mã hoá trong thư mục tạm, máy chủ mở nó qua ZALO_* như cấu hình của Claude Desktop, đi mạng qua máy giả. */
async function live(extraEnv: Record<string, string> = {}, opts: ConstructorParameters<typeof McpHarness>[0] = {}): Promise<Live> {
  const account = await loggedIn();
  const store = await tempStore(account.snapshot);
  cleanups.push(() => store.cleanup());
  const h = harness({ env: envFor(store, 'acc-1', extraEnv), transport: account.sim.transport, reconnect: { baseDelayMs: 20, jitter: 0 }, ...opts });
  await h.initialize();
  await h.waitForListener();
  return { ...account, h, store };
}

describe('MCP protocol over stdio framing', () => {
  it('initialize negotiates 2025-03-26 and 2024-11-05 and falls back to the latest version for unknown ones', async () => {
    const h = harness();
    const latest = await h.initialize('2025-03-26');
    expect(latest.result).toMatchObject({
      protocolVersion: '2025-03-26',
      capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } },
      serverInfo: { name: 'zalo-personal-mcp', version: SERVER_VERSION },
    });
    expect(typeof latest.result.instructions).toBe('string');

    const older = harness();
    expect((await older.initialize('2024-11-05')).result.protocolVersion).toBe('2024-11-05');
    const tools = (await older.request('tools/list')).result.tools as Record<string, unknown>[];
    expect(tools.every((t) => !('annotations' in t))).toBe(true);

    const future = harness();
    expect((await future.initialize('2099-01-01')).result.protocolVersion).toBe(LATEST_PROTOCOL_VERSION);
    expect((await future.request('initialize', {})).error?.code).toBe(-32602);
  });

  it('answers ping, lists tools with strict schemas and annotations, lists and reads zalo://status', async () => {
    const h = harness();
    await h.initialize();
    expect((await h.request('ping')).result).toEqual({});

    const { tools } = (await h.request('tools/list')).result as { tools: { name: string; description: string; inputSchema: any; annotations: any }[] };
    expect(tools.map((t) => t.name)).toEqual(ALL_TOOLS);
    for (const t of tools) {
      expect(t.description.length).toBeGreaterThan(20);
      expect(t.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
      expect(t.annotations.readOnlyHint).toBe(!WRITE_TOOLS.includes(t.name));
      expect(typeof t.annotations.title).toBe('string');
    }
    expect(tools.find((t) => t.name === 'zalo_recall_message')?.annotations.destructiveHint).toBe(true);
    expect(tools.find((t) => t.name === 'zalo_send_text')?.inputSchema.required).toEqual(['toId', 'text']);

    expect((await h.request('resources/list')).result).toEqual({
      resources: [{ uri: STATUS_URI, name: 'Zalo status', description: expect.any(String), mimeType: 'application/json' }],
    });
    expect((await h.request('resources/templates/list')).result).toEqual({ resourceTemplates: [] });
    const read = (await h.request('resources/read', { uri: STATUS_URI })).result;
    expect(read.contents[0]).toMatchObject({ uri: STATUS_URI, mimeType: 'application/json' });
    expect(JSON.parse(read.contents[0].text)).toMatchObject({ server: { name: 'zalo-personal-mcp', readOnly: false, protocolVersion: '2025-03-26' }, account: { id: 'default' } });
    expect((await h.request('resources/read', { uri: 'zalo://secrets' })).error).toMatchObject({ code: -32002, message: 'Resource not found' });
    expect(h.badLines).toEqual([]);
  });

  it('turns malformed JSON-RPC, unknown methods and unknown tools into clean errors and keeps serving', async () => {
    const h = harness();
    await h.initialize();
    const errorFrames = (): Frame[] => h.frames.filter((f): f is Frame => typeof f === 'object' && f !== null && !Array.isArray(f) && 'error' in f);

    h.sendRaw('{this is not json\n');
    h.sendRaw('42\n');
    h.send({ jsonrpc: '2.0', id: 7 });
    h.send({ jsonrpc: '1.0', id: 8, method: 'ping' });
    h.send({ jsonrpc: '2.0', id: { nested: true }, method: 'ping' });
    h.sendRaw('[]\n');
    await vi.waitFor(() => expect(errorFrames()).toHaveLength(6));
    expect(errorFrames().map((f) => [f.id, f.error?.code])).toEqual(expect.arrayContaining([
      [null, -32700], [null, -32600], [7, -32600], [8, -32600], [null, -32600], [null, -32600],
    ]));

    expect((await h.request('does/not/exist')).error).toMatchObject({ code: -32601 });
    expect((await h.request('tools/call', { name: 'zalo_delete_everything', arguments: {} })).error).toMatchObject({ code: -32602, message: 'Unknown tool: zalo_delete_everything' });
    expect((await h.request('tools/call', {})).error).toMatchObject({ code: -32602 });
    expect((await h.request('tools/call', { name: 'zalo_status', arguments: 'nope' })).result).toMatchObject({ isError: true });

    // Lô JSON-RPC: thông báo không có trả lời, phần tử hỏng có lỗi riêng.
    const before = h.frames.length;
    h.sendRaw(`${JSON.stringify([{ jsonrpc: '2.0', id: 'b1', method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 'b2', method: 'tools/list' }, 5])}\n`);
    await vi.waitFor(() => expect(h.frames.length).toBe(before + 1));
    const batch = h.frames.at(-1) as Frame[];
    expect(batch.map((f) => f.id)).toEqual(['b1', 'b2', null]);

    // Thông báo lạ và trả lời của client: không trả gì. \r\n và khung bị cắt đôi vẫn đọc được.
    h.notify('notifications/cancelled', { requestId: 1 });
    h.send({ jsonrpc: '2.0', id: 99, result: {} });
    h.sendRaw('{"jsonrpc":"2.0","id":"crlf","method":"ping"}\r\n');
    h.sendRaw('{"jsonrpc":"2.0","id":"split",');
    h.sendRaw('"method":"ping"}\n');
    await vi.waitFor(() => expect(h.frames.filter((f) => (f as Frame).id === 'crlf' || (f as Frame).id === 'split')).toHaveLength(2));

    // Dòng quá dài bị bỏ cả dòng, không giữ trong bộ nhớ.
    h.sendRaw(`${'x'.repeat(4 * 1024 * 1024 + 16)}\n`);
    await vi.waitFor(() => expect(errorFrames().some((f) => f.error?.message.includes('at most'))).toBe(true));
    expect((await h.request('ping')).result).toEqual({});
    expect(h.frames.some((f) => (f as Frame).id === 99)).toBe(false);
    expect(h.badLines).toEqual([]);
  });
});

describe('tools end-to-end against the simulated Zalo server', () => {
  it('zalo_status and zalo://status report the session, listener and masked proxy, never secrets', async () => {
    const { h, secrets } = await live();
    const status = await h.json('zalo_status');
    expect(status).toMatchObject({
      server: { name: 'zalo-personal-mcp', version: SERVER_VERSION, readOnly: false, tools: ALL_TOOLS },
      runtime: { runtime: expect.any(String), platform: process.platform, capabilities: expect.any(Object) },
      account: { id: 'acc-1', state: 'ready', sessionReady: true, uid: '900000000000000001', proxy: 'socks5://***:***@10.0.0.1:1080' },
      listener: { enabled: true, state: 'ready' },
      buffer: { capacity: 200, size: 0 },
    });
    expect(status.account.error).toBeUndefined();
    const resource = JSON.parse((await h.request('resources/read', { uri: STATUS_URI })).result.contents[0].text);
    expect(resource.account).toEqual(status.account);
    for (const s of secrets) expect(h.rawOutput).not.toContain(s);
  });

  it('lists friends (accent-insensitive search, paging, big ids kept as strings), groups, profiles and group history', async () => {
    const { h } = await live();
    const all = await h.json('zalo_list_friends');
    expect(all).toMatchObject({ total: 2, matched: 2, returned: 2, friends: [{ id: KHACH, name: 'Khách A' }, { id: BIG, name: 'Khách B' }] });
    expect(await h.json('zalo_list_friends', { query: 'KHACH b' })).toMatchObject({ matched: 1, friends: [{ id: BIG, name: 'Khách B' }] });
    expect(await h.json('zalo_list_friends', { limit: 1 })).toMatchObject({ returned: 1, nextOffset: 1, friends: [{ id: KHACH }] });
    expect(await h.json('zalo_list_friends', { limit: 1, offset: 1 })).toMatchObject({ returned: 1, friends: [{ id: BIG }] });

    const groups = await h.json('zalo_list_groups');
    expect(groups).toEqual({
      total: 1, returned: 1,
      groups: [{ id: NHOM, name: 'Nhóm thử', description: 'Mô tả', community: false, ownerId: '900000000000000001', deputyIds: [KHACH], totalMembers: 3, avatarUrl: 'https://s120-ava-grp-talk.zadn.vn/g.jpg' }],
    });
    expect(await h.json('zalo_list_groups', { query: 'nhom thu' })).toMatchObject({ returned: 1 });
    expect(await h.json('zalo_list_groups', { query: 'không có' })).toMatchObject({ returned: 0, groups: [] });

    expect(await h.json('zalo_read_profiles', { userIds: [KHACH] })).toEqual({ profiles: [{ id: KHACH, name: 'Khách A', avatarUrl: 'https://s120-ava-talk.zadn.vn/k.jpg' }], missing: [] });

    const history = await h.json('zalo_read_group_history', { groupId: NHOM, count: 5 });
    expect(history).toMatchObject({ groupId: NHOM, more: true, returned: 1, messages: [{ kind: 'group', threadId: NHOM, msgId: BIG, cliMsgId: '5', senderId: KHACH, fromMe: false, text: 'tin cũ' }] });
  });

  it('buffers live messages, sends text, quotes, reacts and recalls in a 1-1 chat', async () => {
    const { h, sim } = await live();
    sim.receive({ msgId: '7100000000000001', cliMsgId: '1766000000001', uidFrom: KHACH, content: 'Shop còn hàng không?' });
    await vi.waitFor(async () => expect((await h.json('zalo_read_recent_messages', { peerId: KHACH })).returned).toBe(1));
    const [incoming] = (await h.json('zalo_read_recent_messages', { peerId: KHACH })).messages;
    expect(incoming).toMatchObject({ kind: 'direct', threadId: KHACH, msgId: '7100000000000001', cliMsgId: '1766000000001', senderId: KHACH, senderName: 'Khách A', fromMe: false, type: 'webchat', text: 'Shop còn hàng không?' });
    expect(new Date(incoming.sentAtIso).getTime()).toBe(incoming.sentAt);

    const sent = await h.json('zalo_send_text', { toId: KHACH, text: 'Dạ còn ạ', quote: '7100000000000001' });
    expect(sent).toMatchObject({ sent: true, toId: KHACH, group: false, msgId: expect.stringMatching(/^\d+$/), cliMsgId: expect.stringMatching(/^\d+$/) });
    expect(callsTo(sim, '/api/message/quote').at(-1)).toMatchObject({ toid: KHACH, message: 'Dạ còn ạ', qmsgOwner: KHACH, qmsgId: '7100000000000001', qmsg: 'Shop còn hàng không?' });

    const plain = await h.json('zalo_send_text', { toId: KHACH, text: 'Shop gửi ảnh nhé' });
    expect(callsTo(sim, '/api/message/sms').at(-1)).toMatchObject({ toid: KHACH, message: 'Shop gửi ảnh nhé', clientId: Number(plain.cliMsgId) });
    await vi.waitFor(async () => expect((await h.json('zalo_read_recent_messages', { peerId: KHACH })).returned).toBe(3));
    const recent = await h.json('zalo_read_recent_messages', { peerId: KHACH });
    expect(recent.messages.map((m: { text: string; fromMe: boolean }) => [m.text, m.fromMe])).toEqual([['Shop còn hàng không?', false], ['Dạ còn ạ', true], ['Shop gửi ảnh nhé', true]]);
    expect(recent.messages[1]).toMatchObject({ msgId: sent.msgId, cliMsgId: sent.cliMsgId, quote: { msgId: '7100000000000001', text: 'Shop còn hàng không?' } });
    expect((await h.json('zalo_read_recent_messages', { peerId: KHACH, includeOwn: false })).returned).toBe(1);

    // Thả cảm xúc: toId, group, cliMsgId lấy từ bộ đệm.
    expect(await h.json('zalo_react', { msgId: '7100000000000001', reaction: 'heart' })).toEqual({ ok: true, msgId: '7100000000000001', toId: KHACH, group: false, reaction: 'heart' });
    const reaction = callsTo(sim, '/api/message/reaction').at(-1) as { toid: string; react_list: { message: string }[] };
    expect(reaction.toid).toBe(KHACH);
    expect(reaction.react_list[0]?.message).toBe('{"rMsg":[{"gMsgID":7100000000000001,"cMsgID":1766000000001,"msgType":1}],"rIcon":"/-heart","rType":5,"source":6}');
    await h.json('zalo_react', { msgId: '7100000000000001', reaction: 'clear' });
    expect((callsTo(sim, '/api/message/reaction').at(-1) as { react_list: { message: string }[] }).react_list[0]?.message).toContain('"rIcon":"","rType":-1');

    // Thu hồi tin của mình; tin của khách thì không.
    expect(await h.error('zalo_recall_message', { msgId: '7100000000000001' })).toMatch(/^bad_input: Only messages sent by this account/);
    expect(await h.json('zalo_recall_message', { msgId: plain.msgId })).toEqual({ recalled: true, msgId: plain.msgId, toId: KHACH, group: false });
    expect(callsTo(sim, '/api/message/undo').at(-1)).toMatchObject({ toid: KHACH, msgId: plain.msgId, cliMsgIdUndo: plain.cliMsgId });
    await vi.waitFor(async () => {
      const after = await h.json('zalo_read_recent_messages', { peerId: KHACH, limit: 10 });
      expect(after.messages.find((m: { msgId: string }) => m.msgId === plain.msgId)).toMatchObject({ recalled: true });
      expect(after.messages.at(-1)).toMatchObject({ type: 'chat.undo', recalls: plain.msgId, fromMe: true });
    });

    // Tin không có trong bộ đệm: phải nói rõ hội thoại.
    expect(await h.error('zalo_react', { msgId: '123', reaction: 'like' })).toMatch(/^bad_input: toId is required/);
    expect(await h.json('zalo_react', { msgId: '123', cliMsgId: '456', toId: KHACH, reaction: 'like' })).toMatchObject({ ok: true });
    expect(await h.error('zalo_react', { msgId: '7100000000000001', toId: '1', reaction: 'like' })).toMatch(/different conversation/);
    expect(await h.error('zalo_send_text', { toId: KHACH, text: 'x', quote: '999' })).toMatch(/^not_found: /);
  });

  it('sends to a group and reads group messages from the buffer', async () => {
    const { h, sim } = await live();
    sim.receiveGroup({ msgId: '7100000000000002', cliMsgId: '1766000000002', uidFrom: KHACH, content: 'Chào shop' });
    const sent = await h.json('zalo_send_text', { toId: NHOM, group: true, text: 'Chào cả nhóm' });
    expect(sent).toMatchObject({ sent: true, toId: NHOM, group: true });
    expect(callsTo(sim, '/api/group/sendmsg').at(-1)).toMatchObject({ grid: NHOM, message: 'Chào cả nhóm' });
    await vi.waitFor(async () => expect((await h.json('zalo_read_recent_messages', { groupId: NHOM })).returned).toBe(2));
    const { messages } = await h.json('zalo_read_recent_messages', { groupId: NHOM });
    expect(messages).toMatchObject([
      { kind: 'group', threadId: NHOM, senderId: KHACH, fromMe: false, text: 'Chào shop' },
      { kind: 'group', threadId: NHOM, fromMe: true, text: 'Chào cả nhóm', msgId: sent.msgId },
    ]);
    expect((await h.json('zalo_read_recent_messages', { peerId: KHACH })).returned).toBe(0);
    expect(await h.error('zalo_read_recent_messages', { peerId: KHACH, groupId: NHOM })).toMatch(/either peerId or groupId/);

    await h.json('zalo_react', { msgId: '7100000000000002', reaction: 'like' });
    expect(callsTo(sim, '/api/group/reaction').at(-1)).toMatchObject({ grid: NHOM });
    expect(await h.error('zalo_react', { msgId: '7100000000000002', group: false, reaction: 'like' })).toMatch(/group message/);
    expect(await h.error('zalo_send_text', { toId: KHACH, text: 'x', quote: '7100000000000002' })).toMatch(/another conversation/);
    await h.json('zalo_recall_message', { msgId: sent.msgId });
    expect(callsTo(sim, '/api/group/undomsg').at(-1)).toMatchObject({ grid: NHOM, msgId: sent.msgId });
  });

  it('finds a user by phone through the pace limit', async () => {
    const { h, sim } = await live({}, { pace: createPace({ limits: { find_user: { max: 2, windowMs: 60_000 } } }) });
    expect(await h.json('zalo_find_user_by_phone', { phone: '0912 345 678' })).toEqual({ found: true, user: { id: '14', name: 'Người lạ', avatarUrl: 'https://s240-ava-talk.zadn.vn/f.jpg' } });
    expect(callsTo(sim, '/api/friend/profile/get').at(-1)).toMatchObject({ phone: '84912345678' });
    // 216: không có tài khoản Zalo hoặc người đó không cho tìm bằng số.
    sim.faults.set('/api/friend/profile/get', 216);
    expect(await h.json('zalo_find_user_by_phone', { phone: '+84 912 345 679' })).toEqual({ found: false });
    expect(await h.error('zalo_find_user_by_phone', { phone: '0912345670' })).toMatch(/^rate_limited: Too many requests/);
    expect(callsTo(sim, '/api/friend/profile/get')).toHaveLength(2);
    expect(await h.error('zalo_find_user_by_phone', { phone: 'abc' })).toMatch(/^bad_input: Invalid arguments/);
  });

  it('rejects invalid arguments before anything reaches Zalo', async () => {
    const { h, sim } = await live();
    const before = sim.calls.length;
    expect(await h.error('zalo_send_text', { toId: Number(KHACH), text: 'hi' })).toBe('bad_input: Invalid arguments: arguments.toId must be a string.');
    expect(await h.error('zalo_send_text', { toId: KHACH })).toContain('arguments.text is required');
    expect(await h.error('zalo_send_text', { toId: KHACH, text: '   ' })).toContain('arguments.text has an invalid format');
    expect(await h.error('zalo_send_text', { toId: KHACH, text: 'hi', cc: KHACH })).toContain('arguments.cc is not allowed');
    expect(await h.error('zalo_send_text', { toId: 'abc', text: 'hi' })).toContain('arguments.toId has an invalid format');
    expect(await h.error('zalo_react', { msgId: '1', reaction: 'explode' })).toContain('arguments.reaction must be one of');
    expect(await h.error('zalo_list_friends', { limit: 0 })).toContain('arguments.limit must be >= 1');
    expect(await h.error('zalo_read_profiles', { userIds: [] })).toContain('at least 1 item');
    expect(await h.error('zalo_read_profiles', { userIds: [KHACH, KHACH] })).toContain('must not repeat');
    expect(await h.error('zalo_status', { constructor: 1 })).toContain('arguments.constructor is not allowed');
    expect(sim.calls.slice(before).filter((c) => c.host !== 'socket')).toEqual([]);
  });

  it('turns Zalo and network errors into isError results with stable codes, no stack and no secrets', async () => {
    const { h, sim, secrets } = await live();
    sim.faults.set('/api/message/sms', 114);
    const refused = await h.error('zalo_send_text', { toId: KHACH, text: 'hello' });
    expect(refused).toBe('zalo_error: Zalo refused the request (Zalo code 114).');
    sim.faults.set('/api/message/sms', 'network');
    const lost = await h.error('zalo_send_text', { toId: KHACH, text: 'hello again' });
    expect(lost).toMatch(/^network: Temporary network problem.*may still have reached Zalo/);
    sim.faults.set('/api/social/friend/getfriends', 102);
    expect(await h.error('zalo_list_friends')).toMatch(/^zalo_error: The saved Zalo session is no longer valid/);
    for (const text of [refused, lost]) expect(text).not.toMatch(/\n\s+at /);
    for (const s of secrets) expect(h.rawOutput).not.toContain(s);
  });

  it('never puts cookies, keys, device ids, proxy credentials or message bodies in responses or logs', async () => {
    const { h, sim, secrets, store } = await live();
    sim.receive({ msgId: '7100000000000003', cliMsgId: '1766000000003', uidFrom: KHACH, content: 'Mật khẩu ví của tôi là 9988' });
    await h.json('zalo_send_text', { toId: KHACH, text: 'Nội dung riêng tư 4455' });
    for (const tool of READ_TOOLS) {
      const args = tool === 'zalo_read_profiles' ? { userIds: [KHACH] } : tool === 'zalo_read_group_history' ? { groupId: NHOM } : tool === 'zalo_find_user_by_phone' ? { phone: '0912345678' } : {};
      await h.call(tool, args);
    }
    await h.request('resources/read', { uri: STATUS_URI });
    await h.close();
    const everything = `${h.rawOutput}\n${h.logs.join('\n')}`;
    for (const s of [...secrets, store.key, PROXY]) expect(everything).not.toContain(s);
    const logs = h.logs.join('\n');
    expect(logs).not.toContain('9988');
    expect(logs).not.toContain('4455');
    expect(logs).not.toContain('0912345678');
    expect(logs).toContain('zalo_send_text ok');
    expect(h.badLines).toEqual([]);
  });
});

describe('read-only mode', () => {
  it.each([
    ['ZALO_READ_ONLY=1', { ZALO_READ_ONLY: '1' }, []],
    ['ZALO_READ_ONLY=true', { ZALO_READ_ONLY: 'true' }, []],
    ['--read-only', {}, ['--read-only']],
  ] as const)('%s hides and blocks the write tools but keeps the read tools', async (_name, env, argv) => {
    const { h, sim } = await live(env, { argv });
    const { tools } = (await h.request('tools/list')).result as { tools: { name: string }[] };
    expect(tools.map((t) => t.name)).toEqual(READ_TOOLS);
    expect((await h.json('zalo_status')).server.readOnly).toBe(true);
    expect(await h.error('zalo_send_text', { toId: KHACH, text: 'should not go out' })).toMatch(/^read_only: zalo_send_text is disabled/);
    expect(await h.error('zalo_react', { msgId: '1', cliMsgId: '2', toId: KHACH, reaction: 'heart' })).toMatch(/^read_only: /);
    expect(await h.error('zalo_recall_message', { msgId: '1', cliMsgId: '2', toId: KHACH })).toMatch(/^read_only: /);
    // Bị chặn trước cả khi kiểm đối số.
    expect(await h.error('zalo_send_text', {})).toMatch(/^read_only: /);
    for (const apiPath of ['/api/message/sms', '/api/message/reaction', '/api/message/undo']) expect(callsTo(sim, apiPath)).toEqual([]);
    expect((await h.json('zalo_list_friends')).total).toBe(2);
    expect((await h.json('zalo_read_recent_messages')).returned).toBe(0);
    expect((await h.initialize()).result.instructions).toContain('read-only');
  });

  it('ZALO_READ_ONLY=0 leaves writing enabled', async () => {
    const { h } = await live({ ZALO_READ_ONLY: '0' });
    expect((await h.json('zalo_status')).server.readOnly).toBe(false);
    expect(await h.json('zalo_send_text', { toId: KHACH, text: 'ok' })).toMatchObject({ sent: true });
  });
});

describe('configuration problems keep the server up and explain themselves', () => {
  it('missing ZALO_SNAPSHOT_DIR and ZALO_SNAPSHOT_KEY', async () => {
    const h = harness();
    await h.initialize();
    await h.server.booted;
    const status = await h.json('zalo_status');
    expect(status.account).toMatchObject({ id: 'default', state: 'not_configured', sessionReady: false, uid: null, proxy: null, error: { code: 'not_configured' } });
    expect(status.account.error.message).toContain('ZALO_SNAPSHOT_DIR');
    expect(status.account.error.message).toContain('ZALO_SNAPSHOT_KEY');
    expect(status.listener.state).toBe('unstarted');
    expect(await h.error('zalo_list_friends')).toMatch(/^not_configured: ZALO_SNAPSHOT_DIR is not set/);
    expect(await h.json('zalo_read_recent_messages')).toMatchObject({ returned: 0, messages: [] });
  });

  it('malformed key, unknown account and wrong key are reported without echoing secrets', async () => {
    const { snapshot } = await loggedIn();
    const store = await tempStore(snapshot);
    cleanups.push(() => store.cleanup());

    const badKey = 'definitely-not-a-valid-snapshot-key';
    const a = harness({ env: { ZALO_SNAPSHOT_DIR: store.dir, ZALO_SNAPSHOT_KEY: badKey, ZALO_ACCOUNT_ID: 'acc-1' } });
    await a.server.booted;
    expect(a.server.status().account).toMatchObject({ state: 'not_configured', error: { message: expect.stringContaining('32 random bytes') } });

    const b = harness({ env: envFor(store, 'someone-else') });
    await b.server.booted;
    expect(b.server.status().account).toMatchObject({ id: 'someone-else', state: 'no_session', error: { code: 'no_session' } });
    expect(await b.error('zalo_send_text', { toId: KHACH, text: 'hi' })).toMatch(/^no_session: No saved session for account "someone-else"/);

    const other = await tempStore();
    cleanups.push(() => other.cleanup());
    const c = harness({ env: { ...envFor(store), ZALO_SNAPSHOT_KEY: other.key } });
    await c.server.booted;
    expect(c.server.status().account).toMatchObject({ state: 'error', error: { code: 'snapshot_unreadable' } });

    const d = harness({ env: envFor(store, '../escape') });
    await d.server.booted;
    expect(d.server.status().account.state).toBe('not_configured');

    const e = harness({ env: envFor(store, 'acc-1', { ZALO_PROXY: 'ftp://joe:Hunter2Secret@proxy.example:21' }) });
    await e.server.booted;
    expect(e.server.status().account).toMatchObject({ state: 'error', proxy: 'invalid', error: { code: 'bad_proxy' } });

    for (const h of [a, b, c, d, e]) {
      await h.initialize();
      await h.call('zalo_status');
      const text = `${h.rawOutput}${h.logs.join('\n')}`;
      for (const s of [badKey, store.key, other.key, 'Hunter2Secret', 'joe:']) expect(text).not.toContain(s);
    }
  });

  it('ZALO_MAX_BUFFER bounds the in-memory ring buffer and 0 disables it', async () => {
    const { h, sim } = await live({ ZALO_MAX_BUFFER: '2' });
    for (const n of [1, 2, 3]) sim.receive({ msgId: `710000000000001${n}`, cliMsgId: `176600000001${n}`, uidFrom: KHACH, content: `tin ${n}` });
    await vi.waitFor(() => expect(h.server.status().buffer.received).toBe(3));
    expect(h.server.status().buffer).toEqual({ capacity: 2, size: 2, received: 3, dropped: 1 });
    expect((await h.json('zalo_read_recent_messages', { limit: 50 })).messages.map((m: { text: string }) => m.text)).toEqual(['tin 2', 'tin 3']);
    // Tin trùng mã (vd: nhận lại sau khi nối lại) không bị đệm hai lần.
    sim.receive({ msgId: '7100000000000013', cliMsgId: '1766000000013', uidFrom: KHACH, content: 'tin 3' });
    await new Promise((r) => setTimeout(r, 30));
    expect(h.server.status().buffer.received).toBe(3);

    const off = await live({ ZALO_MAX_BUFFER: '0' });
    off.sim.receive({ msgId: '7100000000000021', cliMsgId: '1', uidFrom: KHACH, content: 'không giữ' });
    await vi.waitFor(() => expect(off.h.server.status().buffer.received).toBe(1));
    expect(await off.h.json('zalo_read_recent_messages')).toMatchObject({ capacity: 0, returned: 0 });

    const bad = await live({ ZALO_MAX_BUFFER: 'lots' });
    expect(bad.h.server.status().buffer.capacity).toBe(200);
    expect(bad.h.logs.some((l) => l.includes('ZALO_MAX_BUFFER'))).toBe(true);
  });
});

describe('shutdown', () => {
  it('stdin EOF stops the listener, closes the Zalo client and keeps the snapshot (without the ZALO_PROXY override)', async () => {
    const { h, sim, store, snapshot } = await live({ ZALO_PROXY: 'http://runtime:OverridePw@10.9.9.9:3128' });
    expect(h.server.status().account.proxy).toBe('http://***:***@10.9.9.9:3128/');
    expect(sim.connected).toBe(true);
    const account = h.server.account;
    if (account === undefined) throw new Error('account missing');
    // Zalo xoay cookie: snapshot mới được lưu, vẫn mã hoá, vẫn giữ proxy gốc.
    account.jar.accept('zalo.me', 'zpw_extra=rotated-cookie-value; Domain=.zalo.me; Path=/; Secure');

    h.input.end();
    await h.server.closed;
    await h.server.close();
    expect(account.closed).toBe(true);
    expect(sim.connected).toBe(false);
    expect(h.server.status().account.state).toBe('closed');
    expect(h.server.status().buffer.size).toBe(0);
    expect(h.logs.at(-1)).toBe('stopped');

    const saved = await createEncryptedFileStore({ dir: store.dir, key: store.key }).load('acc-1');
    expect(saved?.proxy).toBe(PROXY);
    expect(saved?.deviceId).toBe(snapshot.deviceId);
    expect(saved?.cookies.some((c) => c.value === 'rotated-cookie-value')).toBe(true);
    expect(`${h.rawOutput}${h.logs.join('\n')}`).not.toContain('OverridePw');
  });

  it('a caller-owned account keeps running after the server stops; only the server listener is stopped', async () => {
    const { sim } = await loggedIn('own-1', undefined);
    const client = await ZaloAccountClient.create({ id: 'own-1', transportFactory: () => sim.transport, keepAliveIntervalMs: 0 });
    await client.loginWithQr({ onQr: () => undefined });
    const h = new McpHarness({ account: client });
    await h.initialize();
    await h.waitForListener();
    expect(await h.json('zalo_status')).toMatchObject({ account: { id: 'own-1', state: 'ready', proxy: null } });
    expect(await h.json('zalo_send_text', { toId: KHACH, text: 'từ tài khoản dựng sẵn' })).toMatchObject({ sent: true });
    await h.close();
    expect(client.closed).toBe(false);
    expect(client.reconnector?.state).toBe('closed');
    await client.close();
  });

  it('every tool listed in TOOLS is exposed exactly once', () => {
    expect(TOOLS.map((t) => t.name)).toEqual(ALL_TOOLS);
    expect(TOOLS.filter((t) => t.write).map((t) => t.name)).toEqual(WRITE_TOOLS);
  });
});
