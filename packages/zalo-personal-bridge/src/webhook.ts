import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { BridgeEvent } from './events.ts';

export interface WebhookUrlValidationOptions {
  /**
   * Allow loopback (127.0.0.0/8, ::1, localhost) and RFC1918/ULA private addresses
   * (e.g. local development, tests, or internal Docker Compose services).
   * Cloud metadata and link-local addresses remain blocked even when enabled.
   * Default: false.
   */
  allowPrivateNetwork?: boolean;
}

export interface WebhookDispatcherOptions extends WebhookUrlValidationOptions {
  url: string;
  secret?: string;
  /** Maximum total delivery attempts (1 initial + retries). Default: 3. */
  maxAttempts?: number;
  /** Initial retry delay in ms (doubles each retry). Default: 500. */
  baseRetryDelayMs?: number;
  /** Per-attempt HTTP request timeout in ms. Default: 10_000. */
  timeoutMs?: number;
  /** Maximum concurrent in-flight webhook HTTP requests. Default: 8. */
  maxConcurrency?: number;
  /** Maximum queued webhook events waiting for a concurrency slot. Default: 500. */
  maxQueueSize?: number;
  /** Custom DNS lookup override (useful for deterministic testing). */
  dnsLookup?: (hostname: string) => Promise<readonly string[]>;
  /** Custom fetch implementation override. Default: globalThis.fetch. */
  fetchFn?: typeof fetch;
  onDelivered?(result: WebhookDeliveryResult): void;
  onDeliveryError?(error: unknown, event: BridgeEvent, attempts: number): void;
}

export interface WebhookDeliveryResult {
  readonly deliveryId: string;
  readonly event: BridgeEvent['event'];
  readonly accountId: string;
  readonly statusCode: number;
  readonly attempts: number;
}

export interface WebhookStats {
  readonly delivered: number;
  readonly failed: number;
  readonly dropped: number;
  readonly inFlight: number;
  readonly queued: number;
}

const ALWAYS_BLOCKED_HOSTNAMES = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'metadata.azure.internal',
  'instance-data',
]);

const LOOPBACK_HOSTNAMES = new Set(['localhost', 'localhost.localdomain']);

/**
 * Computes `sha256=<hex>` HMAC-SHA256 signature over exact raw UTF-8 payload bytes.
 */
export function signWebhookPayload(rawBody: string | Uint8Array, secret: string): string {
  const bytes = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody;
  return `sha256=${createHmac('sha256', secret).update(bytes).digest('hex')}`;
}

/**
 * Verifies an incoming `X-Zalo-Signature` or `X-Zalo-Signature-256` header in constant time.
 */
export function verifyWebhookSignature(
  rawBody: string | Uint8Array,
  signatureHeader: string,
  secret: string,
): boolean {
  if (secret.length === 0 || signatureHeader.length === 0) return false;
  const trimmed = signatureHeader.trim();
  const receivedHex = (trimmed.startsWith('sha256=') ? trimmed.slice(7) : trimmed).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(receivedHex)) return false;
  const bytes = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody;
  const expected = createHmac('sha256', secret).update(bytes).digest();
  const received = Buffer.from(receivedHex, 'hex');
  return expected.length === received.length && timingSafeEqual(expected, received);
}

function stripBrackets(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
}

