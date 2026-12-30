// Chuẩn hoá nội dung các loại tin nhắn Zalo (tin trực tiếp lẫn tin đồng bộ từ điện thoại) và bảng biểu cảm Zalo.
import { defined, idOf, isRecord, numberOf, recordOf, textOf, unpack } from './json.ts';
import { normalizeMediaUrl } from './media.ts';
import type { DirectMessage, GroupMessage } from './messages.ts';

/** Ký hiệu biểu cảm ngắn đặc trưng của Zalo → emoji hiển thị. */
export const ZALO_EMOTICONS: Readonly<Record<string, string>> = {
  '/-heart': '❤️',
  '/-strong': '👍',
  '/-weak': '👎',
  '/-ok': '👌',
  '/-thanks': '🙏',
  '/-rose': '🌹',
  '/-fade': '🥀',
  '/-break': '💔',
  '/-beer': '🍺',
  '/-bd': '🎂',
  '/-bome': '💣',
  '/-li': '⚡',
  '/-flag': '🚩',
  '/-v': '✌️',
  '/-punch': '👊',
  '/-share': '🤗',
  '/-no': '🙅',
  '/-bad': '😤',
  '/-loveu': '🥰',
  '/-shit': '💩',
  '/-coffee': '☕',
  '/-sun': '☀️',
  '/-fire': '🔥',
};

const REACTION_MAP: Readonly<Record<string, string>> = {
  ...ZALO_EMOTICONS,
  ':>': '😆',
  ':o': '😮',
  ':-((': '😢',
  ':-h': '😠',
  '/:)': '🙂',
};

const EMOTICON_RE = new RegExp(
  Object.keys(ZALO_EMOTICONS).map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'),
  'gi',
);

const ASCII_SMILIES: readonly [RegExp, string][] = [
  [/(^|\s):\)\)(?=\s|$|[.,!?])/g, '$1😆'],
  [/(^|\s):\(\((?=\s|$|[.,!?])/g, '$1😭'],
  [/(^|\s):-\)(?=\s|$|[.,!?])/g, '$1🙂'],
  [/(^|\s):\)(?=\s|$|[.,!?])/g, '$1🙂'],
  [/(^|\s):-\((?=\s|$|[.,!?])/g, '$1🙁'],
  [/(^|\s):\((?=\s|$|[.,!?])/g, '$1🙁'],
  [/(^|\s):-?D(?=\s|$|[.,!?])/g, '$1😄'],
  [/(^|\s):-?P(?=\s|$|[.,!?])/g, '$1😛'],
  [/(^|\s);-?\)(?=\s|$|[.,!?])/g, '$1😉'],
  [/(^|\s)<3(?=\s|$|[.,!?])/g, '$1❤️'],
  [/(^|\s):-h(?=\s|$|[.,!?])/gi, '$1👋'],
];

/** Chuyển ký hiệu biểu cảm Zalo (`/-heart`, `/-li`, `/-flag`…) sang emoji; bật `includeAscii` để chuyển cả `:)`, `:(`, `<3` đứng độc lập. */
export function formatZaloEmoticons(text: string, opts: { includeAscii?: boolean } = {}): string {
  if (text === '') return '';
  let out = text.replace(EMOTICON_RE, (m) => ZALO_EMOTICONS[m.toLowerCase()] ?? m);
  if (opts.includeAscii === true) {
    for (const [re, rep] of ASCII_SMILIES) out = out.replace(re, rep);
  }
  return out;
}

/** Đổi ký hiệu reaction của Zalo (`/-heart`, `/-strong`, `:>`, `:o`, `:-(()`, `:-h`…) sang emoji hiển thị. */
export function reactionEmoji(icon: string): string {
  const key = icon.trim();
  return REACTION_MAP[key] ?? REACTION_MAP[key.toLowerCase()] ?? key;
}

/** URL ảnh tĩnh/WebP chuẩn của một sticker Zalo theo mã `eid`. */
export function stickerImageUrl(stickerId: number | string, size = 130): string {
  const id = String(stickerId).trim();
  return `https://zalo-api.zadn.vn/api/emoticon/sticker/webpc?eid=${encodeURIComponent(id)}&size=${Math.max(32, Math.round(size))}`;
}

