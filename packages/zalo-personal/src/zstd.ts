// zstd của node:zlib chỉ có từ Node 22.15 và 23.8 (Bun, Deno có sẵn). Tra lúc chạy thay cho import có tên
// để import thư viện không bao giờ hỏng trên Node 20; chỉ khi thật sự có dữ liệu zstd mới báo unsupported_runtime.
import { promisify } from 'node:util';
import * as zlib from 'node:zlib';
import { ZaloWebError } from './errors.ts';

type Inflate = (data: Uint8Array, opts: { maxOutputLength: number }) => Promise<Buffer>;
let inflate: Inflate | undefined;

const decompressor = (): typeof zlib.zstdDecompress | undefined => {
  const fn: unknown = (zlib as Partial<typeof zlib>).zstdDecompress;
  return typeof fn === 'function' ? fn as typeof zlib.zstdDecompress : undefined;
};

/** Runtime này có giải nén zstd không. */
export function hasZstd(): boolean {
  return decompressor() !== undefined;
}

/** Giải nén zstd, dừng khi quá maxOutputLength. Runtime không có zstd thì ném ZaloWebError('unsupported_runtime'). */
export async function unzstd(data: Uint8Array, maxOutputLength: number): Promise<Buffer> {
  if (inflate === undefined) {
    const fn = decompressor();
    if (fn === undefined) throw new ZaloWebError('unsupported_runtime');
    inflate = promisify(fn) as Inflate;
  }
  return inflate(data, { maxOutputLength });
}
