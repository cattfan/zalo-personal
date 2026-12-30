import { describe, expect, it, vi } from 'vitest';
import { CookieJar } from '../../src/cookies.ts';
import { ZaloHttp } from '../../src/http.ts';
import { downloadMedia, isZaloJxlUrl, normalizeMediaUrl, sniffImageType, ZALO_MEDIA_HOSTS } from '../../src/media.ts';

const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
const GIF_BYTES = Buffer.from('GIF89a\x01\x00', 'latin1');
const WEBP_BYTES = Buffer.from('RIFF\x10\x00\x00\x00WEBP', 'latin1');
const JXL_CODESTREAM = Buffer.from([0xff, 0x0a, 0x48, 0x8b]);
const JXL_CONTAINER = Buffer.from([0x00, 0x00, 0x00, 0x0c, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a]);

describe('media helpers', () => {
  it('nhận diện đúng các URL ảnh JXL của Zalo và đổi sang bản JPEG chuẩn', () => {
    const jxl = 'https://photo-stal-23.zdn.vn/gr/jxl/abc123/img.jxl?v=1';
    expect(isZaloJxlUrl(jxl)).toBe(true);
    expect(normalizeMediaUrl(jxl)).toBe('https://photo-stal-23.zdn.vn/gr/jpg/abc123/img.jpg?v=1');

    // Tự nâng cấp http:// sang https:// cho tên miền Zalo
    expect(normalizeMediaUrl('http://photo-stal-9.zdn.vn/no/jxl/x/y.jxl')).toBe('https://photo-stal-9.zdn.vn/no/jpg/x/y.jpg');
    // Không sửa URL ngoài Zalo hoặc ảnh không phải JXL
    expect(isZaloJxlUrl('https://evil.example/gr/jxl/a.jxl')).toBe(false);
    expect(normalizeMediaUrl('https://evil.example/gr/jxl/a.jxl')).toBe('https://evil.example/gr/jxl/a.jxl');
    expect(normalizeMediaUrl('https://s120-ava-talk.zadn.vn/avatar.jpg')).toBe('https://s120-ava-talk.zadn.vn/avatar.jpg');
    expect(ZALO_MEDIA_HOSTS).toContain('dlfl.me');
    expect(ZALO_MEDIA_HOSTS).toContain('dlmd.me');
    expect(ZALO_MEDIA_HOSTS).toContain('z-cdn.me');
  });

  it('sniffImageType nhận đúng JPEG, PNG, GIF, WebP, JXL và bỏ qua HTML/JSON lỗi', () => {
    expect(sniffImageType(JPEG_BYTES)).toBe('image/jpeg');
    expect(sniffImageType(PNG_BYTES)).toBe('image/png');
    expect(sniffImageType(GIF_BYTES)).toBe('image/gif');
    expect(sniffImageType(WEBP_BYTES)).toBe('image/webp');
    expect(sniffImageType(JXL_CODESTREAM)).toBe('image/jxl');
    expect(sniffImageType(JXL_CONTAINER)).toBe('image/jxl');
    expect(sniffImageType(Buffer.from('<html>404</html>'))).toBeUndefined();
    expect(sniffImageType(Buffer.from('{"error":1}'))).toBeUndefined();
    expect(sniffImageType(Buffer.alloc(0))).toBeUndefined();
  });

  it('downloadMedia tự thử /jpg/ trước cho URL /jxl/ và kèm Referer chat.zalo.me', async () => {
    const seen: { url: string; referer: string | null }[] = [];
    const http = new ZaloHttp(new CookieJar(), 'UA', {
      fetch: (url, init) => {
        seen.push({ url, referer: new Headers(init.headers).get('referer') });
        return Promise.resolve(new Response(JPEG_BYTES, { status: 200 }));
      },
      openSocket: () => { throw new Error('không dùng'); },
    });

    const res = await downloadMedia({ http }, 'https://photo-stal-23.zdn.vn/gr/jxl/hash/pic.jxl');
    expect(res.rewrittenFromJxl).toBe(true);
    expect(res.contentType).toBe('image/jpeg');
    expect(res.url).toBe('https://photo-stal-23.zdn.vn/gr/jpg/hash/pic.jpg');
    expect(res.bytes.equals(JPEG_BYTES)).toBe(true);
    expect(seen).toEqual([{ url: 'https://photo-stal-23.zdn.vn/gr/jpg/hash/pic.jpg', referer: 'https://chat.zalo.me/' }]);
  });

  it('downloadMedia tự quay lại URL gốc nếu đường dẫn /jpg/ trả 404', async () => {
    const seen: string[] = [];
    const http = new ZaloHttp(new CookieJar(), 'UA', {
      fetch: (url) => {
        seen.push(url);
        if (url.includes('/jpg/')) return Promise.resolve(new Response('not found', { status: 404 }));
        return Promise.resolve(new Response(JXL_CODESTREAM, { status: 200 }));
      },
      openSocket: () => { throw new Error('không dùng'); },
    });

    const res = await downloadMedia(http, 'https://photo-stal-7.zdn.vn/no/jxl/hash/pic.jxl');
    expect(seen).toEqual([
      'https://photo-stal-7.zdn.vn/no/jpg/hash/pic.jpg',
      'https://photo-stal-7.zdn.vn/no/jxl/hash/pic.jxl',
    ]);
    expect(res.rewrittenFromJxl).toBe(false);
    expect(res.contentType).toBe('image/jxl');
  });

  it('downloadMedia từ chối phản hồi HTML lỗi ở chế độ ảnh nhưng chấp nhận tệp nhị phân khi acceptNonImage=true', async () => {
    const httpHtml = new ZaloHttp(new CookieJar(), 'UA', {
      fetch: () => Promise.resolve(new Response('<html>denied</html>', { status: 200 })),
      openSocket: () => { throw new Error('không dùng'); },
    });
    await expect(downloadMedia(httpHtml, 'https://photo-stal-1.zdn.vn/pic.jpg')).rejects.toMatchObject({ code: 'bad_response' });

    const pdfBytes = Buffer.from('%PDF-1.7\n');
    const httpFile = new ZaloHttp(new CookieJar(), 'UA', {
      fetch: () => Promise.resolve(new Response(pdfBytes, { status: 200 })),
      openSocket: () => { throw new Error('không dùng'); },
    });
    const file = await downloadMedia(httpFile, 'https://do1.dlfl.me/doc.pdf', { acceptNonImage: true });
    expect(file.contentType).toBe('application/pdf');
    expect(file.bytes.equals(pdfBytes)).toBe(true);
  });

  it('downloadMedia chặn tên miền ngoài Zalo trước khi chạm transport', async () => {
    const fetch = vi.fn();
    const http = new ZaloHttp(new CookieJar(), 'UA', { fetch, openSocket: () => { throw new Error('không dùng'); } });
    await expect(downloadMedia(http, 'https://evil.example/a.jpg')).rejects.toMatchObject({ code: 'blocked_host' });
    expect(fetch).not.toHaveBeenCalled();
  });
});
