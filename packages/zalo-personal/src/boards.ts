// Bảng tin của nhóm: ghi chú, bình chọn, tin ghim; và nhắc hẹn, có cả ở hội thoại 1-1.
import { ZaloWebError } from './errors.ts';
import { defined, flagOf, idOf, idsOf, numberOf, numericId, recordOf, recordsOf, textOf, unpack, type Json } from './json.ts';
import { callService, getService, type ZaloSession } from './session.ts';
import type { Thread } from './thread.ts';

const need = <T>(v: T | undefined): T => {
  if (v === undefined) throw new ZaloWebError('bad_response');
  return v;
};
/** Màu nền là số nguyên có dấu, gồm cả độ đục: đen cho ghi chú, xanh cho nhắc hẹn mới. */
const BLACK = -16777216;
const REMINDER_COLOR = -16245706;

// ---- Ghi chú ----

export interface Note { id: string; title: string; creatorId?: string; createdAt?: number; editedAt?: number }
function readNote(n: Json): Note | undefined {
  const id = idOf(n.id);
  return id === undefined ? undefined : defined({ id, title: textOf(recordOf(unpack(n.params)).title) ?? '', creatorId: idOf(n.creatorId), createdAt: numberOf(n.createTime), editedAt: numberOf(n.editTime) });
}
const noteParams = (s: ZaloSession, groupId: string, title: string): Json => ({
  grid: groupId, type: 0, color: BLACK, emoji: '', startTime: -1, duration: -1, params: JSON.stringify({ title }), repeat: 0, imei: s.deviceId,
});
export const createNote = async (s: ZaloSession, groupId: string, title: string, pin = false): Promise<Note> =>
  need(readNote(await callService(s, 'group_board', '/api/board/topic/createv2', { ...noteParams(s, groupId, title), src: 1, pinAct: pin ? 1 : 0 })));
/** pin false giữ nguyên việc ghim đang có. */
export const editNote = async (s: ZaloSession, groupId: string, noteId: string, title: string, pin = false): Promise<Note> =>
  need(readNote(await callService(s, 'group_board', '/api/board/topic/updatev2', { ...noteParams(s, groupId, title), topicId: noteId, pinAct: pin ? 1 : 2 })));

// ---- Bình chọn ----

export interface PollOption { id: string; content: string; votes: number; voted: boolean; voterIds: string[] }
export interface Poll { id: string; question: string; options: PollOption[]; closed: boolean; multiple: boolean; anonymous: boolean; creatorId?: string; totalVotes: number; expiresAt?: number }
const readOptions = (v: unknown): PollOption[] => recordsOf(v).flatMap((o) => {
  const id = idOf(o.option_id);
  return id === undefined ? [] : [{ id, content: textOf(o.content) ?? '', votes: numberOf(o.votes) ?? 0, voted: flagOf(o.voted), voterIds: idsOf(o.voters) }];
});
function readPollData(p: Json): Poll | undefined {
  const id = idOf(p.poll_id);
  return id === undefined ? undefined : defined({
    id, question: textOf(p.question) ?? '', options: readOptions(p.options), closed: flagOf(p.closed), multiple: flagOf(p.allow_multi_choices), anonymous: flagOf(p.is_anonymous),
    creatorId: idOf(p.creator), totalVotes: numberOf(p.num_vote) ?? 0, expiresAt: numberOf(p.expired_time) || undefined,
  });
}

