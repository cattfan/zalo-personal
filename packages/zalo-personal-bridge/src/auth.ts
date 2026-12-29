import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';

const COMPARE_KEY = randomBytes(32);

/**
 * Constant-time string comparison that does not leak length differences.
 * Both inputs are keyed-HMAC hashed into fixed 32-byte digests before `timingSafeEqual`.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length === 0 || b.length === 0) return false;
  const digestA = createHmac('sha256', COMPARE_KEY).update(a, 'utf8').digest();
  const digestB = createHmac('sha256', COMPARE_KEY).update(b, 'utf8').digest();
  return timingSafeEqual(digestA, digestB);
}

export interface AuthCheckResult {
  readonly ok: boolean;
  readonly scheme?: 'bearer' | 'api-key';
  readonly reason?: 'missing' | 'invalid';
}

function firstHeaderValue(value: string | string[] | undefined): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && value.length > 0) return value[0];
  return undefined;
}

/**
 * Extracts and verifies a request token against the configured bridge token
 * using either `Authorization: Bearer <token>` or `X-API-Key: <token>`.
 */
export function verifyAuthHeader(headers: IncomingHttpHeaders, expectedToken: string): AuthCheckResult {
  if (expectedToken.length === 0) {
    return { ok: false, reason: 'invalid' };
  }

  const authHeader = firstHeaderValue(headers.authorization)?.trim();
  if (authHeader !== undefined && authHeader.length > 0) {
    const match = /^Bearer\s+(\S+)$/i.exec(authHeader);
    const provided = match?.[1];
    if (provided === undefined) {
      return { ok: false, reason: 'invalid' };
    }
    return constantTimeEqual(provided, expectedToken)
      ? { ok: true, scheme: 'bearer' }
      : { ok: false, reason: 'invalid' };
  }

  const apiKey = firstHeaderValue(headers['x-api-key'])?.trim();
  if (apiKey !== undefined && apiKey.length > 0) {
    return constantTimeEqual(apiKey, expectedToken)
      ? { ok: true, scheme: 'api-key' }
      : { ok: false, reason: 'invalid' };
  }

  return { ok: false, reason: 'missing' };
}
