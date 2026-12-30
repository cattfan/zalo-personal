// Chuẩn hoá đường dẫn và tải ảnh/media từ CDN Zalo (tự chuyển JXL của Zalo Mobile sang JPEG chuẩn, kiểm tra magic bytes).
import { ZaloWebError } from './errors.ts';
import { ZALO_HOSTS, type ZaloHttp } from './http.ts';

export const ZALO_MEDIA_HOSTS: readonly string[] = ZALO_HOSTS;

export type ImageMimeType = 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp' | 'image/jxl';

const JXL_PATH_RE = /\/jxl\//i;
const JXL_EXT_RE = /\.jxl(\?|$)/i;
const DEFAULT_MAX_MEDIA_BYTES = 12 * 1024 * 1024;
const IMAGE_ACCEPT = 'image/webp,image/jpeg,image/png,image/*;q=0.8,*/*;q=0.5';

function isZaloHost(hostname: string): boolean {
  const low = hostname.toLowerCase();
  return ZALO_HOSTS.some((h) => low === h || low.endsWith(`.${h}`));
}

/** Kiểm tra URL có trỏ tới ảnh JPEG XL (/jxl/...jxl) từ Zalo Mobile hay không. */
export function isZaloJxlUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (!isZaloHost(u.hostname)) return false;
    return JXL_PATH_RE.test(u.pathname) || JXL_EXT_RE.test(u.pathname);
  } catch {
    return false;
  }
}

/**
 * Chuẩn hoá URL ảnh/media của Zalo cho trình duyệt và thư viện ảnh phổ thông:
 * - Nâng cấp `http://` sang `https://` trên các tên miền chính thức của Zalo.
 * - Đổi URL JPEG XL từ đồng bộ điện thoại (`/jxl/.../*.jxl`) sang bản JPEG chuẩn (`/jpg/.../*.jpg`) trên CDN Zalo.
 * Giữ nguyên URL không phải Zalo hoặc không phải JXL.
 */
export function normalizeMediaUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed === '') return trimmed;
  let u: URL;
  try { u = new URL(trimmed); } catch { return trimmed; }
  if (!isZaloHost(u.hostname)) return trimmed;
  if (u.protocol === 'http:') u.protocol = 'https:';
  if (JXL_PATH_RE.test(u.pathname) || JXL_EXT_RE.test(u.pathname)) {
    u.pathname = u.pathname.replace(/\/jxl\//gi, '/jpg/').replace(/\.jxl$/i, '.jpg');
  }
  return u.href;
}

/** Nhận diện loại ảnh thật từ magic bytes. Trả undefined nếu là trang lỗi HTML/JSON hoặc không nhận ra. */
export function sniffImageType(bytes: Uint8Array): ImageMimeType | undefined {
  if (bytes.length < 2) return undefined;
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (
    bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) return 'image/png';
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif';
  if (
    bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) return 'image/webp';
  if (bytes[0] === 0xff && bytes[1] === 0x0a) return 'image/jxl';
  if (
    bytes.length >= 12
    && bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x00 && bytes[3] === 0x0c
    && bytes[4] === 0x4a && bytes[5] === 0x58 && bytes[6] === 0x4c && bytes[7] === 0x20
  ) return 'image/jxl';
  return undefined;
}

function isErrorPayload(bytes: Uint8Array): boolean {
  for (let i = 0; i < Math.min(bytes.length, 32); i++) {
    const b = bytes[i];
    if (b === undefined) break;
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) continue;
    return b === 0x3c || b === 0x7b; // '<' (HTML/XML) hoặc '{' (JSON)
  }
  return false;
}

export interface DownloadMediaOptions {
  /** Giới hạn kích thước tải xuống (byte). Mặc định: 12 MiB. */
  maxBytes?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Tự động ưu tiên bản `/jpg/` thay vì `/jxl/` cho ảnh đồng bộ từ Zalo Mobile. Mặc định: true. */
  preferJpeg?: boolean;
  /** Cho phép tải các tệp không phải ảnh (tài liệu, âm thanh, video). Mặc định: false (chỉ chấp nhận bytes ảnh hợp lệ). */
  acceptNonImage?: boolean;
}

