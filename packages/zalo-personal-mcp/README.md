# @nextstudio/zalo-personal-mcp

[Model Context Protocol](https://modelcontextprotocol.io) server (stdio) for one Zalo personal account, built on [`@nextstudio/zalo-personal`](https://www.npmjs.com/package/@nextstudio/zalo-personal). AI agents and editors such as Claude Desktop, Cursor, Antigravity, Windsurf, VS Code and OpenClaw can list contacts and groups, read recent messages and, unless you start it read-only, send replies, react and recall.

- No runtime dependency besides `@nextstudio/zalo-personal`: JSON-RPC 2.0 over newline-delimited stdio, MCP protocol versions `2025-03-26` and `2024-11-05`.
- Session cookies stay in the AES-256-GCM snapshot store of the library. Responses and logs never contain cookies, keys, device ids or proxy passwords.
- `--read-only` (or `ZALO_READ_ONLY=1`) hides and blocks every write tool.
- Live messages are kept in a small in-memory ring buffer only. Nothing about your chats is written to disk.

Use a spare Zalo account: Zalo may lock accounts that connect this way.

## 1. Save a session once

The server does not show QR codes. It loads a session that was saved before into `ZALO_SNAPSHOT_DIR`, encrypted with `ZALO_SNAPSHOT_KEY`. Make a key once and keep it in your secret store:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

Then log in with a QR code using the same folder, key and account id, for example with `@nextstudio/zalo-personal-cli` or with this script:

```ts
import { writeFileSync, rmSync } from 'node:fs';
import { createEncryptedFileStore, ZaloAccountClient } from '@nextstudio/zalo-personal';

const store = createEncryptedFileStore({ dir: process.env.ZALO_SNAPSHOT_DIR!, key: process.env.ZALO_SNAPSHOT_KEY! });
const account = await ZaloAccountClient.create({ id: process.env.ZALO_ACCOUNT_ID ?? 'default', onSnapshotChange: store.save });
// The PNG is a live login credential: scan it with the Zalo app, then it is deleted.
await account.loginWithQr({ onQr: ({ png }) => writeFileSync('qr.png', Buffer.from(png, 'base64'), { mode: 0o600 }) });
rmSync('qr.png', { force: true });
await account.openSession();
await store.save(account.exportSnapshot());
await account.close();
```

## 2. Add the server to your MCP client

Claude Desktop (`claude_desktop_config.json`), Cursor (`.cursor/mcp.json`), Windsurf, Antigravity and OpenClaw all take the same `mcpServers` block:

```json
{
  "mcpServers": {
    "zalo-personal": {
      "command": "npx",
      "args": ["-y", "@nextstudio/zalo-personal-mcp"],
      "env": {
        "ZALO_SNAPSHOT_DIR": "/path/to/secure/zalo-snapshots",
        "ZALO_SNAPSHOT_KEY": "REPLACE_WITH_32_BYTE_BASE64_KEY",
        "ZALO_ACCOUNT_ID": "personal-1"
      }
    }
  }
}
```

VS Code (`.vscode/mcp.json`) uses `"servers"` instead of `"mcpServers"` and `"type": "stdio"` on the entry; the rest is the same. Add `"--read-only"` to `args` to let the agent read but never write.

| Variable | Meaning |
| --- | --- |
| `ZALO_SNAPSHOT_DIR` | Folder holding the encrypted session snapshots. Required. |
| `ZALO_SNAPSHOT_KEY` | 32-byte key the snapshots were saved with, base64 (44 characters) or hex (64). Required. |
| `ZALO_ACCOUNT_ID` | Snapshot to load. Default `default`. |
| `ZALO_PROXY` | Fixed proxy for this run (`http://`, `https://`, `socks5://`, `socks5h://`). It is not written into the saved snapshot. |
| `ZALO_READ_ONLY` | `1` or `true` hides and blocks the write tools. Same as `--read-only`. |
| `ZALO_MAX_BUFFER` | Live messages kept in memory, from 0 to 10000. Default 200; 0 keeps none. |

A missing or wrong setting does not crash the server: `zalo_status` and every tool explain what is wrong (`not_configured`, `no_session`, `snapshot_unreadable`, `bad_proxy`…), and the log on stderr says the same without any secret.

## Tools

| Tool | Kind | What it does |
| --- | --- | --- |
| `zalo_status` | read | Runtime, account id, session and listener state, buffered message count, proxy with credentials masked. |
| `zalo_list_friends` | read | Friends with id, name and avatar. `query` matches names without case or Vietnamese accents (`tuan` finds `Tuấn`); `limit`, `offset`. |
| `zalo_list_groups` | read | Groups with id, name, description, owner, deputies and member count; optional `query`, `limit`. |
| `zalo_read_profiles` | read | Name and avatar for up to 100 `userIds`. |
| `zalo_read_group_history` | read | Latest messages of one group from Zalo's servers (`groupId`, `count` up to 50). |
| `zalo_read_recent_messages` | read | Live 1-1 and group messages received since the server started, filtered by `peerId` or `groupId`. |
| `zalo_find_user_by_phone` | read | Finds a user by phone number. Paced: 1 to 2.5 s between calls, at most 30 per hour. |
| `zalo_send_text` | write | Sends text to a user or a group (`toId`, `text`, `group`, `quote` = msgId of a buffered message). |
| `zalo_react` | write | Adds a reaction (`heart`, `like`, `haha`…) or removes yours with `clear`. |
| `zalo_recall_message` | write | Recalls a message this account sent. |

Ids are strings of digits: Zalo ids can be larger than 2^53, so a JSON number would be rounded. `zalo_react` and `zalo_recall_message` only need `msgId` when the message is in the recent buffer; otherwise also pass `cliMsgId`, `toId` and `group`. Every input is checked against the tool's JSON Schema before anything reaches Zalo.

Errors come back as tool results with `isError: true` and a stable code first, for example `rate_limited: Too many requests: wait a while before trying again.` or `read_only: zalo_send_text is disabled…`. A network error on a write tool adds a reminder that the message may already have been delivered, so the agent checks before retrying.

## Resource

`zalo://status` (`application/json`): the same status as `zalo_status`.

## Safety notes

- stdout carries JSON-RPC frames only; diagnostics go to stderr and never include cookies, keys, proxy credentials, message text or phone numbers.
- Tool errors never include stack traces or raw transport messages, which could contain proxy URLs or local paths.
- The server stops cleanly on stdin EOF, `SIGINT`, `SIGTERM` and `SIGHUP`: it closes the realtime listener and the Zalo client, waits for snapshot writes, and clears the message buffer.
- Writes reach real people. The server tells the agent to confirm before using them; run `--read-only` when the agent only needs to read.

## Use it from code

```ts
import { createZaloMcpServer } from '@nextstudio/zalo-personal-mcp';

const server = createZaloMcpServer({ input: process.stdin, output: process.stdout, env: process.env, argv: process.argv.slice(2) });
await server.closed;
```

`createZaloMcpServer` also takes an existing `account` (a `ZaloAccountClient` you manage), a custom `transport`, `readOnly`, `maxBuffer`, a `pace` for phone lookups and a `log` sink. With any pair of streams the whole server runs in memory, which is how its tests run against the Zalo simulator.

## License

MIT
