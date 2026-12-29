// Các công cụ MCP. Công cụ đọc không đổi gì trên Zalo; công cụ ghi (write: true) bị ẩn và chặn khi chạy chỉ đọc.
// Mã người, mã nhóm, mã tin luôn là chuỗi chữ số: số của Zalo có thể vượt 2^53, gửi dạng số JSON sẽ bị làm tròn.
import {
  findUserByPhone, listFriends, listGroupIds, messageRef, react, REACTIONS, readGroupHistory, readGroups, readProfiles, recallMessage, sendText,
  type Pace, type QuotableMessage, type ReactionName, type Thread, type ZaloGroup, type ZaloProfile, type ZaloSession,
} from '@nextstudio/zalo-personal';
import { MAX_BUFFER_LIMIT } from './config.ts';
import { ToolError } from './errors.ts';
import { groupMessageView, type MessageBuffer, type MessageView } from './messages.ts';
import type { JsonSchema } from './schema.ts';
import type { StatusView } from './types.ts';

/** Những gì công cụ được dùng; máy chủ dựng, test có thể dựng bản riêng. */
export interface ToolContext {
  /** Phiên Zalo đã mở (mở nếu chưa); ném ToolError khi chưa cấu hình hoặc chưa có snapshot. */
  session(): Promise<ZaloSession>;
  readonly buffer: MessageBuffer;
  readonly pace: Pace;
  /** clientId tăng dần cho từng lượt gửi: tin vọng mang nó dưới tên cliMsgId. */
  nextClientId(): number;
  status(): StatusView;
}

/** Gợi ý hành vi theo MCP 2025-03-26 (chỉ gửi cho client nói phiên bản đó). */
export interface ToolAnnotations {
  title: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export type ToolArgs = Readonly<Record<string, unknown>>;

export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
  readonly annotations: ToolAnnotations;
  readonly write: boolean;
  run(ctx: ToolContext, args: ToolArgs): Promise<unknown>;
}

const ID_PATTERN = '^[0-9]{1,24}$';
const idSchema = (description: string): JsonSchema => ({ type: 'string', pattern: ID_PATTERN, description });
const object = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({
  type: 'object', properties, ...(required.length > 0 ? { required } : {}), additionalProperties: false,
});

const strArg = (a: ToolArgs, k: string): string | undefined => {
  const v = a[k];
  return typeof v === 'string' ? v : undefined;
};
const intArg = (a: ToolArgs, k: string, fallback: number): number => {
  const v = a[k];
  return typeof v === 'number' ? v : fallback;
};
const boolArg = (a: ToolArgs, k: string): boolean | undefined => {
  const v = a[k];
  return typeof v === 'boolean' ? v : undefined;
};
const requiredStr = (a: ToolArgs, k: string): string => {
  const v = strArg(a, k);
  if (v === undefined) throw new ToolError('bad_input', `${k} is required.`);
  return v;
};

/** So tên không phân biệt hoa thường và dấu tiếng Việt: "tuan" khớp "Tuấn", "dung" khớp "Dũng", "đ" như "d". */
export function foldName(text: string): string {
  return text.normalize('NFD').replace(/\p{M}+/gu, '').replace(/[đĐ]/g, 'd').toLowerCase().replace(/\s+/g, ' ').trim();
}

const profileView = (p: ZaloProfile): { id: string; name: string; avatarUrl?: string } =>
  (p.avatarUrl === undefined ? { id: p.id, name: p.name } : { id: p.id, name: p.name, avatarUrl: p.avatarUrl });