export type ParsedMessageContent =
  | { kind: 'text'; text: string }
  | { kind: 'photo'; url?: string; thumbUrl?: string; caption?: string; width?: number; height?: number }
  | { kind: 'video'; url?: string; thumbUrl?: string; durationMs?: number; caption?: string }
  | { kind: 'gif'; url?: string; thumbUrl?: string; width?: number; height?: number }
  | { kind: 'sticker'; stickerId?: number; categoryId?: number; url?: string }
  | { kind: 'file'; name: string; url?: string; sizeBytes?: number; checksum?: string }
  | { kind: 'voice'; url?: string; durationMs?: number }
  | { kind: 'link'; url?: string; title?: string; description?: string; thumbUrl?: string }
  | { kind: 'location'; lat?: number; lon?: number; label?: string }
  | { kind: 'contact'; userId?: string; name?: string; phone?: string; avatarUrl?: string }
  | { kind: 'recalled'; text: string }
  | { kind: 'system'; action?: string; text: string }
  | { kind: 'unknown'; rawType: string; text?: string; raw: unknown };

export interface ParseContentOptions {
  /** Tự động chuẩn hoá URL ảnh `/jxl/` sang `/jpg/` chuẩn cho trình duyệt. Mặc định: true. */
  preferJpeg?: boolean;
}

function maybeNormalize(url: string | undefined, preferJpeg: boolean): string | undefined {
  if (url === undefined || url === '') return undefined;
  return preferJpeg ? normalizeMediaUrl(url) : url;
}

function unwrapParams(raw: unknown): Record<string, unknown> {
  if (isRecord(raw)) return raw;
  if (typeof raw === 'string' && raw.trim() !== '') return recordOf(unpack(raw));
  return {};
}