function parseIpv4Octets(ip: string): [number, number, number, number] | undefined {
  const parts = ip.split('.');
  if (parts.length !== 4) return undefined;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return undefined;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return undefined;
    nums.push(n);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

function extractMappedIpv4FromIpv6(ip: string): string | undefined {
  const lower = ip.toLowerCase();
  // Dotted-quad mapped IPv6, e.g. ::ffff:127.0.0.1
  const dotted = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(lower);
  if (dotted?.[1] !== undefined) return dotted[1];

  // Hex mapped IPv6 normalized by WHATWG URL, e.g. ::ffff:7f00:1 or ::ffff:a9fe:a9fe
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hex?.[1] !== undefined && hex[2] !== undefined) {
    const hi = Number.parseInt(hex[1], 16);
    const lo = Number.parseInt(hex[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }

  return undefined;
}

function classifyIpAddress(rawIp: string): 'always_blocked' | 'private' | 'public' {
  const ip = stripBrackets(rawIp.trim().split('%')[0] ?? '').toLowerCase();
  const family = isIP(ip);
  if (family === 4) {
    const octets = parseIpv4Octets(ip);
    if (octets === undefined) return 'always_blocked';
    const [a, b] = octets;
    // Unspecified (0.0.0.0/8) and link-local / cloud metadata (169.254.0.0/16)
    if (a === 0 || (a === 169 && b === 254)) return 'always_blocked';
    // Loopback (127.0.0.0/8), RFC1918 (10/8, 172.16/12, 192.168/16), CGNAT (100.64/10)
    if (
      a === 127
      || a === 10
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127)
    ) {
      return 'private';
    }
    // Multicast / reserved (224.0.0.0/4, 240.0.0.0/4)
    if (a >= 224) return 'always_blocked';
    return 'public';
  }

  if (family === 6) {
    const mapped = extractMappedIpv4FromIpv6(ip);
    if (mapped !== undefined) return classifyIpAddress(mapped);
    if (ip === '::' || ip === '0:0:0:0:0:0:0:0') return 'always_blocked';
    if (ip === '::1' || ip === '0:0:0:0:0:0:0:1') return 'private';
    // AWS EC2 IPv6 IMDS
    if (ip === 'fd00:ec2::254') return 'always_blocked';
    const firstHextet = Number.parseInt(ip.split(':')[0] || '0', 16);
    // Link-local fe80::/10, multicast ff00::/8
    if ((firstHextet & 0xffc0) === 0xfe80 || (firstHextet & 0xff00) === 0xff00) {
      return 'always_blocked';
    }
    // Unique local fc00::/7
    if ((firstHextet & 0xfe00) === 0xfc00) {
      return 'private';
    }
    return 'public';
  }

  return 'always_blocked';
}

/**
 * Validates a webhook URL against scheme, credential, hostname, and SSRF rules.
 */
export function validateWebhookUrl(rawUrl: string, opts: WebhookUrlValidationOptions = {}): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid webhook URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Webhook URL must use http or https protocol');
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('Webhook URL must not include embedded credentials');
  }

  const host = stripBrackets(parsed.hostname.toLowerCase());
  if (host.length === 0) {
    throw new Error('Webhook URL must include a hostname');
  }

  if (ALWAYS_BLOCKED_HOSTNAMES.has(host)) {
    throw new Error('Webhook host is blocked by SSRF policy');
  }

  if (!opts.allowPrivateNetwork && (LOOPBACK_HOSTNAMES.has(host) || host.endsWith('.localhost'))) {
    throw new Error('Webhook loopback host is blocked by SSRF policy');
  }

  if (isIP(host) !== 0) {
    const cls = classifyIpAddress(host);
    if (cls === 'always_blocked' || (cls === 'private' && !opts.allowPrivateNetwork)) {
      throw new Error('Webhook IP address is blocked by SSRF policy');
    }
  }

  return parsed;
}

async function defaultDnsLookup(hostname: string): Promise<readonly string[]> {
  const results = await lookup(hostname, { all: true, verbatim: true });
  return results.map((entry) => entry.address);
}

interface QueueItem {
  readonly event: BridgeEvent;
  readonly rawBody: Buffer;
  readonly deliveryId: string;
}

/**
 * Outgoing signed webhook dispatcher with bounded concurrency, timeout protection,
 * SSRF validation, no-redirect enforcement, and exponential retry on 5xx / network errors.
 */
