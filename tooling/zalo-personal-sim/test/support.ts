// Phiên đã đăng nhập vào máy giả, và bảng phép kiểm cho các hàm gọi dịch vụ.
import { CookieJar, loginWithQr, newDeviceId, openSession, ZaloHttp, ZaloListener, type CloseKind, type Json, type ListenerEvents, type ZaloSession } from '@nextstudio/zalo-personal';
import { afterEach, expect, it, vi } from 'vitest';
import { ZaloWebSim } from '../src/index.ts';

export const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0';
export const KHACH = '800000000000000009';
export const NHOM = '700000000000000005';
export const direct = { toId: KHACH };
export const group = { toId: NHOM, group: true };

const open: ZaloListener[] = [];
afterEach(() => { for (const l of open.splice(0)) l.stop(); });

export function setup() {
  const sim = new ZaloWebSim();
  return { sim, http: new ZaloHttp(new CookieJar(), UA, sim.transport) };
}

export async function signedIn() {
  const { sim, http } = setup();
  await loginWithQr(http, { onQr: () => undefined });
  return { sim, http, session: await openSession(http, newDeviceId(UA)) };
}

export async function listening(session: ZaloSession, events: Partial<ListenerEvents> = {}) {
  const got: Json[] = [];
  const bad: string[] = [];
  const closed: [CloseKind, number][] = [];
  const ready = vi.fn();
  const l = new ZaloListener(session, { onReady: ready, onMessages: (m) => { got.push(...m); }, onBadFrame: (c) => { bad.push(c); }, onClosed: (k, c) => { closed.push([k, c]); }, ...events });
  l.start();
  open.push(l);
  await vi.waitFor(() => expect(ready).toHaveBeenCalled());
  return { l, got, bad, closed };
}

/** Tên, lời gọi, dịch vụ, đường dẫn, những tham số phải có, kết quả đọc được (bỏ trống: không trả gì). Kiểu gọi (GET, POST) do máy giả tự kiểm. */
export type Case = [name: string, run: (s: ZaloSession) => Promise<unknown>, service: string, path: string, params: Json, result?: unknown];
export function checkCalls(rows: Case[]): void {
  it.each(rows)('%s', async (_name, run, service, path, params, result) => {
    const { sim, session } = await signedIn();
    const value = await run(session);
    expect(sim.calls.at(-1)).toMatchObject({ service, path, params });
    expect(value).toStrictEqual(result);
  });
}