function firstUrl(...candidates: (string | undefined)[]): string | undefined {
  for (const c of candidates) {
    if (c !== undefined && /^https?:\/\//i.test(c.trim())) return c.trim();
  }
  return undefined;
}

/**
 * Bóc tách nội dung bất kỳ loại tin nhắn nào của Zalo thành union có kiểu chặt chẽ.
 * An toàn trước các dị biệt của dữ liệu thực tế (ví dụ `params` là JSON lồng nhau hoặc `customMsg` là object thay vì chuỗi).
 */
export function parseMessageContent(type: string, content: unknown, opts: ParseContentOptions = {}): ParsedMessageContent {
  const preferJpeg = opts.preferJpeg !== false;
  const norm = (u: string | undefined): string | undefined => maybeNormalize(u, preferJpeg);

  if (type === 'chat.undo') {
    const rec = recordOf(content);
    const params = unwrapParams(rec.params);
    const custom = textOf(params.customMsg);
    const title = textOf(rec.title);
    const text = custom && custom.trim() !== '' ? custom : (title && title.trim() !== '' ? title : 'Tin nhắn đã được thu hồi');
    return { kind: 'recalled', text };
  }

  if (type === 'webchat' || type === 'text') {
    if (typeof content === 'string') return { kind: 'text', text: content };
    const rec = recordOf(content);
    const text = textOf(rec.title) ?? textOf(rec.msg) ?? textOf(rec.description) ?? '';
    return { kind: 'text', text };
  }

  const rec = isRecord(content) ? content : (typeof content === 'string' ? recordOf(unpack(content)) : {});
  const params = unwrapParams(rec.params);

  if (type === 'chat.sticker') {
    const stickerId = numberOf(rec.id) ?? numberOf(params.id);
    const categoryId = numberOf(rec.catId) ?? numberOf(params.catId);
    const url = stickerId !== undefined ? stickerImageUrl(stickerId) : norm(firstUrl(textOf(rec.href), textOf(rec.thumb)));
    return defined({ kind: 'sticker' as const, stickerId, categoryId, url });
  }

  if (type === 'chat.photo') {
    const url = norm(firstUrl(textOf(rec.href), textOf(params.hd), textOf(params.normalUrl), textOf(params.oriUrl), textOf(rec.thumb)));
    const thumbUrl = norm(firstUrl(textOf(rec.thumb), textOf(params.thumbUrl), url));
    const caption = textOf(rec.title)?.trim() || textOf(rec.description)?.trim() || undefined;
    const width = numberOf(params.width) ?? numberOf(rec.width);
    const height = numberOf(params.height) ?? numberOf(rec.height);
    return defined({ kind: 'photo' as const, url, thumbUrl, caption, width, height });
  }

  if (type === 'chat.video.msg') {
    const url = firstUrl(textOf(rec.href), textOf(params.videoUrl));
    const thumbUrl = norm(firstUrl(textOf(rec.thumb), textOf(params.thumbUrl)));
    const durationMs = numberOf(params.duration) ?? numberOf(rec.duration);
    const caption = textOf(rec.title)?.trim() || undefined;
    return defined({ kind: 'video' as const, url, thumbUrl, durationMs, caption });
  }

  if (type === 'chat.gif') {
    const url = firstUrl(textOf(rec.href), textOf(params.gifUrl), textOf(rec.thumb));
    const thumbUrl = norm(firstUrl(textOf(rec.thumb), url));
    const width = numberOf(params.width);
    const height = numberOf(params.height);
    return defined({ kind: 'gif' as const, url, thumbUrl, width, height });
  }

  if (type === 'share.file') {
    const name = textOf(rec.title) ?? textOf(params.fileName) ?? 'Tệp đính kèm';
    const url = firstUrl(textOf(rec.href), textOf(params.fileUrl));
    const sizeBytes = numberOf(params.fileSize) ?? numberOf(rec.size);
    const checksum = textOf(params.checksum);
    return defined({ kind: 'file' as const, name, url, sizeBytes, checksum });
  }

  if (type === 'chat.voice') {
    const url = firstUrl(textOf(rec.href), textOf(params.voiceUrl));
    const durationMs = numberOf(params.duration) ?? numberOf(rec.duration);
    return defined({ kind: 'voice' as const, url, durationMs });
  }

  if (type === 'chat.recommended' || type === 'chat.link') {
    const url = firstUrl(textOf(rec.href), textOf(params.href), textOf(rec.title));
    const title = textOf(rec.title)?.trim() || url;
    const description = textOf(rec.description)?.trim() || undefined;
    const thumbUrl = norm(firstUrl(textOf(rec.thumb), textOf(params.thumb)));
    return defined({ kind: 'link' as const, url, title, description, thumbUrl });
  }

  if (type === 'chat.location.new') {
    const lat = numberOf(params.lat) ?? numberOf(rec.lat);
    const lon = numberOf(params.lon) ?? numberOf(params.lng) ?? numberOf(rec.lon);
    const label = textOf(rec.title)?.trim() || textOf(rec.description)?.trim() || undefined;
    return defined({ kind: 'location' as const, lat, lon, label });
  }

  if (type === 'chat.ecard' || type === 'chat.contact') {
    const userId = idOf(params.userId) ?? idOf(rec.userId);
    const name = textOf(params.name) ?? textOf(rec.title);
    const phone = textOf(params.phone);
    const avatarUrl = norm(firstUrl(textOf(params.avatar), textOf(rec.thumb)));
    return defined({ kind: 'contact' as const, userId, name, phone, avatarUrl });
  }

  if (type === 'chat.info' || type.startsWith('group.')) {
    const action = textOf(rec.action) ?? textOf(rec.act) ?? textOf(params.act);
    const text = textOf(rec.title) ?? textOf(rec.description) ?? (typeof content === 'string' && !content.trim().startsWith('{') ? content : 'Thông báo hệ thống');
    return defined({ kind: 'system' as const, action, text });
  }

  if (typeof content === 'string') {
    return { kind: 'text', text: content };
  }
  const fallbackText = textOf(rec.title) ?? textOf(rec.description) ?? textOf(rec.msg);
  return defined({ kind: 'unknown' as const, rawType: type, text: fallbackText, raw: content });
}

/** Rút gọn từ `DirectMessage` hoặc `GroupMessage` sang `ParsedMessageContent`. */
export function parseMessage(
  msg: Pick<DirectMessage | GroupMessage, 'type' | 'content'>,
  opts?: ParseContentOptions,
): ParsedMessageContent {
  return parseMessageContent(msg.type, msg.content, opts);
}
