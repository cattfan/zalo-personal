// Kho sticker và GIF. Gửi sticker: sendSticker; GIF thì tải tệp về rồi sendGif.
import { ZaloWebError } from './errors.ts';
import { defined, flagOf, idOf, numberOf, recordOf, recordsOf, textOf, textsOf, type Json } from './json.ts';
import type { StickerRef } from './send-rich.ts';
import { getService, type ZaloSession } from './session.ts';

const query = (s: ZaloSession, path: string, data: Json): Promise<Json> => getService(s, 'sticker', `/api/message/${path}`, data);

const readRefs = (v: unknown): StickerRef[] => recordsOf(v).flatMap((x) => {
  const [id, categoryId, type] = [numberOf(x.sticker_id), numberOf(x.cate_id), numberOf(x.type)];
  return id === undefined || categoryId === undefined || type === undefined ? [] : [{ id, categoryId, type }];
});
export const searchStickers = async (s: ZaloSession, keyword: string, limit = 50): Promise<StickerRef[]> => readRefs((await query(s, 'sticker/search', { keyword, limit, srcType: 0, imei: s.deviceId })).value);
/** Gợi ý khi đang gõ. */
export const suggestStickers = async (s: ZaloSession, keyword: string): Promise<StickerRef[]> => readRefs((await query(s, 'sticker/suggest/stickers', { keyword, gif: 1, guggy: 0, imei: s.deviceId })).sugg_sticker);
/** Những từ có sticker để gợi ý. */
export const listStickerKeywords = async (s: ZaloSession): Promise<string[]> => textsOf((await query(s, 'sticker/suggest/keywords', { imei: s.deviceId })).keywords);

export interface Sticker extends StickerRef { text: string; url: string; /** Ảnh động; không có thì chỉ có ảnh tĩnh. */ webpUrl?: string }
function readStickerData(x: Json): Sticker | undefined {
  const [id, categoryId, type, url] = [numberOf(x.id), numberOf(x.cateId), numberOf(x.type), textOf(x.stickerUrl)];
  return id === undefined || categoryId === undefined || type === undefined || url === undefined ? undefined : defined({ id, categoryId, type, url, text: textOf(x.text) ?? '', webpUrl: textOf(x.stickerWebpUrl) });
}
export async function readSticker(s: ZaloSession, id: number): Promise<Sticker> {
  const sticker = readStickerData(await query(s, 'sticker/sticker_detail', { sid: id }));
  if (sticker === undefined) throw new ZaloWebError('bad_response');
  return sticker;
}

/** Địa chỉ tệp danh sách bộ sticker (Zalo để ở máy chủ tĩnh) và những bộ không hiện. */
export async function readStickerIndex(s: ZaloSession): Promise<{ url?: string; checksum?: string; excludedIds: number[] }> {
  const r = await query(s, 'sticker/category/list/v2', {});
  return defined({ url: textOf(r.dataUrl), checksum: textOf(r.cs), excludedIds: Array.isArray(r.exCateIds) ? r.exCateIds.map(numberOf).filter((n) => n !== undefined) : [] });
}
export interface StickerCategory { id: number; name: string; total: number; iconUrl?: string }
export async function readStickerCategory(s: ZaloSession, id: number): Promise<StickerCategory> {
  const r = await query(s, 'sticker/category/detail', { cid: id });
  return defined({ id: numberOf(r.id) ?? id, name: textOf(r.name) ?? '', total: numberOf(r.totalImage) ?? 0, iconUrl: textOf(r.iconUrl) ?? textOf(r.thumbUrl) });
}
export const listCategoryStickers = async (s: ZaloSession, categoryId: number): Promise<Sticker[]> =>
  recordsOf((await query(s, 'sticker/category/sticker_detail', { cid: categoryId })).value).map(readStickerData).filter((x) => x !== undefined);

/** Sticker của Zalo ứng với sticker Tenor. */
export async function readTenorStickers(s: ZaloSession): Promise<{ tenorId: string; id: number; categoryId: number }[]> {
  const r = await query(s, 'sticker/tenor/mapping', { imei: s.deviceId });
  return Object.entries(recordOf(r.tenor_sticker_map)).flatMap(([tenorId, v]) => {
    const [id, categoryId] = [numberOf(recordOf(v).eid), numberOf(recordOf(v).cid)];
    return id === undefined || categoryId === undefined ? [] : [{ tenorId, id, categoryId }];
  });
}

// ---- GIF từ Giphy ----

export interface Gif { id: string; url: string; previewUrl: string; width: number; height: number }
export interface Page { offset?: number; limit?: number }
async function gifs(s: ZaloSession, path: string, data: Json): Promise<{ gifs: Gif[]; more: boolean }> {
  const r = await query(s, `giphy/${path}`, data);
  const list = recordsOf(r.data_list).flatMap((g): Gif[] => {
    const [id, original] = [idOf(g.id), recordOf(g.original)];
    const url = textOf(original.url);
    return id === undefined || url === undefined ? [] : [{ id, url, previewUrl: textOf(recordOf(g.preview).url) ?? url, width: numberOf(original.width) ?? 0, height: numberOf(original.height) ?? 0 }];
  });
  return { gifs: list, more: flagOf(r.has_more) };
}
export const searchGifs = (s: ZaloSession, keyword: string, { offset = 0, limit = 10 }: Page = {}) => gifs(s, 'search', { keyword, offset, limit });
export const listTrendingGifs = (s: ZaloSession, { offset = 0, limit = 10 }: Page = {}) => gifs(s, 'trending', { offset, limit, imei: s.deviceId });
export async function listGifCategories(s: ZaloSession, { offset = 0, limit = 10 }: Page = {}): Promise<{ name: string; keywords: string[]; iconUrl?: string }[]> {
  return recordsOf((await query(s, 'giphy/cates', { offset, limit })).data_list).map((c) => defined({ name: textOf(c.name) ?? '', keywords: textsOf(c.keywords), iconUrl: textOf(c.icon) }));
}
/** Từ điển Việt → Anh Zalo dùng để tìm GIF. */
export async function listGifDictionary(s: ZaloSession, { offset = 0, limit = 10 }: Page = {}): Promise<{ vi: string[]; en: string[] }[]> {
  return recordsOf((await query(s, 'giphy/dicts', { offset, limit, imei: s.deviceId })).data_list).map((d) => ({ vi: textsOf(d.viKeywords), en: textsOf(d.enKeywords) }));
}
