// Trả lời tự động có sẵn của Zalo, chạy ở máy chủ Zalo. Bật nó cùng lúc với AI của Riviu thì khách nhận hai câu trả lời.
import { ZaloWebError } from './errors.ts';
import { flagOf, idsOf, numberOf, recordOf, recordsOf, textOf, type Json } from './json.ts';
import { callService, getService, type ZaloSession } from './session.ts';

/** Thứ tự là số của Zalo: mọi người, người lạ, chỉ những người này, mọi bạn bè trừ những người này. */
const SCOPES = ['everyone', 'strangers', 'only', 'except'] as const;
export interface AutoReplyInput { content: string; enabled: boolean; /** ms; lặp lại hằng ngày trong khoảng này. */ startTime: number; endTime: number; scope: (typeof SCOPES)[number]; userIds?: readonly string[] }
export interface AutoReply extends AutoReplyInput { id: number; userIds: string[] }

function readReply(r: Json): AutoReply | undefined {
  const id = numberOf(r.id);
  return id === undefined ? undefined : {
    id, content: textOf(r.content) ?? '', enabled: flagOf(r.enable), startTime: numberOf(r.startTime) ?? 0, endTime: numberOf(r.endTime) ?? 0, scope: SCOPES[numberOf(r.scope) ?? 0] ?? 'everyone', userIds: idsOf(r.uids),
  };
}

const params = (a: AutoReplyInput): Json => ({
  cliLang: 'vi', enable: a.enabled, content: a.content, startTime: a.startTime, endTime: a.endTime, recurrence: ['RRULE:FREQ=DAILY;'], scope: SCOPES.indexOf(a.scope),
  uids: a.scope === 'only' || a.scope === 'except' ? a.userIds ?? [] : [],
});
function saved(r: Json): AutoReply {
  const item = readReply(recordOf(r.item));
  if (item === undefined) throw new ZaloWebError('bad_response');
  return item;
}

export async function listAutoReplies(s: ZaloSession): Promise<AutoReply[]> {
  return recordsOf((await getService(s, 'auto_reply', '/api/autoreply/list', { version: 0, cliLang: 'vi' })).item).map(readReply).filter((a) => a !== undefined);
}
export const createAutoReply = async (s: ZaloSession, input: AutoReplyInput): Promise<AutoReply> => saved(await callService(s, 'auto_reply', '/api/autoreply/create', params(input)));
export const updateAutoReply = async (s: ZaloSession, id: number, input: AutoReplyInput): Promise<AutoReply> => saved(await callService(s, 'auto_reply', '/api/autoreply/update', { id, ...params(input) }));
export async function deleteAutoReply(s: ZaloSession, id: number): Promise<void> {
  await callService(s, 'auto_reply', '/api/autoreply/delete', { cliLang: 'vi', id });
}
