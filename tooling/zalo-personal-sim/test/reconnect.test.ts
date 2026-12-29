// Đường nghe tự nối lại & độ bền kết nối: backoff+jitter, chống flap, blackhole/zombie timeout, stop()/start(), không crash tiến trình.
import {
  computeBackoffDelay,
  openSession,
  readDirectMessage,
  ReconnectingListener,
  ZaloHttp,
  ZaloListener,
  ZaloWebError,
  type CloseKind,
  type Json,
  type ZaloSession,
} from '@nextstudio/zalo-personal';
import { describe, expect, it, vi } from 'vitest';
import { KHACH, signedIn } from './support.ts';

/** Socket giả "hố đen": không bao giờ gửi frame và không bao giờ trả Close frame khi gọi close(). */
class BlackholeSocket extends EventTarget {
  binaryType = 'arraybuffer';
  readyState = 0;
  closeCalls = 0;
  open(sendKey?: string): void {
    this.readyState = 1;
    this.dispatchEvent(new Event('open'));
    if (sendKey !== undefined) {
      const head = Buffer.alloc(4);
      head.writeUInt8(1, 0);
      head.writeUInt16LE(1, 1);
      head.writeUInt8(1, 3);
      const buf = Buffer.concat([head, Buffer.from(JSON.stringify({ key: sendKey }), 'utf8')]);
      this.dispatchEvent(new MessageEvent('message', { data: new Uint8Array(buf).buffer }));
    }
  }
  send(_data: Buffer): void { /* hố đen: im lặng */ }
  close(): void { this.closeCalls++; this.readyState = 2; /* cố tình không bắn close */ }
}

