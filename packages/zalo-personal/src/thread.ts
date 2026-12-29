import type { Json } from './json.ts';

/** Một hội thoại: với một người, hoặc một nhóm. */
export interface Thread { toId: string; group?: boolean }

/** Trường chỉ nơi nhận: Zalo đặt tên khác nhau cho người và nhóm. */
export const target = (t: Thread): Json => (t.group === true ? { grid: t.toId } : { toid: t.toId });
/** Lệnh trên tin: người ở dịch vụ chat, nhóm ở dịch vụ group. */
export const chatService = (t: Thread): 'chat' | 'group' => (t.group === true ? 'group' : 'chat');
