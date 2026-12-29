# @nextstudio/zalo-personal-cli

`zalo-personal`: a command-line interface for [@nextstudio/zalo-personal](https://www.npmjs.com/package/@nextstudio/zalo-personal). Check a machine, log in with a QR code, send messages, list friends and groups, pull history from the phone, and pipe realtime events as NDJSON into any shell, script or agent.

- No runtime dependency besides `@nextstudio/zalo-personal`; arguments are parsed with `node:util`.
- Node.js 20.19+, Bun and Deno on Windows, macOS, Linux (glibc and musl), Docker and Android (Termux, ARM64).
- Sessions are saved encrypted (AES-256-GCM) with your `ZALO_SNAPSHOT_KEY`. The key, cookies, device id and proxy passwords are never printed.

Use a spare Zalo account: Zalo may lock accounts that connect this way.

## Install

```bash
npm install -g @nextstudio/zalo-personal-cli
# or run it without installing: npx @nextstudio/zalo-personal-cli doctor
```

## Quick start

```bash
zalo-personal doctor                          # runtime, BoringSSL transport, zstd, key
export ZALO_SNAPSHOT_KEY="$(zalo-personal keygen)"   # keep this key in your secret manager
zalo-personal login                           # writes a QR PNG; scan it with the Zalo app
zalo-personal friends
zalo-personal send --to 800000000000000009 --text "Hello from the terminal"
zalo-personal listen --ndjson | jq -c 'select(.type == "message") | {threadId, text}'
```

On Windows PowerShell, set the key with `$env:ZALO_SNAPSHOT_KEY = zalo-personal keygen`.

## Commands

| Command | What it does |
|---|---|
| `doctor [--json]` | Runtime and version, OS/CPU, whether the BoringSSL binary loads, zstd, global WebSocket, the key and saved sessions, with notes on what to fix |
| `keygen [--json]` | A new 32-byte base64 `ZALO_SNAPSHOT_KEY` |
| `login [--browser chrome\|edge\|firefox\|safari] [--os windows\|macos\|linux] [--proxy <url>] [--qr-out <file.png>]` | QR login. The PNG is written with mode 0600 and deleted as soon as it is scanned, and again on exit or Ctrl+C. Logging in again keeps the saved browser profile, device and proxy |
| `send --to <id> --text <message> [--group]` | One text message. `--text -` reads it from stdin |
| `friends [--json]` | Friends, as a table or a JSON array |
| `groups [--json]` | Groups with member count and your role (`owner`, `deputy`, `member`) |
| `listen [--ndjson]` | Realtime events. Reconnects by itself; stops on Ctrl+C |
| `sync [--since <when>] [--ndjson]` | Older messages from the phone, after the owner approves on the phone. `--since` takes `2026-12-01`, a time in ms, or `30m`, `12h`, `7d` |
| `logout [--remove-snapshot]` | Signs the session out of Zalo; optionally deletes the local snapshot |

Every command that uses a session takes `--account <id>` (env `ZALO_ACCOUNT_ID`, default `default`) and `--dir <path>` (env `ZALO_SNAPSHOT_DIR`, default `./.zalo-snapshots`). Run `zalo-personal <command> --help` for details.

## NDJSON events

`listen --ndjson` and `sync --ndjson` write one JSON object per line on stdout. Each has `type`, `account` and `ts` (ms when printed). Progress and errors go to stderr.

```json
{"type":"ready","account":"default","uid":"900000000000000001","ts":1767000000000}
{"type":"message","account":"default","group":false,"threadId":"800000000000000009","msgId":"7000000000001","cliMsgId":"1","senderId":"800000000000000009","senderName":"Khách A","fromMe":false,"sentAt":1767000000123,"msgType":"webchat","text":"Còn phòng không shop?","content":"Còn phòng không shop?","ts":1767000000130}
{"type":"closed","account":"default","kind":"lost","code":1006,"reconnecting":true,"ts":1767000100000}
```

| `type` | Fields |
|---|---|
| `message` | `group`, `threadId` (use it as `send --to`), `msgId`, `senderId`, `senderName`, `fromMe`, `sentAt`, `msgType`, `text` (text messages), `content`, `quote`, `mentions`, `recalls` |
| `reaction` | `group`, `threadId`, `userId`, `fromMe`, `icon`, `reactionType`, `targets` |
| `receipt` | `kind` (`delivered` or `seen`), `group`, `threadId`, `msgId`, `userIds` |
| `typing` | `group`, `threadId`, `userId` |
| `group_event`, `friend_event` | `act` and the ids involved |
| `ready`, `reconnecting`, `reconnected`, `closed`, `expired`, `error` | Connection lifecycle |
| `phone_status`, `sync_done` | `sync` only: the phone's answer, then the totals |

```python
# python3 bot.py < <(zalo-personal listen --ndjson)
import json, subprocess, sys
for line in sys.stdin:
    event = json.loads(line)
    if event["type"] == "message" and not event["fromMe"] and not event["group"]:
        subprocess.run(["zalo-personal", "send", "--to", event["threadId"], "--text", "Thanks, we will reply shortly."])
```

## Scripting

- `--json` prints results as JSON on stdout and errors as one JSON object on stderr: `{"error":{"code","message","hint"},"exitCode"}`.
- Exit codes: `0` ok, `1` failed (network, proxy, Zalo error), `2` usage error, `3` missing or wrong key, or no saved session, `4` session expired (log in again), `130` interrupted.
- Ctrl+C stops `login`, `listen` and `sync` cleanly: the QR file is removed, rotated cookies are saved and the connection is closed. A second Ctrl+C exits at once.

## Docker and Termux

```bash
# Docker: keep sessions on a volume, pass the key as a secret or env var
docker run --rm -it -e ZALO_SNAPSHOT_KEY -v zalo-sessions:/data -w /data node:22 \
  npx @nextstudio/zalo-personal-cli login --qr-out /data/qr.png

# Termux (Android, ARM64)
pkg install nodejs-lts && npm install -g @nextstudio/zalo-personal-cli
zalo-personal login --qr-out ~/storage/downloads/zalo-qr.png
```

## Use from code

`runCli(argv, io)` runs a command in memory and resolves to its exit code, without spawning a process:

```ts
import { runCli } from '@nextstudio/zalo-personal-cli';

let out = '';
const code = await runCli(['friends', '--json'], {
  stdout: { write: (s: string) => { out += s; } },
  stderr: process.stderr,
  env: process.env,
});
```

## License

MIT
