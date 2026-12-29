// Đồ nghề bán hàng có sẵn trong Zalo: nhãn, tin nhanh, trả lời tự động, danh mục, ngân hàng; cách xếp hội thoại; sticker và GIF.
import {
  addQuickMessage, addUnreadMark, createAutoReply, createBankAccount, createCatalog, createProduct, deleteAutoReply, deleteBankAccount, deleteCatalog, deleteConversation, deleteProducts, holderName, listArchived, listAutoDelete, listAutoReplies,
  listBankAccounts, listBanks, listCatalogs, listCategoryStickers, listGifCategories, listGifDictionary, listHidden, listMuted, listPinned, listProducts, listQuickMessages, listStickerKeywords, listTrendingGifs, listUnreadMarks, readDirectMessage,
  readLabels, readSticker, readStickerCategory, readStickerIndex, readTenorStickers, removeQuickMessages, removeUnreadMark, renameCatalog, reportAbuse, resetHiddenPin, searchGifs, searchStickers, sendBankCard, setArchived, setAutoDelete,
  setCatalogEnabled, setHidden, setHiddenPin, setMuted, setPinned, suggestStickers, updateAutoReply, updateBankAccount, updateProduct, updateQuickMessage, uploadProductPhoto, writeLabels,
  type AutoReplyInput,
} from '@nextstudio/zalo-personal';
import { describe, expect, it, vi } from 'vitest';
import { BIG } from '../src/index.ts';
import { checkCalls, direct, group, KHACH, listening, NHOM, signedIn } from './support.ts';

const photo = { photoId: BIG, url: 'https://photo.zdn.vn/sp.jpg', hdUrl: 'https://photo.zdn.vn/sph.jpg', thumbUrl: 'https://photo.zdn.vn/spt.jpg' };

describe('nhãn, tin nhanh, trả lời tự động', () => {
  const label = { id: 1, text: 'Khách quen', textKey: 'LABEL_1', conversations: [KHACH, `g${NHOM}`], color: '#ff0000', offset: 2, emoji: '', createTime: 5 };
  const away: AutoReplyInput = { content: 'Shop nghỉ', enabled: true, startTime: 1, endTime: 2, scope: 'only', userIds: [KHACH] };
  checkCalls([
    ['đọc nhãn', (s) => readLabels(s), 'label', '/api/convlabel/get', {}, { labels: [label], version: 8 }],
    ['ghi nhãn: đủ mọi trường, kèm version', (s) => writeLabels(s, { labels: [label], version: 8 }), 'label', '/api/convlabel/update', { labelData: JSON.stringify([label]), version: 8 }, { labels: [label], version: 9 }],
    ['tin nhanh', (s) => listQuickMessages(s), 'quick_message', '/api/quickmessage/list', { version: 0 }, [{ id: 51, keyword: 'gia', text: 'Bảng giá ạ' }]],
    ['thêm tin nhanh có ảnh', (s) => addQuickMessage(s, { keyword: 'menu', text: 'Menu ạ', photo }), 'quick_message', '/api/quickmessage/create',
      { keyword: 'menu', type: 1, message: { title: 'Menu ạ', params: '' }, media: { items: [{ type: 0, photoId: BIG, normalUrl: photo.url, hdUrl: photo.hdUrl, previewThumb: photo.thumbUrl }] } }, { id: 52, keyword: 'menu', text: 'Menu ạ', photoUrl: photo.url }],
    ['sửa tin nhanh', (s) => updateQuickMessage(s, 51, { keyword: 'gia', text: 'Giá mới' }), 'quick_message', '/api/quickmessage/update', { itemId: 51, type: 0 }, { id: 51, keyword: 'gia', text: 'Giá mới' }],
    ['xoá tin nhanh', (s) => removeQuickMessages(s, [51]), 'quick_message', '/api/quickmessage/delete', { itemIds: [51] }],
    ['trả lời tự động', (s) => listAutoReplies(s), 'auto_reply', '/api/autoreply/list', { version: 0 }, [{ id: 61, content: 'Shop nghỉ', enabled: true, startTime: 1, endTime: 2, scope: 'strangers', userIds: [] }]],
    ['thêm trả lời tự động', (s) => createAutoReply(s, away), 'auto_reply', '/api/autoreply/create', { enable: true, scope: 2, uids: [KHACH], recurrence: ['RRULE:FREQ=DAILY;'] }, { id: 62, ...away }],
    ['sửa trả lời tự động: phạm vi chung thì không gửi danh sách người', (s) => updateAutoReply(s, 61, { ...away, scope: 'everyone' }), 'auto_reply', '/api/autoreply/update', { id: 61, scope: 0, uids: [] }, { id: 61, ...away, scope: 'everyone', userIds: [] }],
    ['xoá trả lời tự động', (s) => deleteAutoReply(s, 61), 'auto_reply', '/api/autoreply/delete', { id: 61 }],
  ]);
});