export interface PollInput { question: string; options: readonly string[]; /** ms; bỏ trống là không hết hạn. */ expiresAt?: number; multiple?: boolean; canAddOption?: boolean; hideResults?: boolean; anonymous?: boolean }
export async function createPoll(s: ZaloSession, groupId: string, p: PollInput): Promise<Poll> {
  return need(readPollData(await callService(s, 'group', '/api/poll/create', {
    group_id: groupId, question: p.question, options: p.options, expired_time: p.expiresAt ?? 0, pinAct: false, allow_multi_choices: p.multiple === true, allow_add_new_option: p.canAddOption === true,
    is_hide_vote_preview: p.hideResults === true, is_anonymous: p.anonymous === true, poll_type: 0, src: 1, imei: s.deviceId,
  })));
}
export const readPoll = async (s: ZaloSession, pollId: string): Promise<Poll> => need(readPollData(await callService(s, 'group', '/api/poll/detail', { poll_id: numericId(pollId), imei: s.deviceId })));
/** votedIds: các lựa chọn cũ mình vẫn chọn; vote: chọn luôn lựa chọn mới. */
export async function addPollOptions(s: ZaloSession, pollId: string, options: readonly { content: string; vote?: boolean }[], votedIds: readonly string[] = []): Promise<PollOption[]> {
  return readOptions((await getService(s, 'group', '/api/poll/option/add', {
    poll_id: numericId(pollId), new_options: JSON.stringify(options.map((o) => ({ voted: o.vote === true, content: o.content }))), voted_option_ids: votedIds.map(numericId),
  })).options);
}
/** optionIds là mọi lựa chọn mình chọn; rỗng là bỏ phiếu đã chọn. */
export async function votePoll(s: ZaloSession, pollId: string, optionIds: readonly string[]): Promise<PollOption[]> {
  return readOptions((await getService(s, 'group', '/api/poll/vote', { poll_id: numericId(pollId), option_ids: optionIds.map(numericId), imei: s.deviceId })).options);
}
/** Khoá bình chọn: không mở lại được. */
export async function closePoll(s: ZaloSession, pollId: string): Promise<void> {
  await callService(s, 'group', '/api/poll/end', { poll_id: numericId(pollId), imei: s.deviceId });
}
/** Gửi lại bình chọn vào chính nhóm của nó. */
export async function sharePoll(s: ZaloSession, pollId: string): Promise<void> {
  await callService(s, 'group', '/api/poll/share', { poll_id: numericId(pollId), imei: s.deviceId });
}

// ---- Bảng tin ----

export type BoardItem = { kind: 'note'; note: Note } | { kind: 'pinned_message'; id: string; title: string } | { kind: 'poll'; poll: Poll };
export async function listBoard(s: ZaloSession, groupId: string, page = 1, count = 20): Promise<{ items: BoardItem[]; total: number }> {
  const r = await getService(s, 'group_board', '/api/board/list', { group_id: groupId, board_type: 0, page, count, last_id: 0, last_type: 0, imei: s.deviceId });
  const items = recordsOf(r.items).flatMap((item): BoardItem[] => {
    const data = recordOf(item.data);
    if (item.boardType === 3) {
      const poll = readPollData(data);
      return poll === undefined ? [] : [{ kind: 'poll', poll }];
    }
    const note = readNote(data);
    if (note === undefined) return [];
    return [item.boardType === 2 ? { kind: 'pinned_message', id: note.id, title: note.title } : { kind: 'note', note }];
  });
  return { items, total: numberOf(r.count) ?? items.length };
}

/** Bảng tin của hội thoại 1-1: giữ nguyên danh sách mục mà Zalo trả về. */
export async function listDirectBoard(s: ZaloSession, userId: string): Promise<{ items: unknown[]; version: number }> {
  const r = await getService(s, 'friend_board', '/api/friendboard/list', { conversationId: userId, version: 0, imei: s.deviceId });
  return { items: Array.isArray(r.data) ? r.data : [], version: numberOf(r.version) ?? 0 };
}

// ---- Nhắc hẹn ----

