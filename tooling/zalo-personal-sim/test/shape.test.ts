import { expect, it } from 'vitest';
import { shapeOf } from '../src/shape.ts';

it('hình dạng không giữ chữ, số điện thoại, mã người, đường dẫn của ai', () => {
  const s = shapeOf({
    msgId: '7000000000001', uidFrom: '800000000000000009', dName: 'Nguyễn Văn A', msgType: 'chat.photo', ttl: 0, status: 'Số tôi 0901234567', ts: 1766800000123,
    content: { href: 'https://photo.zdn.vn/bi-mat/x.jpg?k=1', params: '{"width":10,"phone":"0901234567"}', type: 'x'.repeat(60) }, map: { '800000000000000009': 'x' }, list: ['a', 'b'],
  });
  expect(s).toEqual({
    msgId: 'chuỗi 13 chữ số', uidFrom: 'chuỗi 18 chữ số', dName: 'chuỗi 12 ký tự', msgType: 'chat.photo', ttl: 0, status: 'chuỗi 17 ký tự', ts: 'số 13 chữ số',
    content: { href: 'địa chỉ ở photo.zdn.vn', params: { 'JSON trong chuỗi': { width: 'số 2 chữ số', phone: 'chuỗi 10 chữ số' } }, type: 'chuỗi 60 ký tự' }, map: { '<mã>': 'chuỗi 1 ký tự' }, list: ['chuỗi 1 ký tự', '× 2'],
  });
});

it('mã người làm tên trường, dòng giới thiệu một chữ, số nằm trong trường loại: đều bị che', () => {
  expect(shapeOf({
    gridInfoMap: { '700000000000000005': { status: 'Alo', avatar_25: '' } }, versions: { '800000000000000009_0': 1 }, phones: { '84901234567': 'x', 'g700000000000000005': 'y' }, names: { 'Cô Ba': 1 },
    type: 'u0901234567', act_type: 'group', act: 'join', status: 3, setting_2FA_status: 1,
  })).toEqual({
    gridInfoMap: { '<mã>': { status: 'chuỗi 3 ký tự', avatar_25: 'chuỗi rỗng' } }, versions: { '<mã>': 'số 1 chữ số' }, phones: { '<mã>': 'chuỗi 1 ký tự' }, names: { '<mã>': 'số 1 chữ số' },
    type: 'chuỗi 11 ký tự', act_type: 'group', act: 'join', status: 3, setting_2FA_status: 'số 1 chữ số',
  });
});