describe('danh mục', () => {
  const input = { catalogId: '71', name: 'Cà phê', price: '25000', description: 'Đá xay', photoUrls: [photo.url] };
  const params = { product_name: 'Cà phê', price: '25000', product_photos: [photo.url], catalog_id: '71', currency_unit: '₫' };
  checkCalls([
    ['tải ảnh: cất ở Cloud của tôi', (s) => uploadProductPhoto(s, Buffer.from('anh')), 'file', '/api/product/upload/photo', { toid: '900000000000000002', totalSize: 3, featureId: 1 }, photo],
    ['bật danh mục', (s) => setCatalogEnabled(s, true), 'catalog', '/api/prodcatalog/catalog/register', { enable: 1 }],
    ['các danh mục', (s) => listCatalogs(s), 'catalog', '/api/prodcatalog/catalog/list', { limit: 20, page: 0 }, { catalogs: [{ id: '71', name: 'Mặc định', isDefault: false, totalProducts: 4 }], more: false }],
    ['thêm danh mục', (s) => createCatalog(s, 'Đồ uống'), 'catalog', '/api/prodcatalog/catalog/create', { catalog_name: 'Đồ uống' }, { id: '72', name: 'Đồ uống', isDefault: false, totalProducts: 4 }],
    ['đổi tên danh mục', (s) => renameCatalog(s, '71', 'Món mới'), 'catalog', '/api/prodcatalog/catalog/update', { catalog_id: '71', catalog_name: 'Món mới' }, { id: '71', name: 'Món mới', isDefault: false, totalProducts: 4 }],
    ['xoá danh mục', (s) => deleteCatalog(s, '71'), 'catalog', '/api/prodcatalog/catalog/delete', { catalog_id: '71' }],
    ['sản phẩm: giá dạng số vẫn thành chữ', (s) => listProducts(s, '71'), 'catalog', '/api/prodcatalog/product/list', { catalog_id: '71', limit: 100 }, { products: [{ id: BIG, catalogId: '71', name: 'Cà phê', price: '25000', description: '', photoUrls: ['https://photo.zdn.vn/1.jpg'], createdAt: 3 }], more: true }],
    ['sửa sản phẩm', (s) => updateProduct(s, '81', { ...input, createdAt: 9 }), 'catalog', '/api/prodcatalog/product/update', { product_id: '81', create_time: 9, ...params }, { id: '81', ...input, createdAt: 9 }],
    ['xoá sản phẩm', (s) => deleteProducts(s, '71', ['81']), 'catalog', '/api/prodcatalog/product/mdelete', { catalog_id: '71', product_ids: ['81'] }],
  ]);
  it('thêm sản phẩm; quá 5 ảnh thì dừng trước khi gọi Zalo', async () => {
    const { sim, session } = await signedIn();
    await expect(createProduct(session, input)).resolves.toMatchObject({ id: '81', ...input });
    expect(sim.calls.at(-1)).toMatchObject({ service: 'catalog', path: '/api/prodcatalog/product/create', params });
    const before = sim.calls.length;
    await expect(createProduct(session, { ...input, photoUrls: Array.from({ length: 6 }, () => photo.url) })).rejects.toMatchObject({ code: 'bad_input' });
    expect(sim.calls).toHaveLength(before);
  });
});

describe('ngân hàng', () => {
  const saved = { bin: 970436, number: '0011', holder: 'TIEM THU', isDefault: true };
  checkCalls([
    ['các ngân hàng', (s) => listBanks(s), 'zimsg', '/api/transfer/conf', {}, [{ bin: 970436, name: 'Ngân hàng Ngoại thương', shortName: 'Vietcombank', logoUrl: 'https://res-zalo.zadn.vn/vcb.png' }]],
    ['tài khoản đã lưu', (s) => listBankAccounts(s), 'zimsg', '/api/transfer/list', { page: 0, limit: 20 }, { accounts: [{ id: 91, ...saved }], more: false }],
    ['thêm tài khoản: tên thành chữ hoa không dấu', (s) => createBankAccount(s, { bin: 970436, number: '0011', holder: 'Tiệm Thử' }), 'zimsg', '/api/transfer/create', { bin: 970436, bank_number: '0011', holder_name: 'TIEM THU' }, { id: 92, ...saved }],
    ['sửa tài khoản', (s) => updateBankAccount(s, 91, { bin: 970436, number: '0011', holder: 'Tiệm Thử' }), 'zimsg', '/api/transfer/update', { account_id: 91 }, { id: 91, ...saved }],
    ['xoá tài khoản', (s) => deleteBankAccount(s, { id: 91, isDefault: true }), 'zimsg', '/api/transfer/delete', { account_id: 91, is_default: true }],
    ['gửi thẻ vào nhóm', (s) => sendBankCard(s, { ...group, clientId: 7 }, { bin: 970436, number: '0011' }), 'zimsg', '/api/transfer/card', { destUid: NHOM, destType: 1, nameAccBank: '---' }],
  ]);
  it('gửi thẻ ở 1-1: Zalo không trả mã tin, tin vọng mang clientId', async () => {
    const { sim, session } = await signedIn();
    const { got } = await listening(session);
    await sendBankCard(session, { ...direct, clientId: 77 }, { bin: 970436, number: '0011', holder: 'Tiem Thu' });
    expect(sim.calls.at(-1)?.params).toMatchObject({ binBank: 970436, numAccBank: '0011', nameAccBank: 'TIEM THU', destUid: KHACH, destType: 0, cliMsgId: '77' });
    await vi.waitFor(() => expect(readDirectMessage(got[0] ?? {})).toMatchObject({ fromMe: true, cliMsgId: '77', peerId: KHACH }));
  });
  it.each([['Đặng Thị Ánh', 'DANG THI ANH'], ['A.B', undefined], ['', undefined]])('tên chủ thẻ %s', (name, want) => { expect(holderName(name)).toBe(want); });
});