export class WebhookDispatcher {
  readonly #url: URL;
  readonly #secret: string;
  readonly #maxAttempts: number;
  readonly #baseRetryDelayMs: number;
  readonly #timeoutMs: number;
  readonly #maxConcurrency: number;
  readonly #maxQueueSize: number;
  readonly #allowPrivateNetwork: boolean;
  readonly #dnsLookup: (hostname: string) => Promise<readonly string[]>;
  readonly #fetchFn: typeof fetch;
  readonly #onDelivered: ((result: WebhookDeliveryResult) => void) | undefined;
  readonly #onDeliveryError: ((error: unknown, event: BridgeEvent, attempts: number) => void) | undefined;

  readonly #queue: QueueItem[] = [];
  readonly #activeControllers = new Set<AbortController>();
  readonly #activePromises = new Set<Promise<void>>();
  readonly #retryTimers = new Set<NodeJS.Timeout>();
  #inFlight = 0;
  #delivered = 0;
  #failed = 0;
  #dropped = 0;
  #closed = false;

  constructor(opts: WebhookDispatcherOptions) {
    this.#allowPrivateNetwork = opts.allowPrivateNetwork === true;
    this.#url = validateWebhookUrl(opts.url, { allowPrivateNetwork: this.#allowPrivateNetwork });
    this.#secret = opts.secret ?? '';
    this.#maxAttempts = Math.max(1, Math.min(10, opts.maxAttempts ?? 3));
    this.#baseRetryDelayMs = Math.max(0, opts.baseRetryDelayMs ?? 500);
    this.#timeoutMs = Math.max(100, opts.timeoutMs ?? 10_000);
    this.#maxConcurrency = Math.max(1, opts.maxConcurrency ?? 8);
    this.#maxQueueSize = Math.max(1, opts.maxQueueSize ?? 500);
    this.#dnsLookup = opts.dnsLookup ?? defaultDnsLookup;
    this.#fetchFn = opts.fetchFn ?? globalThis.fetch;
    this.#onDelivered = opts.onDelivered;
    this.#onDeliveryError = opts.onDeliveryError;
  }

  get url(): string {
    return this.#url.toString();
  }

  stats(): WebhookStats {
    return {
      delivered: this.#delivered,
      failed: this.#failed,
      dropped: this.#dropped,
      inFlight: this.#inFlight,
      queued: this.#queue.length,
    };
  }

  /**
   * Enqueues an event for signed asynchronous delivery. Never throws synchronously.
   */
  enqueue(event: BridgeEvent): boolean {
    if (this.#closed) {
      this.#dropped++;
      return false;
    }
    if (this.#queue.length >= this.#maxQueueSize) {
      this.#dropped++;
      return false;
    }
    const rawBody = Buffer.from(JSON.stringify(event), 'utf8');
    this.#queue.push({ event, rawBody, deliveryId: randomUUID() });
    this.#pump();
    return true;
  }