const REPEATS = ['none', 'daily', 'weekly', 'monthly'] as const;
export interface ReminderInput { title: string; /** ms */ startTime: number; repeat?: (typeof REPEATS)[number]; emoji?: string }
export interface Reminder extends Required<ReminderInput> { id: string; creatorId?: string; /** Trong nhóm: số người nhận và từ chối. */ accepted?: number; rejected?: number }
function readReminderData(r: Json): Reminder | undefined {
  const id = idOf(r.reminderId) ?? idOf(r.id);
  const members = recordOf(r.responseMem);
  return id === undefined ? undefined : defined({
    id, title: textOf(recordOf(unpack(r.params)).title) ?? '', startTime: numberOf(r.startTime) ?? 0, repeat: REPEATS[numberOf(r.repeat) ?? 0] ?? 'none', emoji: textOf(r.emoji) ?? '',
    creatorId: idOf(r.creatorId) ?? idOf(r.creatorUid), accepted: numberOf(members.acceptMember), rejected: numberOf(members.rejectMember),
  });
}
const reminderPath = (to: Thread, user: string, group: string): string => `/api/board/${to.group === true ? group : `oneone/${user}`}`;

export async function createReminder(s: ZaloSession, to: Thread, r: ReminderInput): Promise<Reminder> {
  const common = { type: 0, color: REMINDER_COLOR, emoji: r.emoji ?? '⏰', startTime: r.startTime, duration: -1, repeat: REPEATS.indexOf(r.repeat ?? 'none'), src: 1 };
  return need(readReminderData(await callService(s, 'group_board', reminderPath(to, 'create', 'topic/createv2'), to.group === true
    ? { ...common, grid: to.toId, params: JSON.stringify({ title: r.title }), imei: s.deviceId, pinAct: 0 }
    : { objectData: JSON.stringify({ ...common, toUid: to.toId, params: { title: r.title }, needPin: false, creatorUid: s.uid }), imei: s.deviceId })));
}
export async function editReminder(s: ZaloSession, to: Thread, reminderId: string, r: ReminderInput): Promise<Reminder> {
  const common = { type: 0, color: BLACK, emoji: r.emoji ?? '', startTime: r.startTime, duration: -1, repeat: REPEATS.indexOf(r.repeat ?? 'none') };
  return need(readReminderData(await callService(s, 'group_board', reminderPath(to, 'update', 'topic/updatev2'), to.group === true
    ? { ...common, grid: to.toId, params: JSON.stringify({ title: r.title }), topicId: reminderId, imei: s.deviceId, pinAct: 2 }
    : { objectData: JSON.stringify({ ...common, toUid: to.toId, params: { title: r.title }, needPin: false, reminderId }) })));
}
export async function removeReminder(s: ZaloSession, to: Thread, reminderId: string): Promise<void> {
  await callService(s, 'group_board', reminderPath(to, 'remove', 'topic/remove'), to.group === true ? { grid: to.toId, topicId: reminderId, imei: s.deviceId } : { uid: to.toId, reminderId });
}
export async function listReminders(s: ZaloSession, to: Thread, page = 1, count = 20): Promise<Reminder[]> {
  const group = to.group === true;
  const r = await getService(s, 'group_board', reminderPath(to, 'list', 'listReminder'), {
    objectData: JSON.stringify({ [group ? 'group_id' : 'uid']: to.toId, board_type: 1, page, count, last_id: 0, last_type: 0 }), ...(group && { imei: s.deviceId }),
  });
  return recordsOf(unpack(r.value)).map(readReminderData).filter((x) => x !== undefined);
}
/** Một nhắc hẹn của nhóm. */
export const readReminder = async (s: ZaloSession, reminderId: string): Promise<Reminder> => need(readReminderData(await getService(s, 'group_board', '/api/board/topic/getReminder', { eventId: reminderId, imei: s.deviceId })));
/** Ai nhận, ai từ chối một nhắc hẹn của nhóm. */
export async function readReminderResponses(s: ZaloSession, reminderId: string): Promise<{ acceptedIds: string[]; rejectedIds: string[] }> {
  const r = await getService(s, 'group_board', '/api/board/topic/listResponseEvent', { eventId: reminderId });
  return { acceptedIds: idsOf(r.acceptMember), rejectedIds: idsOf(r.rejectMember) };
}
