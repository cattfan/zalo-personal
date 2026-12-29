import { ZaloWebError } from './errors.ts';
import type { ProductPhoto } from './catalog.ts';
import { defined, numberOf, recordOf, recordsOf, textOf, type Json } from './json.ts';
import { getService, type ZaloSession } from './session.ts';

/** Tin nhanh: gõ "/keyword" trong Zalo để chèn. */
export interface QuickMessage { id: number; keyword: string; text: string; photoUrl?: string }
/** photo lấy từ uploadProductPhoto. */
export interface QuickMessageInput { keyword: string; text: string; photo?: ProductPhoto }

function readQuick(r: Json): QuickMessage | undefined {
  const id = numberOf(r.id);
  const photo = recordsOf(recordOf(r.media).items)[0];
  return id === undefined ? undefined : defined({ id, keyword: textOf(r.keyword) ?? '', text: textOf(recordOf(r.message).title) ?? '', photoUrl: photo && (textOf(photo.normalUrl) ?? textOf(photo.rawUrl)) });
}

function quickParams({ keyword, text, photo }: QuickMessageInput): Json {
  return {
    keyword, message: { title: text, params: '' }, type: photo === undefined ? 0 : 1,
    ...(photo && { media: { items: [{ type: 0, photoId: photo.photoId, title: '', width: '', height: '', previewThumb: photo.thumbUrl, rawUrl: photo.url, thumbUrl: photo.thumbUrl, normalUrl: photo.url, hdUrl: photo.hdUrl }] } }),
  };
}

function savedItem(r: Json): QuickMessage {
  const item = readQuick(recordOf(r.item));
  if (item === undefined) throw new ZaloWebError('bad_response');
  return item;
}

export async function listQuickMessages(s: ZaloSession): Promise<QuickMessage[]> {
  return recordsOf((await getService(s, 'quick_message', '/api/quickmessage/list', { version: 0, lang: 0, imei: s.deviceId })).items).map(readQuick).filter((q) => q !== undefined);
}
export const addQuickMessage = async (s: ZaloSession, input: QuickMessageInput): Promise<QuickMessage> =>
  savedItem(await getService(s, 'quick_message', '/api/quickmessage/create', { ...quickParams(input), imei: s.deviceId }));
/** Thay cả tin: không đưa photo thì tin mất ảnh. Mã lỗi 212: không có tin này. */
export const updateQuickMessage = async (s: ZaloSession, id: number, input: QuickMessageInput): Promise<QuickMessage> =>
  savedItem(await getService(s, 'quick_message', '/api/quickmessage/update', { itemId: id, ...quickParams(input) }));
export async function removeQuickMessages(s: ZaloSession, ids: readonly number[]): Promise<void> {
  await getService(s, 'quick_message', '/api/quickmessage/delete', { itemIds: ids });
}