describe('xếp hội thoại', () => {
  const threads = [{ toId: KHACH }, { toId: NHOM, group: true }];
  const last = { msgId: BIG, cliMsgId: '4', senderId: KHACH };
  checkCalls([
    ['đã ghim', (s) => listPinned(s), 'conversation', '/api/pinconvers/list', {}, threads],
    ['ghim', (s) => setPinned(s, threads, true), 'conversation', '/api/pinconvers/updatev2', { actionType: 1, conversations: [`u${KHACH}`, `g${NHOM}`] }],
    ['đã ẩn: không trả mã PIN', (s) => listHidden(s), 'conversation', '/api/hiddenconvers/get-all', {}, [threads[1]]],
    ['ẩn', (s) => setHidden(s, [direct], true), 'conversation', '/api/hiddenconvers/add-remove', { add_threads: `[{"thread_id":"${KHACH}","is_group":0}]`, del_threads: '[]' }],
    ['bỏ ẩn', (s) => setHidden(s, [group], false), 'conversation', '/api/hiddenconvers/add-remove', { add_threads: '[]', del_threads: `[{"thread_id":"${NHOM}","is_group":1}]` }],
    ['đặt mã PIN', (s) => setHiddenPin(s, '1234'), 'conversation', '/api/hiddenconvers/update-pin', { new_pin: '81dc9bdb52d04dc20036dbd8313ed055' }],
    ['bỏ mã PIN', (s) => resetHiddenPin(s), 'conversation', '/api/hiddenconvers/reset', {}],
    ['đang tắt báo', (s) => listMuted(s), 'profile', '/api/social/profile/getmute', {}, [{ toId: KHACH, seconds: 3600, startedAt: 50 }, { toId: NHOM, group: true, seconds: -1, startedAt: 51 }]],
    ['tắt báo một giờ', (s) => setMuted(s, direct, 3600), 'profile', '/api/social/profile/setmute', { toid: KHACH, duration: 3600, action: 1, muteType: 1 }],
    ['bật báo lại cho nhóm', (s) => setMuted(s, group, null), 'profile', '/api/social/profile/setmute', { toid: NHOM, duration: -1, action: 3, muteType: 2 }],
    ['đã lưu trữ', (s) => listArchived(s), 'label', '/api/archivedchat/list', {}, [threads[1]]],
    ['lưu trữ', (s) => setArchived(s, threads, true), 'label', '/api/archivedchat/update', { actionType: 0, ids: [{ id: KHACH, type: 0 }, { id: NHOM, type: 1 }] }],
    ['đánh dấu chưa đọc', (s) => listUnreadMarks(s), 'conversation', '/api/conv/getUnreadMark', {}, [{ toId: BIG, group: true, at: 70 }]],
    ['tin tự xoá', (s) => listAutoDelete(s), 'conversation', '/api/conv/autodelete/getConvers', {}, [{ toId: KHACH, ttlMs: 86_400_000 }]],
    ['bật tin tự xoá 7 ngày', (s) => setAutoDelete(s, group, 7), 'conversation', '/api/conv/autodelete/updateConvers', { threadId: NHOM, isGroup: 1, ttl: 604_800_000 }],
    ['xoá hội thoại 1-1', (s) => deleteConversation(s, direct, last), 'chat', '/api/message/deleteconver', { toid: KHACH, onlyMe: 1, conver: { ownerId: KHACH, cliMsgId: '4', globalMsgId: BIG } }],
    ['xoá hội thoại nhóm', (s) => deleteConversation(s, group, last), 'group', '/api/group/deleteconver', { grid: NHOM, onlyMe: 1 }],
    ['báo xấu người', (s) => reportAbuse(s, direct, 'fraud'), 'profile', '/api/report/abuse-v2', { idTo: KHACH, objId: 'person.profile', reason: '3' }],
    ['báo xấu nhóm', (s) => reportAbuse(s, group, 'other', 'Lừa đảo'), 'profile', '/api/social/profile/reportabuse', { uidTo: NHOM, type: 14, reason: 0, content: 'Lừa đảo' }],
  ]);
  it('thêm, bỏ dấu chưa đọc: đúng danh sách của người và của nhóm', async () => {
    const { sim, session } = await signedIn();
    const param = (): unknown => JSON.parse(sim.calls.at(-1)?.params.param as string);
    await addUnreadMark(session, group);
    expect(sim.calls.at(-1)).toMatchObject({ service: 'conversation', path: '/api/conv/addUnreadMark' });
    expect(param()).toMatchObject({ convsUser: [], convsGroup: [{ id: NHOM, fromUid: '0' }] });
    await removeUnreadMark(session, direct);
    expect(sim.calls.at(-1)).toMatchObject({ service: 'conversation', path: '/api/conv/removeUnreadMark' });
    expect(param()).toMatchObject({ convsUser: [KHACH], convsUserData: [{ id: KHACH }], convsGroup: [], convsGroupData: [] });
  });
  it('mã PIN sai dạng, ẩn danh sách rỗng, báo xấu không lý do: dừng trước khi gọi Zalo', async () => {
    const { sim, session } = await signedIn();
    const before = sim.calls.length;
    for (const run of [() => setHiddenPin(session, '12a4'), () => setHidden(session, [], true), () => reportAbuse(session, direct, 'other')]) await expect(run()).rejects.toMatchObject({ code: 'bad_input' });
    expect(sim.calls).toHaveLength(before);
  });
});