describe('tự nối lại đường nghe (ReconnectingListener) & chống zombie/blackhole', () => {
  it('tính backoff tăng theo hàm mũ có trần và lệch ngẫu nhiên', () => {
    expect(computeBackoffDelay(1, { baseDelayMs: 1_000, maxDelayMs: 10_000, jitter: 0 })).toBe(1_000);
    expect(computeBackoffDelay(2, { baseDelayMs: 1_000, maxDelayMs: 10_000, jitter: 0 })).toBe(2_000);
    expect(computeBackoffDelay(5, { baseDelayMs: 1_000, maxDelayMs: 10_000, jitter: 0 })).toBe(10_000);
    expect(computeBackoffDelay(1, { baseDelayMs: 1_000, jitter: 0.3, random: () => 0 })).toBe(700);
    expect(computeBackoffDelay(1, { baseDelayMs: 1_000, jitter: 0.3, random: () => 1 })).toBe(1_300);
  });

  it('rớt mạng (lost) thì tự nối lại, xoay vòng endpoint, nhận tiếp tin nhắn và reset attempts sau stableAfterMs', async () => {
    const { sim, session } = await signedIn();
    const got: Json[] = [];
    const reconnecting: { attempt: number; endpoint: number }[] = [];
    const reconnected: { attempt: number; endpoint: number }[] = [];
    let readyCount = 0;

    const rec = new ReconnectingListener(session, {
      onReady: () => { readyCount++; },
      onMessages: (m) => { got.push(...m); },
      onClosed: () => undefined,
    }, {
      baseDelayMs: 15,
      maxDelayMs: 40,
      jitter: 0,
      stableAfterMs: 30,
      onReconnecting: (info) => { reconnecting.push({ attempt: info.attempt, endpoint: info.endpoint }); },
      onReconnected: (info) => { reconnected.push(info); },
    });

    rec.start();
    await vi.waitFor(() => expect(readyCount).toBe(1));
    expect(rec.state).toBe('ready');

    sim.drop(1006);
    await vi.waitFor(() => expect(readyCount).toBe(2));
    expect(reconnecting).toEqual([{ attempt: 1, endpoint: 1 }]);
    expect(reconnected).toEqual([{ attempt: 1, endpoint: 1 }]);
    // Chờ đủ stableAfterMs rồi mới reset attempts về 0
    await vi.waitFor(() => expect(rec.attempts).toBe(0));

    const wsHosts = sim.calls.filter((c) => c.host.startsWith('ws')).map((c) => c.host);
    expect(wsHosts).toEqual(['ws1-msg.chat.zalo.me', 'ws2-msg.chat.zalo.me']);

    sim.receive({ msgId: '99', uidFrom: KHACH, content: 'sau khi nối lại' });
    await vi.waitFor(() => expect(got).toHaveLength(1));
    expect(readDirectMessage(got[0] ?? {})).toMatchObject({ msgId: '99', content: 'sau khi nối lại' });

    rec.stop();
    expect(rec.state).toBe('closed');
  });

  it('chống flap: rớt liên tục trước stableAfterMs thì backoff tăng dần thay vì kẹt ở baseDelay', async () => {
    const { sim, session } = await signedIn();
    const delays: number[] = [];
    let readyCount = 0;
    const rec = new ReconnectingListener(session, {
      onReady: () => {
        readyCount++;
        if (readyCount <= 3) queueMicrotask(() => sim.drop(1006));
      },
      onMessages: () => undefined,
      onClosed: () => undefined,
    }, {
      baseDelayMs: 10,
      maxDelayMs: 200,
      factor: 2,
      jitter: 0,
      stableAfterMs: 60_000,
      onReconnecting: (i) => { delays.push(i.delayMs); },
    });

    rec.start();
    await vi.waitFor(() => expect(delays).toHaveLength(3));
    expect(delays).toEqual([10, 20, 40]);
    rec.stop();
  });

  it('không tự nối lại khi duplicate trừ khi bật reconnectOnDuplicate; dừng ngay (expired) khi phiên hết hạn (not_logged_in/102)', async () => {
    const { sim, session } = await signedIn();
    const closed: CloseKind[] = [];
    const onReconnecting = vi.fn();
    const rec = new ReconnectingListener(session, {
      onMessages: () => undefined,
      onClosed: (kind) => { closed.push(kind); },
    }, { baseDelayMs: 10, jitter: 0, onReconnecting });

    rec.start();
    await vi.waitFor(() => expect(rec.state).toBe('ready'));
    sim.drop(3000);
    await vi.waitFor(() => expect(rec.state).toBe('closed'));
    expect(closed).toEqual(['duplicate']);
    expect(onReconnecting).not.toHaveBeenCalled();

    // Khi refreshSession trả not_logged_in → chuyển expired và dừng hẳn, không retry vô hạn
    const expired = vi.fn();
    const rec2 = new ReconnectingListener(session, {
      onMessages: () => undefined,
      onClosed: () => undefined,
    }, {
      baseDelayMs: 10,
      jitter: 0,
      refreshSession: () => Promise.reject(new ZaloWebError('not_logged_in', { zaloCode: 102 })),
      onSessionExpired: expired,
    });
    rec2.start();
    await vi.waitFor(() => expect(rec2.state).toBe('ready'));
    sim.drop(3003);
    await vi.waitFor(() => expect(rec2.state).toBe('expired'));
    expect(expired).toHaveBeenCalledTimes(1);
  });

  it('gọi refreshSession khi bị đá (kicked) và giữ cờ needsRefresh nếu lần refresh trước lỗi mạng tạm thời', async () => {
    const { sim, http, session } = await signedIn();
    let calls = 0;
    let readyCount = 0;
    const rec = new ReconnectingListener(session, {
      onReady: () => { readyCount++; },
      onMessages: () => undefined,
      onClosed: () => undefined,
    }, {
      baseDelayMs: 10,
      maxDelayMs: 20,
      jitter: 0,
      refreshSession: async () => {
        calls++;
        if (calls === 1) throw new ZaloWebError('network');
        return openSession(http, session.deviceId);
      },
    });

    rec.start();
    await vi.waitFor(() => expect(readyCount).toBe(1));
    sim.drop(3003);
    await vi.waitFor(() => expect(readyCount).toBe(2));
    expect(calls).toBe(2);
    rec.stop();
  });

  it('blackhole handshake (readyTimeoutMs), zombie socket (staleTimeoutMs) và stop() trên blackhole không bao giờ treo', async () => {
    const { http, session } = await signedIn();
    const opened: BlackholeSocket[] = [];
    const blackholeSession: ZaloSession = {
      ...session,
      pingMs: 30,
      http: new ZaloHttp(http.jar, http.userAgent, {
        fetch: http.transport.fetch,
        openSocket: () => {
          const s = new BlackholeSocket();
          opened.push(s);
          // Lần 1: mở nhưng không bao giờ gửi cmd 1/1 (blackhole handshake)
          // Lần 2: gửi cmd 1/1 rồi im lặng (zombie)
          if (opened.length === 2) queueMicrotask(() => s.open(Buffer.alloc(16, 1).toString('base64')));
          return s as unknown as WebSocket;
        },
      }),
    };

    const closed: [CloseKind, number][] = [];
    const rec = new ReconnectingListener(blackholeSession, {
      onMessages: () => undefined,
      onClosed: (k, c) => { closed.push([k, c]); },
    }, {
      baseDelayMs: 10,
      jitter: 0,
      listenerOptions: { readyTimeoutMs: 40, maxPingMs: 25, staleTimeoutMs: 60, closeGraceMs: 25 },
    });

    rec.start();
    // Hết readyTimeoutMs → đóng lần 1 (1006) → nối lần 2 vào ready → zombie sau staleTimeoutMs → đóng lần 2 (4000)
    await vi.waitFor(() => expect(closed.length).toBeGreaterThanOrEqual(2), { timeout: 2_000 });
    expect(closed[0]).toEqual(['lost', 1006]);
    expect(closed[1]).toEqual(['lost', 4000]);

    // Gọi stop() trên blackhole: state phải về closed ngay lập tức và start() lại được bình thường
    rec.stop();
    expect(rec.state).toBe('closed');
    rec.start();
    expect(rec.state).toBe('connecting');
    rec.stop();
    expect(rec.state).toBe('closed');
  });

  it('openSocket ném lỗi đồng bộ và callback ném lỗi không làm crash tiến trình hay giết vòng nối lại; fileDone hủy ngay khi WS đóng', async () => {
    const { sim, http, session } = await signedIn();
    let opens = 0;
    const flakySession: ZaloSession = {
      ...session,
      http: new ZaloHttp(http.jar, http.userAgent, {
        fetch: http.transport.fetch,
        openSocket: (url, headers) => {
          opens++;
          if (opens === 2) throw new ZaloWebError('closed');
          return sim.transport.openSocket(url, headers);
        },
      }),
    };

    const cbErrors: unknown[] = [];
    let readyCount = 0;
    const rec = new ReconnectingListener(flakySession, {
      onReady: () => { readyCount++; },
      onMessages: () => { throw new Error('lỗi handler tin nhắn'); },
      onCallbackError: (e) => { cbErrors.push(e); },
      onClosed: () => { throw new Error('lỗi handler onClosed'); },
    }, { baseDelayMs: 10, maxDelayMs: 20, jitter: 0 });

    rec.start();
    await vi.waitFor(() => expect(readyCount).toBe(1));
    // Callback onMessages ném lỗi → được đẩy sang onCallbackError, không mất dấu
    sim.receive({ msgId: '500', uidFrom: KHACH, content: 'test' });
    await vi.waitFor(() => expect(cbErrors.length).toBe(1));

    // fileDone đang chờ khi WS đứt phải reject ngay lập tức với 'closed' (không treo 60s)
    const waitingFile = rec.listener!.fileDone('999', 60_000);
    const t0 = Date.now();
    sim.drop(1006);
    await expect(waitingFile).rejects.toMatchObject({ code: 'closed' });
    expect(Date.now() - t0).toBeLessThan(1_000);

    // Dù onClosed ném lỗi VÀ lần mở thứ 2 openSocket ném lỗi đồng bộ, lần 3 vẫn nối lại thành công!
    await vi.waitFor(() => expect(readyCount).toBe(2), { timeout: 2_000 });
    expect(opens).toBe(3);

    // Kiểm tra đua stop() rồi start() ngay lập tức
    rec.stop();
    rec.start();
    await vi.waitFor(() => expect(rec.state).toBe('ready'));
    rec.stop();
  });

  it('ZaloListener dùng lại được sau stop() mà không bị dính cờ manual cũ', async () => {
    const { sim, session } = await signedIn();
    const closed: CloseKind[] = [];
    let ready = 0;
    const l = new ZaloListener(session, {
      onReady: () => { ready++; },
      onMessages: () => undefined,
      onClosed: (k) => { closed.push(k); },
    });
    l.start();
    await vi.waitFor(() => expect(ready).toBe(1));
    l.stop();
    await vi.waitFor(() => expect(closed).toEqual(['manual']));

    l.start();
    await vi.waitFor(() => expect(ready).toBe(2));
    sim.drop(1006);
    await vi.waitFor(() => expect(closed).toEqual(['manual', 'lost']));
  });
});
