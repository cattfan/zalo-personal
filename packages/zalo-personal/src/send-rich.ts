// Các loại tin ngoài chữ, ảnh, tệp. Bước chuẩn bị (đọc xem trước, lấy mã QR) tách khỏi lệnh gửi: hỏng ở bước chuẩn bị thì chắc chắn chưa gửi.
import { ZaloWebError } from './errors.ts';
import { flagOf, idOf, numberOf, recordOf, recordsOf, textOf, type Json } from './json.ts';
import { once, sentOf, type SendOptions, type SendTarget, type Sent } from './send.ts';
import { callService, getService, type ZaloSession } from './session.ts';
import { chatService, target } from './thread.ts';

/** Đủ để gửi một sticker; lấy từ searchStickers, suggestStickers. */
export interface StickerRef { id: number; categoryId: number; type: number }

export async function sendSticker(s: ZaloSession, to: SendTarget, sticker: StickerRef, opts: Pick<SendOptions, 'timeoutMs'> = {}): Promise<Sent> {
  return sentOf(await callService(s, chatService(to), to.group === true ? '/api/group/sticker' : '/api/message/sticker', {
    stickerId: sticker.id, cateId: sticker.categoryId, type: sticker.type, clientId: to.clientId, imei: s.deviceId, zsource: 101, ...target(to),
  }, once(opts.timeoutMs)));
}

export interface LinkPreview { href: string; title: string; description: string; source: string; thumbUrl: string; media: Json }

/** Zalo tự mở địa chỉ để lấy tiêu đề và ảnh. */
export async function readLinkPreview(s: ZaloSession, url: string): Promise<LinkPreview> {
  const d = recordOf((await getService(s, 'file', '/api/message/parselink', { link: url, version: 1, imei: s.deviceId })).data);
  return { href: textOf(d.href) ?? url, title: textOf(d.title) ?? '', description: textOf(d.desc) ?? '', source: textOf(d.src) ?? '', thumbUrl: textOf(d.thumb) ?? '', media: recordOf(d.media) };
}

export async function isSafeUrl(s: ZaloSession, url: string): Promise<boolean> {
  return flagOf((await callService(s, 'file', '/api/message/scanurl', { url })).isSafe);
}

/** Chữ phải có địa chỉ: thiếu thì thêm vào cuối, như Zalo Web. */
export async function sendLink(s: ZaloSession, to: SendTarget, link: LinkPreview, text = '', opts: SendOptions = {}): Promise<Sent> {
  const group = to.group === true;
  return sentOf(await callService(s, chatService(to), group ? '/api/group/sendlink' : '/api/message/link', {
    msg: text.includes(link.href) ? text : `${text} ${link.href}`.trim(), href: link.href, src: link.source, title: link.title, desc: link.description, thumb: link.thumbUrl, type: 2, media: JSON.stringify(link.media),
    ttl: opts.ttlMs ?? 0, clientId: to.clientId, ...(group ? { grid: to.toId, imei: s.deviceId } : { toId: to.toId, mentionInfo: '' }),
  }, once(opts.timeoutMs)));
}

async function forward(s: ZaloSession, to: SendTarget, msgType: number, info: Json, extra: Json, opts: SendOptions): Promise<Sent> {
  const group = to.group === true;
  return sentOf(await callService(s, 'file', group ? '/api/group/forward' : '/api/message/forward', {
    ...(group ? { grid: to.toId, visibility: 0 } : { toId: to.toId }), clientId: String(to.clientId), ttl: opts.ttlMs ?? 0, msgType, msgInfo: JSON.stringify(info), ...extra,
  }, { timeoutMs: opts.timeoutMs ?? 15_000 }));
}

/** Tin thoại từ một tệp đã nằm sẵn ở url, thường là tệp vừa uploadFile. bytes do bên gọi cho biết: gói này không tự mở địa chỉ lạ. */
export const sendVoice = (s: ZaloSession, to: SendTarget, voice: { url: string; bytes: number }, opts: SendOptions = {}): Promise<Sent> =>
  forward(s, to, 3, { voiceUrl: voice.url, m4aUrl: voice.url, fileSize: voice.bytes }, { zsource: -1, imei: s.deviceId }, opts);

export interface VideoInput { url: string; thumbUrl: string; bytes: number; width: number; height: number; durationMs: number }

export const sendVideo = (s: ZaloSession, to: SendTarget, v: VideoInput, caption = '', opts: SendOptions = {}): Promise<Sent> =>
  forward(s, to, 5, {
    videoUrl: v.url, thumbUrl: v.thumbUrl, duration: v.durationMs, width: v.width, height: v.height, fileSize: v.bytes, title: caption,
    properties: { color: -1, size: -1, type: 1003, subType: 0, ext: { sSrcType: -1, sSrcStr: '', msg_warning_type: 0 } },
  }, { zsource: 704, imei: s.deviceId }, opts);

/** Danh thiếp Zalo của một người. qrUrl lấy từ readQrCodes. */
export const sendContactCard = (s: ZaloSession, to: SendTarget, card: { userId: string; qrUrl: string; phone?: string }, opts: SendOptions = {}): Promise<Sent> =>
  forward(s, to, 6, { contactUid: card.userId, qrCodeUrl: card.qrUrl, ...(card.phone !== undefined && { phone: card.phone }) }, to.group === true ? {} : { imei: s.deviceId }, opts);

/** Tin gốc của một lần chuyển tiếp; level là số lần đã chuyển. */
export interface ForwardSource { msgId: string; sentAt: number; sourceType: number; level: number }

/** Chuyển tiếp một tin chữ tới một nơi. Lệnh của Zalo nhận nhiều nơi cùng lúc; ở đây cố ý chỉ một, để mỗi tin gửi đi đều qua trần tốc độ. */
export async function forwardText(s: ZaloSession, to: SendTarget, text: string, from?: ForwardSource, opts: SendOptions = {}): Promise<Sent> {
  if (text === '') throw new ZaloWebError('bad_input');
  const group = to.group === true;
  const [clientId, ttl] = [String(to.clientId), opts.ttlMs ?? 0];
  const mark = from && { st: 1, ts: from.sentAt, id: from.msgId };
  const reference = from && JSON.stringify({ type: 3, data: JSON.stringify({ id: from.msgId, ts: from.sentAt, logSrcType: from.sourceType, fwLvl: from.level }) });
  const r = await callService(s, 'file', group ? '/api/group/mforward' : '/api/message/mforward', {
    ...(group ? { grids: [{ clientId, grid: to.toId, ttl }] } : { toIds: [{ clientId, toUid: to.toId, ttl }], imei: s.deviceId }),
    ttl, msgType: '1', totalIds: 1, msgInfo: JSON.stringify({ message: text, reference }), decorLog: JSON.stringify(from ? { fw: { pmsg: mark, rmsg: mark, fwLvl: from.level } } : null),
  }, { timeoutMs: opts.timeoutMs ?? 15_000 });
  const failed = recordsOf(r.fail)[0];
  if (failed !== undefined) {
    const zaloCode = numberOf(failed.error_code);
    throw new ZaloWebError('zalo_error', zaloCode === undefined ? {} : { zaloCode });
  }
  const msgId = idOf(recordsOf(r.success)[0]?.msgId);
  return msgId === undefined ? {} : { msgId };
}
