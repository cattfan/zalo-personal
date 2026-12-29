// @nextstudio/zalo-personal-mcp: máy chủ Model Context Protocol (stdio) cho tài khoản Zalo cá nhân, dùng được như thư viện.
export { createZaloMcpServer, defaultPace, LATEST_PROTOCOL_VERSION, STATUS_URI, stderrLog, SUPPORTED_PROTOCOL_VERSIONS, ZaloMcpServer, type ZaloMcpServerOptions } from './server.ts';
export { DEFAULT_ACCOUNT_ID, DEFAULT_MAX_BUFFER, loadConfig, MAX_BUFFER_LIMIT, parseArgs, type CliArgs, type Env, type McpConfig } from './config.ts';
export { describeError, ToolError } from './errors.ts';
export { ErrorCode, LineSplitter, RpcError, type RequestId, type RpcErrorBody, type RpcResponse } from './jsonrpc.ts';
export { directMessageView, groupMessageView, MessageBuffer, type BufferEntry, type MessageFilter, type MessageView } from './messages.ts';
export { validate, type JsonSchema } from './schema.ts';
export { foldName, REACTION_NAMES, TOOL_MAP, TOOLS, type ToolAnnotations, type ToolArgs, type ToolContext, type ToolDefinition } from './tools.ts';
export type { AccountState, ListenerState, SafeError, StatusView } from './types.ts';
export { PACKAGE_NAME, SERVER_NAME, SERVER_VERSION } from './version.ts';
