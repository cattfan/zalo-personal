// JSON-RPC 2.0 cho MCP qua stdio: mỗi khung là một dòng JSON kết thúc bằng \n, không có xuống dòng bên trong.

export type RequestId = string | number;
export interface RpcErrorBody {
  code: number;
  message: string;
  data?: unknown;
}
export type RpcResponse =
  | { jsonrpc: '2.0'; id: RequestId; result: unknown }
  | { jsonrpc: '2.0'; id: RequestId | null; error: RpcErrorBody };

export const ErrorCode = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
  /** MCP: resources/read với URI không có. */
  ResourceNotFound: -32002,
} as const;

/** Lỗi trả thẳng về client dưới dạng lỗi JSON-RPC (không phải kết quả công cụ có isError). */
export class RpcError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = 'RpcError';
    this.code = code;
    if (data !== undefined) this.data = data;
  }
}

export const isRequestId = (v: unknown): v is RequestId => typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));

export const success = (id: RequestId, result: unknown): RpcResponse => ({ jsonrpc: '2.0', id, result });

export const failure = (id: RequestId | null, code: number, message: string, data?: unknown): RpcResponse => ({
  jsonrpc: '2.0',
  id,
  error: data === undefined ? { code, message } : { code, message, data },
});

/**
 * Cắt luồng vào thành từng dòng. Dòng dài quá maxChars bị bỏ cả dòng (oversized đếm số dòng đã bỏ)
 * để client hỏng không làm máy chủ giữ bộ nhớ vô hạn. Chấp nhận cả \r\n.
 */
export class LineSplitter {
  readonly #decoder = new TextDecoder('utf-8');
  readonly #maxChars: number;
  #pending = '';
  #skipping = false;

  constructor(maxChars: number) {
    this.#maxChars = maxChars;
  }

  push(chunk: string | Uint8Array): { lines: string[]; oversized: number } {
    const text = typeof chunk === 'string' ? chunk : this.#decoder.decode(chunk, { stream: true });
    const lines: string[] = [];
    let oversized = 0;
    let start = 0;
    for (;;) {
      const nl = text.indexOf('\n', start);
      if (nl === -1) break;
      const part = text.slice(start, nl);
      start = nl + 1;
      if (this.#skipping) {
        this.#skipping = false;
        this.#pending = '';
        continue;
      }
      const line = this.#pending + part;
      this.#pending = '';
      if (line.length > this.#maxChars) {
        oversized++;
        continue;
      }
      lines.push(line.endsWith('\r') ? line.slice(0, -1) : line);
    }
    if (!this.#skipping) {
      this.#pending += text.slice(start);
      if (this.#pending.length > this.#maxChars) {
        this.#pending = '';
        this.#skipping = true;
        oversized++;
      }
    }
    return { lines, oversized };
  }

  /** Phần còn lại khi luồng đóng mà dòng cuối không có \n. */
  end(): string[] {
    const rest = this.#pending + this.#decoder.decode();
    this.#pending = '';
    if (this.#skipping) {
      this.#skipping = false;
      return [];
    }
    return rest.trim() === '' || rest.length > this.#maxChars ? [] : [rest];
  }
}
