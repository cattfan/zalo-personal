import {
  isAuthError,
  isProxyError,
  isRateLimitedError,
  isRetryableError,
  isUnsupportedError,
  ZaloWebError,
} from '@nextstudio/zalo-personal';

export interface HttpErrorPayload {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly zaloCode?: number;
    readonly retryable?: boolean;
  };
}

export class BridgeHttpError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly headers?: Record<string, string>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    headers?: Record<string, string>,
  ) {
    super(message);
    this.name = 'BridgeHttpError';
    this.statusCode = statusCode;
    this.code = code;
    if (headers !== undefined) this.headers = headers;
  }
}

export interface MappedHttpError {
  readonly statusCode: number;
  readonly headers?: Record<string, string>;
  readonly body: HttpErrorPayload;
}

/**
 * Maps internal and upstream errors into sanitized HTTP status codes and JSON payloads.
 * Never embeds URLs, cookies, proxy credentials, tokens, or stack traces.
 */
export function mapErrorToHttp(err: unknown): MappedHttpError {
  if (err instanceof BridgeHttpError) {
    return {
      statusCode: err.statusCode,
      ...(err.headers === undefined ? {} : { headers: err.headers }),
      body: {
        error: {
          code: err.code,
          message: err.message,
        },
      },
    };
  }

  if (err instanceof ZaloWebError) {
    const statusCode = statusForZaloError(err);
    const retryable = isRetryableError(err);
    return {
      statusCode,
      body: {
        error: {
          code: err.code,
          message: safeZaloErrorMessage(err),
          ...(err.zaloCode === undefined ? {} : { zaloCode: err.zaloCode }),
          retryable,
        },
      },
    };
  }

  return {
    statusCode: 500,
    body: {
      error: {
        code: 'internal_error',
        message: 'Internal server error',
      },
    },
  };
}

function statusForZaloError(err: ZaloWebError): number {
  if (err.code === 'account_not_found') return 404;
  if (err.code === 'duplicate_account' || err.code === 'already_started' || err.code === 'busy') return 409;
  if (err.code === 'file_too_large') return 413;
  if (
    err.code === 'bad_input'
    || err.code === 'bad_proxy'
    || err.code === 'bad_key'
    || err.code === 'empty_file'
    || err.code === 'file_type_blocked'
    || err.code === 'snapshot_unreadable'
  ) {
    return 400;
  }
  if (isAuthError(err)) {
    return err.httpStatus === 403 ? 403 : 401;
  }
  if (isRateLimitedError(err) || err.code === 'proxy_capacity_exceeded') {
    return 429;
  }
  if (err.code === 'timeout') return 504;
  if (err.code === 'closed') return 503;
  if (isUnsupportedError(err)) return 501;
  if (isProxyError(err)) return 502;
  if (err.code === 'network' || err.code === 'bad_response' || err.code === 'zalo_error' || err.code === 'http_status' || err.code === 'blocked_host') {
    return 502;
  }
  return 502;
}

function safeZaloErrorMessage(err: ZaloWebError): string {
  switch (err.code) {
    case 'account_not_found':
      return 'Account not found';
    case 'duplicate_account':
      return 'Account already exists';
    case 'not_logged_in':
      return 'Account session is not logged in or has expired';
    case 'bad_input':
      return 'Invalid request parameters';
    case 'bad_proxy':
      return 'Invalid proxy configuration';
    case 'proxy_auth':
      return 'Upstream proxy authentication failed';
    case 'proxy_failed':
      return 'Upstream proxy connection failed';
    case 'proxy_capacity_exceeded':
      return 'Proxy capacity limit exceeded';
    case 'rate_limited':
      return 'Upstream rate limit exceeded';
    case 'timeout':
      return 'Upstream request timed out';
    case 'closed':
      return 'Account session or listener is closed';
    case 'network':
      return 'Upstream network error';
    case 'zalo_error':
      return err.zaloCode === undefined
        ? 'Upstream service returned an error'
        : `Upstream service returned error code ${err.zaloCode}`;
    default:
      return `Upstream error: ${err.code}`;
  }
}