describe('sticker và GIF', () => {
  const ref = { id: 21, categoryId: 10, type: 7 };
  const sticker = (id: number) => ({ id, categoryId: 10, type: 7, url: 'https://zalo-api.zadn.vn/s.png', text: 'chào' });
  const gif = { gifs: [{ id: 'gif1', url: 'https://media.giphy.com/o.gif', previewUrl: 'https://media.giphy.com/p.gif', width: 200, height: 100 }], more: true };
  checkCalls([
    ['tìm sticker', (s) => searchStickers(s, 'chào'), 'sticker', '/api/message/sticker/search', { keyword: 'chào', limit: 50 }, [ref]],
    ['gợi ý sticker', (s) => suggestStickers(s, 'chào'), 'sticker', '/api/message/sticker/suggest/stickers', { keyword: 'chào' }, [ref]],
    ['từ gợi ý', (s) => listStickerKeywords(s), 'sticker', '/api/message/sticker/suggest/keywords', {}, ['chào', 'cảm ơn']],
    ['một sticker', (s) => readSticker(s, 21), 'sticker', '/api/message/sticker/sticker_detail', { sid: 21 }, sticker(21)],
    ['mục lục bộ sticker', (s) => readStickerIndex(s), 'sticker', '/api/message/sticker/category/list/v2', {}, { url: 'https://res-zalo.zadn.vn/list.json', checksum: 'abc', excludedIds: [9] }],
    ['một bộ', (s) => readStickerCategory(s, 10), 'sticker', '/api/message/sticker/category/detail', { cid: 10 }, { id: 10, name: 'Mèo', total: 24, iconUrl: 'https://res-zalo.zadn.vn/t.png' }],
    ['sticker trong bộ', (s) => listCategoryStickers(s, 10), 'sticker', '/api/message/sticker/category/sticker_detail', { cid: 10 }, [sticker(21), sticker(22)]],
    ['sticker Tenor', (s) => readTenorStickers(s), 'sticker', '/api/message/sticker/tenor/mapping', {}, [{ tenorId: '555', id: 21, categoryId: 10 }]],
    ['tìm GIF', (s) => searchGifs(s, 'mèo', { offset: 10 }), 'sticker', '/api/message/giphy/search', { keyword: 'mèo', offset: 10, limit: 10 }, gif],
    ['GIF đang thịnh hành', (s) => listTrendingGifs(s), 'sticker', '/api/message/giphy/trending', { offset: 0, limit: 10 }, gif],
    ['nhóm GIF', (s) => listGifCategories(s), 'sticker', '/api/message/giphy/cates', { offset: 0 }, [{ name: 'Vui', keywords: ['cười'], iconUrl: 'https://res-zalo.zadn.vn/i.png' }]],
    ['từ điển GIF', (s) => listGifDictionary(s), 'sticker', '/api/message/giphy/dicts', { offset: 0 }, [{ vi: ['xin chào'], en: ['hello'] }]],
  ]);
});
