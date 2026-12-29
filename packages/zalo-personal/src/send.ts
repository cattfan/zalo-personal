import { md5Of } from './crypto.ts';
import { ZaloWebError } from './errors.ts';
import { defined, idOf, textOf, type Json } from './json.ts';
import type { ZaloListener } from './listener.ts';
import { quoteParams, type Mention, type QuotableMessage } from './messages.ts';
import { callService, type ZaloSession } from './session.ts';
import { chatService, target, type Thread } from './thread.ts';

/** clientId do bên gọi chọn và ghi lại trước khi gửi: tin vọng mang nó thì biết là của lượt gửi nào. */
export interface SendTarget extends Thread { clientId: number }
export interface Sent { msgId?: string }
export interface SendOptions { timeoutMs?: number; /** Tin tự xoá sau chừng này; 0 là giữ. */ ttlMs?: number }

export const sentOf = (r: Json): Sent => defined({ msgId: idOf(r.msgId) });
/** Lệnh cuối của mọi lượt gửi: Zalo không được tự thử lại, lỗi mạng nghĩa là không biết đã gửi hay chưa. */
export const once = (timeoutMs = 15_000) => ({ query: { nretry: 0 }, timeoutMs });

const STYLES = {
  bold: 'b', italic: 'i', underline: 'u', strike: 's', red: 'c_db342e', orange: 'c_f27806', yellow: 'c_f7b503', green: 'c_15a85f', small: 'f_13', big: 'f_18', bullets: 'lst_1', numbers: 'lst_2', indent: 'ind_10',
} as const;
export interface TextStyle { start: number; len: number; style: keyof typeof STYLES }

export interface TextOptions extends SendOptions {
  quote?: QuotableMessage;
  /** Chỉ trong nhóm. userId là 'all' để nhắc cả nhóm. */
  mentions?: readonly Mention[];
  styles?: readonly TextStyle[];
  urgency?: 'important' | 'urgent';
}

function mentionInfo(to: Thread, text: string, mentions: readonly Mention[] = []): string | undefined {
  if (mentions.length === 0) return undefined;
  if (to.group !== true || mentions.some((m) => m.pos < 0 || m.len <= 0 || m.pos + m.len > text.length)) throw new ZaloWebError('bad_input');
  return JSON.stringify(mentions.map((m) => ({ pos: m.pos, uid: m.userId === 'all' ? '-1' : m.userId, len: m.len, type: m.userId === 'all' ? 1 : 0 })));
}

/** Một tin chữ, có thể kèm trích dẫn, nhắc tên, định dạng. */
export async function sendText(s: ZaloSession, to: SendTarget, text: string, opts: TextOptions = {}): Promise<Sent> {
  if (text === '') throw new ZaloWebError('bad_input');
  const group = to.group === true;
  const mentioned = mentionInfo(to, text, opts.mentions);
  const path = opts.quote !== undefined ? 'quote' : !group ? 'sms' : mentioned === undefined ? 'sendmsg' : 'mention';
  return sentOf(await callService(s, chatService(to), `/api/${group ? 'group' : 'message'}/${path}`, {
    message: text, clientId: to.clientId, ttl: opts.ttlMs ?? 0, ...target(to), ...(group ? { visibility: 0 } : { imei: s.deviceId }), mentionInfo: mentioned,
    ...(opts.quote && quoteParams(opts.quote, group)),
    ...(opts.styles && { textProperties: JSON.stringify({ styles: opts.styles.map(({ start, len, style }) => ({ start, len, st: STYLES[style] })), ver: 0 }) }),
    ...(opts.urgency && { metaData: { urgency: opts.urgency === 'urgent' ? 2 : 1 } }),
  }, once(opts.timeoutMs)));
}

export interface UploadInput extends SendTarget { name: string; bytes: Uint8Array }
export interface UploadedPhoto { photoId: string; normalUrl: string; hdUrl: string; thumbUrl: string; bytes: number }
export interface UploadedFile { fileId: string; fileUrl: string; checksum: string; name: string; bytes: number }

export const extensionOf = (name: string): string => /\.([^.\\/]+)$/.exec(name)?.[1]?.toLowerCase() ?? '';

export function checkFile(s: ZaloSession, name: string, bytes: Uint8Array): void {
  if (bytes.byteLength === 0) throw new ZaloWebError('empty_file');
  if (bytes.byteLength > s.files.maxFileBytes) throw new ZaloWebError('file_too_large');
  if (s.files.blockedExtensions.includes(extensionOf(name))) throw new ZaloWebError('file_type_blocked');
}

export function formFile(field: string, bytes: Uint8Array, name: string, type = 'application/octet-stream'): FormData {
  const body = new FormData();
  body.append(field, new Blob([Buffer.from(bytes)], { type }), name);
  return body;
}

/** Tải lên theo phần, lần lượt. Trả lời của phần cuối là trả lời của tệp. */
async function upload(s: ZaloSession, kind: 'photo_original' | 'asyncfile', input: UploadInput, signal?: AbortSignal): Promise<Json> {
  checkFile(s, input.name, input.bytes);
  const group = input.group === true;
  const size = s.files.chunkBytes;
  const total = Math.ceil(input.bytes.byteLength / size);
  let last: Json = {};
  for (let i = 0; i < total; i++) {
    const body = formFile('chunkContent', input.bytes.subarray(i * size, (i + 1) * size), input.name);
    last = await callService(s, 'file', `/api/${group ? 'group' : 'message'}/${kind}/upload`, {
      ...target(input), totalChunk: total, fileName: input.name, clientId: input.clientId, totalSize: input.bytes.byteLength, imei: s.deviceId, isE2EE: 0, jxl: 0, chunkId: i + 1,
    }, { method: 'POST', body, inQuery: true, query: { type: group ? 11 : 2 }, timeoutMs: 60_000, ...(signal && { signal }) });
  }
  return last;
}

