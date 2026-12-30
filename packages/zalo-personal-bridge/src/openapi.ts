export interface OpenApiOptions {
  readonly version?: string;
  readonly serverUrl?: string;
}

const AUTH_SECURITY = [{ bearerAuth: [] }, { apiKeyAuth: [] }];

/**
 * Generates the complete OpenAPI 3.1.0 specification for `@nextstudio/zalo-personal-bridge`.
 */
export function buildOpenApiSpec(opts: OpenApiOptions = {}): Record<string, unknown> {
  const version = opts.version ?? '0.1.1';

  return {
    openapi: '3.1.0',
    info: {
      title: '@nextstudio/zalo-personal-bridge',
      version,
      description:
        'Zero-dependency HTTP REST, HMAC-SHA256 Signed Webhook, and Server-Sent Events (SSE) bridge for @nextstudio/zalo-personal.',
      license: { name: 'MIT' },
    },
    ...(opts.serverUrl === undefined ? {} : { servers: [{ url: opts.serverUrl }] }),
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description: 'Static bridge token passed in Authorization: Bearer <token>.',
        },
        apiKeyAuth: {
          type: 'apiKey',
          in: 'header',
          name: 'X-API-Key',
          description: 'Static bridge token passed in X-API-Key: <token>.',
        },
      },
      schemas: {
        ErrorResponse: {
          type: 'object',
          required: ['error'],
          properties: {
            error: {
              type: 'object',
              required: ['code', 'message'],
              properties: {
                code: { type: 'string' },
                message: { type: 'string' },
                zaloCode: { type: 'integer' },
                retryable: { type: 'boolean' },
              },
            },
          },
        },
        HealthResponse: {
          type: 'object',
          required: ['ok', 'uptimeMs', 'accounts'],
          properties: {
            ok: { type: 'boolean' },
            uptimeMs: { type: 'integer', minimum: 0 },
            accounts: {
              type: 'object',
              required: ['total', 'ready', 'byState'],
              properties: {
                total: { type: 'integer' },
                ready: { type: 'integer' },
                byState: {
                  type: 'object',
                  additionalProperties: { type: 'integer' },
                },
              },
            },
          },
        },
        AccountSummary: {
          type: 'object',
          required: ['id', 'uid', 'state', 'connected', 'hasSession', 'closed', 'proxy', 'profile'],
          properties: {
            id: { type: 'string' },
            uid: { type: ['string', 'null'] },
            state: {
              type: 'string',
              enum: ['unstarted', 'idle', 'connecting', 'ready', 'reconnecting', 'expired', 'closed'],
            },
            connected: { type: 'boolean' },
            hasSession: { type: 'boolean' },
            closed: { type: 'boolean' },
            proxy: { type: ['string', 'null'], description: 'Redacted proxy URL (credentials masked).' },
            profile: {
              type: 'object',
              required: ['id', 'family', 'os'],
              properties: {
                id: { type: 'string' },
                family: { type: 'string', enum: ['chrome', 'edge', 'firefox', 'safari'] },
                os: { type: 'string', enum: ['windows', 'macos', 'linux'] },
              },
            },
          },
        },
        PoolStats: {
          type: 'object',
          required: ['total', 'byState', 'proxiesInUse'],
          properties: {
            total: { type: 'integer' },
            byState: { type: 'object', additionalProperties: { type: 'integer' } },
            proxiesInUse: { type: 'object', additionalProperties: { type: 'integer' } },
          },
        },
        CreateAccountRequest: {
          type: 'object',
          required: ['id'],
          properties: {
            id: { type: 'string', minLength: 1, maxLength: 128 },
            browser: { type: 'string', description: 'Browser family (chrome, edge, firefox, safari) or profile id.' },
            os: { type: 'string', enum: ['windows', 'macos', 'linux'] },
            proxy: { type: 'string', description: 'Optional proxy URL (http, https, socks5, socks5h).' },
            restore: { type: 'boolean', description: 'Restore from encrypted snapshot store when available (default true).' },
          },
        },
        QuoteInput: {
          type: 'object',
          required: ['msgId', 'cliMsgId', 'senderId', 'sentAt', 'content'],
          properties: {
            msgId: { type: 'string' },
            cliMsgId: { type: 'string' },
            senderId: { type: 'string' },
            type: { type: 'string', default: 'webchat' },
            sentAt: { type: 'number' },
            content: {},
            ttlMs: { type: 'number' },
          },
        },
        SendTextRequest: {
          type: 'object',
          required: ['accountId', 'toId', 'text'],
          properties: {
            accountId: { type: 'string', minLength: 1 },
            toId: { type: 'string', minLength: 1 },
            text: { type: 'string', minLength: 1 },
            group: { type: 'boolean', default: false },
            clientId: { type: 'integer', minimum: 1 },
            ttlMs: { type: 'integer', minimum: 0 },
            urgency: { type: 'string', enum: ['important', 'urgent'] },
            quote: { $ref: '#/components/schemas/QuoteInput' },
          },
        },
        AccountSendTextRequest: {
          type: 'object',
          required: ['toId', 'text'],
          properties: {
            toId: { type: 'string', minLength: 1 },
            text: { type: 'string', minLength: 1 },
            group: { type: 'boolean', default: false },
            clientId: { type: 'integer', minimum: 1 },
            ttlMs: { type: 'integer', minimum: 0 },
            urgency: { type: 'string', enum: ['important', 'urgent'] },
            quote: { $ref: '#/components/schemas/QuoteInput' },
          },
        },
        ReactRequest: {
          type: 'object',
          required: ['accountId', 'toId', 'msgId', 'cliMsgId', 'reaction'],
          properties: {
            accountId: { type: 'string', minLength: 1 },
            toId: { type: 'string', minLength: 1 },
            msgId: { type: 'string', minLength: 1 },
            cliMsgId: { type: 'string', minLength: 1 },
            reaction: { type: ['string', 'null'], description: 'Reaction name (e.g. heart, like, haha) or null to remove.' },
            group: { type: 'boolean', default: false },
          },
        },
        RecallRequest: {
          type: 'object',
          required: ['accountId', 'toId', 'msgId', 'cliMsgId'],
          properties: {
            accountId: { type: 'string', minLength: 1 },
            toId: { type: 'string', minLength: 1 },
            msgId: { type: 'string', minLength: 1 },
            cliMsgId: { type: 'string', minLength: 1 },
            group: { type: 'boolean', default: false },
          },
        },
        BridgeEvent: {
          type: 'object',
          required: ['event', 'accountId', 'timestamp'],
          properties: {
            event: {
              type: 'string',
              enum: ['message', 'reaction', 'receipt', 'typing', 'group_event', 'friend_event', 'ready', 'closed', 'expired'],
            },
            accountId: { type: 'string' },
            timestamp: { type: 'string', format: 'date-time' },
            message: { type: 'object' },
            reaction: { type: 'object' },
            receipt: { type: 'object' },
            typing: { type: 'object' },
            groupEvent: { type: 'object' },
            friendEvent: { type: 'object' },
            kind: { type: 'string' },
            code: { type: ['integer', 'string'] },
          },
        },
      },
    },
    paths: {
      '/healthz': {
        get: {
          summary: 'Health check',
          description: 'Unauthenticated liveness probe for container orchestrators and load balancers.',
          security: [],
          responses: {
            '200': {
              description: 'Bridge is healthy',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/HealthResponse' },
                },
              },
            },
          },
        },
      },
      '/openapi.json': {
        get: {
          summary: 'OpenAPI 3.1.0 schema',
          security: AUTH_SECURITY,
          responses: {
            '200': {
              description: 'OpenAPI 3.1.0 JSON document',
              content: { 'application/json': { schema: { type: 'object' } } },
            },
            '401': {
              description: 'Unauthorized',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
            },
          },
        },
      },
      '/v1/accounts': {
        get: {
          summary: 'List managed accounts and pool stats',
          security: AUTH_SECURITY,
          responses: {
            '200': {
              description: 'Managed accounts and redacted pool telemetry',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['accounts', 'stats'],
                    properties: {
                      accounts: { type: 'array', items: { $ref: '#/components/schemas/AccountSummary' } },
                      stats: { $ref: '#/components/schemas/PoolStats' },
                    },
                  },
                },
              },
            },
            '401': { description: 'Unauthorized', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          },
        },
        post: {
          summary: 'Add or restore an account',
          security: AUTH_SECURITY,
          requestBody: {
            required: true,
            content: { 'application/json': { schema: { $ref: '#/components/schemas/CreateAccountRequest' } } },
          },
          responses: {
            '201': {
              description: 'Account added or restored',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['restored', 'account'],
                    properties: {
                      restored: { type: 'boolean' },
                      account: { $ref: '#/components/schemas/AccountSummary' },
                    },
                  },
                },
              },
            },
            '400': { description: 'Bad Request', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
            '401': { description: 'Unauthorized', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
            '409': { description: 'Duplicate account', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          },
        },
      },
      '/v1/accounts/{id}': {
        delete: {
          summary: 'Close and remove an account',
          security: AUTH_SECURITY,
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'deleteSnapshot', in: 'query', required: false, schema: { type: 'boolean', default: false } },
          ],
          responses: {
            '200': {
              description: 'Account removed',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['ok', 'id', 'removed', 'snapshotDeleted'],
                    properties: {
                      ok: { type: 'boolean' },
                      id: { type: 'string' },
                      removed: { type: 'boolean' },
                      snapshotDeleted: { type: 'boolean' },
                    },
                  },
                },
              },
            },
            '401': { description: 'Unauthorized', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
            '404': { description: 'Account not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          },
        },
      },
      '/v1/accounts/{id}/connect': {
        post: {
          summary: 'Open session and start realtime listener',
          description: 'Opens a Zalo session and attaches a ReconnectingListener wired to SSE and signed webhooks.',
          security: AUTH_SECURITY,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': {
              description: 'Session opened and listener active',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['ok', 'account'],
                    properties: {
                      ok: { type: 'boolean' },
                      account: { $ref: '#/components/schemas/AccountSummary' },
                    },
                  },
                },
              },
            },
            '401': { description: 'Unauthorized or session expired', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
            '404': { description: 'Account not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          },
        },
      },
      '/v1/accounts/{id}/friends': {
        get: {
          summary: 'List friends for an account',
          security: AUTH_SECURITY,
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'page', in: 'query', required: false, schema: { type: 'integer', minimum: 1, default: 1 } },
            { name: 'count', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 20000, default: 20000 } },
          ],
          responses: {
            '200': {
              description: 'Friend list',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['accountId', 'count', 'friends'],
                    properties: {
                      accountId: { type: 'string' },
                      count: { type: 'integer' },
                      friends: { type: 'array', items: { type: 'object' } },
                    },
                  },
                },
              },
            },
            '401': { description: 'Unauthorized', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
            '404': { description: 'Account not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          },
        },
      },
      '/v1/accounts/{id}/groups': {
        get: {
          summary: 'List groups for an account',
          security: AUTH_SECURITY,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': {
              description: 'Group details list',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['accountId', 'count', 'groups'],
                    properties: {
                      accountId: { type: 'string' },
                      count: { type: 'integer' },
                      groups: { type: 'array', items: { type: 'object' } },
                    },
                  },
                },
              },
            },
            '401': { description: 'Unauthorized', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
            '404': { description: 'Account not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          },
        },
      },
      '/v1/messages/text': {
        post: {
          summary: 'Send a text message',
          security: AUTH_SECURITY,
          requestBody: {
            required: true,
            content: { 'application/json': { schema: { $ref: '#/components/schemas/SendTextRequest' } } },
          },
          responses: {
            '200': {
              description: 'Message sent',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['ok', 'accountId', 'toId', 'group', 'clientId', 'msgId'],
                    properties: {
                      ok: { type: 'boolean' },
                      accountId: { type: 'string' },
                      toId: { type: 'string' },
                      group: { type: 'boolean' },
                      clientId: { type: 'integer' },
                      msgId: { type: ['string', 'null'] },
                    },
                  },
                },
              },
            },
            '400': { description: 'Invalid input', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
            '401': { description: 'Unauthorized', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
            '413': { description: 'Payload Too Large', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          },
        },
      },
      '/v1/accounts/{id}/messages/text': {
        post: {
          summary: 'Send a text message from a specific account',
          security: AUTH_SECURITY,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: { 'application/json': { schema: { $ref: '#/components/schemas/AccountSendTextRequest' } } },
          },
          responses: {
            '200': { description: 'Message sent', content: { 'application/json': { schema: { type: 'object' } } } },
            '400': { description: 'Invalid input', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
            '401': { description: 'Unauthorized', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
            '404': { description: 'Account not found', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          },
        },
      },
      '/v1/messages/react': {
        post: {
          summary: 'React to a message',
          security: AUTH_SECURITY,
          requestBody: {
            required: true,
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ReactRequest' } } },
          },
          responses: {
            '200': {
              description: 'Reaction sent',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['ok', 'accountId', 'toId', 'group', 'msgIds'],
                    properties: {
                      ok: { type: 'boolean' },
                      accountId: { type: 'string' },
                      toId: { type: 'string' },
                      group: { type: 'boolean' },
                      msgIds: { type: 'array', items: { type: 'string' } },
                    },
                  },
                },
              },
            },
            '400': { description: 'Invalid input', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
            '401': { description: 'Unauthorized', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          },
        },
      },
      '/v1/messages/recall': {
        post: {
          summary: 'Recall a sent message',
          security: AUTH_SECURITY,
          requestBody: {
            required: true,
            content: { 'application/json': { schema: { $ref: '#/components/schemas/RecallRequest' } } },
          },
          responses: {
            '200': {
              description: 'Message recalled',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['ok', 'accountId', 'toId', 'group', 'msgId', 'cliMsgId'],
                    properties: {
                      ok: { type: 'boolean' },
                      accountId: { type: 'string' },
                      toId: { type: 'string' },
                      group: { type: 'boolean' },
                      msgId: { type: 'string' },
                      cliMsgId: { type: 'string' },
                    },
                  },
                },
              },
            },
            '400': { description: 'Invalid input', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
            '401': { description: 'Unauthorized', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          },
        },
      },
      '/v1/events': {
        get: {
          summary: 'Stream realtime events via Server-Sent Events (SSE)',
          security: AUTH_SECURITY,
          parameters: [
            {
              name: 'accountId',
              in: 'query',
              required: false,
              description: 'Optional account ID filter.',
              schema: { type: 'string' },
            },
          ],
          responses: {
            '200': {
              description: 'Server-Sent Events stream',
              content: {
                'text/event-stream': {
                  schema: { $ref: '#/components/schemas/BridgeEvent' },
                },
              },
            },
            '401': { description: 'Unauthorized', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
            '503': { description: 'Too many SSE clients', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          },
        },
      },
    },
  };
}
