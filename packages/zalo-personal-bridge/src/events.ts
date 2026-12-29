import type { IncomingMessage, ServerResponse } from 'node:http';
import type {
  CloseKind,
  DirectMessage,
  GroupMessage,
  ZaloFriendEvent,
  ZaloGroupEvent,
  ZaloReaction,
  ZaloReceipt,
  ZaloTyping,
} from '@nextstudio/zalo-personal';

export type BridgeMessagePayload =
  | (DirectMessage & { readonly group: false; readonly text?: string })
  | (GroupMessage & { readonly group: true; readonly text?: string });

export interface BridgeEventBase {
  readonly accountId: string;
  readonly timestamp: string;
}

export interface BridgeMessageEvent extends BridgeEventBase {
  readonly event: 'message';
  readonly message: BridgeMessagePayload;
}

export interface BridgeReactionEvent extends BridgeEventBase {
  readonly event: 'reaction';
  readonly reaction: ZaloReaction;
}

export interface BridgeReceiptEvent extends BridgeEventBase {
  readonly event: 'receipt';
  readonly receipt: ZaloReceipt;
}

export interface BridgeTypingEvent extends BridgeEventBase {
  readonly event: 'typing';
  readonly typing: ZaloTyping;
}

export interface BridgeGroupEvent extends BridgeEventBase {
  readonly event: 'group_event';
  readonly groupEvent: ZaloGroupEvent;
}

export interface BridgeFriendEvent extends BridgeEventBase {
  readonly event: 'friend_event';
  readonly friendEvent: ZaloFriendEvent;
}

export interface BridgeReadyEvent extends BridgeEventBase {
  readonly event: 'ready';
}

export interface BridgeClosedEvent extends BridgeEventBase {
  readonly event: 'closed';
  readonly kind: CloseKind;
  readonly code: number;
}

export interface BridgeExpiredEvent extends BridgeEventBase {
  readonly event: 'expired';
  readonly code: string;
}

export type BridgeEvent =
  | BridgeMessageEvent
  | BridgeReactionEvent
  | BridgeReceiptEvent
  | BridgeTypingEvent
  | BridgeGroupEvent
  | BridgeFriendEvent
  | BridgeReadyEvent
  | BridgeClosedEvent
  | BridgeExpiredEvent;

export function toDirectMessagePayload(msg: DirectMessage): BridgeMessagePayload {
  return {
    ...msg,
    group: false,
    ...(typeof msg.content === 'string' ? { text: msg.content } : {}),
  };
}

export function toGroupMessagePayload(msg: GroupMessage): BridgeMessagePayload {
  return {
    ...msg,
    group: true,
    ...(typeof msg.content === 'string' ? { text: msg.content } : {}),
  };
}

export interface SseHubOptions {
  /** Keepalive comment interval in ms. Default: 25_000. 0 disables keepalive comments. */
  keepAliveMs?: number;
  /** Maximum concurrent SSE subscribers. Default: 100. */
  maxClients?: number;
}

interface SseClient {
  readonly res: ServerResponse;
  readonly accountId?: string;
  readonly cleanup: () => void;
}

/**
 * Manages Server-Sent Events (`text/event-stream`) connections with periodic `: keepalive`
 * comments and deterministic cleanup on disconnect or server shutdown.
 */
export class SseHub {
  readonly #keepAliveMs: number;
  readonly #maxClients: number;
  readonly #clients = new Set<SseClient>();
  #keepAliveTimer: NodeJS.Timeout | undefined;
  #seq = 0;

  constructor(opts: SseHubOptions = {}) {
    this.#keepAliveMs = Math.max(0, opts.keepAliveMs ?? 25_000);
    this.#maxClients = Math.max(1, opts.maxClients ?? 100);
  }

  get clientCount(): number {
    return this.#clients.size;
  }

  /**
   * Upgrades an HTTP request into an SSE stream. Returns `false` if the subscriber limit is reached.
   */
  subscribe(req: IncomingMessage, res: ServerResponse, accountId?: string): boolean {
    if (this.#clients.size >= this.#maxClients) {
      return false;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
    });
    res.flushHeaders?.();
    res.write(': connected\n\n');

    let removed = false;
    const cleanup = (): void => {
      if (removed) return;
      removed = true;
      this.#clients.delete(client);
      req.off('close', cleanup);
      res.off('close', cleanup);
      res.off('error', cleanup);
      if (this.#clients.size === 0) {
        this.#stopKeepAlive();
      }
    };

    const client: SseClient = {
      res,
      ...(accountId === undefined ? {} : { accountId }),
      cleanup,
    };

    this.#clients.add(client);
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
    this.#ensureKeepAlive();
    return true;
  }

  broadcast(event: BridgeEvent): void {
    if (this.#clients.size === 0) return;
    const id = ++this.#seq;
    const frame = `id: ${id}\nevent: ${event.event}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const client of [...this.#clients]) {
      if (client.accountId !== undefined && client.accountId !== event.accountId) continue;
      if (client.res.writableEnded || client.res.destroyed) {
        client.cleanup();
        continue;
      }
      try {
        client.res.write(frame);
      } catch {
        client.cleanup();
      }
    }
  }

  closeAll(): void {
    this.#stopKeepAlive();
    for (const client of [...this.#clients]) {
      client.cleanup();
      if (!client.res.writableEnded && !client.res.destroyed) {
        try {
          client.res.end();
        } catch {
          /* already closed */
        }
      }
    }
    this.#clients.clear();
  }

  #ensureKeepAlive(): void {
    if (this.#keepAliveMs <= 0 || this.#keepAliveTimer !== undefined) return;
    this.#keepAliveTimer = setInterval(() => {
      for (const client of [...this.#clients]) {
        if (client.res.writableEnded || client.res.destroyed) {
          client.cleanup();
          continue;
        }
        try {
          client.res.write(': keepalive\n\n');
        } catch {
          client.cleanup();
        }
      }
    }, this.#keepAliveMs);
    this.#keepAliveTimer.unref?.();
  }

  #stopKeepAlive(): void {
    if (this.#keepAliveTimer !== undefined) {
      clearInterval(this.#keepAliveTimer);
      this.#keepAliveTimer = undefined;
    }
  }
}