function groupSummary(g: ZaloGroup): Record<string, unknown> {
  return {
    id: g.id, name: g.name, description: g.description, community: g.community, ownerId: g.ownerId ?? null,
    deputyIds: g.deputyIds, totalMembers: g.totalMembers, ...(g.avatarUrl === undefined ? {} : { avatarUrl: g.avatarUrl }),
  };
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Hội thoại và mã của một tin: lấy từ đối số, thiếu thì tra trong bộ đệm tin mới. */
function resolveMessage(ctx: ToolContext, a: ToolArgs): { thread: Thread; msgId: string; cliMsgId: string; fromMe?: boolean } {
  const msgId = requiredStr(a, 'msgId');
  const entry = ctx.buffer.find(msgId);
  const toIdArg = strArg(a, 'toId');
  const groupArg = boolArg(a, 'group');
  if (entry !== undefined && toIdArg !== undefined && entry.view.threadId !== toIdArg) {
    throw new ToolError('bad_input', 'This msgId belongs to a different conversation than toId.');
  }
  if (entry !== undefined && groupArg !== undefined && (entry.view.kind === 'group') !== groupArg) {
    throw new ToolError('bad_input', `This msgId is a ${entry.view.kind === 'group' ? 'group' : '1-1'} message: fix or leave out "group".`);
  }
  const toId = toIdArg ?? entry?.view.threadId;
  if (toId === undefined) throw new ToolError('bad_input', 'toId is required when the message is not in zalo_read_recent_messages.');
  const cliMsgId = strArg(a, 'cliMsgId') ?? entry?.view.cliMsgId;
  if (cliMsgId === undefined) throw new ToolError('bad_input', 'cliMsgId is required when the message is not in zalo_read_recent_messages.');
  const group = groupArg ?? (entry?.view.kind === 'group');
  return { thread: { toId, group }, msgId, cliMsgId, ...(entry === undefined ? {} : { fromMe: entry.view.fromMe }) };
}

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const MAX_GROUP_SCAN = 1_000;
export const REACTION_NAMES = Object.keys(REACTIONS) as ReactionName[];

export const TOOLS: readonly ToolDefinition[] = [
  {
    name: 'zalo_status',
    description: 'Health of this Zalo MCP server: runtime, account id, whether the Zalo session is open, realtime listener state, how many live messages are buffered and the proxy with credentials masked. Never returns cookies, keys or device identifiers. Call it first when another tool fails.',
    inputSchema: object({}),
    annotations: { title: 'Zalo status', ...READ, openWorldHint: false },
    write: false,
    run: async (ctx) => ctx.status(),
  },
  {
    name: 'zalo_list_friends',
    description: 'List the friends of the Zalo account (user id, display name, avatar URL). query keeps friends whose name contains it, ignoring case and Vietnamese accents ("tuan" matches "Tuấn"); page with offset and limit.',
    inputSchema: object({
      query: { type: 'string', minLength: 1, maxLength: 100, description: 'Part of the display name, or an exact user id.' },
      limit: { type: 'integer', minimum: 1, maximum: 500, default: 50, description: 'How many friends to return (default 50).' },
      offset: { type: 'integer', minimum: 0, maximum: 100_000, default: 0, description: 'Skip this many matches (default 0).' },
    }),
    annotations: { title: 'List Zalo friends', ...READ },
    write: false,
    run: async (ctx, a) => {
      const session = await ctx.session();
      const friends = await listFriends(session);
      const query = strArg(a, 'query');
      const folded = query === undefined ? '' : foldName(query);
      const matched = folded === '' ? friends : friends.filter((f) => f.id === query || foldName(f.name).includes(folded));
      const offset = intArg(a, 'offset', 0);
      const page = matched.slice(offset, offset + intArg(a, 'limit', 50));
      const next = offset + page.length;
      return {
        total: friends.length, matched: matched.length, offset, returned: page.length,
        ...(next < matched.length ? { nextOffset: next } : {}), friends: page.map(profileView),
      };
    },
  },
  {
    name: 'zalo_list_groups',
    description: 'List the Zalo groups the account belongs to (id, name, description, owner, deputies, member count). query keeps groups whose name contains it, ignoring case and Vietnamese accents.',
    inputSchema: object({
      query: { type: 'string', minLength: 1, maxLength: 100, description: 'Part of the group name, or an exact group id.' },
      limit: { type: 'integer', minimum: 1, maximum: 200, default: 50, description: 'How many groups to return (default 50).' },
    }),
    annotations: { title: 'List Zalo groups', ...READ },
    write: false,
    run: async (ctx, a) => {
      const session = await ctx.session();
      const ids = await listGroupIds(session);
      const limit = intArg(a, 'limit', 50);
      const query = strArg(a, 'query');
      const folded = query === undefined ? '' : foldName(query);
      const found: ZaloGroup[] = [];
      if (folded === '') {
        for (const part of chunks(ids.slice(0, limit), 50)) found.push(...await readGroups(session, part));
      } else {
        for (const part of chunks(ids.slice(0, MAX_GROUP_SCAN), 50)) {
          found.push(...(await readGroups(session, part)).filter((g) => g.id === query || foldName(g.name).includes(folded)));
          if (found.length >= limit) break;
        }
      }
      const groups = found.slice(0, limit).map(groupSummary);
      return { total: ids.length, returned: groups.length, ...(folded !== '' && ids.length > MAX_GROUP_SCAN ? { searchedFirst: MAX_GROUP_SCAN } : {}), groups };
    },
  },
  {
    name: 'zalo_read_profiles',
    description: 'Read the display name and avatar of Zalo users by user id (up to 100 per call).',
    inputSchema: object({
      userIds: { type: 'array', items: idSchema('Zalo user id.'), minItems: 1, maxItems: 100, uniqueItems: true, description: 'Zalo user ids (strings of digits).' },
    }, ['userIds']),
    annotations: { title: 'Read Zalo profiles', ...READ },
    write: false,
    run: async (ctx, a) => {
      const userIds = (a.userIds as readonly string[]).slice();
      const profiles = await readProfiles(await ctx.session(), userIds);
      const seen = new Set(profiles.map((p) => p.id));
      return { profiles: profiles.map(profileView), missing: userIds.filter((id) => !seen.has(id)) };
    },
  },
  {
    name: 'zalo_read_group_history',
    description: 'Read the latest messages of one Zalo group from Zalo\'s servers (up to 50), oldest first. Each message carries msgId and cliMsgId for zalo_react and zalo_recall_message.',
    inputSchema: object({
      groupId: idSchema('Zalo group id (from zalo_list_groups).'),
      count: { type: 'integer', minimum: 1, maximum: 50, default: 20, description: 'How many recent messages to read (default 20).' },
    }, ['groupId']),
    annotations: { title: 'Read Zalo group history', ...READ },
    write: false,
    run: async (ctx, a) => {
      const groupId = requiredStr(a, 'groupId');
      const history = await readGroupHistory(await ctx.session(), groupId, intArg(a, 'count', 20));
      const messages = history.messages.map(groupMessageView).filter((m): m is MessageView => m !== undefined).sort((x, y) => x.sentAt - y.sentAt);
      return { groupId, more: history.more, returned: messages.length, messages };
    },
  },
  {
    name: 'zalo_read_recent_messages',
    description: 'Read live messages (1-1 and group) the account received or sent since this server started, oldest first. They live only in memory (ZALO_MAX_BUFFER, default 200) and are never written to disk. peerId keeps one 1-1 conversation, groupId one group.',
    inputSchema: object({
      peerId: idSchema('User id of a 1-1 conversation.'),
      groupId: idSchema('Group id.'),
      limit: { type: 'integer', minimum: 1, maximum: MAX_BUFFER_LIMIT, default: 20, description: 'How many of the newest matching messages to return (default 20).' },
      includeOwn: { type: 'boolean', default: true, description: 'Include messages sent by this account (default true).' },
    }),
    annotations: { title: 'Read recent Zalo messages', ...READ, openWorldHint: false },
    write: false,
    run: async (ctx, a) => {
      const peerId = strArg(a, 'peerId');
      const groupId = strArg(a, 'groupId');
      if (peerId !== undefined && groupId !== undefined) throw new ToolError('bad_input', 'Pass either peerId or groupId, not both.');
      const includeOwn = boolArg(a, 'includeOwn');
      const messages = ctx.buffer.list({
        limit: intArg(a, 'limit', 20),
        ...(peerId === undefined ? {} : { peerId }),
        ...(groupId === undefined ? {} : { groupId }),
        ...(includeOwn === undefined ? {} : { includeOwn }),
      });
      const { buffer, listener } = ctx.status();
      return { listener: listener.state, buffered: buffer.size, capacity: buffer.capacity, returned: messages.length, messages };
    },
  },
  {
    name: 'zalo_find_user_by_phone',
    description: 'Find a Zalo user by phone number (0912345678, +84 912 345 678 and 84912345678 all work). Returns the user id and display name when the number has a Zalo account that allows phone search. Calls are paced to protect the account.',
    inputSchema: object({
      phone: { type: 'string', minLength: 8, maxLength: 24, pattern: '^[+0-9][0-9 ().-]{6,22}[0-9]$', description: 'Phone number.' },
    }, ['phone']),
    annotations: { title: 'Find Zalo user by phone', ...READ, idempotentHint: false },
    write: false,
    run: async (ctx, a) => {
      const user = await findUserByPhone(await ctx.session(), ctx.pace, requiredStr(a, 'phone'));
      return user === undefined ? { found: false } : { found: true, user: profileView(user) };
    },
  },
  {
    name: 'zalo_send_text',
    description: 'Send a text message from the Zalo account to a user (toId = user id) or a group (toId = group id and group: true). quote = msgId of a message from zalo_read_recent_messages in the same conversation to reply to it. This messages real people: confirm recipient and wording with the user first. Returns msgId and cliMsgId for zalo_react and zalo_recall_message.',
    inputSchema: object({
      toId: idSchema('User id (1-1) or group id.'),
      text: { type: 'string', minLength: 1, maxLength: 8_000, pattern: '\\S', description: 'Message text.' },
      group: { type: 'boolean', default: false, description: 'true when toId is a group id.' },
      quote: idSchema('msgId of a buffered message in this conversation to quote.'),
    }, ['toId', 'text']),
    annotations: { title: 'Send Zalo text message', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    write: true,
    run: async (ctx, a) => {
      const toId = requiredStr(a, 'toId');
      const text = requiredStr(a, 'text');
      const group = boolArg(a, 'group') === true;
      const quoteId = strArg(a, 'quote');
      const session = await ctx.session();
      let quote: QuotableMessage | undefined;
      if (quoteId !== undefined) {
        const entry = ctx.buffer.find(quoteId);
        if (entry === undefined) throw new ToolError('not_found', 'quote must be the msgId of a message listed by zalo_read_recent_messages.');
        if (entry.view.threadId !== toId || (entry.view.kind === 'group') !== group) throw new ToolError('bad_input', 'The quoted message belongs to another conversation.');
        quote = messageRef(session.uid, entry.raw);
        if (quote === undefined) throw new ToolError('bad_input', 'This message cannot be quoted.');
      }
      const clientId = ctx.nextClientId();
      const sent = await sendText(session, { toId, group, clientId }, text, quote === undefined ? {} : { quote });
      return { sent: true, toId, group, msgId: sent.msgId ?? null, cliMsgId: String(clientId) };
    },
  },
  {
    name: 'zalo_react',
    description: `Add a reaction to a message, or remove this account's reactions with reaction "clear". Common reactions: heart, like, haha, wow, cry, angry, ok, thanks. toId, group and cliMsgId may be left out when the message is in zalo_read_recent_messages. All reactions: ${REACTION_NAMES.join(', ')}.`,
    inputSchema: object({
      msgId: idSchema('msgId of the message.'),
      reaction: { type: 'string', enum: [...REACTION_NAMES, 'clear'], description: 'Reaction name, or "clear" to remove.' },
      cliMsgId: idSchema('cliMsgId of the message (optional when buffered).'),
      toId: idSchema('User id (1-1) or group id (optional when buffered).'),
      group: { type: 'boolean', description: 'true for a group message (optional when buffered).' },
    }, ['msgId', 'reaction']),
    annotations: { title: 'React to a Zalo message', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    write: true,
    run: async (ctx, a) => {
      const target = resolveMessage(ctx, a);
      const name = requiredStr(a, 'reaction');
      const reaction = name === 'clear' ? null : name as ReactionName;
      await react(await ctx.session(), target.thread, { msgId: target.msgId, cliMsgId: target.cliMsgId }, reaction);
      return { ok: true, msgId: target.msgId, toId: target.thread.toId, group: target.thread.group === true, reaction: name };
    },
  },
  {
    name: 'zalo_recall_message',
    description: 'Recall (unsend) a message this account sent, for everyone in the conversation. Zalo only lets you recall your own recent messages. toId, group and cliMsgId may be left out when the message is in zalo_read_recent_messages.',
    inputSchema: object({
      msgId: idSchema('msgId of the message to recall.'),
      cliMsgId: idSchema('cliMsgId of the message (optional when buffered).'),
      toId: idSchema('User id (1-1) or group id (optional when buffered).'),
      group: { type: 'boolean', description: 'true for a group message (optional when buffered).' },
    }, ['msgId']),
    annotations: { title: 'Recall a Zalo message', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    write: true,
    run: async (ctx, a) => {
      const target = resolveMessage(ctx, a);
      if (target.fromMe === false) throw new ToolError('bad_input', 'Only messages sent by this account can be recalled.');
      await recallMessage(await ctx.session(), target.thread, { msgId: target.msgId, cliMsgId: target.cliMsgId });
      return { recalled: true, msgId: target.msgId, toId: target.thread.toId, group: target.thread.group === true };
    },
  },
];

export const TOOL_MAP: ReadonlyMap<string, ToolDefinition> = new Map(TOOLS.map((t) => [t.name, t]));
