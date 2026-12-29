// Nhiều tài khoản Zalo cô lập hoàn toàn trên một máy: danh tính riêng, proxy ghim tất định (Rendezvous), hot-swap proxy, auto-save cookie, cache ApiVersion.
import {
  readDirectMessage,
  sendText,
  ZaloAccountClient,
  ZaloAccountPool,
  type AccountSnapshot,
  type Json,
} from '@nextstudio/zalo-personal';
import { describe, expect, it, vi } from 'vitest';
import { simHasZstd, ZaloWebSim } from '../src/index.ts';
import { KHACH } from './support.ts';

async function prepareSimAccount(id: string): Promise<{ sim: ZaloWebSim; snapshot: AccountSnapshot }> {
  const sim = new ZaloWebSim();
  const client = await ZaloAccountClient.create({
    id,
    proxy: `socks5://user:secretpass@10.0.0.1:108${id.slice(-1)}`,
    transportFactory: () => sim.transport,
  });
  await client.loginWithQr({ onQr: () => undefined });
  await client.openSession();
  const snapshot = client.exportSnapshot();
  await client.close();
  return { sim, snapshot };
}

describe('cô lập đa tài khoản (ZaloAccountClient & ZaloAccountPool)', () => {
  it('xuất/khôi phục snapshot, tự lưu qua onSnapshotChange khi xoay cookie, ẩn mật khẩu proxy, hot-swap proxy và xoá jar khi logout', async () => {
    const { sim, snapshot } = await prepareSimAccount('shop-1');
    const serialized = JSON.parse(JSON.stringify(snapshot)) as AccountSnapshot;
    const seenProxies: (string | undefined)[] = [];
    const savedSnapshots: AccountSnapshot[] = [];

    const restored = await ZaloAccountClient.fromSnapshot(serialized, {
      snapshotDebounceMs: 0,
      keepAliveIntervalMs: 0,
      onSnapshotChange: (snap) => { savedSnapshots.push(snap); },
      transportFactory: ({ proxy }) => {
        seenProxies.push(proxy);
        return sim.transport;
      },
    });
    expect(restored.profile).toEqual(snapshot.profile);
    expect(restored.deviceId).toBe(snapshot.deviceId);
    // Proxy public đã che mật khẩu; snapshot vẫn giữ proxy gốc để bên gọi tự mã hoá lưu
    expect(restored.proxyRedacted).toBe('socks5://***:***@10.0.0.1:1081');
    expect('proxy' in restored).toBe(false);
    expect(restored.exportSnapshot().proxy).toBe(snapshot.proxy);

    const got: Json[] = [];
    let ready = false;
    await restored.listen({
      onReady: () => { ready = true; },
      onMessages: (m) => { got.push(...m); },
      onClosed: () => undefined,
    }, { baseDelayMs: 20, jitter: 0 });
    await vi.waitFor(() => expect(ready).toBe(true));

    // Khi Zalo xoay cookie (Set-Cookie), onSnapshotChange tự bắn ngay để tránh mất phiên khi crash
    const beforeSaved = savedSnapshots.length;
    restored.jar.accept('zalo.me', 'zpsid=rotated_val; Domain=.zalo.me; Path=/; Secure');
    expect(savedSnapshots.length).toBeGreaterThan(beforeSaved);
    expect(savedSnapshots.at(-1)?.cookies.some((c) => c.value === 'rotated_val')).toBe(true);
    // Khôi phục lại zpsid thật của sim trước khi gửi tin
    restored.jar.accept('zalo.me', `zpsid=${snapshot.cookies.find((c) => c.name === 'zpsid')?.value ?? ''}; Domain=.zalo.me; Path=/; Secure`);

    // Hot-swap sang proxy mới giữ nguyên CookieJar & listener chạy tiếp
    ready = false;
    await restored.setProxy('socks5://u2:p2@10.0.0.9:1080');
    expect(restored.proxyRedacted).toBe('socks5://***:***@10.0.0.9:1080');
    expect(seenProxies.at(-1)).toBe('socks5://u2:p2@10.0.0.9:1080');
    await vi.waitFor(() => expect(ready).toBe(true));

    await sendText(restored.session!, { toId: KHACH, clientId: 12345 }, 'xin chào sau hot-swap');
    await vi.waitFor(() => expect(got).toHaveLength(1));
    expect(readDirectMessage(got[0] ?? {})).toMatchObject({ content: 'xin chào sau hot-swap', fromMe: true });

    // Giữ tempKey transfer_after_login ở cấp tài khoản kể cả khi WS đứt ngắn trước khi syncFromPhone
    sim.phone.threads = [{ id: KHACH, messages: [{ id: '1', cid: '1', from: KHACH, at: Date.now(), text: 'tin cũ' }] }];
    sim.push(601, { controls: [{ content: { act_type: 'transfer_sync2', act: 'transfer_after_login', data: JSON.stringify({ temp_key: 'acct-temp-key', pc: 0, ts: Date.now() }) } }] });
    await new Promise((r) => setTimeout(r, 15));
    ready = false;
    sim.drop(1006);
    await vi.waitFor(() => expect(ready).toBe(true));
    // Tin điện thoại nén zstd: runtime không có zstd (Node trước 22.15) thì syncFromPhone báo unsupported_runtime, thử ở phone-sync-no-zstd.test.ts.
    if (simHasZstd) {
      const synced = await restored.syncFromPhone({ from: 0, onMessages: () => undefined });
      expect(synced.messages).toBe(1);
      expect(sim.phone.requests[0]?.tempKey).toBe('acct-temp-key');
    }

    // logout() xoá sạch CookieJar
    await restored.logout();
    expect(restored.jar.toJSON()).toEqual([]);

    await restored.close();
    expect(restored.closed).toBe(true);
  });

  it('ZaloAccountPool ghim proxy tất định theo id (Rendezvous), chống đua add() trùng id, cache ApiVersion chung và cô lập lỗi', async () => {
    const proxies = ['socks5://10.0.0.1:1080', 'socks5://10.0.0.2:1080', 'socks5://10.0.0.3:1080'];
    const ids = ['shop-a', 'shop-b', 'shop-c', 'shop-d', 'shop-e', 'shop-f'];

    // Kiểm tra tính tất định của Rendezvous Hashing: thêm xuôi hay ngược thứ tự đều gán ĐÚNG CÙNG 1 proxy cho từng shop!
    const mapForward = new Map<string, string | undefined>();
    const mapReverse = new Map<string, string | undefined>();
    const p1 = new ZaloAccountPool({ proxies, transportFactory: ({ id, proxy }) => { mapForward.set(id, proxy); return new ZaloWebSim().transport; } });
    const p2 = new ZaloAccountPool({ proxies, transportFactory: ({ id, proxy }) => { mapReverse.set(id, proxy); return new ZaloWebSim().transport; } });
    for (const id of ids) await p1.add({ id });
    for (const id of [...ids].reverse()) await p2.add({ id });
    for (const id of ids) expect(mapForward.get(id)).toBe(mapReverse.get(id));
    await p1.closeAll();
    await p2.closeAll();

    // Kiểm tra maxAccountsPerProxy tính cả restore(), chống đua pool.add() đồng thời, cache ApiVersion, và cô lập lỗi
    const sims = new Map<string, ZaloWebSim>();
    const closedTransports: string[] = [];
    let inFlight = 0;
    let peakInFlight = 0;
    let chatPageFetches = 0;

    const pool = new ZaloAccountPool({
      proxies,
      maxAccountsPerProxy: 3,
      maxConcurrentConnects: 2,
      staggerMs: { min: 5, max: 10 },
      keepAliveIntervalMs: 0,
      transportFactory: async ({ id }) => {
        await new Promise((r) => setTimeout(r, 10));
        const sim = sims.get(id) ?? new ZaloWebSim();
        sims.set(id, sim);
        return {
          fetch: async (url, init) => {
            if (url === 'https://chat.zalo.me/') chatPageFetches++;
            if (url.includes('/api/login/getLoginInfo')) {
              inFlight++;
              peakInFlight = Math.max(peakInFlight, inFlight);
              await new Promise((r) => setTimeout(r, 20));
              inFlight--;
            }
            return sim.transport.fetch(url, init);
          },
          openSocket: (url, headers) => sim.transport.openSocket(url, headers),
          close: () => { closedTransports.push(id); },
        };
      },
    });

    // Hai lệnh add({ id: 'shop-a' }) gọi SONG SONG: chỉ 1 thành công, lệnh thứ 2 bị chặn ngay bằng duplicate_account (không rò transport)
    const [rA1, rA2] = await Promise.allSettled([pool.add({ id: 'shop-a' }), pool.add({ id: 'shop-a' })]);
    expect([rA1.status, rA2.status].sort()).toEqual(['fulfilled', 'rejected']);

    for (const id of ids.slice(1)) await pool.add({ id });
    for (const id of ids) {
      if (id !== 'shop-c') await pool.get(id)!.loginWithQr({ onQr: () => undefined });
    }

    const deviceIds = new Set(pool.list().map((c) => c.deviceId));
    expect(deviceIds.size).toBe(6);

    const ready = new Set<string>();
    const res = await pool.connectAll((client) => ({
      onReady: () => { ready.add(client.id); },
      onMessages: () => undefined,
      onClosed: () => undefined,
    }));

    expect(res.ok.sort()).toEqual(['shop-a', 'shop-b', 'shop-d', 'shop-e', 'shop-f']);
    expect(res.failed.map((f) => f.id)).toEqual(['shop-c']);
    expect(peakInFlight).toBeLessThanOrEqual(2);
    // ApiVersion được cache dùng chung giữa tất cả 6 tài khoản (chỉ tải chat.zalo.me 1 lần thay vì 6 lần!)
    expect(chatPageFetches).toBe(1);
    await vi.waitFor(() => expect(ready.size).toBe(5));

    const st = pool.stats();
    expect(st.total).toBe(6);
    expect(st.byState.ready).toBe(5);
    expect(Object.values(st.proxiesInUse).reduce((a, b) => a + b, 0)).toBe(6);

    expect(pool.exportAll()).toHaveLength(6);
    await pool.closeAll();
    expect(pool.size).toBe(0);
    expect(closedTransports.sort()).toEqual(ids);
  });
});
