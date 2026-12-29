import { isRecord } from '@nextstudio/zalo-personal';

/** Giữ nguyên giá trị của những trường này: là loại, trạng thái do Zalo đặt, không phải dữ liệu của ai. */
const KEEP = new Set(['msgType', 'status', 'cmd', 'st', 'at', 'ttl', 'type', 'childnumber', 'action', 'deleteMsg', 'platformType', 'containType', 'act', 'act_type']);
/** status ở hồ sơ là dòng giới thiệu người dùng tự viết: chỉ giữ khi là số. Chữ có dãy số dài thì có thể là mã người hay số điện thoại. */
const kept = (key: string, v: unknown): boolean =>
  KEEP.has(key) && (typeof v === 'number' || (typeof v === 'string' && key !== 'status' && /^[\w.-]{0,40}$/.test(v) && !/\d{5}/.test(v)));
/** Nhiều bảng của Zalo lấy mã người, mã nhóm, số điện thoại làm tên trường, có khi kèm đuôi như "_0". */
const fieldName = (k: string): string => (/^[A-Za-z_][\w.-]{0,40}$/.test(k) && !/\d{5}/.test(k) ? k : '<mã>');

/** Hình dạng của dữ liệu: tên trường và kiểu, không có chữ, mã người, đường dẫn hay cookie nào của người dùng. */
export function shapeOf(v: unknown, key = '', depth = 0): unknown {
  if (depth > 9) return '…';
  if (Array.isArray(v)) return v.length === 0 ? [] : [shapeOf(v[0], key, depth + 1), `× ${v.length}`];
  if (isRecord(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [fieldName(k), shapeOf(x, k, depth + 1)]));
  if (kept(key, v)) return v;
  if (typeof v === 'number') return `số ${String(Math.trunc(Math.abs(v))).length} chữ số`;
  if (typeof v !== 'string') return v === null ? null : typeof v;
  if (/^-?\d+$/.test(v)) return `chuỗi ${v.length} chữ số`;
  if (/^https?:\/\//.test(v)) {
    try { return `địa chỉ ở ${new URL(v).hostname}`; } catch { return 'địa chỉ hỏng'; }
  }
  if (/^[[{]/.test(v)) {
    try { return { 'JSON trong chuỗi': shapeOf(JSON.parse(v), key, depth + 1) }; } catch { /* chỉ là chữ bắt đầu bằng ngoặc */ }
  }
  return v === '' ? 'chuỗi rỗng' : `chuỗi ${v.length} ký tự`;
}
