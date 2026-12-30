import { describe, expect, it } from 'vitest';
import { formatZaloEmoticons, parseMessage, parseMessageContent, reactionEmoji, stickerImageUrl } from '../../src/content.ts';

describe('content parser & emoticons', () => {
  it('bóc tách chuẩn các loại tin nhắn thật từ Zalo (text, photo JXL, video, sticker, file, link, voice, location, contact, system)', () => {
    expect(parseMessageContent('webchat', 'Chào bạn /-heart')).toEqual({ kind: 'text', text: 'Chào bạn /-heart' });

    expect(parseMessageContent('chat.photo', {
      href: 'https://photo-stal-26.zdn.vn/no/jxl/hash/a.jxl',
      thumb: 'https://photo-stal-26.zdn.vn/no/jxl/hash/a.jxl',
      title: 'Ảnh đơn hàng',
      params: '{"width":1080,"height":1440}',
    })).toEqual({
      kind: 'photo',
      url: 'https://photo-stal-26.zdn.vn/no/jpg/hash/a.jpg',
      thumbUrl: 'https://photo-stal-26.zdn.vn/no/jpg/hash/a.jpg',
      caption: 'Ảnh đơn hàng',
      width: 1080,
      height: 1440,
    });

    expect(parseMessageContent('chat.photo', { href: 'https://photo-stal-26.zdn.vn/no/jxl/hash/a.jxl' }, { preferJpeg: false })).toEqual({
      kind: 'photo',
      url: 'https://photo-stal-26.zdn.vn/no/jxl/hash/a.jxl',
      thumbUrl: 'https://photo-stal-26.zdn.vn/no/jxl/hash/a.jxl',
    });

    expect(parseMessageContent('chat.sticker', { catId: 10425, id: 47950 })).toEqual({
      kind: 'sticker',
      stickerId: 47950,
      categoryId: 10425,
      url: stickerImageUrl(47950),
    });

    expect(parseMessageContent('share.file', {
      title: 'bao-gia.pdf',
      href: 'https://file-stal-1.dlfl.vn/f/bao-gia.pdf',
      params: '{"fileSize":204800,"checksum":"deadbeef"}',
    })).toEqual({
      kind: 'file',
      name: 'bao-gia.pdf',
      url: 'https://file-stal-1.dlfl.vn/f/bao-gia.pdf',
      sizeBytes: 204800,
      checksum: 'deadbeef',
    });

    expect(parseMessageContent('chat.video.msg', {
      href: 'https://v1.dlmd.me/clip.mp4',
      thumb: 'https://photo-stal-12.zdn.vn/gr/jxl/x/t.jxl',
      params: '{"duration":15400}',
    })).toEqual({
      kind: 'video',
      url: 'https://v1.dlmd.me/clip.mp4',
      thumbUrl: 'https://photo-stal-12.zdn.vn/gr/jpg/x/t.jpg',
      durationMs: 15400,
    });

    expect(parseMessageContent('chat.recommended', {
      title: 'GitHub Repo',
      description: 'TypeScript SDK',
      href: 'https://github.com/cattfan/zalo-personal',
      thumb: 'https://photo-link-talk.zadn.vn/t.jpg',
    })).toEqual({
      kind: 'link',
      url: 'https://github.com/cattfan/zalo-personal',
      title: 'GitHub Repo',
      description: 'TypeScript SDK',
      thumbUrl: 'https://photo-link-talk.zadn.vn/t.jpg',
    });

    expect(parseMessageContent('chat.voice', { href: 'https://f1-voice-aac-dl.zdn.vn/v.m4a', params: '{"duration":4200}' })).toEqual({
      kind: 'voice',
      url: 'https://f1-voice-aac-dl.zdn.vn/v.m4a',
      durationMs: 4200,
    });

    expect(parseMessageContent('chat.location.new', { title: 'Đà Lạt', params: '{"lat":11.94,"lon":108.44}' })).toEqual({
      kind: 'location',
      lat: 11.94,
      lon: 108.44,
      label: 'Đà Lạt',
    });

    expect(parseMessageContent('chat.ecard', { params: '{"userId":"123","name":"An","phone":"0901234567"}' })).toEqual({
      kind: 'contact',
      userId: '123',
      name: 'An',
      phone: '0901234567',
    });

    expect(parseMessageContent('chat.info', { action: 'join', title: 'An đã tham gia nhóm' })).toEqual({
      kind: 'system',
      action: 'join',
      text: 'An đã tham gia nhóm',
    });
  });

  it('chat.undo không bao giờ văng lỗi khi params.customMsg là object thay vì chuỗi (lỗi thực tế từ phone-sync)', () => {
    expect(parseMessageContent('chat.undo', { params: '{"customMsg":{"nested":1}}' })).toEqual({
      kind: 'recalled',
      text: 'Tin nhắn đã được thu hồi',
    });
    expect(parseMessage({ type: 'chat.undo', content: { params: { customMsg: 'Đã gỡ' } } })).toEqual({
      kind: 'recalled',
      text: 'Đã gỡ',
    });
  });

  it('formatZaloEmoticons và reactionEmoji chuyển đổi đúng biểu cảm mà không phá URL hay giờ giấc', () => {
    expect(formatZaloEmoticons('Cảm ơn /-thanks /-li /-flag /-HEART')).toBe('Cảm ơn 🙏 ⚡ 🚩 ❤️');
    expect(formatZaloEmoticons('Gửi lúc 08:30 tại https://example.com/a:) :) <3', { includeAscii: true }))
      .toBe('Gửi lúc 08:30 tại https://example.com/a:) 🙂 ❤️');
    expect(reactionEmoji('/-heart')).toBe('❤️');
    expect(reactionEmoji('/-strong')).toBe('👍');
    expect(reactionEmoji(':>')).toBe('😆');
    expect(reactionEmoji(':o')).toBe('😮');
    expect(reactionEmoji(':-((')).toBe('😢');
    expect(reactionEmoji(':-h')).toBe('😠');
  });
});