export interface DownloadedMedia {
  bytes: Buffer;
  /** URL thực tế đã tải thành công. */
  url: string;
  contentType: string;
  /** True nếu URL gốc là `/jxl/` và đã tải thành công bản `/jpg/` chuẩn. */
  rewrittenFromJxl: boolean;
}

function fallbackContentType(url: string, acceptNonImage: boolean): string {
  const low = url.toLowerCase();
  if (low.includes('.png')) return 'image/png';
  if (low.includes('.webp')) return 'image/webp';
  if (low.includes('.gif')) return 'image/gif';
  if (low.includes('.mp4')) return 'video/mp4';
  if (low.includes('.aac') || low.includes('.m4a')) return 'audio/aac';
  if (low.includes('.pdf')) return 'application/pdf';
  return acceptNonImage ? 'application/octet-stream' : 'image/jpeg';
}

/**
 * Tải ảnh hoặc media từ CDN Zalo bằng đúng hồ sơ trình duyệt, proxy và header `Referer: https://chat.zalo.me/` của phiên.
 * Nếu `preferJpeg` bật (mặc định), tự thử đường dẫn `/jpg/` cho ảnh `/jxl/` trước rồi mới quay lại URL gốc nếu cần.
 */
export async function downloadMedia(
  source: ZaloHttp | { readonly http: ZaloHttp },
  rawUrl: string,
  opts: DownloadMediaOptions = {},
): Promise<DownloadedMedia> {
  const http = 'http' in source ? source.http : source;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_MEDIA_BYTES;
  const preferJpeg = opts.preferJpeg !== false;
  const acceptNonImage = opts.acceptNonImage === true;

  let parsed: URL;
  try { parsed = new URL(rawUrl.trim()); } catch { throw new ZaloWebError('bad_input'); }
  if (parsed.protocol === 'http:' && isZaloHost(parsed.hostname)) parsed.protocol = 'https:';
  const httpsUrl = parsed.href;

  const isJxl = isZaloJxlUrl(httpsUrl);
  const preferredUrl = preferJpeg && isJxl ? normalizeMediaUrl(httpsUrl) : httpsUrl;
  const callOpts = {
    kind: 'asset' as const,
    headers: { accept: acceptNonImage ? '*/*' : IMAGE_ACCEPT },
    ...(opts.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs }),
    ...(opts.signal === undefined ? {} : { signal: opts.signal }),
  };

  const tryFetch = async (targetUrl: string): Promise<{ bytes: Buffer; detected: ImageMimeType | undefined }> => {
    const bytes = await http.bytes(targetUrl, maxBytes, callOpts);
    if (bytes.length === 0) throw new ZaloWebError('bad_response');
    return { bytes, detected: sniffImageType(bytes) };
  };

  if (preferredUrl !== httpsUrl) {
    try {
      const primary = await tryFetch(preferredUrl);
      if (primary.detected !== undefined && primary.detected !== 'image/jxl') {
        return { bytes: primary.bytes, url: preferredUrl, contentType: primary.detected, rewrittenFromJxl: true };
      }
      if (acceptNonImage && !isErrorPayload(primary.bytes)) {
        return { bytes: primary.bytes, url: preferredUrl, contentType: primary.detected ?? fallbackContentType(preferredUrl, true), rewrittenFromJxl: true };
      }
    } catch (e) {
      if (e instanceof ZaloWebError && (e.code === 'aborted' || e.code === 'blocked_host' || e.code === 'response_too_large')) throw e;
      // Đường dẫn /jpg/ không có thì thử lại URL gốc bên dưới.
    }
  }

  const res = await tryFetch(httpsUrl);
  if (!acceptNonImage) {
    if (res.detected === undefined || isErrorPayload(res.bytes)) throw new ZaloWebError('bad_response');
    return { bytes: res.bytes, url: httpsUrl, contentType: res.detected, rewrittenFromJxl: false };
  }
  return {
    bytes: res.bytes,
    url: httpsUrl,
    contentType: res.detected ?? fallbackContentType(httpsUrl, true),
    rewrittenFromJxl: false,
  };
}
