// Runtime không có zstd trong node:zlib (Node 20, Node 22 trước 22.15): lấy tin cũ từ điện thoại dừng ngay ở gói đầu tiên
// với lỗi unsupported_runtime rõ ràng, không giao nửa vời, không đếm thành phần hỏng, và vẫn trả lượt cho điện thoại.
import { vi, describe, expect, it } from 'vitest';

vi.mock('node:zlib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:zlib')>();
  return { ...actual, zstdDecompress: undefined, zstdDecompressSync: undefined, zstdCompress: undefined, zstdCompressSync: undefined };
});

const { loadSyncCrypto, syncFromPhone } = await import('@nextstudio/zalo-personal');
const { simHasZstd } = await import('../src/index.ts');
const { KHACH, listening, signedIn } = await import('./support.ts');

describe('lấy tin cũ từ điện thoại khi runtime không có zstd', () => {
  it('dừng ở gói đầu bằng unsupported_runtime và vẫn trả lượt cho điện thoại', async () => {
    expect(simHasZstd).toBe(false);
    const { sim, http, session } = await signedIn();
    sim.phone.threads = [{ id: KHACH, messages: [{ id: '31', cid: '11', from: KHACH, at: 1_760_000_000_000, text: 'chào shop' }] }];
    const { l } = await listening(session);
    const crypto = await loadSyncCrypto(http);
    const onMessages = vi.fn();
    await expect(syncFromPhone(session, l, crypto, { from: 0, deviceName: 'Riviu', onMessages })).rejects.toMatchObject({ code: 'unsupported_runtime' });
    expect(onMessages).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(sim.phone.disposed.length).toBeGreaterThan(0));
  });
});