  /**
   * Waits for queued and in-flight webhook deliveries to settle.
   */
  async flush(): Promise<void> {
    while (this.#queue.length > 0 || this.#activePromises.size > 0) {
      if (this.#activePromises.size === 0) break;
      await Promise.allSettled([...this.#activePromises]);
    }
  }

  /**
   * Stops accepting new deliveries, cancels pending retries/in-flight requests, and resolves cleanly.
   */
  async close(): Promise<void> {
    this.#closed = true;
    this.#queue.length = 0;
    for (const timer of this.#retryTimers) {
      clearTimeout(timer);
    }
    this.#retryTimers.clear();
    for (const controller of this.#activeControllers) {
      controller.abort();
    }
    this.#activeControllers.clear();
    if (this.#activePromises.size > 0) {
      await Promise.allSettled([...this.#activePromises]);
    }
  }

  #pump(): void {
    while (!this.#closed && this.#inFlight < this.#maxConcurrency && this.#queue.length > 0) {
      const item = this.#queue.shift();
      if (item === undefined) break;
      this.#inFlight++;
      const task = this.#deliver(item)
        .catch(() => undefined)
        .finally(() => {
          this.#inFlight--;
          this.#activePromises.delete(task);
          this.#pump();
        });
      this.#activePromises.add(task);
    }
  }

  async #checkResolvedHost(): Promise<void> {
    const host = stripBrackets(this.#url.hostname.toLowerCase());
    if (isIP(host) !== 0) return;
    const addresses = await this.#dnsLookup(host);
    if (addresses.length === 0) {
      throw new Error('Webhook hostname did not resolve to any IP address');
    }
    for (const addr of addresses) {
      const cls = classifyIpAddress(addr);
      if (cls === 'always_blocked' || (cls === 'private' && !this.#allowPrivateNetwork)) {
        throw new Error('Resolved webhook IP address is blocked by SSRF policy');
      }
    }
  }

  async #deliver(item: QueueItem): Promise<void> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json; charset=utf-8',
      'User-Agent': 'zalo-personal-bridge/0.2.0',
      'X-Zalo-Event': item.event.event,
      'X-Zalo-Delivery': item.deliveryId,
      'X-Zalo-Timestamp': String(Date.now()),
    };

    if (this.#secret.length > 0) {
      const sig = signWebhookPayload(item.rawBody, this.#secret);
      headers['X-Zalo-Signature'] = sig;
      headers['X-Zalo-Signature-256'] = sig;
    }

    let lastError: unknown;
    let attempts = 0;

    for (let attempt = 1; attempt <= this.#maxAttempts; attempt++) {
      if (this.#closed) return;
      attempts = attempt;

      try {
        await this.#checkResolvedHost();
      } catch (err) {
        this.#failed++;
        this.#notifyError(err, item.event, attempts);
        return;
      }

      const controller = new AbortController();
      this.#activeControllers.add(controller);
      const timeout = setTimeout(() => controller.abort(), this.#timeoutMs);
      timeout.unref?.();

      try {
        const res = await this.#fetchFn(this.#url.toString(), {
          method: 'POST',
          headers,
          body: new Uint8Array(item.rawBody),
          redirect: 'manual',
          signal: controller.signal,
        });
        await res.body?.cancel().catch(() => undefined);

        if (res.status >= 200 && res.status < 300) {
          this.#delivered++;
          try {
            this.#onDelivered?.({
              deliveryId: item.deliveryId,
              event: item.event.event,
              accountId: item.event.accountId,
              statusCode: res.status,
              attempts,
            });
          } catch {
            /* isolate callback errors */
          }
          return;
        }

        if (res.status >= 300 && res.status < 400) {
          lastError = new Error(`Webhook redirect rejected (HTTP ${res.status})`);
          break;
        }

        lastError = new Error(`Webhook endpoint returned HTTP ${res.status}`);
        const retryable = res.status >= 500 || res.status === 408 || res.status === 429;
        if (!retryable) {
          break;
        }
      } catch (err) {
        if (this.#closed) return;
        lastError = err;
      } finally {
        clearTimeout(timeout);
        this.#activeControllers.delete(controller);
      }

      if (attempt < this.#maxAttempts && !this.#closed) {
        const delayMs = this.#baseRetryDelayMs * 2 ** (attempt - 1);
        if (delayMs > 0) {
          await this.#sleep(delayMs);
        }
      }
    }

    if (!this.#closed) {
      this.#failed++;
      this.#notifyError(lastError, item.event, attempts);
    }
  }

  #sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#retryTimers.delete(timer);
        resolve();
      }, ms);
      timer.unref?.();
      this.#retryTimers.add(timer);
    });
  }

  #notifyError(err: unknown, event: BridgeEvent, attempts: number): void {
    try {
      this.#onDeliveryError?.(err, event, attempts);
    } catch {
      /* never propagate callback errors */
    }
  }
}
