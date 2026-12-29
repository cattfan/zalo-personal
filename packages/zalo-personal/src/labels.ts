import { idsOf, numberOf, recordsOf, textOf, unpack, type Json } from './json.ts';
import { callService, getService, type ZaloSession } from './session.ts';

/** Nhãn phân loại hội thoại. conversations giữ mã nguyên dạng Zalo trả về. */
export interface ZaloLabel { id: number; text: string; textKey: string; conversations: string[]; color: string; offset: number; emoji: string; createTime: number }
export interface LabelList { labels: ZaloLabel[]; version: number }

const listOf = (r: Json): LabelList => ({
  labels: recordsOf(unpack(r.labelData)).flatMap((l) => {
    const id = numberOf(l.id);
    return id === undefined ? [] : [{
      id, text: textOf(l.text) ?? '', textKey: textOf(l.textKey) ?? '', conversations: idsOf(l.conversations),
      color: textOf(l.color) ?? '', offset: numberOf(l.offset) ?? 0, emoji: textOf(l.emoji) ?? '', createTime: numberOf(l.createTime) ?? 0,
    }];
  }),
  version: numberOf(r.version) ?? 0,
});

export const readLabels = async (s: ZaloSession): Promise<LabelList> => listOf(await getService(s, 'label', '/api/convlabel/get', { imei: s.deviceId }));
/** Ghi lại TOÀN BỘ danh sách nhãn, kèm version vừa đọc: nhãn nào thiếu là bị xoá. */
export const writeLabels = async (s: ZaloSession, list: LabelList): Promise<LabelList> =>
  listOf(await callService(s, 'label', '/api/convlabel/update', { labelData: JSON.stringify(list.labels), version: list.version, imei: s.deviceId }));
