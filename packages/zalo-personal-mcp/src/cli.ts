#!/usr/bin/env node
// Lệnh zalo-personal-mcp: máy chủ MCP qua stdio. stdout chỉ dành cho khung JSON-RPC; mọi chữ khác ra stderr.
import process from 'node:process';
import { parseArgs } from './config.ts';
import { createZaloMcpServer, stderrLog } from './server.ts';
import { PACKAGE_NAME, SERVER_NAME, SERVER_VERSION } from './version.ts';

const HELP = `${SERVER_NAME} ${SERVER_VERSION} (${PACKAGE_NAME})
Model Context Protocol server (stdio) for one Zalo personal account.
Launch it from an MCP client such as Claude Desktop, Cursor, Windsurf or VS Code.

Usage: ${SERVER_NAME} [--read-only]

Options:
  --read-only     Hide and block the write tools (zalo_send_text, zalo_react, zalo_recall_message)
  -h, --help      Show this help
  -v, --version   Print the version

Environment:
  ZALO_SNAPSHOT_DIR   Folder holding the encrypted session snapshots (required)
  ZALO_SNAPSHOT_KEY   32-byte key the snapshots were saved with, base64 or hex (required)
  ZALO_ACCOUNT_ID     Snapshot to load (default: default)
  ZALO_PROXY          Fixed proxy URL for this run (optional)
  ZALO_READ_ONLY      1 or true to start read-only
  ZALO_MAX_BUFFER     Live messages kept in memory (default 200, 0 to keep none)
`;

function main(): void {
  const argv = process.argv.slice(2);
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(HELP);
    return;
  }
  if (args.version) {
    process.stdout.write(`${SERVER_VERSION}\n`);
    return;
  }

  // Thư viện nào lỡ gọi console.log cũng không được chen vào luồng JSON-RPC.
  const toStderr = (...parts: unknown[]): void => { console.error(...parts); };
  console.log = toStderr;
  console.info = toStderr;
  console.debug = toStderr;

  if (process.stdin.isTTY === true) stderrLog('waiting for MCP messages on stdin; this command is meant to be started by an MCP client (see --help)');

  const server = createZaloMcpServer({ input: process.stdin, output: process.stdout, env: process.env, argv });
  let exitCode = 0;
  const shutdown = (reason: string, code = 0): void => {
    exitCode = Math.max(exitCode, code);
    stderrLog(`${reason}, shutting down`);
    // Không để một kết nối treo giữ tiến trình mãi.
    setTimeout(() => process.exit(exitCode), 8_000).unref();
    void server.close();
  };
  // Chờ stdout ghi hết khung cuối (ống dẫn ghi bất đồng bộ trên macOS và Windows) rồi mới thoát.
  const exit = (): void => {
    if (process.stdout.writableLength === 0 || process.stdout.destroyed) process.exit(exitCode);
    else process.stdout.write('', () => process.exit(exitCode));
  };
  void server.closed.then(exit);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, () => { shutdown(signal); });
  process.on('unhandledRejection', (e) => { stderrLog(`unhandled rejection: ${e instanceof Error ? e.name : typeof e}`); });
  process.on('uncaughtException', (e) => { shutdown(`uncaught ${e.name}`, 1); });
}

main();