export async function uploadPhoto(s: ZaloSession, input: UploadInput, signal?: AbortSignal): Promise<UploadedPhoto> {
  const r = await upload(s, 'photo_original', input, signal);
  const [photoId, normalUrl, hdUrl, thumbUrl] = [idOf(r.photoId), textOf(r.normalUrl), textOf(r.hdUrl), textOf(r.thumbUrl)];
  if (photoId === undefined || photoId === '-1' || normalUrl === undefined) throw new ZaloWebError('bad_response');
  return { photoId, normalUrl, hdUrl: hdUrl ?? normalUrl, thumbUrl: thumbUrl ?? normalUrl, bytes: input.bytes.byteLength };
}

export async function uploadFile(s: ZaloSession, listener: ZaloListener, input: UploadInput, signal?: AbortSignal): Promise<UploadedFile> {
  const fileId = idOf((await upload(s, 'asyncfile', input, signal)).fileId);
  if (fileId === undefined || fileId === '-1') throw new ZaloWebError('bad_response');
  const fileUrl = await listener.fileDone(fileId, 60_000);
  return { fileId, fileUrl, checksum: md5Of(input.bytes), name: input.name, bytes: input.bytes.byteLength };
}

export interface PhotoOptions extends SendOptions {
  /** Nhắc tên trong chú thích; chỉ trong nhóm. */
  mentions?: readonly Mention[];
  /** Nhiều ảnh hiện thành một cụm: mỗi ảnh vẫn là một lệnh gửi, cùng id. */
  album?: { id: string; index: number; total: number };
}

/** Một ảnh, có thể kèm chú thích, trong một tin. */
export async function sendPhoto(s: ZaloSession, to: SendTarget, photo: UploadedPhoto, size: { width: number; height: number }, caption = '', opts: PhotoOptions = {}): Promise<Sent> {
  const { album } = opts;
  return sentOf(await callService(s, 'file', `/api/${to.group === true ? 'group' : 'message'}/photo_original/send`, {
    photoId: photo.photoId, clientId: String(to.clientId), desc: caption, width: size.width, height: size.height, ...target(to),
    rawUrl: photo.normalUrl, hdUrl: photo.hdUrl, thumbUrl: photo.thumbUrl, [to.group === true ? 'oriUrl' : 'normalUrl']: photo.normalUrl, hdSize: String(photo.bytes),
    zsource: -1, ttl: opts.ttlMs ?? 0, jcp: '{"convertible":"jxl"}', mentionInfo: mentionInfo(to, caption, opts.mentions),
    ...(album && { groupLayoutId: album.id, isGroupLayout: 1, idInGroup: album.index, totalItemInGroup: album.total, extMsgProp: JSON.stringify({ groupMediaMsg: { groupLayoutId: album.id } }) }),
  }, once(opts.timeoutMs)));
}

/** Tệp hoặc video mp4 đã tải lên. */
export async function sendFile(s: ZaloSession, to: SendTarget, f: UploadedFile, opts: SendOptions = {}): Promise<Sent> {
  return sentOf(await callService(s, 'file', `/api/${to.group === true ? 'group' : 'message'}/asyncfile/msg`, {
    fileId: f.fileId, checksum: f.checksum, checksumSha: '', extention: extensionOf(f.name), totalSize: f.bytes, fileName: f.name, clientId: String(to.clientId), fType: 1, fileCount: 0, fdata: '{}',
    ...target(to), fileUrl: f.fileUrl, zsource: -1, ttl: opts.ttlMs ?? 0,
  }, once(opts.timeoutMs)));
}

/** Tải ảnh nhỏ của GIF lên trước; Zalo Web dùng chính tệp GIF làm ảnh nhỏ. Trả về địa chỉ của nó. */
export async function uploadThumb(s: ZaloSession, bytes: Uint8Array): Promise<string> {
  checkFile(s, 'blob', bytes);
  const r = await callService(s, 'file', '/api/message/upthumb', { clientId: Date.now(), imei: s.deviceId }, { method: 'POST', body: formFile('fileContent', bytes, 'blob', 'image/png'), inQuery: true, timeoutMs: 60_000 });
  const url = textOf(r.url) ?? textOf(r.hdUrl);
  if (url === undefined) throw new ZaloWebError('bad_response');
  return url;
}

export interface GifFile { name: string; bytes: Uint8Array; width: number; height: number; /** Từ uploadThumb. */ thumbUrl: string }

/** GIF đi cùng lệnh gửi, không có bước tải lên riêng. */
export async function sendGif(s: ZaloSession, to: SendTarget, gif: GifFile, caption = '', opts: SendOptions = {}): Promise<Sent> {
  checkFile(s, gif.name, gif.bytes);
  const group = to.group === true;
  return sentOf(await callService(s, 'file', `/api/${group ? 'group' : 'message'}/gif`, {
    clientId: String(to.clientId), fileName: gif.name, totalSize: gif.bytes.byteLength, width: gif.width, height: gif.height, msg: caption, type: 1, ttl: opts.ttlMs ?? 0, ...target(to), ...(group && { visibility: 0 }),
    thumb: gif.thumbUrl, checksum: md5Of(gif.bytes), totalChunk: 1, chunkId: 1,
  }, { method: 'POST', body: formFile('chunkContent', gif.bytes, gif.name), inQuery: true, query: { type: 1, nretry: 0 }, timeoutMs: opts.timeoutMs ?? 60_000 }));
}
