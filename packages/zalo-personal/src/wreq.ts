// Nạp wreq-js (lõi Rust + BoringSSL) bằng require đồng bộ thay cho import tĩnh: wreq-js nạp gói nhị phân ngay khi được import
// và ném lỗi trên hệ điều hành/CPU không có bản dựng sẵn. Nạp qua đây thì thư viện vẫn import được ở mọi nơi; chỉ phần cần BoringSSL
// (createBrowserProfile, createBrowserTransport) báo unsupported_platform. Không dùng top-level await để require(esm) của Node 20.19+ vẫn chạy.
import { createRequire } from 'node:module';
import type * as Wreq from 'wreq-js';
import { ZaloWebError } from './errors.ts';

export type WreqModule = typeof Wreq;

let loaded: WreqModule | undefined;
let failed = false;

/** wreq-js đã nạp, hoặc undefined khi máy này không nạp được. Không ném và không giữ thông báo lỗi thô (có đường dẫn máy). Thử một lần rồi nhớ kết quả. */
export function tryLoadWreq(): WreqModule | undefined {
  if (loaded !== undefined || failed) return loaded;
  try {
    loaded = createRequire(import.meta.url)('wreq-js') as WreqModule;
  } catch {
    failed = true;
  }
  return loaded;
}

/** wreq-js đã nạp; máy này không nạp được thì ném ZaloWebError('unsupported_platform'). */
export function loadWreq(): WreqModule {
  const wreq = tryLoadWreq();
  if (wreq === undefined) throw new ZaloWebError('unsupported_platform');
  return wreq;
}
